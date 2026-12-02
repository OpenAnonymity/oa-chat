import { isTransportAbort } from './domain/abortOrigin.js';
import { rateLimitDetails } from './domain/inferenceFailure.js';
import { needsOriginalPdf } from './domain/pdfContent.js';
import { getSystemPrompt } from './services/inference/systemPrompt.js';
import { getErrorMessage } from './domain/errorMessage.js';
import { isReportedModelId } from './domain/modelSelection.js';
// OpenRouter API integration
//
// Direct-to-provider architecture: all inference requests (completions, streaming)
// go directly from the user's browser to OpenRouter over HTTPS. No OA system (org,
// station, verifier) is in the inference data path. The ephemeral API key carries no
// user identity binding -- OpenRouter sees inference traffic from an anonymous
// ephemeral key with no way to identify the user behind it.
import networkProxy from './services/networkProxy.js';
import { consumeSseBody } from './services/inference/sseStream.js';
import { bearerToken, markInferenceKeyAccepted } from './services/inference/keyReadiness.js';
import { createInferenceWatchdog, inferenceError, discardResponseBody, readInferenceErrorBody } from './services/inference/reliability.js';
import { validateInferenceInput, validateConversationInput, validateSerializedInferenceBody } from './services/inference/inputLimits.js';

import { fetchWithOpenRouterCreditRecovery, getCreditErrorCode, getInferenceAuthRetryCount, isInferenceAuthRetryResponse, isKeyLimitExceededResponse } from './services/inference/openRouterCreditRecovery.js';
import { applyOutputTokenLimit } from './services/inference/outputTokenLimit.js';
import { OPENROUTER_APP_HEADERS } from './services/inference/appAttribution.js';
import {
    cancelAndroidNativeInferenceJob,
    isAndroidNativeInferenceAvailable,
    pollAndroidNativeInferenceJob,
    startAndroidNativeInferenceJob
} from './services/androidNativeInferenceTransport.js';
import { getDefaultModelConfig } from './services/modelConfig.js';
import { resolveModelDisplayName } from './services/modelNames.js';
import apiKeyStore from './services/apiKeyStore.js';
import { loadModelCatalog, saveModelCatalog } from './services/modelCatalogCache.js';
import { normalizeOpenRouterModelProviders, resolveProviderFromModelId } from './services/providerRegistry.js';
import zeroDataRetention from './services/zeroDataRetention.js';
import { DEFAULT_REASONING_EFFORT, normalizeReasoningEffort } from './services/reasoningConfig.js';
import {
    appendStreamingToolCallDeltas,
    createStreamingToolCallAccumulator,
    finalizeStreamingToolCalls,
    hasStreamingToolCalls
} from './domain/streamingToolCalls.js';
import { hasWithheldReasoning, reasoningTextFromDetails } from './services/reasoningParser.js';
import { paragraphBreakBefore } from './services/streamSegments.js';

const OPENROUTER_BACKEND_ID = 'openrouter';
const TITLE_SUMMARY_MODEL_ID = 'mistralai/mistral-small-3.2-24b-instruct';
const ZDR_TITLE_MODEL_ID = 'openai/gpt-6-luna';
const NON_REASONING_TITLE_MODELS = new Set([TITLE_SUMMARY_MODEL_ID, 'amazon/nova-micro-v1']);
const TITLE_SUMMARY_MAX_INPUT_CHARS = 4000;

// Wire shape for one chat-completion message. Assistant tool calls and
// tool results from earlier turns must round-trip so a provider can see
// what the client rendered locally; everything else is role + content.
function formatChatCompletionMessage(message) {
    const formatted = { role: message.role, content: message.content };
    if (message.role === 'assistant' && Array.isArray(message.tool_calls) && message.tool_calls.length > 0) {
        formatted.tool_calls = message.tool_calls;
    }
    if (message.role === 'tool' && typeof message.tool_call_id === 'string') {
        formatted.tool_call_id = message.tool_call_id;
    }
    if (typeof message.name === 'string') formatted.name = message.name;
    return formatted;
}

function hasPdfContent(messages = []) {
    return messages.some((message) => {
        if (!Array.isArray(message?.content)) return false;
        return message.content.some((part) => {
            const filename = part?.file?.filename || '';
            const fileData = part?.file?.file_data || '';
            return part?.type === 'file' && (
                /\.pdf$/i.test(filename) ||
                (typeof fileData === 'string' && fileData.startsWith('data:application/pdf'))
            );
        });
    });
}

function applyPdfFileParserPlugin(body, messages = []) {
    if (!hasPdfContent(messages)) return;
    body.plugins = [
        {
            id: 'file-parser',
            pdf: {
                engine: 'mistral-ocr'
            }
        }
    ];
}

export class OpenRouterAPI {
    constructor(options = {}) {
        this.options = options;
        this.networkTransport = options.networkTransport || networkProxy;
        this.baseUrl = 'https://openrouter.ai/api/v1';

        // Load display name overrides from centralized config
        const defaults = getDefaultModelConfig();
        this.displayNameOverrides = { ...defaults.displayNameOverrides };
    }


    // Request-scoped leases isolate concurrent title/completion calls. Products
    // own credential acquisition, budget policy and cleanup, not SSE parsing.
    async withRequestAccess(token, options, operation) {
        if (!zeroDataRetention.isReady() || zeroDataRetention.isEnabled()) {
            const privacyError = await zeroDataRetention.checkModel(options.modelId);
            if (privacyError) throw privacyError;
        }
        const { requestTiming, ...accessOptions } = options;
        let access;
        if (this.options.acquireRequestAccess) requestTiming?.begin('access_ms');
        try {
            access = this.options.acquireRequestAccess
                ? await this.options.acquireRequestAccess(token, accessOptions)
                : this.defaultRequestAccess(token);
        } finally { requestTiming?.end('access_ms'); requestTiming?.end('verification_ms'); }
        try {
            if (options.signal?.aborted) {
                const error = new DOMException('The operation was aborted.', 'AbortError');
                error.isCancelled = true;
                throw error;
            }
            const request = Object.create(this);
            request._requestAccess = access;
            request.baseUrl = access.baseUrl;
            return await operation(request, access.apiKey || token);
        } catch (error) {
            this.options.onRequestError?.(error);
            throw error;
        } finally {
            try {
                await access.release?.();
            } finally {
                // Refresh errors cannot turn a successful response into failure.
                try { await this.options.onRequestFinished?.(); } catch { /* best effort */ }
            }
        }
    }

    defaultRequestAccess(token) {
        const key = token || this.getApiKey();
        if (!key) throw new Error('No API key available. Please obtain an API key first.');
        return {
            apiKey: key,
            baseUrl: this.baseUrl,
            headers: {
                Authorization: `Bearer ${key}`,
                'Content-Type': 'application/json',
                ...OPENROUTER_APP_HEADERS
            }
        };
    }

    prepareRequestBody(body, access) {
        const model = this.getModelBudgetMetadata(body.model);
        const boundedBody = applyOutputTokenLimit(body, model);
        const callerLimit = boundedBody.max_tokens ?? boundedBody.max_completion_tokens;
        // Let billing adapters calculate affordability while max_tokens is still
        // absent. The SDK treats an explicit cap as an already-budgeted request.
        const prepared = this.options.prepareRequestBody
            ? this.options.prepareRequestBody({ ...body }, { access, model })
            : body;
        // Composed billing adapters may reduce the allowance further, but may
        // not raise the user's 30,000-token ceiling or a smaller caller limit.
        // Zero data retention is applied last, after every adapter, so no
        // composed product hook can drop or widen the provider restriction.
        const finalBody = zeroDataRetention.applyToBody(applyOutputTokenLimit(prepared, model, callerLimit));
        validateInferenceInput(finalBody.messages, model);
        validateSerializedInferenceBody(JSON.stringify(finalBody));
        return finalBody;
    }

    prepareFetchOptions(access, init) {
        return {
            ...init,
            headers: access.headers,
            ...(init.body ? { body: JSON.stringify(this.prepareRequestBody(JSON.parse(init.body), access)) } : {})
        };
    }

