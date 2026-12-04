import { annotationPromptForModel } from '../domain/quickAsk.js';
import { prepareLegacyPdfText } from '../services/pdfText.js';
import { ticketTierPolicyEnabled, accessCoversModel, mergeTicketAccessHistory } from '../services/inference/ticketTierAccess.js';
import { applyChartToolResult, getMessageChartArtifact, getMessageCopyText, normalizeChartArtifacts } from '../domain/chartArtifacts.js';
import { requestTiming, timingTextVisible, startRequestTiming, finishRequestTiming } from '../services/stagingRequestTiming.js';
import { trackFeatureUsage } from '../services/featureUsage.js';
import { STILL_WORKING_DELAY_MS } from '../services/streamSegments.js';
import { waitForSignal } from '../services/inference/reliability.js';
import { runWithResend } from '../services/inference/resend.js';
import { transientFailureReply, isNetworkFailure } from '../domain/inferenceFailure.js';
import { chatDB as defaultChatDB } from '../db.js';
import { parseReasoningContent, reasoningTextFromDetails } from '../services/reasoningParser.js';
import {
    acquireVerifiedAccess,
    buildSafeAccessErrorMetadata
} from './accessController.js';
import { getMessageTextContent } from '../domain/messageContent.js';
import { providerErrorDiagnosticCode } from '../domain/providerErrorDiagnostic.js';
import { buildCouncilSynthesisMessages } from '../domain/councilPrompts.js';
import {
    COUNCIL_OUTPUT_SYNTHESIS,
    RESPONSE_MODE_COUNCIL,
    buildCouncilMembersForSession,
    normalizeCouncilConfig
} from '../domain/councilConfig.js';
import { findModelByNameOrId, resolveResponseModelName, resolveSecondaryModelNameForModels } from '../domain/modelSelection.js';
import {
    hasUsableVerifierApprovalForAccessInfo
} from '../services/inference/verifiedAccess.js';

const SAVE_INTERVAL_MS = 350;
const LANE_IDS = ['primary', 'secondary'];
const SYNTHESIS_LANE_ID = 'synthesis';
// How long a lane may go quiet after showing output before it says it is
// still working. Long enough to stay hidden while text is streaming.
const SYNTHESIS_CONTEXT_MAX_CHARS = 8000;

function isAbortError(error) {
    // A transport's abort (the relay closing, see api.js) is a lane failure,
    // not the person's Stop: it is resent before text and shown after.
    if (error?.isTransportAbort === true && error?.isCancelled !== true) return false;
    return error?.name === 'AbortError' || error?.isCancelled || error?.message === 'AbortError';
}

function createAbortError(message = 'Request aborted') {
    const error = new Error(message);
    error.name = 'AbortError';
    error.isCancelled = true;
    return error;
}

function throwIfAborted(signal) {
    if (signal?.aborted) {
        throw createAbortError();
    }
}

// `HTTP nnn` is the response status only. A provider's mid-stream error code
// (a numeric error.code inside a 200 stream) is kept apart as its diagnostic
// code (PROVIDER_CODE_nnn, providerErrorDiagnostic.js), so the lane can say
// "Provider error 504" and never pass it off as an HTTP 504 response.
function buildSafeCouncilErrorMessage(error, fallback = 'Request failed.') {
    const status = Number(error?.status ?? error?.response?.status);
    const code = providerErrorDiagnosticCode(error) || (typeof error?.code === 'string'
        ? error.code.replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 80)
        : '');
    const details = [];
    if (Number.isFinite(status)) details.push(`HTTP ${status}`);
    if (code) details.push(code);
    return details.length > 0 ? `${fallback} (${details.join(', ')})` : fallback;
}

function buildCouncilLabel(index) {
    return `Response ${String.fromCharCode(65 + index)}`;
}

function extractResponseContent(result) {
    if (typeof result?.content === 'string') return result.content;
    const message = result?.data?.choices?.[0]?.message;
    if (typeof message?.content === 'string') return message.content;
    return '';
}

function extractImages(result) {
    const images = Array.isArray(result?.images)
        ? result.images
        : result?.data?.choices?.[0]?.message?.images;
    return Array.isArray(images) && images.length > 0 ? images : null;
}

// A lane has answered when it produced text or generated images. Image
// models often answer with images alone, so text is not the only output.
function hasLaneOutput(entry) {
    const hasText = typeof entry?.response === 'string' && entry.response.trim().length > 0;
    const hasImages = Array.isArray(entry?.images) && entry.images.length > 0;
    return hasText || hasImages || !!getMessageChartArtifact(entry);
}

// What a lane had already shown when it was stopped: text, an image, or
// reasoning. Stop keeps all of it, the way a single chat keeps its partial.
function hasLanePartialOutput(entry) {
    return hasLaneOutput(entry) || (typeof entry?.reasoning === 'string' && entry.reasoning.trim().length > 0);
}

// A lane that fails before showing anything keeps the label of the model that
// was asked for: whatever the router reported on the way to the error did not
// answer, so it is not this lane's response model.
function markLaneFailed(stageEntry, error) {
    stageEntry.status = 'error';
    stageEntry.error = laneFailureText(error, hasLaneOutput(stageEntry));
    if (!hasLanePartialOutput(stageEntry)) delete stageEntry.responseModel;
}

// The lane's stored error: the status form the lane template names
// ("Request failed. (HTTP 429)"), plus what a status cannot say — a dropped
// connection or a stalled stream — in the same
// words a single reply uses.
function laneFailureText(error, hadPartial) {
    const closed = transientFailureReply(error, { hadPartial });
    if (error?.isTransportAbort === true || isNetworkFailure(error)) return closed.replace(/^\*\*Error:\*\*\s*/, '');
    if (/^INFERENCE_[A-Z_]+$/.test(String(error?.code || '')) && error?.message) return String(error.message).slice(0, 200);
    return buildSafeCouncilErrorMessage(error);
}

// The turn a lane sees in its own history when it was stopped or failed
// before showing anything. Without it the lane's history runs user, user,
// user, and the model reads the old requests as still open.
const STOPPED_LANE_TURN = '[This reply was stopped by the user before it began. That request is no longer open.]';
const FAILED_LANE_TURN = '[This reply failed before it began. That request is no longer open.]';

function describeLaneForSynthesis(entry) {
    const text = getMessageCopyText({ content: entry?.response, artifacts: entry?.artifacts }).trim();
    const imageCount = Array.isArray(entry?.images) ? entry.images.length : 0;
    if (imageCount === 0) return text;
    const imageNote = `[This response generated ${imageCount} image${imageCount === 1 ? '' : 's'}. The images are not shown in this review; treat them as delivered and judge the response on its text and on whether it did what was asked.]`;
    return text ? `${text}\n\n${imageNote}` : imageNote;
}

function extractReasoning(result) {
    const message = result?.data?.choices?.[0]?.message;
    const reasoning = result?.reasoning || message?.reasoning
        || reasoningTextFromDetails(message?.reasoning_details) || null;
    return typeof reasoning === 'string' && reasoning ? parseReasoningContent(reasoning) : null;
}

function extractCitations(result) {
    if (Array.isArray(result?.citations) && result.citations.length > 0) {
        return result.citations;
    }

    const annotations = result?.data?.choices?.[0]?.message?.annotations;
    if (!Array.isArray(annotations)) return null;

    const seen = new Set();
    const citations = [];
    for (const annotation of annotations) {
        const citation = annotation?.url_citation || annotation?.citation || null;
        const url = citation?.url;
        if (!url || seen.has(url)) continue;
        seen.add(url);
        citations.push({
            url,
            title: citation?.title || url,
            content: citation?.content || citation?.snippet || '',
            index: citations.length + 1
        });
    }
    return citations.length > 0 ? citations : null;
}

function extractTokenCount(result) {
    return result?.totalTokens
        || result?.total_tokens
        || result?.usage?.total_tokens
        || result?.usage?.totalTokens
        || result?.data?.usage?.total_tokens
        || result?.data?.usage?.totalTokens
        || null;
}

function truncateFromStart(text, maxChars = SYNTHESIS_CONTEXT_MAX_CHARS) {
    if (!text || text.length <= maxChars) return text || '';
    return text.slice(text.length - maxChars);
}

export default class CouncilController {
    constructor({ app, chatDB = defaultChatDB, inferenceService = null, ticketClient = null }) {
        this.app = app;
        this.chatDB = chatDB;
        this.inferenceService = inferenceService;
        this.ticketClient = ticketClient;
    }

    async runSendTurn(options) {
        return this.runMultiModelTurn(options);
    }

    async runRegenerateTurn(options) {
        const { session, userMessage, preserveLocalOnlyMessages = false } = options;
        if (session?.id && userMessage?.id) {
            await this.removeAssistantMessagesAfter(session.id, userMessage.id, { preserveLocalOnlyMessages });
        }
        return this.runMultiModelTurn(options);
    }

    async runRegenerateLaneTurn(options) {
        const signal = options.abortController?.signal;
        const started = startRequestTiming(signal, { mode: this.app.runtime?.getMode?.(options.session) === 'zkapi' ? 'zkapi' : 'ticket' });
        try { return await this.runRegenerateLaneTurnMeasured(options); }
        catch (error) { if (started) finishRequestTiming(signal, 'error'); throw error; }
        finally { if (started) finishRequestTiming(signal); }
    }

    async runRegenerateLaneTurnMeasured({
        session,
        assistantMessageId,
        laneId,
        userMessage,
        searchEnabled,
        abortController,
        initialPendingPhase
    }) {
        throwIfAborted(abortController?.signal || null);
        if (!session?.id || !assistantMessageId || !laneId) return null;

        if (!Array.isArray(this.app.state.models) || this.app.state.models.length === 0) {
            await this.app.loadModels();
        }

        const messages = await this.chatDB.getSessionMessages(session.id);
        const assistantIndex = messages.findIndex((message) => message.id === assistantMessageId);
        if (assistantIndex === -1) return null;

        const assistantMessage = messages[assistantIndex];
        if (assistantMessage?.role !== 'assistant' || !Array.isArray(assistantMessage?.council?.stage1)) {
            return null;
        }
        if (assistantMessage.council.synthesis) {
            throw new Error('Per-model regenerate is available in Parallel mode before Council review.');
        }

        const stageEntry = this.getStage1EntryByLaneId(assistantMessage, laneId);
        if (!stageEntry) {
            throw new Error('Could not find that Parallel response.');
        }
        const selectedLaneWasCanonical = assistantMessage.council.canonicalStage1Label === stageEntry.label;

        const entries = this.resolveModelEntries(session);
        const entry = this.resolveEntryForStage1Entry(session, stageEntry, entries);
        if (!entry?.id || !entry?.name) {
            throw new Error('Could not resolve the model for that Parallel response.');
        }

        requestTiming(abortController?.signal, entry.laneId, entry.id);
        this.assertSufficientTicketsForEntries(session, [entry], `${entry.name} response`);

        const priorMessages = messages
            .slice(0, assistantIndex)
            .filter((message) => !message.isLocalOnly);
        const sanitizedMessages = this.app.sanitizeMessagesForApi(
            this.buildLaneConversationMessages(priorMessages, entry, entries)
        );

        stageEntry.status = 'pending';
        stageEntry.response = '';
        delete stageEntry.artifacts;
        stageEntry.images = null;
        delete stageEntry.responseModel;
        stageEntry.error = null;
        stageEntry.reasoning = null;
        stageEntry.reasoningDuration = null;
        stageEntry.streamingReasoning = false;
        stageEntry.streamingTokens = null;
        stageEntry.citations = null;
        stageEntry.startedAt = Date.now();
        stageEntry.completedAt = null;
        stageEntry.cancelledAt = null;
        assistantMessage.council.currentStage = 'stage1';
        assistantMessage.council.statusMessage = null;
        assistantMessage.council.errors = (assistantMessage.council.errors || [])
            .filter((error) => error?.laneId !== laneId && error?.model !== stageEntry.model);
        assistantMessage.streamingPhase = initialPendingPhase || 'waiting-response';
        assistantMessage.streamingTokens = null;
        assistantMessage.timestamp = Date.now();
        this.refreshStage1CanonicalResponse(assistantMessage);
        await this.saveAndRender(assistantMessage, session, { skipSessionsRender: true });

        try {
            await this.ensureAccessForEntries(session, [entry], null, abortController?.signal || null);
            stageEntry.status = 'running';
            await this.saveAndRender(assistantMessage, session, { skipSessionsRender: true });

            const result = await this.sendLaneCompletion({
                session,
                entry,
                sanitizedMessages,
                searchEnabled,
                abortController,
                typingId: null,
                streamTarget: {
                    assistantMessage,
                    laneState: stageEntry,
                    persistProgress: () => this.persistStreamingMessageSnapshot(assistantMessage)
                }
            });
            this.updateLaneResponseModel(stageEntry, result?.model || result?.data?.model, entry, session);
            stageEntry.response = extractResponseContent(result);
            stageEntry.images = extractImages(result);
            stageEntry.artifacts = normalizeChartArtifacts(result.artifacts);
            stageEntry.reasoning = extractReasoning(result);
            stageEntry.reasoningDuration = result?.reasoningDuration || null;
            stageEntry.streamingReasoning = false;
            stageEntry.streamingTokens = null;
            stageEntry.citations = extractCitations(result);
            stageEntry.status = 'complete';
            stageEntry.completedAt = Date.now();
            stageEntry.error = null;
            this.refreshStage1CanonicalResponse(
                assistantMessage,
                selectedLaneWasCanonical ? stageEntry.label : null
            );
        } catch (error) {
            stageEntry.streamingReasoning = false;
            stageEntry.streamingTokens = null;
            if (this.app.chatArea && this.app.isViewingSession(session.id)) {
                this.app.chatArea.clearCouncilLaneReasoning?.(assistantMessage.id, laneId, {
                    label: isAbortError(error) ? 'Reasoning stopped' : 'Reasoning interrupted'
                });
            }
            if (isAbortError(error)) {
                stageEntry.status = 'cancelled';
                stageEntry.cancelledAt = Date.now();
            } else {
                markLaneFailed(stageEntry, error);
                assistantMessage.council.errors.push({
                    laneId,
                    model: stageEntry.model,
                    message: stageEntry.error
                });
            }
            this.refreshStage1CanonicalResponse(assistantMessage);
        }

        assistantMessage.council.completedAt = Date.now();
        assistantMessage.streamingPhase = null;
        assistantMessage.streamingTokens = null;
        await this.saveAndRender(assistantMessage, session);
        if (stageEntry.status === 'error' && this.app.chatArea && this.app.isViewingSession(session.id)) {
            this.app.chatArea.revealCouncilLaneError?.(assistantMessage.id, laneId);
        }
        await this.app.recomputeSessionCouncilTranscriptHint?.(session);
        if (stageEntry.status === 'complete') {
            this.app.triggerPostTurnMemoryExtraction?.(session);
        }
        return assistantMessage;
    }

    async removeAssistantMessagesAfter(sessionId, userMessageId, options = {}) {
        const { preserveLocalOnlyMessages = false } = options;
        const messages = await this.chatDB.getSessionMessages(sessionId);
        const userIndex = messages.findIndex((message) => message.id === userMessageId);
        if (userIndex === -1) return;
        const laterMessages = messages.slice(userIndex + 1);
        const messagesToDelete = laterMessages
            .filter((message) => message.role === 'assistant')
            .filter((message) => !(preserveLocalOnlyMessages && message.isLocalOnly));
        await Promise.all(
            messagesToDelete.map((message) => this.chatDB.deleteMessage(message.id))
        );
        const deletedIds = new Set(messagesToDelete.map((message) => message.id));
        const remainingMessages = messages.filter((message) => !deletedIds.has(message.id));
        const session = this.app.state?.sessionsById?.get(sessionId)
            || this.app.state?.sessions?.find((entry) => entry.id === sessionId)
            || await this.chatDB.getSession?.(sessionId)
            || null;
        await this.app.recomputeSessionCouncilTranscriptHint?.(session, remainingMessages);
        if (this.app.isViewingSession(sessionId)) {
            await this.app.chatArea?.render();
        }
    }

    findModelEntry(modelNameOrId) {
        if (!modelNameOrId || !Array.isArray(this.app.state.models)) return null;
        return findModelByNameOrId(
            this.app.state.models,
            modelNameOrId,
            (candidate) => this.app.normalizeModelName(candidate)
        );
    }

    resolvePrimaryModelName(session) {
        const requestedModelName = this.app.normalizeModelName(session?.model)
            || session?.model
            || this.inferenceService.getDefaultModelName(session);
        const requestedEntry = this.findModelEntry(requestedModelName);
        if (requestedEntry?.name) {
            return requestedEntry.name;
        }
        const fallbackEntry = typeof this.app.getFallbackModelEntry === 'function'
            ? this.app.getFallbackModelEntry(session)
            : null;
        return fallbackEntry?.name || requestedModelName;
    }

    resolveModelEntries(session) {
        const fallbackModelName = this.resolvePrimaryModelName(session);
        const normalizedConfig = normalizeCouncilConfig(session?.councilConfig, fallbackModelName);
        const configuredMembers = buildCouncilMembersForSession(
            { ...session, councilConfig: normalizedConfig },
            fallbackModelName
        );
        const requestedNames = [
            fallbackModelName
        ];
        if (configuredMembers.length >= 2) {
            requestedNames.push(configuredMembers[1]);
        } else if (configuredMembers[0] && configuredMembers[0] !== fallbackModelName) {
            requestedNames.push(configuredMembers[0]);
        }

        const entries = [];
        for (const name of requestedNames) {
            const modelEntry = this.findModelEntry(name);
            if (!modelEntry) continue;
            entries.push({
                ...modelEntry,
                laneId: LANE_IDS[entries.length] || `lane-${entries.length + 1}`
            });
            if (entries.length >= 2) break;
        }

        if (entries.length > 0 && entries.length < 2 && Array.isArray(this.app.state.models)) {
            const fallbackSecondaryName = resolveSecondaryModelNameForModels({
                models: this.app.state.models,
                primaryModelName: entries[0]?.name || fallbackModelName,
                normalizeModelName: (modelName) => this.app.normalizeModelName?.(modelName)
            });
            const fallbackSecondaryEntry = this.findModelEntry(fallbackSecondaryName);
            if (fallbackSecondaryEntry?.id) {
                entries.push({
                    ...fallbackSecondaryEntry,
                    laneId: LANE_IDS[entries.length] || `lane-${entries.length + 1}`
                });
            }
        }

        if (entries.length > 0 && entries.length < 2 && Array.isArray(this.app.state.models)) {
            for (const modelEntry of this.app.state.models) {
                if (!modelEntry?.id || !modelEntry?.name) continue;
                entries.push({
                    ...modelEntry,
                    laneId: LANE_IDS[entries.length] || `lane-${entries.length + 1}`
                });
                if (entries.length >= 2) break;
            }
        }

        if (entries.length === 0) {
            const fallbackEntry = this.app.getFallbackModelEntry(session);
            if (fallbackEntry) entries.push({ ...fallbackEntry, laneId: 'primary' });
        }

        return entries;
    }

    resolveSynthesisEntry(session, stageEntries = []) {
        const fallbackModelName = this.resolvePrimaryModelName(session)
            || stageEntries[0]?.name
            || this.inferenceService.getDefaultModelName(session);
        const normalizedConfig = normalizeCouncilConfig(session?.councilConfig, fallbackModelName);
        const requestedModel = normalizedConfig.synthesisModel || fallbackModelName;
        const modelEntry = this.findModelEntry(requestedModel)
            || this.findModelEntry(fallbackModelName)
            || stageEntries[0]
            || (typeof this.app.getFallbackModelEntry === 'function' ? this.app.getFallbackModelEntry(session) : null);
        return modelEntry
            ? { ...modelEntry, laneId: SYNTHESIS_LANE_ID }
            : null;
    }

    ensureCouncilAccessContainer(session) {
        if (!session.councilAccess || typeof session.councilAccess !== 'object') {
            session.councilAccess = {};
        }
        return session.councilAccess;
    }

    getLaneAccess(session, laneId) {
        const lane = session?.councilAccess?.[laneId];
        return lane && typeof lane === 'object' ? lane : null;
    }