    restrictFetchAttempt(init) {
        if (!init.body) return init;
        // Recheck the current preference on every retry without rerunning
        // billing adapters or undoing a reduced output allowance.
        return { ...init, body: JSON.stringify(zeroDataRetention.applyToBody(JSON.parse(init.body))) };
    }

    fetchWithRetry(access, url, init, config) {
        return fetchWithOpenRouterCreditRecovery(
            (target, request, retryConfig) => this.networkTransport.fetchWithRetry(target, this.restrictFetchAttempt(request), retryConfig),
            url, this.prepareFetchOptions(access, init), {
                ...config,
                proxyConfig: access.proxyConfig || config?.proxyConfig,
                prepareAttempt: request => this.restrictFetchAttempt(request)
            });
    }

    fetchWithRetryJson(access, url, init, config) {
        return this.networkTransport.fetchWithRetryJson(url, this.prepareFetchOptions(access, init), {
            ...config,
            proxyConfig: access.proxyConfig || config?.proxyConfig,
            prepareAttempt: request => this.restrictFetchAttempt(request)
        });
    }

    getModelBudgetMetadata(modelId) {
        const baseId = String(modelId || '').split(':')[0];
        const models = this.getCachedModels();
        return models.find(model => model.id === modelId)
            || models.find(model => model.id === baseId) || null;
    }

    sendCompletionStrict(messages, modelId, token, options = {}) {
        try { validateConversationInput(messages, this.getModelBudgetMetadata(modelId), [], modelId); }
        catch (error) { return Promise.reject(error); }
        const requestOptions = { ...options, modelId, reasoningEnabled: options.reasoningEnabled ?? true };
        return this.withRequestAccess(token, requestOptions, request =>
            request._sendCompletionStrict(messages, modelId, token, requestOptions));
    }

    async generateSessionTitle(prompt, token, options = {}) {
        if (!this.extractTextContent(prompt).trim()) return Promise.resolve('');
        const requestOptions = {
            ...options,
            modelId: options.modelId || this.options.titleModelId,
            reasoningEnabled: options.reasoningEnabled ?? true
        };
        if (!zeroDataRetention.isReady()) await zeroDataRetention.ensureReady();
        const zdrEnabled = zeroDataRetention.isEnabled();
        requestOptions.modelId ||= zdrEnabled ? ZDR_TITLE_MODEL_ID : TITLE_SUMMARY_MODEL_ID;
        // The title model receives the first message. With zero data retention
        // on and no eligible provider for it, keep the local title instead.
        if (zdrEnabled && !zeroDataRetention.supportsModel(requestOptions.modelId)) {
            return Promise.resolve('');
        }
        return this.withRequestAccess(token, requestOptions, request =>
            request._generateSessionTitle(prompt, token, requestOptions));
    }

    streamCompletion(messages, modelId, token, onChunk, onTokenUpdate, files = [], searchEnabled = false, abortController = null, onStreamOpen = null, onReasoningChunk = null, reasoningEnabled = true, reasoningEffort = DEFAULT_REASONING_EFFORT, onAccessProgress = null, onStreamHealth = null, requestTiming = null, clientToolOptions = null) {
        try { validateConversationInput(messages, this.getModelBudgetMetadata(modelId), files, modelId); }
        catch (error) { return Promise.reject(error); }
        return this.withRequestAccess(token, {
            signal: abortController?.signal,
            requestTiming,
            onProgress: requestTiming ? progress => {
                if (progress?.phase === 'verifying') requestTiming?.begin('verification_ms');
                if (progress?.phase === 'ready') requestTiming?.end('verification_ms');
                onAccessProgress?.(progress);
            } : onAccessProgress,
            modelId,
            reasoningEnabled
        }, request => {
            if (this.options.acquireRequestAccess) requestTiming?.end('access_ms');
            requestTiming?.end('verification_ms');
            return request._streamCompletion(messages, modelId, token, onChunk,
                onTokenUpdate, files, searchEnabled, abortController, onStreamOpen,
                onReasoningChunk, reasoningEnabled, reasoningEffort, onAccessProgress, onStreamHealth, requestTiming, clientToolOptions);
        }).finally(() => { requestTiming?.end('access_ms'); requestTiming?.end('verification_ms'); });
    }

    // Get API key - only use ticket-based key
    getApiKey() {
        const key = apiKeyStore.getApiKey();
        if (!key) return null;
        if (apiKeyStore.isExpired()) return null;
        return key;
    }

    getCachedModels() {
        const cachedModels = loadModelCatalog(OPENROUTER_BACKEND_ID);
        if (!Array.isArray(cachedModels)) {
            return [];
        }
        return normalizeOpenRouterModelProviders(cachedModels).map(model => ({
            ...model,
            name: this.getDisplayName(model.id, model.name, model.provider)
        }));
    }

    // Fetch available models from OpenRouter
    async fetchModels() {
        const url = `${this.baseUrl}/models`;
        const headers = {};

        try {
            // Models catalog is public data - bypass proxy to avoid blocking app startup
            // Use retry with 3 attempts for transient failures
            const { response, data } = await networkProxy.fetchWithRetryJson(
                url,
                { method: 'GET', headers },
                {
                    context: 'Model catalog',
                    maxAttempts: 3,
                    timeoutMs: 15000,
                    proxyConfig: { bypassProxy: true }
                }
            );

            if (!response.ok) {
                throw new Error(`HTTP error! status: ${response.status}`);
            }

            if (!Array.isArray(data?.data)) {
                throw new Error('Invalid model catalog response');
            }

            const formattedModels = this.formatModels(data.data);
            if (formattedModels.length === 0) {
                throw new Error('OpenRouter returned an empty model catalog');
            }

            saveModelCatalog(OPENROUTER_BACKEND_ID, formattedModels);

            return formattedModels;
        } catch (error) {
            console.error('Error fetching models from OpenRouter:', error);

            const cachedModels = this.getCachedModels();
            if (cachedModels.length > 0) {
                console.warn('Using cached model catalog for OpenRouter.');
                return cachedModels;
            }

            // Return a fallback list of models
            return this.getFallbackModels();
        }
    }

    // Get custom display name for a model, or return the default name
    getDisplayName(modelId, defaultName, providerDisplayName) {
        return resolveModelDisplayName({
            modelId,
            fallbackDisplayName: defaultName,
            providerDisplayName,
            displayNameOverrides: this.displayNameOverrides
        });
    }

    // Format models to our structure
    formatModels(models) {
        if (!Array.isArray(models)) {
            return [];
        }

        const formattedModels = models.map(model => {
            if (!model || typeof model.id !== 'string') {
                return null;
            }

            const providerName = resolveProviderFromModelId(model.id).displayName;

            // Categorize models
            let category = 'Other models';
            let categoryPriority = 5; // Default priority

            if (model.id.includes('gpt') || model.id.includes('claude') || model.id.includes('gemini')) {
                category = 'Flagship models';
                categoryPriority = 1;
            } else if (model.id.includes('llama') || model.id.includes('mistral')) {
                category = 'Best roleplay models';
                categoryPriority = 2;
            } else if (model.id.includes('code') || model.id.includes('deepseek')) {
                category = 'Best coding models';
                categoryPriority = 3;
            } else if (model.id.includes('o1')) {
                category = 'Reasoning models';
                categoryPriority = 4;
            }

            // Apply custom display name if one exists
            const defaultName = typeof model.name === 'string' && model.name.trim()
                ? model.name.trim()
                : model.id;
            const displayName = String(
                this.getDisplayName(model.id, defaultName, providerName) || defaultName
            ).trim();

            return {
                id: model.id,
                name: displayName,
                category: category,
                categoryPriority: categoryPriority,
                provider: providerName,
                context_length: model.context_length,
                pricing: model.pricing,
                top_provider: model.top_provider,
                supported_parameters: Array.isArray(model.supported_parameters)
                    ? model.supported_parameters.filter(parameter => typeof parameter === 'string')
                    : []
            };
        }).filter(Boolean);

        // Sort by category priority first, then by pricing within each category
        return formattedModels.sort((a, b) => {
            // First sort by category priority
            if (a.categoryPriority !== b.categoryPriority) {
                return a.categoryPriority - b.categoryPriority;
            }
            // Within same category, sort by price
            const priceA = a.pricing?.prompt || 0;
            const priceB = b.pricing?.prompt || 0;
            return priceA - priceB;
        });
    }