    setLaneAccess(session, laneId, accessInfo = {}) {
        const container = this.ensureCouncilAccessContainer(session);
        const token = accessInfo.key || accessInfo.token || accessInfo.apiKey || null;
        const verifier = this.inferenceService.getVerificationAdapter?.(session);
        const keyInfo = accessInfo.apiKeyInfo || accessInfo.info || accessInfo;
        const usableProof = hasUsableVerifierApprovalForAccessInfo(keyInfo, {
            allowLocalBypass: verifier?.allowsLocalBypass?.() === true
        });
        if (token && verifier?.supports && !usableProof) {
            throw new Error('Refusing to persist a Council lane key without an allowed verification state.');
        }
        if (ticketTierPolicyEnabled() && this.app.usesTicketAccess?.(session)) {
            const history = (session.ticketLaneHistory ||= {});
            const previous = container[laneId];
            history[laneId] = [...new Map([...(history[laneId] || []), previous]
                .filter(item => item?.apiKey && !this.isLaneAccessExpired(item))
                .map(item => [item.apiKey, item])).values()];
        }
        container[laneId] = {
            apiKey: token,
            apiKeyInfo: accessInfo.apiKeyInfo || accessInfo.info || accessInfo,
            expiresAt: accessInfo.expiresAt || accessInfo.expires_at || accessInfo.apiKeyInfo?.expiresAt || null,
            modelId: accessInfo.modelId || null,
            ticketsConsumed: accessInfo.ticketsConsumed ?? accessInfo.tickets_consumed ?? accessInfo.ticketsUsed?.length ?? null,
            updatedAt: Date.now()
        };
        return container[laneId];
    }

    clearLaneAccess(session, laneId) {
        const container = this.ensureCouncilAccessContainer(session);
        if (ticketTierPolicyEnabled() && container[laneId]?.apiKey) {
            (session.retiredTicketAccess ||= []).push({ key: container[laneId].apiKey, expiresAt: container[laneId].expiresAt });
        }
        if (session.ticketLaneHistory?.[laneId]) {
            session.ticketLaneHistory[laneId] = session.ticketLaneHistory[laneId].filter(item => item.apiKey !== container[laneId]?.apiKey);
        }
        container[laneId] = {
            apiKey: null,
            apiKeyInfo: null,
            expiresAt: null,
            modelId: null,
            updatedAt: Date.now()
        };
    }

    isLaneAccessExpired(laneAccess) {
        if (!laneAccess?.apiKey) return true;
        if (!laneAccess.expiresAt) return true;
        return new Date(laneAccess.expiresAt) <= new Date();
    }

    isLaneAccessVerified(session, laneAccess) {
        const verifier = this.inferenceService.getVerificationAdapter?.(session);
        if (!verifier?.supports) return true;
        return hasUsableVerifierApprovalForAccessInfo(laneAccess?.apiKeyInfo, {
            allowLocalBypass: verifier.allowsLocalBypass?.() === true
        });
    }

    isLaneAccessUsable(session, laneAccess, entry = null) {
        if (!laneAccess?.apiKey) return false;
        if ((session.retiredTicketAccess || []).some(info => info.key === laneAccess.apiKey)) return false;
        this.inferenceService.getVerificationAdapter?.(session)?.trackPendingAccess?.(laneAccess.apiKeyInfo, session);
        if (!this.isLaneAccessVerified(session, laneAccess)) return false;
        if (this.isLaneAccessExpired(laneAccess)) return false;
        if (this.isLaneAccessBanned(session, laneAccess)) return false;
        if (entry?.id) {
            if (ticketTierPolicyEnabled() && this.app.usesTicketAccess?.(session)) {
                if (!accessCoversModel(laneAccess.apiKeyInfo, entry.id, this.getTicketCostForEntry(entry))) return false;
            } else if (laneAccess.modelId !== entry.id) return false;
        }
        return true;
    }

    getBannedLaneAccessInfo(session, laneAccess) {
        if (!laneAccess?.apiKeyInfo) return null;
        const verifier = this.inferenceService.getVerificationAdapter?.(session);
        if (!verifier?.supports) return null;
        if (!hasUsableVerifierApprovalForAccessInfo(laneAccess.apiKeyInfo) &&
            verifier.allowsLocalBypass?.() === true) {
            return null;
        }
        const accessId = typeof verifier.getAccessId === 'function'
            ? verifier.getAccessId(laneAccess.apiKeyInfo)
            : null;
        if (!accessId) return null;

        const stationState = typeof verifier.getAccessState === 'function'
            ? verifier.getAccessState(accessId)
            : null;
        const isBannedInCache = typeof verifier.isAccessBanned === 'function'
            ? verifier.isAccessBanned(accessId)
            : false;
        if (!stationState?.banned && !isBannedInCache) return null;

        const broadcastData = typeof verifier.getLastBroadcastData === 'function'
            ? verifier.getLastBroadcastData()
            : null;
        const bannedInfo = broadcastData?.banned_stations?.find((station) => station.station_id === accessId);
        return {
            stationId: accessId,
            reason: stationState?.banReason || bannedInfo?.reason || 'Unknown',
            bannedAt: stationState?.bannedAt || bannedInfo?.banned_at || null
        };
    }

    isLaneAccessBanned(session, laneAccess) {
        return !!this.getBannedLaneAccessInfo(session, laneAccess);
    }

    buildLaneSession(session, laneId) {
        const laneAccess = this.getLaneAccess(session, laneId);
        return {
            ...session,
            apiKey: laneAccess?.apiKey || null,
            apiKeyInfo: laneAccess?.apiKeyInfo || null,
            expiresAt: laneAccess?.expiresAt || null
        };
    }

    getTicketCostForEntry(entry) {
        if (!entry?.id) return 1;
        if (typeof this.app.getTicketCost === 'function') {
            return this.app.getTicketCost(entry.id, this.app.reasoningEnabled);
        }
        return 1;
    }

    calculateCouncilTicketRequirement(entries) {
        return entries.reduce((total, entry) => total + this.getTicketCostForEntry(entry), 0);
    }

    getFreshEntriesForAccess(session, entries) {
        entries.forEach((entry) => this.seedPrimaryLaneAccessFromSession(session, entry));
        return entries.filter((entry) => this.needsFreshLaneAccess(session, entry));
    }

    calculateFreshTicketRequirement(session, entries) {
        return this.getFreshEntriesForAccess(session, entries)
            .reduce((total, entry) => total + this.getTicketCostForEntry(entry), 0);
    }

    assertSufficientTicketsForEntries(session, entries, label = 'selected model responses') {
        const freshTicketCost = this.calculateFreshTicketRequirement(session, entries);
        const heldTickets = this.ticketClient.getHeldTicketCount?.() || 0;
        const availableTickets = Math.max(0, this.ticketClient.getTicketCount() - heldTickets);
        if (freshTicketCost > availableTickets) {
            throw Object.assign(new Error(heldTickets > 0
                ? 'Your tickets from the previous version are still being moved. Try again in a moment.'
                : `Not enough tickets for ${label}. Need ${freshTicketCost}, but only ${availableTickets} available.`), {
                code: heldTickets > 0 ? 'TICKETS_MOVING' : 'TICKET_SHORTAGE',
                requiredTickets: freshTicketCost, availableTickets, label
            });
        }
        return freshTicketCost;
    }

    async refreshStoredTicketAccess(session) {
        if (!ticketTierPolicyEnabled() || !this.app.usesTicketAccess?.(session)) return;
        const stored = await this.chatDB.getSession(session.id);
        if (stored) Object.assign(session, mergeTicketAccessHistory(session, stored));
    }

    async ensureSufficientTicketsForEntries(session, entries, signal) {
        throwIfAborted(signal);
        await this.refreshStoredTicketAccess(session);
        try {
            return this.assertSufficientTicketsForEntries(session, entries);
        } catch (error) {
            if (error.code !== 'TICKET_SHORTAGE' || !this.app.handleAcquisitionTicketShortage) throw error;
            const outcome = await waitForSignal(this.app.handleAcquisitionTicketShortage(session, error, signal), signal);
            throwIfAborted(signal);
            if (outcome?.retry !== true) throw error;
            return this.assertSufficientTicketsForEntries(session, entries);
        }
    }

    findEligibleLaneAccess(session, entry) {
        const current = this.getLaneAccess(session, entry.laneId);
        if (this.isLaneAccessUsable(session, current, entry)) return current;
        if (ticketTierPolicyEnabled() && this.app.usesTicketAccess?.(session)) {
            return (session.ticketLaneHistory?.[entry.laneId] || []).find(item => this.isLaneAccessUsable(session, item, entry)) || null;
        }
        return null;
    }

    needsFreshLaneAccess(session, entry) {
        return !this.findEligibleLaneAccess(session, entry);
    }

    seedPrimaryLaneAccessFromSession(session, entry) {
        if (entry?.laneId !== 'primary') return null;
        const laneAccess = this.getLaneAccess(session, 'primary');
        if (this.isLaneAccessUsable(session, laneAccess, entry)) {
            return laneAccess;
        }
        if (!session?.apiKey || this.inferenceService.isAccessExpired(session)) {
            return null;
        }
        const accessInfo = this.inferenceService.getAccessInfo(session);
        if (!accessInfo?.token) {
            return null;
        }
        const accessModelId = this.resolveAccessModelId(accessInfo.info || session.apiKeyInfo || null);
        if (ticketTierPolicyEnabled() && this.app.usesTicketAccess?.(session)
            ? !accessCoversModel(accessInfo.info || session.apiKeyInfo, entry.id, this.getTicketCostForEntry(entry))
            : accessModelId !== entry.id) {
            return null;
        }
        if (this.isLaneAccessBanned(session, {
            apiKey: accessInfo.token,
            apiKeyInfo: accessInfo.info || session.apiKeyInfo || null,
            expiresAt: accessInfo.expiresAt || session.expiresAt || null,
            modelId: entry.id
        })) {
            return null;
        }
        return this.setLaneAccess(session, 'primary', {
            key: accessInfo.token,
            apiKeyInfo: accessInfo.info || session.apiKeyInfo || null,
            expiresAt: accessInfo.expiresAt || session.expiresAt || null,
            modelId: entry.id,
            ticketsConsumed: 0
        });
    }

    seedSessionAccessFromPrimaryLane(session) {
        const laneAccess = this.getLaneAccess(session, 'primary');
        const expectedPrimaryEntry = this.findModelEntry(session?.model)
            || (typeof this.app.getFallbackModelEntry === 'function'
                ? this.app.getFallbackModelEntry(session)
                : null);
        if (
            !expectedPrimaryEntry?.id
            || !this.isLaneAccessUsable(session, laneAccess, {
                id: expectedPrimaryEntry.id
            })
        ) {
            const discardedKey = session?.apiKey || null;
            if (typeof this.inferenceService.clearAccessInfo === 'function') {
                this.inferenceService.clearAccessInfo(session, { reason: 'council-lane' });
            } else if (session) {
                session.apiKey = null;
                session.apiKeyInfo = null;
                session.expiresAt = null;
                session.currentEphemeralKeyId = null;
            }
            const keyStillUsedByCouncil = discardedKey && Object.values(session?.councilAccess || {})
                .some((access) => access?.apiKey === discardedKey);
            if (discardedKey && !keyStillUsedByCouncil && session?.ephemeralKeyMappings) {
                for (const [mappingId, mapping] of Object.entries(session.ephemeralKeyMappings)) {
                    if (mapping?.underlyingKeyId === discardedKey) {
                        delete session.ephemeralKeyMappings[mappingId];
                    }
                }
                if (Object.keys(session.ephemeralKeyMappings).length === 0) {
                    delete session.ephemeralKeyMappings;
                }
            }
            return null;
        }

        const accessInfo = {
            ...(laneAccess.apiKeyInfo || {}),
            key: laneAccess.apiKey,
            token: laneAccess.apiKey,
            expiresAt: laneAccess.expiresAt || laneAccess.apiKeyInfo?.expiresAt || laneAccess.apiKeyInfo?.expires_at || null,
            modelId: laneAccess.modelId || laneAccess.apiKeyInfo?.modelId || laneAccess.apiKeyInfo?.model_id || null
        };

        this.inferenceService.setAccessInfo(session, accessInfo);
        const verifier = this.inferenceService.getVerificationAdapter?.(session);
        const shouldSetVerifierCurrentAccess = !verifier?.supports ||
            hasUsableVerifierApprovalForAccessInfo(accessInfo);
        if (shouldSetVerifierCurrentAccess &&
            typeof this.inferenceService.setCurrentAccess === 'function') {
            this.inferenceService.setCurrentAccess(session, accessInfo);
        }
        return laneAccess;
    }

    resolveAccessModelId(accessInfo) {
        const modelName = accessInfo?.modelId
            || accessInfo?.model_id
            || accessInfo?.requestedModelId
            || accessInfo?.requested_model_id
            || accessInfo?.modelName
            || accessInfo?.model
            || null;
        if (!modelName) return null;
        const normalizedName = this.app.normalizeModelName(modelName) || modelName;
        const modelEntry = this.app.state.models.find((model) => model.name === modelName)
            || this.app.state.models.find((model) => model.id === modelName)
            || this.app.state.models.find((model) => model.name === normalizedName)
            || this.app.state.models.find((model) => model.id === normalizedName);
        return modelEntry?.id || null;
    }

    async requestLaneAccess(session, entry, typingId, signal = null) {
        throwIfAborted(signal);
        const ticketsRequired = Math.max(1, this.getTicketCostForEntry(entry));
        const accessLabel = this.inferenceService.getAccessLabel(session);
        if (this.app.floatingPanel) {
            this.app.floatingPanel.showMessage(`Acquiring ${accessLabel} for ${entry.name}...`, 'info');
        }

        const result = await acquireVerifiedAccess({
            session,
            models: this.app.state.models,
            reasoningEnabled: this.app.reasoningEnabled,
            inferenceService: this.inferenceService,
            ticketClient: this.ticketClient,
            getTicketCost: (modelId, reasoningEnabled) => this.app.getTicketCost(modelId, reasoningEnabled),
            getFallbackModelEntry: (targetSession) => this.app.getFallbackModelEntry?.(targetSession),
            modelIdOverride: entry.id,
            modelNameOverride: entry.name,
            modelEntryOverride: entry,
            ticketRequirementLabel: entry.name,
            signal,
            requestTiming: requestTiming(signal, entry.laneId, entry.id),
            onTicketShortage: shortage => this.app.handleAcquisitionTicketShortage?.(session, shortage, signal),
            onTicketUsed: skipped => this.app.showTicketSweepPending?.(session.id, skipped),
            onTicketSweepEnd: outcome => this.app.settleTicketSweep?.(session.id, outcome),
            onNetworkSession: (sessionId) => {
                if (typeof window !== 'undefined' && window.networkLogger) {
                    window.networkLogger.setCurrentSession(sessionId);
                }
            },
            onGranted: () => {
                if (typingId) {
                    this.app.advancePendingStateAfterAccessGranted(session.id, typingId);
                }
            },
            onAccessRequestError: (metadata) => {
                if (metadata?.name !== 'AbortError') {
                    console.error('Failed to acquire Council lane access:', metadata);
                }
            },
            onVerificationWarning: (...args) => console.warn(...args)
        });
        throwIfAborted(signal);

        const laneAccess = this.setLaneAccess(session, entry.laneId, {
            key: result.key || result.token,
            apiKeyInfo: result,
            expiresAt: result.expiresAt || result.expires_at,
            modelId: entry.id,
            ticketsConsumed: result.ticketsConsumed || result.tickets_consumed || result.ticketsUsed?.length || ticketsRequired
        });
        // Subscribe as soon as the lane owns the key so a background verdict
        // cannot be lost before the next prompt checks lane usability.
        this.inferenceService.getVerificationAdapter?.(session)?.trackPendingAccess?.(laneAccess.apiKeyInfo, session);
        await this.chatDB.saveSession(session);

        if (this.app.floatingPanel) {
            this.app.floatingPanel.showMessage(`Successfully acquired ${accessLabel}!`, 'success', 2000);
        }
        return laneAccess;
    }

    async ensureLaneAccess(session, entry, typingId, signal = null) {
        if (ticketTierPolicyEnabled() && this.app.usesTicketAccess?.(session)) {
            const locks = globalThis.navigator?.locks;
            if (!locks?.request) throw new Error('Secure ticket access requires browser locking support.');
            return locks.request(`oa-tier-purchase:${session.id}`, { mode: 'exclusive', ...(signal ? { signal } : {}) }, async () => {
                const stored = await this.chatDB.getSession(session.id);
                if (!stored) throw new Error('This chat is no longer available.');
                Object.assign(session, mergeTicketAccessHistory(session, stored));
                return this.ensureLaneAccessUnlocked(session, entry, typingId, signal);
            });
        }
        return this.ensureLaneAccessUnlocked(session, entry, typingId, signal);
    }

    async ensureLaneAccessUnlocked(session, entry, typingId, signal = null) {
        throwIfAborted(signal);
        this.seedPrimaryLaneAccessFromSession(session, entry);
        const eligible = this.findEligibleLaneAccess(session, entry);
        const laneAccess = eligible || this.getLaneAccess(session, entry.laneId);
        if (eligible) {
            if (eligible !== this.getLaneAccess(session, entry.laneId)) this.setLaneAccess(session, entry.laneId, eligible);
            requestTiming(signal, entry.laneId, entry.id)?.setKey('reused');
            return laneAccess;
        }
        if (laneAccess?.apiKey && this.isLaneAccessBanned(session, laneAccess)) {
            this.clearLaneAccess(session, entry.laneId);
            await this.chatDB.saveSession(session);
        }
        return this.requestLaneAccess(session, entry, typingId, signal);
    }

    async ensureAccessForEntries(session, entries, typingId, signal = null) {
        throwIfAborted(signal);
        const ticketsRequired = Math.max(1, this.calculateCouncilTicketRequirement(entries));
        for (const entry of entries) requestTiming(signal, entry.laneId, entry.id);
        await this.ensureSufficientTicketsForEntries(session, entries, signal);
        for (const entry of entries) {
            await this.ensureLaneAccess(session, entry, typingId, signal);
        }
        return ticketsRequired;
    }

    buildAssistantMessage({ session, entries, synthesisEntry = null, initialPendingPhase, ticketsRequired = null }) {
        const now = Date.now();
        const normalizedCouncilConfig = normalizeCouncilConfig(session.councilConfig, session.model);
        return {
            id: this.app.generateId(),
            sessionId: session.id,
            role: 'assistant',
            content: '',
            timestamp: now,
            model: synthesisEntry ? 'Council' : 'Parallel',
            tokenCount: null,
            streamingTokens: 0,
            streamingReasoning: false,
            streamingPending: false,
            streamingPhase: initialPendingPhase,
            council: {
                enabled: true,
                mode: RESPONSE_MODE_COUNCIL,
                currentStage: 'stage1',
                statusMessage: 'Waiting for responses...',
                stage1: entries.map((entry, index) => ({
                    label: buildCouncilLabel(index),
                    laneId: entry.laneId,
                    model: entry.name,
                    modelId: entry.id,
                    status: 'pending',
                    response: '',
                    reasoning: null,
                    reasoningDuration: null,
                    streamingReasoning: false,
                    streamingTokens: null,
                    citations: null,
                    error: null
                })),
                errors: [],
                canonicalStage1Label: buildCouncilLabel(0),
                canonicalModel: entries[0]?.name || null,
                synthesis: synthesisEntry ? {
                    model: synthesisEntry.name,
                    modelId: synthesisEntry.id,
                    status: 'waiting',
                    response: '',
                    reasoning: null,
                    reasoningDuration: null,
                    streamingReasoning: false,
                    streamingTokens: null,
                    citations: null,
                    error: null,
                    fallbackUsed: false
                } : null,
                synthesisModel: synthesisEntry?.name || normalizedCouncilConfig.synthesisModel || null,
                outputMode: normalizedCouncilConfig.outputMode,
                reviewEnabled: normalizedCouncilConfig.reviewEnabled,
                ticketsRequired,
                startedAt: now
            }
        };
    }

    async saveAndRender(message, session, options = {}) {
        if (message?.council?.enabled) {
            await this.app.markSessionHasCouncilTranscript?.(session, { persist: true });
        }
        await this.chatDB.saveMessage(message);
        await this.app.refreshSessionConversationSearchText(session, null, { persist: true });
        if (this.app.chatArea && this.app.isViewingSession(session.id)) {
            await this.app.chatArea.appendMessage(message);
        }
        if (!options.skipSessionsRender) {
            this.app.renderSessions();
        }
    }