    isReasoningDetailImage(detail) {
        if (!detail || !detail.data) {
            return false;
        }

        const mimeType = detail.mime_type || detail.content_type;
        if (mimeType && mimeType.startsWith('image/')) {
            return true;
        }

        const base64Data = typeof detail.data === 'string' ? detail.data.trim() : '';
        if (!base64Data) {
            return false;
        }

        const knownImagePrefixes = [
            'iVBORw0KGgo', // PNG
            '/9j/',        // JPEG
            'R0lGOD',      // GIF
            'UklGR',       // WebP
            'Qk0'          // BMP
        ];

        return knownImagePrefixes.some(prefix => base64Data.startsWith(prefix));
    }

    buildImageUrlFromReasoningDetail(detail) {
        const mimeType = (detail && (detail.mime_type || detail.content_type));
        const type = mimeType && mimeType.startsWith('image/') ? mimeType : 'image/png';
        return `data:${type};base64,${detail.data}`;
    }

    extractTextContent(content) {
        if (typeof content === 'string') return content;
        if (Array.isArray(content)) {
            return content
                .map(part => {
                    if (!part) return '';
                    if (typeof part === 'string') return part;
                    if (typeof part.text === 'string') return part.text;
                    if (typeof part.content === 'string') return part.content;
                    return '';
                })
                .filter(Boolean)
                .join(' ');
        }
        if (content && typeof content.text === 'string') return content.text;
        if (content && typeof content.content === 'string') return content.content;
        return '';
    }

    // Fallback models if API fails
    getFallbackModels() {
        return [
            { id: 'openai/gpt-5.3-chat', name: 'OpenAI: GPT-5.3 Instant', category: 'Flagship models', provider: 'OpenAI' },
            { id: 'openai/gpt-5.3', name: 'OpenAI: GPT-5.3 Thinking', category: 'Flagship models', provider: 'OpenAI' },
            { id: 'openai/gpt-5.2-chat', name: 'OpenAI: GPT-5.2 Instant', category: 'Flagship models', provider: 'OpenAI' },
            { id: 'openai/gpt-5.1-chat', name: 'OpenAI: GPT-5.1 Instant', category: 'Flagship models', provider: 'OpenAI' },
            { id: 'anthropic/claude-sonnet-4.5', name: 'Anthropic: Claude Sonnet 4.5', category: 'Flagship models', provider: 'Anthropic' },
            { id: 'google/gemini-3-pro-preview', name: 'Google: Gemini 3 Pro Preview', category: 'Flagship models', provider: 'Google' },
        ];
    }

    // Send chat completion request
    async _sendCompletionStrict(messages, modelId, apiKey, options = {}) {
        const url = `${this.baseUrl}/chat/completions`;
        const headers = this._requestAccess.headers;

        const {
            context = 'Inference completion',
            maxAttempts = 3,
            timeoutMs = 0,
            signal = null,
            searchEnabled = false,
            reasoningEnabled = true,
            reasoningEffort = DEFAULT_REASONING_EFFORT
        } = options;

        let effectiveModelId = modelId;
        if (searchEnabled && !modelId.includes(':online')) {
            effectiveModelId = `${modelId}:online`;
        }

        const normalizedReasoningEffort = normalizeReasoningEffort(reasoningEffort);
        const reasoningPayload = reasoningEnabled
            ? { effort: normalizedReasoningEffort }
            : null;

        // Prepend system prompt if it exists
        const systemPrompt = getSystemPrompt(effectiveModelId);
        const messagesWithSystem = systemPrompt
            ? [{ role: 'system', content: systemPrompt }, ...messages]
            : messages;

        const body = {
            model: effectiveModelId,
            messages: messagesWithSystem.map(msg => ({
                role: msg.role,
                content: msg.content
            }))
        };
        applyPdfFileParserPlugin(body, messagesWithSystem);
        if (reasoningPayload) {
            body.reasoning = reasoningPayload;
        }

        // POST is idempotent for same input - safe to retry
        // No timeout - provider manages timeouts; completions can take long
        try {
            options.requestTiming?.mark('provider_dispatch_ms');
            const { response, data, text } = await this.fetchWithRetryJson(
                this._requestAccess,
                url,
                {
                    method: 'POST',
                    headers: headers,
                    body: JSON.stringify(body)
                },
                {
                    context,
                    maxAttempts,
                    timeoutMs,
                    signal
                }
            );

            if (window.networkLogger) {
                window.networkLogger.logRequest({
                    type: 'openrouter',
                    method: 'POST',
                    url: url,
                    status: response.status,
                    sessionId: options.sessionId || undefined,
                    keyRef: window.networkLogger.keyRefForHeaders(headers),
                    request: {
                        headers: window.networkLogger.sanitizeHeaders(headers),
                        body: body
                    },
                    response: data
                });
            }

            if (!response.ok) {
                const error = new Error(`HTTP error! status: ${response.status}`);
                error.status = response.status;
                error.responseText = text || '';
                error.data = data;
                error.responseData = data;
                throw error;
            }

            const content = data?.choices?.[0]?.message?.content;
            if (typeof content !== 'string') {
                const error = new Error('Invalid completion response');
                error.responseData = data;
                throw error;
            }

            return {
                content,
                data,
                response
            };
        } catch (error) {
            console.error('Error sending completion:', {
                name: typeof error?.name === 'string'
                    ? error.name.replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 80)
                    : 'Error',
                code: typeof error?.code === 'string'
                    ? error.code.replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 80)
                    : null,
                status: Number.isFinite(Number(error?.status)) ? Number(error.status) : null
            });

            if (window.networkLogger) {
                window.networkLogger.logRequest({
                    type: 'openrouter',
                    method: 'POST',
                    url: url,
                    status: Number.isFinite(error?.status) ? error.status : 0,
                    sessionId: options.sessionId || undefined,
                    keyRef: window.networkLogger.keyRefForHeaders(headers),
                    request: {
                        headers: window.networkLogger.sanitizeHeaders(headers),
                        body: body
                    },
                    error: error.message
                });
            }