    persistStreamingMessageSnapshot(message) {
        if (!message?.id) return;
        this.chatDB.saveMessage(message).catch((error) => {
            console.debug(
                'Unable to persist streaming council snapshot:',
                buildSafeAccessErrorMetadata(error)
            );
        });
    }

    updateLaneResponseModel(laneState, reportedModel, entry, session) {
        if (!laneState) return false;
        const resolvedModel = resolveResponseModelName(reportedModel, {
            models: this.app.state?.models || [],
            requestedModelId: entry.id,
            requestedModelName: entry.name,
            getDisplayName: (modelId, fallback) => this.inferenceService.getDisplayName?.(modelId, fallback, session) || fallback
        });
        if (!resolvedModel) return false;
        // Routing and access remain bound to the lane's requested model.
        const responseModel = resolvedModel !== entry.name ? resolvedModel : null;
        if ((laneState.responseModel || null) === responseModel) return false;
        if (responseModel) laneState.responseModel = responseModel;
        else delete laneState.responseModel;
        return true;
    }

    buildSynthesisConversationContext(sanitizedMessages = []) {
        const priorMessages = sanitizedMessages.slice(0, -1);
        const transcript = priorMessages
            .map((message) => {
                const text = getMessageCopyText({ content: getMessageTextContent(message?.content), artifacts: message?.artifacts }).trim();
                if (!text) return null;
                const role = message.role === 'assistant'
                    ? 'Assistant'
                    : message.role === 'user'
                        ? 'User'
                        : message.role || 'Message';
                return `${role}: ${text}`;
            })
            .filter(Boolean)
            .join('\n\n');
        return truncateFromStart(transcript);
    }

    buildSynthesisResponses(stageEntries = []) {
        return stageEntries
            .filter((entry) => entry?.status === 'complete' && hasLaneOutput(entry))
            .map((entry) => ({
                label: entry.label,
                response: describeLaneForSynthesis(entry)
            }));
    }

    getStage1EntryForLane(message, entry, entries = []) {
        const stageEntries = Array.isArray(message?.council?.stage1)
            ? message.council.stage1
            : [];
        if (stageEntries.length === 0) return null;

        const laneIndex = entries.findIndex((candidate) => candidate.laneId === entry.laneId);
        const laneLabel = laneIndex >= 0 ? buildCouncilLabel(laneIndex) : null;
        return stageEntries.find((stageEntry) => stageEntry.laneId === entry.laneId)
            || stageEntries.find((stageEntry) => stageEntry.label === laneLabel)
            || stageEntries.find((stageEntry) => stageEntry.modelId === entry.id)
            || stageEntries.find((stageEntry) => stageEntry.model === entry.name)
            || null;
    }

    getStage1EntryByLaneId(message, laneId) {
        const stageEntries = Array.isArray(message?.council?.stage1)
            ? message.council.stage1
            : [];
        if (!laneId || stageEntries.length === 0) return null;
        return stageEntries.find((stageEntry) => stageEntry.laneId === laneId)
            || stageEntries.find((stageEntry) => stageEntry.label === laneId)
            || null;
    }

    resolveEntryForStage1Entry(session, stageEntry, entries = []) {
        const laneId = stageEntry?.laneId || 'primary';
        const catalogEntry = this.findModelEntry(stageEntry?.modelId)
            || this.findModelEntry(stageEntry?.model)
            || entries.find((entry) => entry.laneId === laneId)
            || null;
        if (catalogEntry?.id && catalogEntry?.name) {
            return { ...catalogEntry, laneId };
        }
        return {
            id: stageEntry?.modelId || stageEntry?.model || session?.model || null,
            name: stageEntry?.model || stageEntry?.modelId || session?.model || null,
            laneId
        };
    }

    refreshStage1CanonicalResponse(message, preferredLabel = null) {
        const stageEntries = Array.isArray(message?.council?.stage1)
            ? message.council.stage1
            : [];
        const completed = stageEntries.filter((entry) => entry?.status === 'complete' && hasLaneOutput(entry));
        const existingLabel = message?.council?.canonicalStage1Label || null;
        const canonical = completed.find((entry) => entry.label === preferredLabel)
            || completed.find((entry) => entry.label === existingLabel)
            || completed[0]
            || null;

        if (!canonical) {
            message.content = '';
            message.images = null;
            delete message.artifacts;
            message.model = 'Parallel';
            message.citations = null;
            if (message.scrubber) {
                message.scrubber.redactedResponse = '';
            }
            return null;
        }

        message.content = canonical.response;
        message.images = canonical.images || null;
        message.artifacts = normalizeChartArtifacts(canonical.artifacts);
        message.model = canonical.responseModel || canonical.model;
        message.citations = canonical.citations || null;
        message.council.canonicalStage1Label = canonical.label;
        message.council.canonicalModel = canonical.responseModel || canonical.model;
        if (message.scrubber) {
            message.scrubber.redactedResponse = canonical.response;
        }
        return canonical;
    }

    buildLaneConversationMessages(messages = [], entry, entries = []) {
        return messages
            .map((message) => {
                if (message?.role !== 'assistant' || !Array.isArray(message?.council?.stage1)) {
                    return message;
                }

                const synthesis = message.council.synthesis;
                if ((synthesis?.status === 'complete' || synthesis?.status === 'partial') && hasLaneOutput(synthesis)) {
                    return {
                        ...message,
                        content: synthesis.response,
                        images: synthesis.images || null,
                        artifacts: normalizeChartArtifacts(synthesis.artifacts),
                        model: synthesis.responseModel || 'Council'
                    };
                }

                const stageEntry = this.getStage1EntryForLane(message, entry, entries);
                if (stageEntry?.status === 'complete' && hasLaneOutput(stageEntry)) {
                    return {
                        ...message,
                        content: stageEntry.response,
                        images: stageEntry.images || null,
                        artifacts: normalizeChartArtifacts(stageEntry.artifacts),
                        model: stageEntry.responseModel || stageEntry.model || entry.name
                    };
                }
                // A stopped lane answers with what it had said, as a single
                // chat does; a lane that never got to speak still closes its
                // turn, so the next prompt is the only open request.
                if (stageEntry?.status === 'cancelled' || stageEntry?.status === 'error') {
                    const spoke = hasLaneOutput(stageEntry);
                    return {
                        ...message,
                        content: spoke
                            ? stageEntry.response
                            : (stageEntry.status === 'cancelled' ? STOPPED_LANE_TURN : FAILED_LANE_TURN),
                        images: spoke ? (stageEntry.images || null) : null,
                        artifacts: spoke ? normalizeChartArtifacts(stageEntry.artifacts) : [],
                        model: stageEntry.responseModel || stageEntry.model || entry.name
                    };
                }

                return null;
            })
            .filter(Boolean);
    }

    async runSynthesisCompletion({
        session,
        synthesisEntry,
        sanitizedMessages,
        stageEntries,
        abortController,
        typingId = null,
        streamTarget = null
    }) {
        const prompt = sanitizedMessages.findLast(message => message.role === 'user');
        const userQuery = getMessageTextContent(annotationPromptForModel(prompt)).trim();
        const messages = buildCouncilSynthesisMessages({
            userQuery,
            conversationContext: this.buildSynthesisConversationContext(sanitizedMessages),
            responses: this.buildSynthesisResponses(stageEntries)
        });
        return this.sendLaneMessagesCompletion({
            session,
            entry: synthesisEntry,
            messages,
            searchEnabled: false,
            abortController,
            typingId,
            streamTarget
        });
    }

    async runMultiModelTurn({
        session,
        userMessage,
        searchEnabled,
        abortController,
        initialPendingPhase,
        scrubberOriginalPrompt = null,
        scrubberRedactedPrompt = null
    }) {
        let typingId = null;
        let assistantMessage = null;

        try {
            if (!Array.isArray(this.app.state.models) || this.app.state.models.length === 0) {
                await this.app.loadModels();
            }

            const entries = this.resolveModelEntries(session);
            if (entries.length === 0) {
                await this.app.addMessage('assistant', 'No models are available right now. Please add a model and try again.', { isLocalOnly: true });
                return;
            }
            const normalizedCouncilConfig = normalizeCouncilConfig(session?.councilConfig, session?.model || entries[0]?.name || null);
            const shouldRunSynthesis = normalizedCouncilConfig.outputMode === COUNCIL_OUTPUT_SYNTHESIS;
            const synthesisEntry = shouldRunSynthesis ? this.resolveSynthesisEntry(session, entries) : null;
            const accessEntries = synthesisEntry ? [...entries, synthesisEntry] : entries;
            for (const entry of accessEntries) requestTiming(abortController?.signal, entry.laneId, entry.id);

            const ticketsRequired = Math.max(1, this.calculateCouncilTicketRequirement(accessEntries));

            const messages = await this.chatDB.getSessionMessages(session.id);
            const filteredMessages = messages.filter((message) => !message.isLocalOnly);
            const sanitizedMessages = this.app.sanitizeMessagesForApi(filteredMessages);
            const laneSanitizedMessages = new Map(entries.map((entry) => [
                entry.laneId,
                this.app.sanitizeMessagesForApi(this.buildLaneConversationMessages(filteredMessages, entry, entries))
            ]));

            assistantMessage = this.buildAssistantMessage({ session, entries, synthesisEntry, initialPendingPhase, ticketsRequired });
            if (scrubberOriginalPrompt && scrubberRedactedPrompt) {
                assistantMessage.scrubber = this.app.createAssistantScrubberMetadata({
                    originalPrompt: scrubberOriginalPrompt,
                    redactedPrompt: scrubberRedactedPrompt,
                    hasScrubberContext: this.app.hasScrubberContext(filteredMessages)
                });
            }

            await this.saveAndRender(assistantMessage, session);

            // Reserve enough budget for synthesis too before spending on any
            // opinions. A concurrent send may have changed the wallet since preflight.
            await this.ensureSufficientTicketsForEntries(session, accessEntries, abortController?.signal || null);
            await this.ensureAccessForEntries(session, entries, typingId, abortController?.signal || null);

            if (userMessage?.id) {
                try {
                    // Multi-model turns keep the local title. A separate remote
                    // title request would violate the exact lane request count
                    // and consume the primary key's bounded credit.
                    await this.app.clearSessionTitleGenerationPending?.(session.id);
                } catch (error) {
                    console.debug(
                        'Unable to clear Council title-generation state:',
                        buildSafeAccessErrorMetadata(error)
                    );
                }
            }

            let lastSaveAt = 0;
            const persistProgress = async (force = false) => {
                const now = Date.now();
                if (!force && now - lastSaveAt < SAVE_INTERVAL_MS) return;
                lastSaveAt = now;
                await this.saveAndRender(assistantMessage, session, { skipSessionsRender: !force });
            };

            if (!abortController?.signal?.aborted) trackFeatureUsage('parallel_started');
            await Promise.all(entries.map(async (entry, index) => {
                const stageEntry = assistantMessage.council.stage1[index];
                try {
                    const result = await this.sendLaneCompletion({
                        session,
                        entry,
                        sanitizedMessages: laneSanitizedMessages.get(entry.laneId) || sanitizedMessages,
                        searchEnabled,
                        abortController,
                        typingId: null,
                        streamTarget: {
                            assistantMessage,
                            laneState: stageEntry,
                            persistProgress: () => this.persistStreamingMessageSnapshot(assistantMessage)
                        }
                    });
                    this.updateLaneResponseModel(stageEntry, result?.model || result?.data?.model, entry, session);
                    stageEntry.response = extractResponseContent(result);
                    stageEntry.images = extractImages(result);
                    stageEntry.artifacts = normalizeChartArtifacts(result.artifacts);
                    stageEntry.reasoning = extractReasoning(result);
                    stageEntry.reasoningDuration = result?.reasoningDuration || null;
                    stageEntry.streamingReasoning = false;
                    stageEntry.streamingTokens = null;
                    stageEntry.citations = extractCitations(result);
                    stageEntry.status = 'complete';
                    stageEntry.completedAt = Date.now();
                    if (index === 0) {
                        assistantMessage.content = stageEntry.response;
                        assistantMessage.artifacts = normalizeChartArtifacts(stageEntry.artifacts);
                        assistantMessage.model = stageEntry.responseModel || entry.name;
                        assistantMessage.citations = stageEntry.citations || null;
                        if (assistantMessage.scrubber) {
                            assistantMessage.scrubber.redactedResponse = stageEntry.response;
                        }
                    }
                    await persistProgress();
                } catch (error) {
                    if (isAbortError(error)) {
                        stageEntry.status = 'cancelled';
                        stageEntry.cancelledAt = Date.now();
                        stageEntry.streamingReasoning = false;
                        stageEntry.streamingTokens = null;
                        return;
                    }
                    markLaneFailed(stageEntry, error);
                    stageEntry.streamingReasoning = false;
                    stageEntry.streamingTokens = null;
                    assistantMessage.council.errors.push({
                        model: entry.name,
                        message: stageEntry.error
                    });
                    // Show the failure now, not at the next throttled save.
                    await persistProgress(true);
                    if (this.app.chatArea && this.app.isViewingSession(session.id)) {
                        this.app.chatArea.revealCouncilLaneError?.(assistantMessage.id, entry.laneId);
                    }
                }
            }));

            const completed = assistantMessage.council.stage1.filter((entry) => entry.status === 'complete' && hasLaneOutput(entry));
            const wasCancelled = abortController?.signal?.aborted === true;
            // Stop keeps every lane's partial output on screen and on disk.
            // Only a turn in which no lane had shown anything is removed.
            const stopped = wasCancelled
                ? assistantMessage.council.stage1.filter((entry) => entry.status === 'cancelled' && hasLanePartialOutput(entry))
                : [];
            if (!wasCancelled && completed.length === entries.length) {
                trackFeatureUsage('parallel_completed');
            }
            if (wasCancelled && completed.length === 0 && stopped.length === 0) {
                await this.chatDB.deleteMessage(assistantMessage.id);
                await this.app.refreshSessionConversationSearchText(session, null, { persist: true });
                await this.app.recomputeSessionCouncilTranscriptHint?.(session);
                if (this.app.chatArea && this.app.isViewingSession(session.id)) {
                    await this.app.chatArea.render();
                }
                return;
            }

            if (completed.length > 0) {
                // Prefer a lane with text as the conversation's canonical
                // answer; an image-only lane still counts as completed.
                const canonical = completed.find((entry) => typeof entry.response === 'string' && entry.response.trim())
                    || completed[0];
                assistantMessage.content = canonical.response;
                assistantMessage.artifacts = normalizeChartArtifacts(canonical.artifacts);
                assistantMessage.images = canonical.images || null;
                assistantMessage.model = canonical.responseModel || canonical.model;
                assistantMessage.citations = canonical.citations || null;
                assistantMessage.council.canonicalStage1Label = canonical.label;
                assistantMessage.council.canonicalModel = canonical.responseModel || canonical.model;
                if (assistantMessage.scrubber) {
                    assistantMessage.scrubber.redactedResponse = canonical.response;
                }

                if (!wasCancelled && synthesisEntry && assistantMessage.council.synthesis) {
                    assistantMessage.council.currentStage = 'synthesis';
                    assistantMessage.council.statusMessage = 'Waiting for response';
                    assistantMessage.council.synthesis.status = 'running';
                    await persistProgress(true);

                    try {
                        await this.ensureAccessForEntries(session, [synthesisEntry], null, abortController?.signal || null);
                        if (!abortController?.signal?.aborted) trackFeatureUsage('council_started');
                        const synthesisResult = await this.runSynthesisCompletion({
                            session,
                            synthesisEntry,
                            sanitizedMessages,
                            stageEntries: assistantMessage.council.stage1,
                            abortController,
                            typingId: null,
                            streamTarget: {
                                assistantMessage,
                                laneState: assistantMessage.council.synthesis,
                                persistProgress: () => this.persistStreamingMessageSnapshot(assistantMessage)
                            }
                        });
                        const synthesisResponse = extractResponseContent(synthesisResult);
                        if (!synthesisResponse && !getMessageChartArtifact(synthesisResult)) {
                            throw new Error('Council synthesis returned an empty response.');
                        }
                        if (!abortController?.signal?.aborted) trackFeatureUsage('council_completed');
                        const synthesisCitations = extractCitations(synthesisResult);
                        const synthesisStatus = completed.length === entries.length ? 'complete' : 'partial';
                        const synthesisReasoning = extractReasoning(synthesisResult);
                        this.updateLaneResponseModel(assistantMessage.council.synthesis,
                            synthesisResult?.model || synthesisResult?.data?.model, synthesisEntry, session);
                        const synthesisResponseModel = assistantMessage.council.synthesis.responseModel;
                        assistantMessage.content = synthesisResponse;
                        assistantMessage.artifacts = normalizeChartArtifacts(synthesisResult.artifacts);
                        assistantMessage.images = extractImages(synthesisResult);
                        assistantMessage.model = synthesisResponseModel || 'Council';
                        assistantMessage.reasoning = synthesisReasoning;
                        assistantMessage.reasoningDuration = synthesisResult?.reasoningDuration || null;
                        assistantMessage.tokenCount = extractTokenCount(synthesisResult);
                        assistantMessage.citations = synthesisCitations || null;
                        assistantMessage.council.synthesis = {
                            model: synthesisEntry.name,
                            modelId: synthesisEntry.id,
                            ...(synthesisResponseModel ? { responseModel: synthesisResponseModel } : {}),
                            status: synthesisStatus,
                            response: synthesisResponse,
                            artifacts: normalizeChartArtifacts(synthesisResult.artifacts),
                            images: extractImages(synthesisResult),
                            reasoning: synthesisReasoning,
                            reasoningWithheld: synthesisResult?.reasoningWithheld === true,
                            reasoningDuration: synthesisResult?.reasoningDuration || null,
                            streamingReasoning: false,
                            streamingTokens: null,
                            citations: synthesisCitations,
                            error: null,
                            fallbackUsed: false,
                            completedAt: Date.now()
                        };
                        assistantMessage.council.statusMessage = null;
                        if (assistantMessage.scrubber) {
                            assistantMessage.scrubber.redactedResponse = synthesisResponse;
                        }
                    } catch (error) {
                        if (isAbortError(error)) {
                            assistantMessage.council.synthesis.status = 'cancelled';
                            assistantMessage.council.synthesis.cancelledAt = Date.now();
                            assistantMessage.council.synthesis.streamingReasoning = false;
                            assistantMessage.council.synthesis.streamingTokens = null;
                            assistantMessage.council.statusMessage = 'Stopped after first opinions.';
                        } else {
                            const errorMessage = buildSafeCouncilErrorMessage(
                                error,
                                'Council synthesis failed.'
                            );
                            assistantMessage.content = canonical.response;
                            assistantMessage.artifacts = normalizeChartArtifacts(canonical.artifacts);
                            assistantMessage.images = canonical.images || null;
                            assistantMessage.model = canonical.responseModel || canonical.model;
                            assistantMessage.citations = canonical.citations || null;
                            assistantMessage.council.synthesis = {
                                model: synthesisEntry.name,
                                modelId: synthesisEntry.id,
                                ...(assistantMessage.council.synthesis.responseModel
                                    ? { responseModel: assistantMessage.council.synthesis.responseModel } : {}),
                                status: 'error',
                                response: '',
                                reasoning: assistantMessage.council.synthesis.reasoning || null,
                                reasoningDuration: assistantMessage.council.synthesis.reasoningDuration || null,
                                streamingReasoning: false,
                                streamingTokens: null,
                                error: errorMessage,
                                fallbackUsed: true,
                                fallbackLabel: canonical.label,
                                fallbackModel: canonical.responseModel || canonical.model,
                                completedAt: Date.now()
                            };
                            assistantMessage.council.errors.push({
                                model: synthesisEntry.name,
                                stage: 'synthesis',
                                message: errorMessage
                            });
                            assistantMessage.council.statusMessage = `Council synthesis failed. Continuing from ${canonical.label}.`;
                            if (assistantMessage.scrubber) {
                                assistantMessage.scrubber.redactedResponse = canonical.response;
                            }
                        }
                    }
                } else if (wasCancelled) {
                    assistantMessage.council.statusMessage = 'Stopped after partial responses.';
                } else {
                    assistantMessage.council.statusMessage = null;
                }
            } else if (stopped.length > 0) {
                // Nothing finished, but something was said: the lane with the
                // most text stands as the turn, exactly as a stopped single
                // chat keeps its partial answer.
                const canonical = [...stopped].sort((a, b) =>
                    String(b.response || '').trim().length - String(a.response || '').trim().length)[0];
                assistantMessage.content = canonical.response || '';
                assistantMessage.artifacts = normalizeChartArtifacts(canonical.artifacts);
                assistantMessage.images = canonical.images || null;
                assistantMessage.model = canonical.responseModel || canonical.model;
                assistantMessage.citations = canonical.citations || null;
                assistantMessage.council.canonicalStage1Label = canonical.label;
                assistantMessage.council.canonicalModel = canonical.responseModel || canonical.model;
                assistantMessage.council.statusMessage = 'Stopped before any model finished.';
                if (assistantMessage.scrubber) {
                    assistantMessage.scrubber.redactedResponse = canonical.response || '';
                }
                if (assistantMessage.council.synthesis) {
                    assistantMessage.council.synthesis.status = 'skipped';
                }
            } else {
                assistantMessage.content = 'All selected models failed to respond.';
                assistantMessage.model = shouldRunSynthesis ? 'Council' : 'Parallel';
                assistantMessage.council.statusMessage = 'No model responses completed.';
                assistantMessage.isLocalOnly = true;
                if (assistantMessage.council.synthesis) {
                    assistantMessage.council.synthesis.status = 'skipped';
                    assistantMessage.council.synthesis.error = 'No model responses completed.';
                }
            }
            assistantMessage.council.currentStage = 'complete';
            assistantMessage.council.completedAt = Date.now();
            assistantMessage.streamingTokens = null;
            assistantMessage.streamingPhase = null;

            await persistProgress(true);
            if (assistantMessage.citations && assistantMessage.citations.length > 0) {
                this.app.enrichCitationsAndUpdateUI(assistantMessage);
            }
            if (completed.length > 0) {
                this.app.triggerPostTurnMemoryExtraction(session);
            }
            return { completed: completed.length === assistantMessage.council.stage1.length
                && completed.length > 0 && !abortController.signal.aborted
                && (!assistantMessage.council.synthesis || assistantMessage.council.synthesis.status === 'complete') };
        } catch (error) {
            finishRequestTiming(abortController?.signal, 'error');
            if (typingId) this.app.removeTypingIndicator(typingId);
            if (isAbortError(error)) {
                if (assistantMessage?.id) {
                    await this.chatDB.deleteMessage(assistantMessage.id);
                    await this.app.refreshSessionConversationSearchText(session, null, { persist: true });
                    await this.app.recomputeSessionCouncilTranscriptHint?.(session);
                    if (this.app.chatArea && this.app.isViewingSession(session.id)) {
                        await this.app.chatArea.render();
                    }
                }
                return;
            }
            console.error(
                'Error running Parallel/Council turn:',
                buildSafeAccessErrorMetadata(error)
            );
            if (userMessage?.id) {
                await this.app.clearSessionTitleGenerationPending(session.id);
            }
            if (assistantMessage) {
                const errorMessage = buildSafeCouncilErrorMessage(error);
                assistantMessage.content = assistantMessage.content || 'Sorry, I encountered an error while processing the selected model request.';
                assistantMessage.council.statusMessage = 'Model request failed.';
                if (Array.isArray(assistantMessage.council?.stage1)) {
                    assistantMessage.council.stage1.forEach((entry) => {
                        if (entry.status === 'pending' || entry.status === 'running' || entry.status === 'waiting') {
                            entry.status = 'error';
                            entry.error = errorMessage;
                        }
                    });
                }
                assistantMessage.council.currentStage = 'complete';
                assistantMessage.council.completedAt = Date.now();
                assistantMessage.streamingTokens = null;
                assistantMessage.streamingPhase = null;
                assistantMessage.isLocalOnly = true;
                await this.saveAndRender(assistantMessage, session);
            } else {
                await this.app.addMessage('assistant', `**Error:** ${error.message}`, { isLocalOnly: true });
            }
        }
    }