            throw error;
        }
    }

    async sendCompletion(messages, modelId, apiKey) {
        try {
            const result = await this.sendCompletionStrict(messages, modelId, apiKey);
            return result.content;
        } catch (error) {
            return `Error: ${error.message}. Using simulated response instead: This is a fallback response since the API call failed.`;
        }
    }

    async _generateSessionTitle(prompt, sessionId, options = {}) {
        const normalizedPrompt = this.extractTextContent(prompt)
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, TITLE_SUMMARY_MAX_INPUT_CHARS);

        if (!normalizedPrompt) {
            return '';
        }

        const access = this._requestAccess;
        const url = `${access.baseUrl}/chat/completions`;
        const headers = access.headers;
        const titleModelId = options.modelId;

        const body = {
            model: titleModelId,
            messages: [
                {
                    role: 'system',
                    content: [
                        'Write a short sidebar title the user will recognize later.',
                        'Name the specific thing they want to understand, change, or decide.',
                        'For a question, keep the relationship or distinction being asked about. Do not answer it.',
                        'Use the user’s language and keep distinctive names or terms. Skip filler such as "Discussion of".',
                        'Return only the title, usually 3 to 7 words, without quotation marks or trailing punctuation.'
                    ].join(' ')
                },
                {
                    role: 'user',
                    content: normalizedPrompt
                }
            ],
            max_tokens: 24
        };
        if (titleModelId === ZDR_TITLE_MODEL_ID) {
            body.reasoning = { effort: 'none' };
        } else {
            body.temperature = 0.2;
            if (!NON_REASONING_TITLE_MODELS.has(titleModelId)) body.reasoning = { effort: 'minimal' };
        }

        try {
            options.requestTiming?.mark('provider_dispatch_ms');
            const { response, data, text } = await this.fetchWithRetryJson(
                access,
                url,
                {
                    method: 'POST',
                    headers,
                    body: JSON.stringify(body)
                },
                {
                    context: 'Session title generation',
                    maxAttempts: 2,
                    timeoutMs: options.timeoutMs || 10000,
                    signal: options.signal
                }
            );

            if (window.networkLogger) {
                window.networkLogger.logRequest({
                    type: 'openrouter',
                    method: 'POST',
                    url,
                    status: response.status,
                    sessionId: sessionId || undefined,
                    keyRef: window.networkLogger.keyRefForHeaders(headers),
                    request: {
                        headers: window.networkLogger.sanitizeHeaders(headers),
                        body: {
                            model: titleModelId,
                            messages: 'title generation',
                            max_tokens: body.max_tokens,
                            temperature: body.temperature
                        }
                    },
                    response: response.ok ? { titleGeneration: true } : data || text
                });
            }

            if (!response.ok) {
                const errorMessage = getErrorMessage(data?.error, getErrorMessage(data, `HTTP error! status: ${response.status}`));
                const error = new Error(errorMessage);
                error.status = response.status;
                error.data = data;
                throw error;
            }
            markInferenceKeyAccepted(bearerToken(headers));

            if (data?.usage && typeof options.onUsage === 'function') {
                try {
                    await options.onUsage({
                        totalTokens: Number(data.usage.total_tokens ??
                            (Number(data.usage.prompt_tokens || 0) + Number(data.usage.completion_tokens || 0))),
                        promptTokens: Number(data.usage.prompt_tokens || 0),
                        completionTokens: Number(data.usage.completion_tokens || 0),
                        cost: data.usage.cost,
                        model: data.model || titleModelId,
                        pricing: this.getModelBudgetMetadata(data.model || titleModelId)?.pricing
                            || null
                    });
                } catch (usageError) {
                    console.warn('Could not record title usage:', usageError);
                }
            }

            return data?.choices?.[0]?.message?.content || '';
        } catch (error) {
            throw error;
        }
    }

    // Stream chat completion with support for multimodal content, web search, and reasoning traces
    async _streamCompletion(messages, modelId, sessionId, onChunk, onTokenUpdate, files = [], searchEnabled = false, abortController = null, onStreamOpen = null, onReasoningChunk = null, reasoningEnabled = true, reasoningEffort = DEFAULT_REASONING_EFFORT, onAccessProgress = null, onStreamHealth = null, requestTiming = null, clientToolOptions = null) {

        // Handle web search - append :online suffix if enabled
        let effectiveModelId = modelId;
        if (searchEnabled && !modelId.includes(':online')) {
            effectiveModelId = `${modelId}:online`;
        }

        const normalizedReasoningEffort = normalizeReasoningEffort(reasoningEffort);
        const reasoningPayload = reasoningEnabled
            ? { effort: normalizedReasoningEffort }
            : null;

        // Process files if provided
        let processedMessages = messages;
        if (files && files.length > 0) {
            try {
                const { filesToMultimodalContent } = await import('./services/fileUtils.js');
                const multimodalContent = await filesToMultimodalContent(files, { originalPdf: needsOriginalPdf(messages) });

                // Get the last user message
                const lastUserMsg = messages[messages.length - 1];
                if (lastUserMsg && lastUserMsg.role === 'user') {
                    // Create content array with text and files
                    const contentArray = [
                        { type: 'text', text: lastUserMsg.content },
                        ...multimodalContent
                    ];

                    // Update the last message with multimodal content
                    processedMessages = [
                        ...messages.slice(0, -1),
                        { role: lastUserMsg.role, content: contentArray }
                    ];
                }
            } catch (error) {
                console.error('Error processing files:', error);
                throw new Error(`Failed to process files: ${error.message}`);
            }
        }

        const access = this._requestAccess;
        const url = `${access.baseUrl}/chat/completions`;
        const headers = access.headers;
        let watchdog = null;
        let responseBody = null;
        let sawTerminal = false;
        let sawAnswer = false;
        // Set when this request has returned or thrown. A delivery queued
        // behind a callback that was still running at that moment must not
        // reach the chat afterwards.
        let streamSettled = false;
        const throwIfStreamAborted = () => {
            watchdog?.signal.throwIfAborted();
            if (!abortController?.signal?.aborted) return;
            const error = new DOMException('The operation was aborted.', 'AbortError');
            error.isCancelled = true;
            throw error;
        };

        let totalTokens = 0;
        let promptTokens = 0;
        let completionTokens = 0;
        let reportedCost = null;
        let modelUsed = effectiveModelId;
        let modelPricing = this.getModelBudgetMetadata(effectiveModelId)?.pricing
            || null;
        let accumulatedContent = '';
        let accumulatedReasoning = '';
        // The provider said the model reasoned but kept the words to itself
        // (encrypted reasoning_details). There is nothing to show for it.
        let reasoningWithheld = false;
        let completionFinishReason = null;
        let hasReceivedFirstToken = false;
        // Client-rendered tools (charts, cards): advertised only when the
        // caller passes them; streamed call fragments are folded here.
        const clientTools = Array.isArray(clientToolOptions?.tools)
            ? clientToolOptions.tools.filter(tool => tool && typeof tool === 'object')
            : [];
        const clientToolInstructions = typeof clientToolOptions?.systemInstructions === 'string'
            ? clientToolOptions.systemInstructions.trim()
            : '';
        const toolCallAccumulator = createStreamingToolCallAccumulator(clientToolOptions || {});
        let announcedToolCall = false;
        // Which stream the last delta belonged to. When a model interleaves
        // (think, answer a line, call a tool, think again, answer), each
        // resumed segment starts on a new paragraph, so a heading that
        // follows a sentence is still a heading and two thoughts do not run
        // together as one.
        let lastDeltaKind = null;
        let citations = []; // Track citations for web search results
        const annotationsMap = new Map(); // Track annotations with deduplication by URL
        let estimatedReasoningTokens = 0; // Track reasoning tokens for cumulative display

        // Buffering for reasoning chunks to reduce UI updates
        let reasoningBuffer = '';
        let reasoningBufferTimer = null;
        let reasoningFlushPromise = Promise.resolve();
        let reasoningFlushError = null;
        const REASONING_BUFFER_DELAY = 50; // ms - flush buffer after this delay
        const REASONING_BUFFER_SIZE = 20; // chars - flush when buffer reaches this size

        // Helper to flush reasoning buffer
        const flushReasoningBuffer = () => {
            if (reasoningBufferTimer) {
                clearTimeout(reasoningBufferTimer);
                reasoningBufferTimer = null;
            }
            if (reasoningBuffer && onReasoningChunk) {
                const bufferedReasoning = reasoningBuffer;
                reasoningBuffer = '';
                reasoningFlushPromise = reasoningFlushPromise.then(async () => {
                    if (reasoningFlushError) return;
                    // Stop (or a watchdog deadline) may have landed while the
                    // previous delivery was still running: the request has
                    // already been reported as cancelled, so this chunk is dropped
                    // rather than delivered after the transcript was settled.
                    if (streamSettled || watchdog?.signal.aborted || abortController?.signal?.aborted) return;
                    try {
                        await onReasoningChunk(bufferedReasoning);
                    } catch (error) {
                        reasoningFlushError = error;
                    }
                });
            }
            return reasoningFlushPromise.then(() => {
                if (reasoningFlushError) throw reasoningFlushError;
            });
        };

        // Helper to normalize URLs for deduplication (strip trailing garbage, normalize trailing slashes)
        const normalizeUrl = (url) => {
            if (!url) return url;
            // Remove trailing parentheses, brackets, quotes, and punctuation that are malformed
            let cleaned = url.replace(/[)\]}"'.,;]+$/, '');
            try {
                const parsed = new URL(cleaned);
                // Normalize: origin + pathname without trailing slash (except for root)
                let path = parsed.pathname.replace(/\/+$/, '') || '/';
                return parsed.origin + path;
            } catch {
                return cleaned.replace(/\/+$/, '');
            }
        };

        // Helper to clean URL for storage (fix malformed URLs)
        const cleanUrl = (url) => {
            if (!url) return url;
            // Remove trailing parentheses, brackets, quotes, and punctuation that are malformed
            return url.replace(/[)\]}"'.,;]+$/, '');
        };

        // Helper to add annotations with deduplication during collection
        const addAnnotations = (newAnnotations) => {
            if (!newAnnotations || !Array.isArray(newAnnotations)) return;
            newAnnotations.forEach(ann => {
                if (ann.type === 'url_citation' && ann.url) {
                    const key = normalizeUrl(ann.url);
                    if (!annotationsMap.has(key)) {
                        annotationsMap.set(key, ann);
                    }
                }
            });
        };

        // Helper to parse citations from annotations (deduplicates by URL)
        const parseCitationsFromAnnotations = (annotationsList) => {
            if (!annotationsList || !Array.isArray(annotationsList)) return [];

            // Use Map to deduplicate by normalized URL
            const citationMap = new Map();

            annotationsList
                .filter(ann => ann.type === 'url_citation' && ann.url)
                .forEach(annotation => {
                    const normalizedUrl = normalizeUrl(annotation.url);
                    // Only add if URL not already seen (keep first occurrence)
                    if (!citationMap.has(normalizedUrl)) {
                        citationMap.set(normalizedUrl, {
                            url: cleanUrl(annotation.url),
                            title: annotation.title || null,
                            content: annotation.content || null,
                            startIndex: annotation.start_index ?? annotation.startIndex ?? null,
                            endIndex: annotation.end_index ?? annotation.endIndex ?? null
                        });
                    }
                });

            // Assign sequential indices to deduplicated citations
            const citations = Array.from(citationMap.values()).map((citation, idx) => ({
                ...citation,
                index: idx + 1
            }));

            if (citations.length > 0) {
                console.log('Found web search citations:', citations.length, '(deduplicated from', annotationsList.filter(a => a.type === 'url_citation').length, 'annotations)');
            }

            return citations;
        };

        // Helper to parse citations from content (fallback for when no annotations)
        // Extracts URLs and numbered references like [1], [2] etc.
        // Uses normalizeUrl for deduplication and cleanUrl for storage
        const parseCitations = (content) => {
            const citationMap = new Map(); // Key: normalized URL, Value: citation object
            let citationIndex = 1;

            // Helper to add a URL to the map with deduplication
            const addUrl = (rawUrl, title, explicitIndex) => {
                const cleaned = cleanUrl(rawUrl);
                const normalized = normalizeUrl(rawUrl);
                if (!citationMap.has(normalized) &&
                    !cleaned.match(/\.(png|jpg|jpeg|gif|svg|css|js|ico|woff|ttf|eot)$/i) &&
                    cleaned.length < 200) {
                    citationMap.set(normalized, {
                        url: cleaned,
                        title: title || null,
                        index: explicitIndex || citationIndex++
                    });
                }
            };

            // First, look for existing numbered citations [1], [2], etc.
            const existingCitationPattern = /\[(\d+)\]/g;
            const existingNumbers = new Set();
            let match;
            while ((match = existingCitationPattern.exec(content)) !== null) {
                existingNumbers.add(parseInt(match[1]));
            }

            // Pattern 1: Markdown-style references [text](url)
            const markdownUrlPattern = /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g;
            while ((match = markdownUrlPattern.exec(content)) !== null) {
                addUrl(match[2], match[1], null);
            }

            // Pattern 2: References/Sources section at the end
            const referencesPattern = /(?:^|\n)(?:References?|Sources?|Citations?):?\s*\n((?:(?:\[\d+\]|\d+\.)\s*https?:\/\/[^\s]+\s*\n?)+)/gmi;
            const referencesMatch = referencesPattern.exec(content);
            if (referencesMatch) {
                const referencesSection = referencesMatch[1];
                const citationPattern = /(?:\[(\d+)\]|(\d+)\.)\s*(https?:\/\/[^\s]+)/g;
                while ((match = citationPattern.exec(referencesSection)) !== null) {
                    const num = parseInt(match[1] || match[2]);
                    addUrl(match[3], null, num);
                }
            }

            // Pattern 3: Plain URLs in the content
            const plainUrlPattern = /(?:(?:^|\n)(?:[-•*]|\d+\.?)\s+)?(https?:\/\/(?:www\.)?[-a-zA-Z0-9@:%._\+~#=]{1,256}\.[a-zA-Z0-9()]{1,6}\b(?:[-a-zA-Z0-9()@:%_\+.~#?&\/\/=]*))/g;
            while ((match = plainUrlPattern.exec(content)) !== null) {
                addUrl(match[1], null, null);
            }

            // If we have existing citation numbers in text but found URLs, ensure they match
            if (existingNumbers.size > 0 && citationMap.size > 0) {
                return Array.from(citationMap.values()).sort((a, b) => a.index - b.index);
            }

            return citationMap.size > 0 ? Array.from(citationMap.values()).sort((a, b) => a.index - b.index) : [];
        };

        const logStreamingRequest = (status, transport = 'web') => {
            if (!window.networkLogger) return;

            const logBody = {
                model: modelId,
                messages: messages.length + ' messages',
                stream: true,
                reasoning: reasoningPayload
            };

            window.networkLogger.logRequest({
                type: 'openrouter',
                method: 'POST',
                url: url,
                status,
                sessionId: sessionId || undefined,
                keyRef: window.networkLogger.keyRefForHeaders(headers),
                request: {
                    headers: window.networkLogger.sanitizeHeaders(headers),
                    body: logBody
                },
                response: {
                    streaming: true,
                    transport
                }
            });
        };

        const processSseLine = async (line) => {
            throwIfStreamAborted();

            // Skip empty lines
            if (line.trim() === '') return;

            // Handle SSE comments (OpenRouter processing indicators)
            if (line.startsWith(':')) {
                // These are SSE comments, we can optionally use them for UI feedback
                // For example: ": OPENROUTER PROCESSING"
                console.debug('SSE comment:', line);
                return;
            }

            if (!line.startsWith('data:')) {
                return;
            }

            const data = line.slice(5).trim();
            if (!data) return;
            if (data === '[DONE]') { sawTerminal = true; return false; }

            let parsed;
            try {
                parsed = JSON.parse(data);
            } catch (error) {
                throw inferenceError('INFERENCE_INVALID_STREAM', 'The provider sent an unreadable response.');
            }

            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                throw inferenceError('INFERENCE_INVALID_STREAM', 'The provider sent an invalid response. Please retry.');
            }
            if (parsed.type === 'response.failed' || parsed.type === 'response.incomplete') {
                throw inferenceError('INFERENCE_INCOMPLETE', 'The provider could not complete the response.');
            }
            if (parsed.type === 'response.completed') sawTerminal = true;
            const progressDelta = parsed.choices?.[0]?.delta;
            if (progressDelta?.content || progressDelta?.reasoning || progressDelta?.reasoning_details?.length
                || parsed.reasoning_delta || (parsed.type?.endsWith('.delta') && parsed.delta) || progressDelta?.images?.length
                || progressDelta?.tool_calls?.length) {
                watchdog?.output();
                // Resumed output invalidates an earlier finish. EOF alone must
                // not use that stale finish to mark a truncated reply complete.
                completionFinishReason = null;
            }

            // A router may identify the selected model in a role-only event.
            // Publish it before any output/usage from the same event, without
            // treating metadata as generated output or final provider usage.
            // An error event names no answering model (the router sends
            // "unknown" when no provider took the request), so it is never
            // published: the lane keeps the model that was asked for.
            const reportedModel = !parsed.error && isReportedModelId(parsed.model)
                ? parsed.model.trim()
                : '';
            if (reportedModel && reportedModel !== modelUsed) {
                modelUsed = reportedModel;
                // Router prices describe the request selector, not the model
                // that answered. Unknown response models have no local rate.
                modelPricing = this.getModelBudgetMetadata(modelUsed)?.pricing || null;
                if (onTokenUpdate) {
                    await onTokenUpdate({
                        totalTokens,
                        promptTokens,
                        completionTokens,
                        cost: reportedCost,
                        pricing: modelPricing,
                        model: modelUsed,
                        modelOnly: true,
                        estimated: true,
                        isStreaming: true
                    });
                    throwIfStreamAborted();
                }
            }

                // Check for annotations in various possible locations in the response
                // All formats use addAnnotations() which deduplicates by normalized URL

                // Format 1: Direct annotations array
                if (parsed.annotations && Array.isArray(parsed.annotations)) {
                    addAnnotations(parsed.annotations);
                }

                // Format 2: In choices[0].message.annotations (chat completions format)
                if (parsed.choices?.[0]?.message?.annotations && Array.isArray(parsed.choices[0].message.annotations)) {
                    addAnnotations(parsed.choices[0].message.annotations);
                }

                // Format 3: In choices[0].message.content[] (if content is array with annotations)
                const messageContent = parsed.choices?.[0]?.message?.content;
                if (Array.isArray(messageContent)) {
                    messageContent.forEach(item => {
                        if (item.annotations && Array.isArray(item.annotations)) {
                            addAnnotations(item.annotations);
                        }
                    });
                }

                // Format 4: /responses API format - check output[].content[].annotations[]
                if (parsed.output && Array.isArray(parsed.output)) {
                    parsed.output.forEach(output => {
                        if (output.content && Array.isArray(output.content)) {
                            output.content.forEach(contentItem => {
                                if (contentItem.annotations && Array.isArray(contentItem.annotations)) {
                                    addAnnotations(contentItem.annotations);
                                }
                            });
                        }
                    });
                }

                // Format 5: response.completed event format
                if (parsed.type === 'response.completed' && parsed.response) {
                    const output = parsed.response.output;
                    if (output && Array.isArray(output)) {
                        output.forEach(outputItem => {
                            if (outputItem.content && Array.isArray(outputItem.content)) {
                                outputItem.content.forEach(contentItem => {
                                    if (contentItem.annotations && Array.isArray(contentItem.annotations)) {
                                        addAnnotations(contentItem.annotations);
                                    }
                                });
                            }
                        });
                    }
                }

                // Reasoning arrives in one of several shapes: a Responses-style
                // event, a bare reasoning_delta, the chat delta's `reasoning`
                // string, or only the delta's structured `reasoning_details`
                // (reasoning.text / reasoning.summary). The string is read first
                // so a chunk carrying both is not counted twice.
                const reasoningDelta = parsed.choices?.[0]?.delta;
                const reasoningString = typeof reasoningDelta?.reasoning === 'string' ? reasoningDelta.reasoning : '';
                const detailReasoning = reasoningString ? '' : reasoningTextFromDetails(reasoningDelta?.reasoning_details);
                if (hasWithheldReasoning(reasoningDelta?.reasoning_details)) {
                    const firstWithheld = !reasoningWithheld;
                    reasoningWithheld = true;
                    if (lastDeltaKind === 'content' && !reasoningString && !detailReasoning && !reasoningDelta?.content) {
                        // Wordless thinking after part of the answer (the model
                        // searched or called a tool and is thinking again): the
                        // answer is not finished, and the next words start a new
                        // paragraph.
                        lastDeltaKind = 'reasoning';
                        if (onReasoningChunk) await onReasoningChunk('', { withheld: true, resumed: true });
                    } else if (firstWithheld && !accumulatedReasoning && onReasoningChunk) {
                        // The model is thinking but the words are not shared by the provider: tell
                        // the UI once, so it can say "Thinking..." and time the trace.
                        await onReasoningChunk('', { withheld: true });
                    }
                }
                if (parsed.type === 'response.reasoning.delta' ||
                    parsed.reasoning_delta ||
                    reasoningString || detailReasoning) {

                    let reasoningContent = parsed.delta ||
                                           parsed.reasoning_delta ||
                                           reasoningString || detailReasoning || '';

                    if (reasoningContent && onReasoningChunk) {
                        hasReceivedFirstToken = true;
                        if (lastDeltaKind === 'content') {
                            reasoningContent = paragraphBreakBefore(reasoningContent, accumulatedReasoning);
                        }
                        lastDeltaKind = 'reasoning';
                        accumulatedReasoning += reasoningContent;

                        // Buffer reasoning chunks to reduce UI updates
                        reasoningBuffer += reasoningContent;

                        // Clear existing timer
                        if (reasoningBufferTimer) {
                            clearTimeout(reasoningBufferTimer);
                        }

                        // Flush buffer if it's large enough or on newline
                        if (reasoningBuffer.length >= REASONING_BUFFER_SIZE ||
                            reasoningContent.includes('\n')) {
                            await flushReasoningBuffer();
                        } else {
                            // Otherwise, set a timer to flush after delay
                            reasoningBufferTimer = setTimeout(() => {
                                // The next line or finalization surfaces the recorded
                                // callback failure without creating an unhandled rejection.
                                void flushReasoningBuffer().catch(() => {});
                            }, REASONING_BUFFER_DELAY);
                        }

                        // Update token count for reasoning (estimated)
                        estimatedReasoningTokens = Math.ceil(accumulatedReasoning.length / 4);
                        if (onTokenUpdate) {
                            await onTokenUpdate({
                                promptTokens,
                                completionTokens: estimatedReasoningTokens,
                                pricing: modelPricing,
                                model: modelUsed,
                                estimated: true,
                                isStreaming: true
                            });
                            throwIfStreamAborted();
                        }
                    }

                    // Skip normal content processing if this was a reasoning event
                    if (parsed.type === 'response.reasoning.delta') return;
                }

                // Check for mid-stream errors
                if (parsed.error) {
                    const errorMessage = getErrorMessage(parsed.error, 'Stream error occurred');
                    const error = new Error(errorMessage);
                    // The raw message stays on the error (credit detection reads
                    // it); the chat shows a readable summary, see app.js.
                    error.code = parsed.error.code || 'PROVIDER_STREAM_ERROR';
                    error.providerReported = true;
                    Object.assign(error, rateLimitDetails(null, parsed.error));
                    error.isStreamError = true;
                    error.retryable = false;
                    error.hasReceivedTokens = hasReceivedFirstToken;

                    // Any provider error event is terminal. Continuing would turn a
                    // truncated response into an apparently successful completion.
                    throw error;
                }

                // Handle message content delta events from reasoning API (if using separate endpoint)
                if (parsed.type === 'response.output_text.delta') {
                    const contentDelta = parsed.delta || '';
                    if (contentDelta) {
                        if (typeof contentDelta !== 'string') throw inferenceError('INFERENCE_INVALID_STREAM', 'The provider sent invalid answer content. Please retry.');
                        sawAnswer ||= contentDelta.trim().length > 0;
                        await flushReasoningBuffer();
                        hasReceivedFirstToken = true;
                        accumulatedContent += contentDelta;
                        await onChunk(contentDelta);
                        throwIfStreamAborted();

                        // Add reasoning tokens to content tokens for cumulative display
                        const estimatedContentTokens = Math.ceil(accumulatedContent.length / 4);
                        completionTokens = estimatedReasoningTokens + estimatedContentTokens;
                        if (onTokenUpdate) {
                            await onTokenUpdate({
                                promptTokens,
                                completionTokens,
                                pricing: modelPricing,
                                model: modelUsed,
                                estimated: true,
                                isStreaming: true
                            });
                            throwIfStreamAborted();
                        }
                    }
                    return;
                }

                const delta = parsed.choices?.[0]?.delta;
                let content = delta?.content;

                if (appendStreamingToolCallDeltas(toolCallAccumulator, delta?.tool_calls)) {
                    // A tool call is the answer for this turn even when no
                    // text arrives; validation of its arguments is the caller's.
                    sawAnswer = true;
                    hasReceivedFirstToken = true;
                    if (!announcedToolCall) {
                        announcedToolCall = true;
                        await flushReasoningBuffer();
                        await onChunk(null, { toolCallPending: true });
                        throwIfStreamAborted();
                    }
                }

                if (content) {
                    await flushReasoningBuffer();
                    if (typeof content !== 'string') throw inferenceError('INFERENCE_INVALID_STREAM', 'The provider sent invalid answer content. Please retry.');
                    sawAnswer ||= content.trim().length > 0;
                    hasReceivedFirstToken = true;
                    if (lastDeltaKind === 'reasoning') {
                        content = paragraphBreakBefore(content, accumulatedContent);
                    }
                    lastDeltaKind = 'content';
                    accumulatedContent += content;
                    await onChunk(content);
                    throwIfStreamAborted();

                    // Add reasoning tokens to content tokens for cumulative display
                    const estimatedContentTokens = Math.ceil(accumulatedContent.length / 4);
                    completionTokens = estimatedReasoningTokens + estimatedContentTokens;
                    if (onTokenUpdate) {
                        await onTokenUpdate({
                            promptTokens,
                            completionTokens,
                            pricing: modelPricing,
                            model: modelUsed,
                            estimated: true,
                            isStreaming: true
                        });
                        throwIfStreamAborted();
                    }
                }

                // Check for images in the delta (standard OpenRouter format)
                if (delta?.images?.length) {
                    sawAnswer = true;
                    hasReceivedFirstToken = true;
                    await onChunk(null, { images: delta.images });
                    throwIfStreamAborted();
                }

                // Check for image data in reasoning_details (only treat recognised image payloads)
                if (delta?.reasoning_details) {
                    const imageDetails = delta.reasoning_details.filter(detail => this.isReasoningDetailImage(detail));
                    if (imageDetails.length > 0) {
                        sawAnswer = true;
                        hasReceivedFirstToken = true;
                        const images = imageDetails.map(detail => ({
                            type: 'image_url',
                            image_url: { url: this.buildImageUrlFromReasoningDetail(detail) }
                        }));
                        await onChunk(null, { images });
                        throwIfStreamAborted();
                    }
                }

                // Check for finish reason
                const finishReason = parsed.choices?.[0]?.finish_reason;
                if (finishReason === 'error') throw inferenceError('INFERENCE_PROVIDER_ERROR', 'The provider could not complete the response.');
                if (finishReason) {
                    completionFinishReason = finishReason;
                    // The provider has confirmed completion. Keep reading for the
                    // tail ([DONE], final usage, citations), but only for a bounded
                    // time: heartbeats on an otherwise finished connection must not
                    // keep the answer "busy" until the output deadline.
                    watchdog?.finished();
                }
                if (finishReason && finishReason !== 'stop') {
                    console.warn('Stream finished with reason:', finishReason);
                }

                // Check for usage info in the stream
                if (parsed.usage) {
                    promptTokens = parsed.usage.prompt_tokens || 0;
                    completionTokens = parsed.usage.completion_tokens || 0;
                    totalTokens = parsed.usage.total_tokens ?? (Number(promptTokens) + Number(completionTokens));
                    const rawUsageCost = parsed.usage.cost;
                    const usageCost = rawUsageCost === null
                        || rawUsageCost === undefined
                        || rawUsageCost === ''
                        || typeof rawUsageCost === 'boolean'
                        ? Number.NaN
                        : Number(rawUsageCost);
                    reportedCost = Number.isFinite(usageCost) && usageCost >= 0
                        ? usageCost
                        : null;


                    // Update token count with final accurate values
                    if (onTokenUpdate) {
                        await onTokenUpdate({
                            totalTokens,
                            promptTokens,
                            completionTokens,
                            cost: reportedCost,
                            pricing: modelPricing,
                            model: modelUsed,
                            isStreaming: false
                        });
                        throwIfStreamAborted();
                    }
                }

            if (parsed.type === 'response.completed') return false;
        };

        const finalizeStreamResult = async () => {
            throwIfStreamAborted();
            // Flush any remaining reasoning buffer
            await flushReasoningBuffer();
            throwIfStreamAborted();

            if (!sawTerminal && !completionFinishReason) {
                throw inferenceError('INFERENCE_TRUNCATED', 'The response ended before it was complete.');
            }
            if (!sawAnswer) {
                throw inferenceError('INFERENCE_EMPTY', 'The provider finished without an answer. Please retry or choose another model.');
            }

            // Parse citations - prefer annotations over content parsing
            if (searchEnabled) {
                const annotationsList = Array.from(annotationsMap.values());
                if (annotationsList.length > 0) {
                    // Use citations from annotations (already deduplicated during collection)
                    console.log('Processing annotations for citations:', annotationsList.length, 'unique annotations');
                    citations = parseCitationsFromAnnotations(annotationsList);
                    console.log('Parsed citations:', citations.length, 'citations');
                } else if (accumulatedContent) {
                    // Fallback to parsing from content
                    console.log('No annotations found, attempting to parse citations from content');
                    citations = parseCitations(accumulatedContent);
                    if (citations.length > 0) {
                        console.log('Parsed citations from content:', citations.length);
                    }
                }
            }

            // Return token usage data, reasoning content, and citations
            return {
                totalTokens,
                promptTokens,
                completionTokens,
                cost: reportedCost,
                pricing: modelPricing,
                model: modelUsed,
                finishReason: completionFinishReason,
                reasoning: accumulatedReasoning || null,
                // True when the provider reported reasoning it did not share.
                reasoningWithheld: reasoningWithheld && !accumulatedReasoning,
                citations: citations.length > 0 ? citations : null,
                toolCalls: hasStreamingToolCalls(toolCallAccumulator) ? finalizeStreamingToolCalls(toolCallAccumulator) : []
            };
        };

        try {
            // Prepend system prompt if it exists
            const basePrompt = getSystemPrompt(effectiveModelId);
            const systemPrompt = clientTools.length > 0 && clientToolInstructions
                ? `${basePrompt}\n\n${clientToolInstructions}`
                : basePrompt;
            const messagesWithSystem = systemPrompt
                ? [{ role: 'system', content: systemPrompt }, ...processedMessages]
                : processedMessages;
            promptTokens = this.options.estimatePromptTokens?.(messagesWithSystem) || 0;
            if (onTokenUpdate) {
                await onTokenUpdate({
                    totalTokens: promptTokens,
                    promptTokens,
                    completionTokens: 0,
                    cost: null,
                    pricing: modelPricing,
                    model: effectiveModelId,
                    estimated: true,
                    isStreaming: true
                });
                throwIfStreamAborted();
            }

            // Build request body - use standard format for now
            // OpenRouter might handle reasoning internally with the same endpoint
            const requestBody = {
                model: effectiveModelId,
                messages: messagesWithSystem.map(formatChatCompletionMessage),
                stream: true,
                // Request usage information in stream
                stream_options: { include_usage: true }
            };

            if (clientTools.length > 0) {
                requestBody.tools = clientTools;
                requestBody.tool_choice = 'auto';
            }

            // prepareRequestBody applies the 30,000-token generation ceiling.
            // The HTTP transport can retry a budget rejection with a smaller
            // allowance on this same credential before any stream is opened.

            // Add PDF plugin configuration if PDFs are present
            // Default to mistral-ocr as per OpenRouter documentation
            applyPdfFileParserPlugin(requestBody, processedMessages);

            // Add reasoning parameter if enabled (OpenRouter unified reasoning API)
            // See: https://openrouter.ai/docs/guides/best-practices/reasoning-tokens
            // OpenRouter maps this across providers/models based on support.
            if (reasoningPayload) {
                requestBody.reasoning = reasoningPayload;
            }

            validateInferenceInput(messagesWithSystem, this.getModelBudgetMetadata(effectiveModelId));
            const serializedBody = JSON.stringify(requestBody);
            validateSerializedInferenceBody(serializedBody);
            watchdog = createInferenceWatchdog({ signal: abortController?.signal, onHealth: onStreamHealth, timing: this.options.inferenceTiming });
            const fetchOptions = {
                method: 'POST',
                headers: headers,
                body: serializedBody
            };
            if (abortController?.signal?.aborted) {
                const error = new DOMException('The operation was aborted.', 'AbortError');
                error.isCancelled = true;
                throw error;
            }
            if (isAndroidNativeInferenceAvailable()) {
                const nativeRequest = {
                    url,
                    method: 'POST',
                    headers,
                    body: JSON.stringify(this.prepareRequestBody(requestBody, access)),
                    debugMock: access.apiKey === 'oa-debug-stream',
                };
                const { jobId } = startAndroidNativeInferenceJob(nativeRequest);
                let afterSequence = 0;
                let streamOpened = false;
                let terminal = false;
                const cancelFromAbort = () => {
                    try {
                        cancelAndroidNativeInferenceJob(jobId);
                    } catch (cancelError) {
                        console.warn('Failed to cancel Android native inference job:', cancelError);
                    }
                };

                watchdog.signal.addEventListener('abort', cancelFromAbort, { once: true });

                try {
                    while (!terminal) {
                        throwIfStreamAborted();
                        const { events } = pollAndroidNativeInferenceJob(jobId, afterSequence);
                        if (events.length === 0) {
                            // Drain queued events before ending the completion tail.
                            if (watchdog.tailExpired()) break;
                            await watchdog.wait(new Promise(resolve => setTimeout(resolve, 75)));
                            continue;
                        }

                        for (const event of events) {
                            afterSequence = Math.max(afterSequence, Number(event.sequence || 0));

                            if (event.type === 'stream-open') {
                                if (!streamOpened) {
                                    streamOpened = true;
                                    // The native job has no readiness resends,
                                    // but its acceptance closes the key's window.
                                    markInferenceKeyAccepted(bearerToken(headers));
                                    watchdog.opened();
                                    if (typeof onStreamOpen === 'function') {
                                        await watchdog.wait(onStreamOpen());
                                    }
                                    logStreamingRequest(event.status || 200, 'android-native');
                                }
                                continue;
                            }

                            if (event.type === 'sse-line' && typeof event.line === 'string') {
                                watchdog.activity();
                                if (await watchdog.wait(processSseLine(event.line)) === false) {
                                    terminal = true;
                                }
                                continue;
                            }

                            if (event.type === 'completed') {
                                terminal = true;
                                continue;
                            }

                            if (event.type === 'cancelled') {
                                const error = new DOMException(event.message || 'The operation was aborted.', 'AbortError');
                                error.isCancelled = true;
                                throw error;
                            }

                            if (event.type === 'failed') {
                                const error = new Error(event.message || 'Stream error occurred');
                                if (event.status) {
                                    error.status = event.status;
                                }
                                if (event.code) {
                                    error.code = event.code;
                                }
                                throw error;
                            }
                        }
                    }
                } finally {
                    watchdog.signal.removeEventListener('abort', cancelFromAbort);
                    cancelFromAbort();
                }

                return await watchdog.wait(finalizeStreamResult());
            }

            // The outer send policy owns retries, except the bounded same-request
            // resends of a rejected HTTP request (402 budget, 401 auth) at the
            // OpenRouter boundary. A watchdog also races transports that do not
            // reliably implement AbortSignal (including relay reads).
            requestTiming?.mark('provider_dispatch_ms');
            const authRetryDelaysMs = this.options.inferenceTiming?.authRetryDelaysMs;
            const pendingResponse = this.fetchWithRetry(
                access,
                url,
                fetchOptions,
                {
                    context: 'Inference stream',
                    maxAttempts: 1,
                    timeoutMs: 0, // watchdog owns connection + body deadlines
                    signal: watchdog.signal,
                    ...(Array.isArray(authRetryDelaysMs) ? { authRetryDelaysMs } : {}),
                    ...(this.options.inferenceTiming?.authClock ? { authClock: this.options.inferenceTiming.authClock } : {})
                }
            );

            pendingResponse.then(response => { if (watchdog.signal.aborted) discardResponseBody(response.body); }, () => {});
            const response = await watchdog.wait(pendingResponse);
            responseBody = response.body;
            watchdog.opened();

            // Handle pre-stream errors
            if (!response.ok) {
                const errorData = await readInferenceErrorBody(response, watchdog.signal);
                const fallbackMessage = `HTTP error! status: ${response.status}`;
                const originalMessage = errorData?.error?.message;
                const error = new Error(typeof originalMessage === 'string' && originalMessage || fallbackMessage);
                // Preserve the previous policy input before extracting display
                // text. Nested credit text alone cannot authorize a new ticket.
                error.creditRecoveryMessage = error.message;
                error.message = getErrorMessage(errorData?.error, getErrorMessage(errorData, fallbackMessage));
                error.status = response.status;
                error.data = errorData;
                // What the resend rule and the System Panel need: how long the
                // provider asked us to wait, and which upstream provider failed.
                Object.assign(error, rateLimitDetails(response.headers, errorData?.error));
                if (response.status === 401 && isInferenceAuthRetryResponse(response)) {
                    // Tagged here, at the inference HTTP response, and only when
                    // the OpenRouter boundary resent this identical request.
                    // Access issuance, verifier, wallet, account and other
                    // endpoints' (e.g. local daemon) 401s never are.
                    error.inferenceAuthRejected = true;
                    error.authRetryCount = getInferenceAuthRetryCount(response);
                }
                if (response.status === 402 || isKeyLimitExceededResponse(response.status, errorData, error.creditRecoveryMessage)) {
                    error.code = getCreditErrorCode(errorData);
                }
                throw error;
            }

            if (typeof onStreamOpen === 'function') {
                await watchdog.wait(onStreamOpen());
            }

            logStreamingRequest(response.status, 'web');

            await watchdog.wait(consumeSseBody(response.body, processSseLine, {
                signal: watchdog.signal, onActivity: () => watchdog.activity(), getSettled: () => watchdog.settled
            }));

            return await watchdog.wait(finalizeStreamResult());
        } catch (error) {
            // Flush any remaining reasoning buffer before handling error
            try {
                await (watchdog ? watchdog.wait(flushReasoningBuffer()) : flushReasoningBuffer());
            } catch {
                // Preserve the primary stream failure. A reasoning callback failure
                // is already the primary error when it originates from a flush.
            }

            let streamError = watchdog?.signal.aborted ? watchdog.signal.reason : error;
            if (!(streamError instanceof Error)) {
                const originalError = streamError;
                const message = typeof originalError === 'string'
                    ? originalError
                    : (originalError?.message || String(originalError || 'Stream error occurred'));
                streamError = new Error(message);
                if (originalError && typeof originalError === 'object') {
                    Object.assign(streamError, originalError);
                }
            }

            // Only this reply's own controller being aborted is a Stop (the
            // person, or the chat being closed/deleted). An abort that came
            // from below (the relay closing, a browser or desktop transport)
            // is a failed connection: it is shown, and resent before any text.
            if (abortController?.signal?.aborted) {
                streamError.isCancelled = true;
            } else if (isTransportAbort(streamError)) {
                streamError.isTransportAbort = true;
                if (!streamError.code) streamError.code = 'TRANSPORT_ABORTED';
            }

            console.error('Error streaming completion:', streamError);

            // Log failed request
            if (window.networkLogger) {
                const logBody = {
                    model: modelId,
                    messages: messages.length + ' messages',
                    stream: true,
                    reasoning: reasoningPayload
                };

                window.networkLogger.logRequest({
                    type: 'openrouter',
                    method: 'POST',
                    url: url,
                    status: streamError.status || 0,
                    sessionId: sessionId || undefined,
                    keyRef: window.networkLogger.keyRefForHeaders(headers),
                    request: {
                        headers: window.networkLogger.sanitizeHeaders(headers),
                        body: logBody
                    },
                    error: { status: streamError.status, code: streamError.code,
                        ...(streamError.providerReported === true ? { providerReported: true } : {}),
                        // Local, memory-only log: the upstream provider and its
                        // requested wait are what explain a 429.
                        ...(streamError.upstreamProvider ? { upstreamProvider: streamError.upstreamProvider } : {}),
                        ...(Number.isFinite(streamError.retryAfterMs) ? { retryAfterMs: streamError.retryAfterMs } : {}),
                        ...(streamError.rateLimit ? { rateLimit: streamError.rateLimit } : {}),
                        ...(streamError.isTransportAbort === true ? { transportAbort: true } : {}) },
                    isAborted: streamError.isCancelled === true // Flag user-initiated cancellation
                });
            }

            throw streamError;
        } finally {
            streamSettled = true;
            if (reasoningBufferTimer) clearTimeout(reasoningBufferTimer);
            discardResponseBody(responseBody);
            watchdog?.dispose();
        }
    }

}

// Create and export singleton
const openRouterAPI = new OpenRouterAPI();

// Also attach to window for console debugging
if (typeof window !== 'undefined') {
    window.openRouterAPI = openRouterAPI;
}

export default openRouterAPI;