    async sendLaneCompletion({
        session,
        entry,
        sanitizedMessages,
        searchEnabled,
        abortController,
        typingId = null,
        hasRetriedAfterCredit = false,
        streamTarget = null
    }) {
        const prepared = await prepareLegacyPdfText(sanitizedMessages, session, { signal: abortController?.signal });
        const processedMessages = this.app.processMessagesWithFiles(prepared, entry.id, session.id);
        return this.sendLaneMessagesCompletion({
            session,
            entry,
            messages: processedMessages,
            searchEnabled,
            abortController,
            typingId,
            hasRetriedAfterCredit,
            streamTarget
        });
    }

    async sendLaneMessagesCompletion({
        session,
        entry,
        messages,
        searchEnabled,
        abortController,
        typingId = null,
        hasRetriedAfterCredit = false,
        streamTarget = null
    }) {
        const laneSession = this.buildLaneSession(session, entry.laneId);
        const timing = requestTiming(abortController?.signal, entry.laneId, entry.id);
        timing?.setVisible(() => !abortController?.signal?.aborted && timingTextVisible(this.app, session.id, streamTarget?.assistantMessage?.id, entry.laneId));
        try {
            if (typeof this.inferenceService.streamCompletion === 'function') {
                try {
                    return await this.streamLaneMessagesCompletion({
                        session,
                        entry,
                        laneSession,
                        messages,
                        searchEnabled,
                        abortController,
                        streamTarget
                    });
                } catch (error) {
                    if (!this.isStreamingUnsupportedError(error)) {
                        throw error;
                    }
                }
            }

            const result = await this.sendLaneMessagesStrictCompletion({
                entry, laneSession, messages, searchEnabled, abortController, requestTiming: timing
            });
            if (extractResponseContent(result)) timing?.answer();
            timing?.outcome(abortController?.signal?.aborted ? 'cancelled' : 'complete');
            return result;
        } catch (error) {
            if (!hasRetriedAfterCredit && this.app.isAccessCreditExhaustedError(error)) {
                try {
                    this.clearLaneAccess(session, entry.laneId);
                    await this.chatDB.saveSession(session);
                    await this.requestLaneAccess(session, entry, typingId, abortController?.signal || null);
                } catch (retryError) {
                    timing?.settle(abortController?.signal?.aborted || isAbortError(retryError) ? 'cancelled' : 'error');
                    throw retryError;
                }
                return this.sendLaneMessagesCompletion({
                    session,
                    entry,
                    messages,
                    searchEnabled,
                    abortController,
                    typingId,
                    hasRetriedAfterCredit: true,
                    streamTarget
                });
            }
            timing?.settle(abortController?.signal?.aborted || isAbortError(error) ? 'cancelled' : 'error');
            throw error;
        }
    }

    isStreamingUnsupportedError(error) {
        const message = typeof error?.message === 'string' ? error.message : '';
        return /streamCompletion|streaming/i.test(message)
            && /not implemented|not supported|does not support/i.test(message);
    }

    async sendLaneMessagesStrictCompletion({
        entry,
        laneSession,
        messages,
        searchEnabled,
        abortController, requestTiming = null
    }) {
        return this.inferenceService.sendCompletionStrict(
            messages,
            entry.id,
            laneSession,
            {
                context: entry.laneId === SYNTHESIS_LANE_ID
                    ? `Council synthesis (${entry.name})`
                    : `Parallel response (${entry.name})`,
                signal: abortController?.signal || null,
                requestTiming,
                searchEnabled,
                reasoningEnabled: this.app.reasoningEnabled,
                reasoningEffort: this.app.reasoningEffort
            }
        );
    }

    restoreStillWorkingDisplays(sessionId) {
        if (!this.app.isViewingSession(sessionId)) return;
        for (const display of this.stalledLaneDisplays?.values() || []) {
            if (display.sessionId === sessionId && !display.signal?.aborted) {
                this.app.chatArea?.setCouncilLaneWorking?.(
                    display.messageId, display.laneId, true, display.since);
            }
        }
    }

    async streamLaneMessagesCompletion({
        session,
        entry,
        laneSession,
        messages,
        searchEnabled,
        abortController,
        streamTarget = null
    }) {
        const laneState = streamTarget?.laneState || null;
        const assistantMessage = streamTarget?.assistantMessage || null;
        const persistProgress = typeof streamTarget?.persistProgress === 'function'
            ? streamTarget.persistProgress
            : null;
        const laneId = entry.laneId || null;
        let content = '';
        let reasoning = '';
        const images = [];
        let streamingTokenCount = 0;
        let reasoningStartTime = null;
        let reasoningEndTime = null;
        let streamOpenedAt = null; // thinking is timed from here (see app.js)
        let firstContentChunk = true;
        let lastPersistAt = 0;
        let lastReportedModel = null;

        const markRunning = () => {
            if (!laneState) return;
            if (laneState.status === 'pending' || laneState.status === 'waiting') {
                laneState.status = 'running';
            }
            laneState.startedAt = laneState.startedAt || Date.now();
        };
        const persistSnapshot = (force = false) => {
            if (!persistProgress) return;
            const now = Date.now();
            if (!force && now - lastPersistAt < SAVE_INTERVAL_MS) return;
            lastPersistAt = now;
            persistProgress();
        };
        const updateContent = () => {
            if (!assistantMessage?.id || !laneId) return;
            if (this.app.chatArea && this.app.isViewingSession(session.id)) {
                this.app.chatArea.updateCouncilLaneContent(assistantMessage.id, laneId, content);
            }
        };
        const updateReasoning = () => {
            if (!assistantMessage?.id || !laneId) return;
            if (this.app.chatArea && this.app.isViewingSession(session.id)) {
                this.app.chatArea.updateCouncilLaneReasoning(assistantMessage.id, laneId, reasoning);
            }
        };
        const updateImages = () => {
            if (!assistantMessage?.id || !laneId) return;
            if (this.app.chatArea && this.app.isViewingSession(session.id)) {
                this.app.chatArea.updateCouncilLaneImages?.(assistantMessage.id, laneId, images);
            }
        };
        // Output can arrive well before the model is done: a sentence before
        // an image, a preamble before a tool call. When the stream goes quiet
        // after output, say the model is still working instead of looking
        // finished. Streaming text needs no label, so it waits for a pause.
        let stillWorkingTimer = null;
        let lastOutputAt = Date.now();
        const displayKey = {}; // Unique to this invocation, including lane regeneration.
        const setWorking = (working) => {
            if (laneState) {
                laneState.stillWorking = working;
                if (working) laneState.stillWorkingSince = lastOutputAt;
                else delete laneState.stillWorkingSince;
            }
            if (!assistantMessage?.id || !laneId) return;
            this.stalledLaneDisplays ??= new Map();
            if (working) this.stalledLaneDisplays.set(displayKey, {
                sessionId: session.id, messageId: assistantMessage.id, laneId,
                since: lastOutputAt, signal: abortController?.signal
            });
            else this.stalledLaneDisplays.delete(displayKey);
            if (this.app.chatArea && this.app.isViewingSession(session.id)) {
                this.app.chatArea.setCouncilLaneWorking?.(assistantMessage.id, laneId, working, lastOutputAt);
            }
        };
        const stopStillWorking = () => {
            if (stillWorkingTimer) {
                clearTimeout(stillWorkingTimer);
                stillWorkingTimer = null;
            }
            if (laneState?.stillWorking) setWorking(false);
        };
        const armStillWorking = () => {
            stopStillWorking();
            lastOutputAt = Date.now();
            stillWorkingTimer = setTimeout(() => {
                stillWorkingTimer = null;
                setWorking(true);
            }, STILL_WORKING_DELAY_MS);
        };
        const addImages = (newImages) => {
            if (typeof this.app.addImagesWithDedup === 'function') {
                this.app.addImagesWithDedup(images, newImages);
            } else {
                images.push(...newImages);
            }
        };
        const updateReasoningDuration = (duration) => {
            if (!assistantMessage?.id || !laneId) return;
            if (this.app.chatArea && this.app.isViewingSession(session.id)) {
                this.app.chatArea.settleCouncilLaneReasoning(assistantMessage.id, laneId, reasoning, duration);
            }
        };

        // Whether the request in flight has shown anything (only one that
        // has not may be resent).
        let attemptOutput = false;
        let tokenData;
        try {
            tokenData = await runWithResend(() => {
                attemptOutput = false;
                return this.inferenceService.streamCompletion(
                messages,
                entry.id,
                laneSession,
                (chunk, imageData) => {
                    markRunning();
                    const newImages = Array.isArray(imageData?.images) ? imageData.images : [];
                    if (!chunk && newImages.length === 0 && !imageData?.toolCallPending) return;
                    attemptOutput = true;
                    if (chunk) {
                        content += chunk;
                        if (laneState) {
                            laneState.response = content;
                            laneState.streamingTokens = Math.ceil(content.length / 4);
                        }
                    }
                    if (newImages.length > 0) {
                        addImages(newImages);
                        if (laneState) {
                            laneState.images = [...images];
                        }
                    }
                    if (firstContentChunk && reasoningStartTime && (reasoning.length > 0 || laneState?.reasoningWithheld)) {
                        firstContentChunk = false;
                        reasoningEndTime = Date.now();
                        const reasoningDuration = reasoningEndTime - reasoningStartTime;
                        if (laneState) {
                            laneState.reasoningDuration = reasoningDuration;
                            laneState.streamingReasoning = false;
                        }
                        if (reasoning.length > 0) updateReasoningDuration(reasoningDuration);
                        else if (this.app.chatArea && this.app.isViewingSession(session.id)) {
                            this.app.chatArea.updateWithheldReasoning?.(assistantMessage.id, false, reasoningDuration, laneId);
                        }
                    }
                    if (chunk) updateContent();
                    if (newImages.length > 0) {
                        updateImages();
                        persistSnapshot(true);
                    }
                    armStillWorking();
                    persistSnapshot();
                },
                (tokenUpdate) => {
                    if (typeof tokenUpdate?.model === 'string' && tokenUpdate.model.trim()) {
                        lastReportedModel = tokenUpdate.model.trim();
                    }
                    if (!tokenUpdate?.modelOnly) {
                        streamingTokenCount = tokenUpdate?.completionTokens || streamingTokenCount || 0;
                    }
                    if (this.updateLaneResponseModel(laneState, tokenUpdate?.model, entry, session)) {
                        if (assistantMessage?.id && laneId && this.app.chatArea && this.app.isViewingSession(session.id)) {
                            this.app.chatArea.updateCouncilLaneModel?.(assistantMessage.id, laneId, laneState.responseModel || laneState.model);
                        }
                        persistSnapshot(true);
                    }
                },
                [],
                searchEnabled,
                abortController,
                () => {
                    streamOpenedAt ??= Date.now();
                    markRunning();
                    persistSnapshot(true);
                },
                (reasoningChunk, meta) => {
                    markRunning();
                    if (meta?.withheld) {
                        // Hidden thinking is output: this request is working,
                        // so a later failure must not be resent.
                        attemptOutput = true;
                        stopStillWorking();
                        reasoningStartTime ??= streamOpenedAt ?? Date.now();
                        reasoningEndTime = null;
                        firstContentChunk = true;
                        if (laneState) {
                            laneState.reasoningWithheld = true;
                            laneState.streamingReasoning = true;
                        }
                        if (this.app.chatArea && this.app.isViewingSession(session.id)) {
                            this.app.chatArea.updateWithheldReasoning?.(assistantMessage.id, true, null, laneId);
                        }
                        persistSnapshot(true);
                        return;
                    }
                    if (!reasoningChunk) return;
                    attemptOutput = true;
                    if (!reasoningStartTime) {
                        reasoningStartTime = streamOpenedAt ?? Date.now();
                    }
                    reasoning += reasoningChunk;
                    // Thinking after an answer segment (tools): settle again at the next content.
                    firstContentChunk = true;
                    reasoningEndTime = null;
                    if (laneState) {
                        laneState.reasoning = reasoning;
                        laneState.streamingReasoning = true;
                    }
                    stopStillWorking();
                    updateReasoning();
                    persistSnapshot();
                },
                this.app.reasoningEnabled,
                this.app.reasoningEffort,
                null,
                health => this.app.setInferenceHealth?.(session.id, `${assistantMessage?.id}-${laneId}`, health, entry.name),
                requestTiming(abortController?.signal, laneId, entry.id),
                this.app.getClientToolOptions?.(entry) || null
            );
            }, {
                signal: abortController?.signal || null,
                outputSeen: () => attemptOutput
            });
        } catch (error) {
            stopStillWorking();
            if (laneState) {
                laneState.streamingReasoning = false;
                laneState.streamingTokens = null;
            }
            if (assistantMessage?.id && laneId && this.app.chatArea && this.app.isViewingSession(session.id)) {
                this.app.chatArea.clearCouncilLaneReasoning?.(assistantMessage.id, laneId, {
                    label: isAbortError(error) ? 'Reasoning stopped' : 'Reasoning interrupted'
                });
            }
            persistSnapshot(true);
            throw error;
        } finally {
            this.stalledLaneDisplays?.delete(displayKey);
            if (stillWorkingTimer) {
                clearTimeout(stillWorkingTimer);
                stillWorkingTimer = null;
            }
            this.app.setInferenceHealth?.(session.id, `${assistantMessage?.id}-${laneId}`, null);
        }

        const chartResult = { content };
        applyChartToolResult(chartResult, tokenData?.toolCalls);
        content = chartResult.content;
        if (laneState) laneState.artifacts = normalizeChartArtifacts(chartResult.artifacts);
        const reportedModel = typeof tokenData.model === 'string' && tokenData.model.trim()
            ? tokenData.model.trim() : lastReportedModel || entry.id;
        stopStillWorking();
        if (laneState) {
            this.updateLaneResponseModel(laneState, reportedModel, entry, session);
            laneState.response = content;
            laneState.images = images.length > 0 ? [...images] : null;
            laneState.reasoning = tokenData.reasoning || reasoning || null;
            laneState.streamingReasoning = false;
            laneState.streamingTokens = null;
            if ((laneState.reasoning || laneState.reasoningWithheld) && reasoningStartTime) {
                const finalReasoningEndTime = reasoningEndTime || Date.now();
                laneState.reasoningDuration = finalReasoningEndTime - reasoningStartTime;
            }
        }
        if (assistantMessage?.id && laneId && laneState?.reasoning && this.app.chatArea && this.app.isViewingSession(session.id)) {
            this.app.chatArea.finalizeCouncilLaneReasoning(
                assistantMessage.id,
                laneId,
                laneState.reasoning,
                laneState.reasoningDuration
            );
        }
        if (assistantMessage?.id && laneId && laneState?.reasoningWithheld && !laneState.reasoning
            && this.app.chatArea && this.app.isViewingSession(session.id)) {
            this.app.chatArea.updateWithheldReasoning?.(assistantMessage.id, false, laneState.reasoningDuration, laneId);
        }
        persistSnapshot(true);

        return {
            content,
            artifacts: normalizeChartArtifacts(chartResult.artifacts),
            totalTokens: tokenData.totalTokens,
            promptTokens: tokenData.promptTokens,
            completionTokens: tokenData.completionTokens || streamingTokenCount || null,
            usage: {
                total_tokens: tokenData.totalTokens,
                prompt_tokens: tokenData.promptTokens,
                completion_tokens: tokenData.completionTokens || streamingTokenCount || null
            },
            model: reportedModel,
            images: images.length > 0 ? [...images] : null,
            reasoning: tokenData.reasoning || reasoning || null,
            reasoningWithheld: laneState?.reasoningWithheld === true,
            reasoningDuration: laneState?.reasoningDuration || null,
            citations: tokenData.citations || null,
            data: {
                choices: [
                    {
                        message: {
                            content,
                            images: images.length > 0 ? [...images] : null,
                            reasoning: tokenData.reasoning || reasoning || null,
                            annotations: tokenData.citations || null
                        }
                    }
                ],
                usage: {
                    total_tokens: tokenData.totalTokens,
                    prompt_tokens: tokenData.promptTokens,
                    completion_tokens: tokenData.completionTokens || streamingTokenCount || null
                }
            }
        };
    }
}
