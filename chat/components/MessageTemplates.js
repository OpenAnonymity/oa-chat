import { annotationIcon } from './sentAnnotations.js';
import { readSentAnnotations } from '../domain/quickAsk.js';
import { isPdfAttachment } from '../domain/pdfContent.js';
/**
 * Message Templates Module
 * Provides pure HTML template functions and shared class constants for message rendering.
 * No DOM manipulation; only generates HTML strings.
 */

import { getProviderIcon } from '../services/providerIcons.js';
import { resolveProvider, resolveProviderFromModelReference } from '../services/providerRegistry.js';
import { citationIconHtml, citationIconUrl } from '../services/citationIcons.js';
import { extractDomain } from '../services/urlMetadata.js';
import { getFileIconSvg } from '../services/fileUtils.js';
import { getStandardizedModelDisplayName } from '../services/modelConfig.js';
import { syncScrollFade } from '../ui/scrollFade.js';
import preferencesStore, { PREF_KEYS } from '../services/preferencesStore.js';
import { renderMemoryConfidenceBadgeHtml } from '../services/memoryRetrievalAssessment.js';
import { getCouncilDisplayState } from '../domain/councilDisplay.js';
import { isReportedModelId } from '../domain/modelSelection.js';
import { buildDetailedPendingIndicator, buildKeptAccessTrace, buildKeptAccessTraceInline } from './PendingIndicator.js';
import { buildStillWorkingLabel, stillWorkingSinceAttribute, startStillWorkingClock } from './stillWorkingClock.js';
import { keptAccessStages } from '../domain/accessTrace.js';
import { parseProviderErrorDiagnostic } from '../domain/providerErrorDiagnostic.js';
import { HTTP_STATUS_NAMES, describeInferenceFailure } from '../domain/inferenceFailure.js';
import { replyHasEnded } from '../domain/messageLifecycle.js';
import { getMessageChartArtifact, getMessageCopyText } from '../domain/chartArtifacts.js';
import { renderMessageCharts, renderChartPlaceholder } from './chartSvg.js';

// In-memory cache for reasoning trace expanded state (persists across session switches)
const reasoningExpandedState = new Set();

// Agent trace default expanded state, backed by preferencesStore
let agentTraceDefaultExpanded = false;
preferencesStore.getPreference(PREF_KEYS.agentTraceExpanded, { defaultValue: false })
    .then(v => { agentTraceDefaultExpanded = !!v; });
preferencesStore.onChange((key, value) => {
    if (key === PREF_KEYS.agentTraceExpanded) agentTraceDefaultExpanded = !!value;
});

const AGENT_TOOL_LABELS = {
    augment_query:   'Adding context to prompt',
    search_memory:   'Searching memory',
    retrieve_file:   'Searching memory',
    read_file:       'Reading memory file',
    list_directory:  'Browsing memory',
    assemble_context:'Assembling answer',
    create_new_file: 'Creating memory file',
    append_memory:   'Updating memory',
    update_memory:   'Rewriting memory file',
};

// Welcome screen configuration
const WELCOME_SHOW_LOGO = false;  // Set to true to show the logo icon
let welcomeContentProvider = null;
let presentationProvider = null;

export function configureMessageTemplateServices(services) {
    welcomeContentProvider = services?.inference || null;
    presentationProvider = services?.presentation || null;
}

// Welcome content is managed by inferenceService.js (single source of truth)
// This getter delegates to inferenceService with a minimal structural fallback
function getWelcomeContent() {
    if (typeof welcomeContentProvider?.getWelcomeContent === 'function') {
        return welcomeContentProvider.getWelcomeContent();
    }
    // Fallback used by prelude before app.js initializes inferenceService.
    return {
        title: 'oa-chat',
        subtitle: 'by [The Open Anonymity Project](https://openanonymity.ai/)',
        content: ''
    };
}

// Shared class constants (copied verbatim from existing markup)
// NOTE: Removed 'fade-in' from wrappers to prevent flash on session switch.
// Animation is added dynamically in appendMessage() for new messages only.
const CLASSES = {
    userWrapper: 'w-full px-2 md:px-3 self-end mb-2',
    userGroup: 'group my-1 flex w-full flex-col gap-2 justify-end items-end relative',
    userBubble: 'py-3 px-4 font-normal message-user max-w-full',
    userContent: 'min-w-0 w-full overflow-hidden break-words',

    assistantWrapper: 'w-full px-2 md:px-3 self-start pb-1',
    assistantGroup: 'group flex w-full flex-col items-start justify-start gap-2',
    assistantHeader: 'flex w-full items-center justify-start gap-2 group',
    assistantAvatar: 'flex items-center justify-center w-6 h-6 flex-shrink-0 rounded-full border border-border/50 shadow bg-muted',
    assistantAvatarText: 'text-xs font-semibold text-foreground',
    assistantModelName: 'text-xs text-foreground font-medium',
    assistantTime: 'text-xs text-muted-foreground opacity-0 group-hover:opacity-100 transition-opacity',
    assistantTokens: 'text-xs text-muted-foreground ml-auto',
    assistantBubble: 'py-3 px-4 font-normal message-assistant w-full flex items-center',
    assistantContent: 'min-w-0 w-full overflow-hidden message-content prose',

    typingWrapper: 'w-full px-2 md:px-3 self-start pb-0',
    typingGroup: 'flex items-center gap-4',
    typingAvatar: 'flex items-center justify-center w-6 h-6 flex-shrink-0 rounded-full border border-border/50 shadow bg-muted p-0.5',
    typingAvatarText: 'text-xs font-semibold',
    typingDots: 'flex gap-1',
    typingDot: 'w-2 h-2 bg-muted-foreground rounded-full animate-pulse',

    emptyStateWrapper: 'text-center text-muted-foreground mt-20 flex flex-col items-center',
    emptyStateIcon: 'w-16 h-16 mb-4 opacity-40',
    emptyStateTitle: 'text-lg',
    emptyStateSubtitle: 'text-sm mt-2',
};

/**
 * Escapes HTML special characters in text.
 * @param {string} text - The text to escape
 * @returns {string} HTML-safe text
 */
function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
}

function renderTaggedPromptInline(text) {
    let html = escapeHtml(text || '');
    html = html.replace(
        /\[\[user_data\]\]([\s\S]*?)\[\[\/user_data\]\]/g,
        '<mark class="user-data-highlight">$1</mark>'
    );
    html = html.replace(/\[\[user_data\]\]/g, '');
    html = html.replace(/\[\[\/user_data\]\]/g, '');
    html = html.replace(/\n/g, '<br>');
    return html;
}

function escapeHtmlAttribute(text) {
    return String(text)
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/\n/g, '&#10;');
}

function normalizePendingPhase(phase) {
    if (phase === 'preparing-access' || phase === 'thinking' || phase === 'reloading-tickets') return phase;
    return phase === 'requesting-key' || phase === 'waiting'
        ? 'requesting-key'
        : 'waiting-response';
}

function formatPendingTimestamp(timestamp) {
    return new Date(timestamp).toLocaleTimeString('en-US', {
        hour12: false,
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
    });
}

export function getPendingIndicatorLabel(phase, progress = null) {
    const normalizedPhase = normalizePendingPhase(phase);
    if (normalizedPhase === 'thinking') return 'Thinking...';
    if (normalizedPhase === 'reloading-tickets') return 'Reloading tickets…';
    return normalizedPhase === 'waiting-response'
        ? 'Waiting for response'
        : 'Requesting ephemeral key';
}

function buildPendingIndicatorContent(phase = 'requesting-key', progress = null, traceId = '') {
    const normalizedPhase = normalizePendingPhase(phase);
    const presentation = presentationProvider?.getPendingPresentation?.(normalizedPhase, progress);
    if (presentation) {
        return buildDetailedPendingIndicator(presentation, { phase: normalizedPhase, traceId });
    }
    const shimmerClass = ' pending-response-streaming';
    const label = getPendingIndicatorLabel(normalizedPhase, progress);
    return `
        <div class="pending-response-line">
            <span class="pending-response-label${shimmerClass}">${escapeHtml(label)}</span>
        </div>
    `;
}

function formatAgentTraceResult(result) {
    if (!result) return '';
    if (result === '[terminal]') return 'done';

    try {
        const parsed = JSON.parse(result);
        if (parsed?.error) return `error: ${parsed.error}`;
        if (Array.isArray(parsed)) return `${parsed.length} items`;
        if (Array.isArray(parsed?.files)) return `${parsed.files.length} files`;
        if (typeof parsed?.content === 'string') return parsed.content.length > 72
            ? `${parsed.content.slice(0, 69)}...`
            : parsed.content;
        if (typeof parsed === 'object' && parsed) {
            const summary = JSON.stringify(parsed);
            return summary.length > 72 ? `${summary.slice(0, 69)}...` : summary;
        }
    } catch {
        // Fall through to plain-string formatting.
    }

    return result.length > 72 ? `${result.slice(0, 69)}...` : result;
}

function buildAgentTrace(trace, messageId, isStreaming = false) {
    const steps = Array.isArray(trace) ? trace : [];
    if (steps.length === 0 && !isStreaming) return '';

    const contentId = `agent-trace-content-${messageId}`;
    const toggleId = `agent-trace-toggle-${messageId}`;
    const isExpanded = agentTraceDefaultExpanded;

    const toolCount = steps.filter((step) => step?.type === 'tool_call').length;
    const lastStep = steps[steps.length - 1];
    const activeToolStep = isStreaming
        ? [...steps].reverse().find((step) => step?.type === 'tool_call' && step.state === 'started' && step.tool)
        : null;
    let subtitle = toolCount > 0
        ? `${toolCount} tool${toolCount === 1 ? '' : 's'} used`
        : 'Memory review ready';

    if (isStreaming) {
        if (activeToolStep?.tool) {
            subtitle = `${AGENT_TOOL_LABELS[activeToolStep.tool] || activeToolStep.tool}...`;
        } else if (lastStep?.type === 'phase' && lastStep.label) {
            subtitle = lastStep.label;
        } else if (lastStep?.type === 'reasoning') {
            subtitle = 'Thinking...';
        } else if (lastStep?.type === 'model_text') {
            subtitle = 'Drafting prompt...';
        } else {
            subtitle = 'Thinking...';
        }
    }

    const stepHtml = steps.map((step, index) => {
        const isLatest = index === steps.length - 1 && isStreaming;
        if (step?.type === 'tool_call') {
            const isRunning = step.state === 'started';
            const argsStr = step.args
                ? Object.entries(step.args)
                    .map(([key, value]) => `${key}: ${typeof value === 'string' ? `"${value}"` : JSON.stringify(value)}`)
                    .join(', ')
                : '';
            const resultStr = isRunning
                ? ''
                : formatAgentTraceResult(step.result || '');
            return `
                <div class="agent-step agent-step-tool${isLatest ? ' is-latest' : ''}${isRunning ? ' is-running' : ''}">
                    <span class="agent-step-name">${escapeHtml(AGENT_TOOL_LABELS[step.tool] || step.tool || 'tool')}</span>
                    ${argsStr ? `<span class="agent-step-args">(${escapeHtml(argsStr)})</span>` : ''}
                    ${resultStr ? `<span class="agent-step-result">${escapeHtml(resultStr)}</span>` : ''}
                </div>
            `;
        }
        if (step?.type === 'reasoning') {
            const text = typeof step.text === 'string' ? step.text.trim() : '';
            if (!text) return '';
            return `
                <div class="agent-step agent-step-thinking${isLatest ? ' is-latest' : ''}">
                    <span class="agent-step-thinking-text">${escapeHtml(text)}</span>
                </div>
            `;
        }
        if (step?.type === 'model_text') {
            const text = typeof step.text === 'string' ? step.text.trim() : '';
            if (!text) return '';
            return `
                <div class="agent-step agent-step-thinking${isLatest ? ' is-latest' : ''}">
                    <span class="agent-step-thinking-text">${escapeHtml(text)}</span>
                </div>
            `;
        }
        const label = typeof step?.label === 'string' ? step.label.trim() : '';
        if (!label) return '';
        return `
            <div class="agent-step agent-step-phase${isLatest ? ' is-latest' : ''}">
                <span class="agent-step-phase-label">${escapeHtml(label)}</span>
            </div>
        `;
    }).join('');

    return `
        <div class="reasoning-trace w-full">
            <button
                class="reasoning-toggle ${isStreaming ? 'flex w-full' : 'inline-flex'} items-center gap-2 px-2 py-1 text-left hover:bg-slate-2 rounded transition-colors"
                id="${toggleId}"
                onclick="window.toggleAgentTrace('${messageId}')"
            >
                <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor" class="w-3.5 h-3.5 text-muted-foreground flex-shrink-0">
                    <path stroke-linecap="round" stroke-linejoin="round" d="M9.813 15.904 9 18.75l-.813-2.846a4.5 4.5 0 0 0-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 0 0 3.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 0 0 3.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 0 0-3.09 3.09Z" />
                </svg>
                <span class="text-xs text-muted-foreground ${isStreaming ? 'flex-1 truncate reasoning-subtitle-streaming' : ''}">${escapeHtmlAttribute(subtitle)}</span>
                <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor" class="w-3.5 h-3.5 text-muted-foreground reasoning-chevron transition-transform flex-shrink-0" ${isExpanded ? 'style="transform: rotate(180deg)"' : ''}>
                    <path stroke-linecap="round" stroke-linejoin="round" d="m19.5 8.25-7.5 7.5-7.5-7.5" />
                </svg>
            </button>
            <div class="reasoning-body" data-open="${isExpanded ? 'true' : 'false'}">
            <div class="agent-trace-content reasoning-content text-xs text-muted-foreground overflow-auto" id="${contentId}">
                ${stepHtml}
            </div>
            </div>
        </div>
    `;
}

export const RAW_CLIPBOARD_ATTRIBUTE_ENABLED = (() => {
    if (typeof navigator === 'undefined') return false;
    const ua = navigator.userAgent || '';
    const isSafari = /Safari/i.test(ua) && !/Chrome|Chromium|Edg|OPR|CriOS|FxiOS|SamsungBrowser/i.test(ua);
    return isSafari;
})();

function getRawContentAttribute(content) {
    if (!RAW_CLIPBOARD_ATTRIBUTE_ENABLED) return '';
    return ` data-raw-content="${escapeHtmlAttribute(content || '')}"`;
}

/**
 * Allowlist URL sanitizer for link/image attributes.
 */
function sanitizeUrl(url, options = {}) {
    if (!url || typeof url !== 'string') return null;
    const trimmed = url.trim();
    if (!trimmed) return null;

    const {
        allowRelative = true,
        allowHash = true,
        allowMailto = true,
        allowTel = true,
        allowData = false,
        allowBlob = false
    } = options;

    const lower = trimmed.toLowerCase();
    const normalized = lower.replace(/[\u0000-\u001f\u007f\s]+/g, '');

    if (allowHash && trimmed.startsWith('#')) return trimmed;
    if (allowRelative && (trimmed.startsWith('/') || trimmed.startsWith('./') || trimmed.startsWith('../'))) {
        return trimmed;
    }
    if (allowMailto && normalized.startsWith('mailto:')) return trimmed;
    if (allowTel && normalized.startsWith('tel:')) return trimmed;
    if (allowData && normalized.startsWith('data:')) return trimmed;
    if (allowBlob && normalized.startsWith('blob:')) return trimmed;
    if (normalized.startsWith('http://') || normalized.startsWith('https://')) return trimmed;

    return null;
}

/**
 * Builds HTML for generated images in a message.
 * @param {Array} images - Array of image objects with type and image_url
 * @returns {string} HTML string for image display
 */
let generatedImageSequence = 0;

function buildGeneratedImages(images) {
    if (!images || images.length === 0) return '';

    // Filter out imported thumbnails - they're rendered separately
    const generatedImages = images.filter(img => img.type === 'image_url');
    if (generatedImages.length === 0) return '';

    let imagesHtml = generatedImages.map((image, index) => {
        if (image.image_url?.url) {
            const safeUrl = sanitizeUrl(image.image_url.url, { allowData: true, allowBlob: true, allowHash: false, allowMailto: false, allowTel: false });
            if (!safeUrl) return '';
            // Unique per render: Parallel lanes render their images in the
            // same tick, and a shared id would expand the wrong lane's image.
            generatedImageSequence += 1;
            const imageId = `image-${Date.now()}-${generatedImageSequence}-${index}`;
            return `
                <div class="relative inline-block max-w-full">
                    <img
                        src="${escapeHtmlAttribute(safeUrl)}"
                        alt="Generated image"
                        class="w-full max-w-xl max-h-96 rounded-lg border object-contain cursor-pointer hover:opacity-95 transition-opacity"
                        data-image-id="${escapeHtmlAttribute(imageId)}"
                        onclick="window.expandImage('${imageId}')"
                    />
                    <button
                        class="absolute bottom-2 right-2 inline-flex items-center justify-center whitespace-nowrap rounded-md font-medium transition-colors bg-white/90 hover:bg-white text-gray-700 shadow-lg border border-gray-200 p-1.5"
                        aria-label="Expand image"
                        onclick="event.stopPropagation(); window.expandImage('${imageId}')"
                    >
                        <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor" class="w-4 h-4">
                            <path stroke-linecap="round" stroke-linejoin="round" d="M3.75 3.75v4.5m0-4.5h4.5m-4.5 0L9 9M3.75 20.25v-4.5m0 4.5h4.5m-4.5 0L9 15M20.25 3.75h-4.5m4.5 0v4.5m0-4.5L15 9m5.25 11.25h-4.5m4.5 0v-4.5m0 4.5L15 15" />
                        </svg>
                    </button>
                </div>
            `;
        }
        return '';
    }).join('');

    return imagesHtml || '';
}

/**
 * Builds HTML for imported thumbnail images (e.g., from ChatGPT exports).
 * Renders as a horizontal scrollable row of small thumbnails.
 * @param {Array} images - Array of image objects with type 'imported_thumbnail'
 * @returns {string} HTML string for thumbnail display
 */
function buildImportedThumbnails(images) {
    if (!images || images.length === 0) return '';

    const thumbnails = images.filter(img => img.type === 'imported_thumbnail');
    if (thumbnails.length === 0) return '';

    const thumbsHtml = thumbnails.map((image, index) => {
        const thumbUrl = image.thumbnail_url || image.full_url;
        const fullUrl = image.full_url || image.thumbnail_url;
        const sourceUrl = image.source_url || fullUrl;
        const title = image.title || 'Image';
        const imageId = `imported-thumb-${Date.now()}-${index}`;
        const safeThumbUrl = sanitizeUrl(thumbUrl, { allowData: true, allowBlob: true, allowMailto: false, allowTel: false, allowHash: false });
        if (!safeThumbUrl) return '';
        const safeSourceUrl = sanitizeUrl(sourceUrl, { allowData: false, allowBlob: false });
        const linkHref = safeSourceUrl || '#';
        const linkExtras = safeSourceUrl ? ' target="_blank" rel="noopener noreferrer"' : ' aria-disabled="true"';

        return `
            <a href="${escapeHtmlAttribute(linkHref)}"${linkExtras}
               class="imported-thumbnail-card flex-shrink-0 group"
               title="${escapeHtmlAttribute(title)}">
                <img
                    src="${escapeHtmlAttribute(safeThumbUrl)}"
                    alt="${escapeHtmlAttribute(title)}"
                    class="w-32 h-24 rounded-lg border border-border object-cover bg-muted hover:opacity-90 transition-opacity"
                    data-image-id="${escapeHtmlAttribute(imageId)}"
                    loading="lazy"
                    onerror="this.parentElement.style.display='none';"
                />
            </a>
        `;
    }).join('');

    return `
        <div class="imported-thumbnails-row flex gap-2 overflow-x-auto pb-2 mb-2 scrollbar-thin">
            ${thumbsHtml}
        </div>
    `;
}

/**
 * Builds HTML for file attachments in a message.
 * @param {Array} files - Array of file objects with name, type, size, dataUrl
 * @returns {string} HTML string for file previews
 */
function buildFileAttachments(files) {
    if (!files || files.length === 0) return '';

    const fileCards = files.map((file, index) => {
        const fileSize = formatAttachmentSize(file.size);

        const isImage = (file.type || '').startsWith('image/');
        let iconOrPreview = '';
        // Use data attributes for actions so rendering stays HTML-only.
        let attachmentAttrs = '';
        let interactiveClass = '';

        if (isImage && file.dataUrl) {
            const imageId = `uploaded-image-${Date.now()}-${index}`;
            const safeDataUrl = sanitizeUrl(file.dataUrl, { allowData: true, allowBlob: true, allowMailto: false, allowTel: false, allowHash: false });
            if (safeDataUrl) {
                attachmentAttrs = `data-attachment-action="expand-image" data-image-id="${escapeHtmlAttribute(imageId)}"`;
                interactiveClass = 'cursor-pointer';
            }
            iconOrPreview = `
                <img
                    src="${escapeHtmlAttribute(safeDataUrl || '')}"
                    class="w-full h-full object-cover hover:opacity-90 transition-opacity"
                    alt="${escapeHtmlAttribute(file.name)}"
                    data-image-id="${escapeHtmlAttribute(imageId)}"
                >
            `;
        } else {
            const detectedType = file.detectedType || '';
            const fileMimeType = file.type || '';
            const isPdf = detectedType === 'pdf' || fileMimeType === 'application/pdf';
            const isDocx = detectedType === 'docx' || /\.docx$/i.test(file.name || '');
            const isAudio = detectedType === 'audio' || fileMimeType.startsWith('audio/');

            // Check if file is text-based by MIME type or common code file extensions
            const isText = detectedType === 'text' ||
                          fileMimeType.startsWith('text/') ||
                          fileMimeType.includes('json') ||
                          fileMimeType.includes('javascript') ||
                          fileMimeType.includes('xml') ||
                          fileMimeType.includes('sh') ||
                          fileMimeType.includes('yaml') ||
                          fileMimeType.includes('toml') ||
                          // Also check by file extension for code files that might have generic MIME types
                          /\.(go|py|js|ts|jsx|tsx|java|c|cpp|h|hpp|cs|rb|php|swift|kt|rs|scala|r|m|mm|sql|sh|bash|zsh|pl|lua|vim|el|clj|ex|exs|erl|hrl|hs|lhs|ml|mli|fs|fsx|fsi|v|sv|svh|vhd|vhdl|tcl|awk|sed|diff|patch|md|markdown|rst|tex|bib|csv|tsv|txt|log|cfg|conf|ini|toml|yaml|yml|xml|html|css|scss|sass|less|json|jsonl|proto|thrift)$/i.test(file.name);

            let fileTypeForIcon = null;
            if (isPdf) fileTypeForIcon = 'pdf';
            else if (isDocx) fileTypeForIcon = 'docx';
            else if (isAudio) fileTypeForIcon = 'audio';
            else if (isText) fileTypeForIcon = 'text';

            iconOrPreview = getFileIconSvg(fileTypeForIcon, fileMimeType, 'w-6 h-6');

            // For non-images, trigger download by creating a link from dataUrl
            if (file.dataUrl) {
                const safeDataUrl = sanitizeUrl(file.dataUrl, { allowData: true, allowBlob: true, allowMailto: false, allowTel: false, allowHash: false });
                if (safeDataUrl) {
                    attachmentAttrs = `data-attachment-action="download" data-download-url="${escapeHtmlAttribute(safeDataUrl)}" data-download-name="${escapeHtmlAttribute(file.name)}"`;
                    interactiveClass = 'cursor-pointer';
                }
            }
        }

        return `
            <div class="file-attachment-card group relative flex items-center p-2 gap-3 rounded-xl w-auto max-w-[240px] transition-all select-none overflow-hidden shadow-sm backdrop-blur-sm ${interactiveClass}" ${attachmentAttrs}>
                <!-- Icon/Preview Container -->
                <div class="file-attachment-icon flex-shrink-0 w-10 h-10 rounded-lg overflow-hidden flex items-center justify-center shadow-sm">
                    ${iconOrPreview}
                </div>

                <!-- Text Info -->
                <div class="flex flex-col min-w-0 pr-2">
                    <span class="text-xs font-medium truncate leading-tight" title="${escapeHtmlAttribute(file.name)}">
                        ${escapeHtml(file.name)}
                    </span>
                    <span class="text-[10px] opacity-70 truncate">
                        ${fileSize}
                    </span>
                </div>
            </div>
        `;
    }).join('');

    return `<div class="flex flex-wrap gap-3 mb-2">${fileCards}</div>`;
}

function formatAttachmentSize(size) {
    const numericSize = Number(size || 0);
    if (numericSize <= 0) return '0 KB';
    return numericSize > 1024 * 1024
        ? `${(numericSize / (1024 * 1024)).toFixed(1)} MB`
        : `${(numericSize / 1024).toFixed(1)} KB`;
}

function buildEditableFileAttachments(files, messageId) {
    const safeMessageId = escapeHtmlAttribute(messageId);
    if (!files || files.length === 0) {
        return '';
    }

    const fileCards = files.map((file, index) => {
        const fileMimeType = file.type || '';
        const detectedType = file.detectedType || '';
        const isImage = fileMimeType.startsWith('image/') || detectedType === 'image';
        const isPdf = detectedType === 'pdf' || fileMimeType === 'application/pdf';
        const isDocx = detectedType === 'docx' || /\.docx$/i.test(file.name || '');
        const isAudio = detectedType === 'audio' || fileMimeType.startsWith('audio/');
        const isText = detectedType === 'text' ||
            fileMimeType.startsWith('text/') ||
            fileMimeType.includes('json') ||
            fileMimeType.includes('javascript') ||
            fileMimeType.includes('xml') ||
            fileMimeType.includes('yaml') ||
            fileMimeType.includes('toml');

        let iconOrPreview = '';
        if (isImage && file.dataUrl) {
            const safeDataUrl = sanitizeUrl(file.dataUrl, { allowData: true, allowBlob: true, allowMailto: false, allowTel: false, allowHash: false });
            iconOrPreview = `
                <img
                    src="${escapeHtmlAttribute(safeDataUrl || '')}"
                    class="w-full h-full object-cover"
                    alt="${escapeHtmlAttribute(file.name || 'Attachment')}"
                >
            `;
        } else {
            let fileTypeForIcon = null;
            if (isPdf) fileTypeForIcon = 'pdf';
            else if (isDocx) fileTypeForIcon = 'docx';
            else if (isAudio) fileTypeForIcon = 'audio';
            else if (isText) fileTypeForIcon = 'text';
            iconOrPreview = getFileIconSvg(fileTypeForIcon, fileMimeType, 'w-6 h-6');
        }

        return `
            <div class="group relative flex items-center p-2 gap-3 rounded-xl w-auto max-w-[240px] transition-all select-none overflow-hidden shadow-sm bg-muted/30 border border-border/70">
                <div class="flex-shrink-0 w-10 h-10 rounded-lg overflow-hidden flex items-center justify-center bg-background border border-border/50 shadow-sm">
                    ${iconOrPreview}
                </div>
                <div class="flex flex-col min-w-0 pr-6">
                    <span class="text-xs font-medium truncate leading-tight" title="${escapeHtmlAttribute(file.name || 'Attachment')}">
                        ${escapeHtml(file.name || 'Attachment')}
                    </span>
                    <span class="text-[10px] text-muted-foreground truncate">
                        ${formatAttachmentSize(file.size)}
                    </span>
                </div>
                <button
                    type="button"
                    class="remove-edit-attachment-btn absolute top-1.5 right-1.5 p-1 rounded-full text-muted-foreground/70 hover:text-destructive hover:bg-destructive/10 transition-all opacity-100 md:opacity-0 md:group-hover:opacity-100"
                    data-message-id="${safeMessageId}"
                    data-attachment-index="${index}"
                    aria-label="Remove ${escapeHtmlAttribute(file.name || 'attachment')}"
                >
                    <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2.5" stroke="currentColor" class="w-3 h-3">
                        <path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12" />
                    </svg>
                </button>
            </div>
        `;
    }).join('');

    return `<div class="edit-attachments-row mb-3 flex flex-wrap gap-3">${fileCards}</div>`;
}

// Threshold for collapsing long user messages (in characters)
const USER_MESSAGE_COLLAPSE_THRESHOLD = 560;

/**
 * Builds HTML for a user message bubble.
 * @param {Object} message - Message object with id, content, etc.
 * @param {Object} options - Template options
 * @param {boolean} options.isEditing - Whether this message is in edit mode
 * @returns {string} HTML string
 */
function buildUserMessage(message, options = {}) {
    const fileAttachments = buildFileAttachments(message.files);
    const pdfSessionAttribute = message.sessionId && !message.isLocalOnly && Array.isArray(message.files) && message.files.some(isPdfAttachment)
        ? ` data-pdf-session="${escapeHtmlAttribute(message.sessionId)}"` : '';
    const { isEditing = false } = options;

    // If in edit mode, show the edit form instead of the static message
    if (isEditing) {
        const editFiles = Array.isArray(options.editFiles) ? options.editFiles : (message.files || []);
        const editContent = typeof options.editContent === 'string' ? options.editContent : (message.content || '');
        const editAttachments = buildEditableFileAttachments(editFiles, message.id);
        const attachmentCount = editFiles.length;
        const attachmentLabel = `${attachmentCount} attachment${attachmentCount === 1 ? '' : 's'}`;
        const safeMessageId = escapeHtmlAttribute(message.id);
        const isParallelEdit = options.editParallelEnabled === true;
        const primaryModelName = options.editPrimaryModelName || 'Primary model';
        const secondaryModelName = options.editSecondaryModelName || 'Secondary model';
        const editSecondaryModelChip = isParallelEdit ? `
                                    <button
                                        id="edit-secondary-model-picker-btn"
                                        class="edit-secondary-model-picker-btn edit-prompt-model-chip btn-ghost-hover inline-flex items-center justify-center rounded-md text-xs font-medium transition-colors focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50 border border-input h-7 px-2 gap-1.5 min-w-0"
                                        data-message-id="${safeMessageId}"
                                        data-edit-model-lane="secondary"
                                        title="${escapeHtmlAttribute(secondaryModelName)}"
                                        aria-label="Secondary model: ${escapeHtmlAttribute(secondaryModelName)}"
                                    >
                                        <div class="flex items-center justify-center w-5 h-5 flex-shrink-0 rounded-full border border-border/50 bg-muted">
                                            <span class="text-[10px] font-semibold">...</span>
                                        </div>
                                        <span class="model-name-container min-w-0 truncate">${escapeHtml(secondaryModelName)}</span>
                                    </button>
        ` : '';
        return `
            <div class="${CLASSES.userWrapper}"${pdfSessionAttribute} data-message-id="${safeMessageId}"${getRawContentAttribute(message.content)}>
                <div class="${CLASSES.userGroup}">
                    <div class="edit-prompt-form w-full">
                        <div class="edit-prompt-input-card rounded-lg border border-border bg-background p-1.5 shadow-sm">
                            ${editAttachments}
                            <div class="relative w-full flex flex-col">
                                <textarea
                                    class="edit-prompt-textarea w-full flex-1 min-w-0 bg-transparent text-sm leading-6 text-foreground placeholder:text-muted-foreground resize-y overflow-y-auto overflow-x-hidden focus:outline-none px-3 py-2 border-0"
                                    rows="3"
                                    data-message-id="${safeMessageId}"
                                >${escapeHtml(editContent)}</textarea>
                            </div>
                            <div class="flex items-center justify-between gap-2 pt-1.5">
                                <div class="edit-prompt-toolbar-left flex min-w-0 items-center gap-1">
                                    <div class="edit-prompt-model-group" aria-label="${isParallelEdit ? 'Models for Parallel regeneration' : 'Model for regeneration'}">
                                        <button
                                            id="edit-model-picker-btn"
                                            class="edit-model-picker-btn edit-primary-model-picker-btn edit-prompt-model-chip btn-ghost-hover inline-flex items-center justify-center rounded-md text-xs font-medium transition-colors focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50 border border-input h-7 px-2 gap-1.5 min-w-0"
                                            data-message-id="${safeMessageId}"
                                            data-edit-model-lane="primary"
                                            title="${escapeHtmlAttribute(primaryModelName)}"
                                            aria-label="Primary model: ${escapeHtmlAttribute(primaryModelName)}"
                                        >
                                            <!-- Content will be populated by ChatArea.updateEditModelPickerButton -->
                                            <div class="flex items-center justify-center w-5 h-5 flex-shrink-0 rounded-full border border-border/50 bg-muted">
                                                <span class="text-[10px] font-semibold">...</span>
                                            </div>
                                            <span class="model-name-container min-w-0 truncate">${escapeHtml(primaryModelName)}</span>
                                        </button>
                                        ${editSecondaryModelChip}
                                    </div>
                                    <input
                                        type="file"
                                        class="edit-file-input hidden"
                                        data-message-id="${safeMessageId}"
                                        accept="image/*,.pdf,.docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document,audio/*"
                                        multiple
                                    >
                                    <button
                                        type="button"
                                        class="edit-add-files-btn inline-flex items-center justify-center rounded-md transition-colors hover-highlight text-muted-foreground hover:text-foreground h-7 w-7 relative"
                                        data-message-id="${safeMessageId}"
                                        aria-label="Attach files"
                                        data-tooltip="Attach files"
                                        data-tooltip-position="top"
                                    >
                                        <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor" class="w-4 h-4">
                                            <path stroke-linecap="round" stroke-linejoin="round" d="M18.375 12.739l-7.693 7.693a4.5 4.5 0 0 1-6.364-6.364l10.94-10.94A3 3 0 1 1 19.5 7.372L8.552 18.32m.009-.01l-.01.01m5.699-9.941l-7.81 7.81a1.5 1.5 0 0 0 2.112 2.13" />
                                        </svg>
                                        ${attachmentCount > 0 ? `<span class="absolute -top-1 -right-1 w-4 h-4 bg-green-600 text-white text-[10px] font-bold rounded-full flex items-center justify-center">${attachmentCount}</span>` : ''}
                                    </button>
                                    <button
                                        type="button"
                                        class="edit-add-files-label min-w-0 truncate bg-transparent px-1 text-left text-[11px] text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none"
                                        data-message-id="${safeMessageId}"
                                        data-tooltip="Attach files"
                                        data-tooltip-position="top"
                                    >${attachmentLabel}</button>
                                </div>
                                <div class="flex items-center gap-2">
                                    <button
                                        class="cancel-edit-btn group inline-flex items-center justify-center gap-2 rounded-md text-xs font-medium transition-colors hover-highlight text-muted-foreground hover:text-foreground px-3 py-1.5 border border-transparent"
                                        data-message-id="${safeMessageId}"
                                    >
                                        <span>Cancel</span>
                                        <kbd class="pointer-events-none inline-flex h-4 select-none items-center gap-1 rounded border border-border bg-muted px-1 font-mono text-[10px] font-medium opacity-100">Esc</kbd>
                                    </button>
                                    <button
                                        class="confirm-edit-btn group inline-flex items-center justify-center gap-2 rounded-md text-xs font-medium transition-colors border border-border px-3 py-1.5 shadow-sm"
                                        data-message-id="${safeMessageId}"
                                    >
                                        <span>Save</span>
                                        <span class="flex items-center gap-0.5 text-muted-foreground pointer-events-none text-xs">
                                            <span class="opacity-60">⌘</span>
                                            <span class="opacity-60">↵</span>
                                        </span>
                                    </button>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        `;
    }

    const annotation = readSentAnnotations(message.content, message.annotationLayout);
    const displayText = annotation ? annotation.text : message.content;
    const annotationQuote = (note, index) => {
        const source = message.annotationSources?.[index];
        const quote = escapeHtml(note.quote);
        if (!source?.messageId || typeof source.messageId !== 'string' ||
            !Number.isSafeInteger(source.offset) || source.offset < 0 ||
            !Number.isSafeInteger(source.length) || source.length < 1) return quote;
        const lane = typeof source.laneId === 'string' ? ` data-lane="${escapeHtmlAttribute(source.laneId)}"` : '';
        return `<button type="button" class="sent-annotation-source" title="Show original passage"
            data-source-message="${escapeHtmlAttribute(source.messageId)}" data-offset="${source.offset}"
            data-length="${source.length}"${lane}>${quote}</button>`;
    };
    const sentChip = annotation ? `
        <details class="sent-annotations">
            <summary>${annotationIcon}${annotation.notes.length} annotation${annotation.notes.length === 1 ? '' : 's'}</summary>
            <ol>${annotation.notes.map((note, index) => `
                <li tabindex="-1" id="sent-note-${escapeHtmlAttribute(message.id)}-${index + 1}" data-annotation-number="${index + 1}">
                    <blockquote>${annotationQuote(note, index)}</blockquote>
                    ${note.comment ? `<p>${escapeHtml(note.comment)}</p>` : ''}
                </li>`).join('')}</ol>
        </details>` : '';

    // Check if message is long enough to collapse
    // For scrubber messages, use max of original and redacted lengths to ensure button visibility is consistent
    const isLongMessage = message.scrubber
        ? Math.max(message.scrubber.original?.length || 0, message.scrubber.redacted?.length || 0) > USER_MESSAGE_COLLAPSE_THRESHOLD
        : displayText && displayText.length > USER_MESSAGE_COLLAPSE_THRESHOLD;
    // Use persisted isCollapsed state for scrubber messages (defaults to collapsed)
    const isCollapsed = message.scrubber?.isCollapsed !== false;
    const collapsibleClass = isLongMessage ? `user-message-collapsible ${isCollapsed ? 'collapsed' : ''}` : '';
    const showMoreBtnText = isCollapsed ? 'Show more' : 'Show less';
    const showMoreBtn = isLongMessage ? `
        <button class="user-message-show-more" data-message-id="${message.id}">${showMoreBtnText}</button>
    ` : '';

    // Add scrubber-togglable class for messages with scrubber
    const hasScrubber = message.scrubber;
    const scrubberTogglableClass = hasScrubber ? 'scrubber-togglable' : '';
    // Height-lock is DISABLED when user has expanded content via "Show more" (isCollapsed === false)
    // When collapsed, CSS truncation handles sizing. When expanded, user wants to see FULL content.
    // Height-lock was for scrubber toggle stability, but persisted isCollapsed now handles that.
    const heightLockedClass = '';
    const lockedHeightStyle = '';

    // Normal display mode with action buttons (shown on hover)
    return `
        <div class="${CLASSES.userWrapper}"${pdfSessionAttribute} data-message-id="${message.id}"${getRawContentAttribute(message.content)}>
            <div class="${CLASSES.userGroup}">
                ${sentChip}
                ${annotation && !displayText && !fileAttachments ? '' : `<div class="${CLASSES.userBubble} ${scrubberTogglableClass} ${heightLockedClass}" style="${lockedHeightStyle}">
                    <div class="${CLASSES.userContent} ${collapsibleClass}">
                        ${fileAttachments}
                        <p class="mb-0">${escapeHtml(displayText)}</p>
                    </div>
                    ${showMoreBtn}
                </div>`}
                <div class="message-user-actions absolute top-full right-0 mt-1 flex items-center gap-1 z-10">
                    ${message.scrubber ? `
                    <button
                        class="toggle-scrubber-btn message-action-btn flex items-center justify-center w-7 h-7 rounded-md transition-colors hover:bg-muted/80 text-muted-foreground hover:text-foreground ${message.scrubber.showingOriginal ? 'bg-muted/60' : ''}"
                        data-message-id="${message.id}"
                        aria-label="${message.scrubber.showingOriginal ? 'Show anonymized' : 'Show original'}"
                        data-tooltip="${message.scrubber.showingOriginal ? 'Show anonymized' : 'Show original'}"
                    >
                        <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor" class="w-4 h-4">
                            ${message.scrubber.showingOriginal
                                ? '<path stroke-linecap="round" stroke-linejoin="round" d="M3.98 8.223A10.477 10.477 0 0 0 1.934 12C3.226 16.338 7.244 19.5 12 19.5c.993 0 1.953-.138 2.863-.395M6.228 6.228A10.451 10.451 0 0 1 12 4.5c4.756 0 8.773 3.162 10.065 7.498a10.522 10.522 0 0 1-4.293 5.774M6.228 6.228 3 3m3.228 3.228 3.65 3.65m7.894 7.894L21 21m-3.228-3.228-3.65-3.65m0 0a3 3 0 1 0-4.243-4.243m4.242 4.242L9.88 9.88" />'
                                : '<path stroke-linecap="round" stroke-linejoin="round" d="M2.036 12.322a1.012 1.012 0 0 1 0-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178Z" /><path stroke-linecap="round" stroke-linejoin="round" d="M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z" />'
                            }
                        </svg>
                    </button>
                    ` : ''}
                    <button
                        class="resend-prompt-btn message-action-btn flex items-center justify-center w-7 h-7 rounded-md transition-colors hover:bg-muted/80 text-muted-foreground hover:text-foreground"
                        data-message-id="${message.id}"
                        data-tooltip="Resend prompt"
                        aria-label="Resend prompt"
                    >
                        <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor" class="w-4 h-4">
                            <path stroke-linecap="round" stroke-linejoin="round" d="M16.023 9.348h4.992v-.001M2.985 19.644v-4.992m0 0h4.992m-4.993 0 3.181 3.183a8.25 8.25 0 0 0 13.803-3.7M4.031 9.865a8.25 8.25 0 0 1 13.803-3.7l3.181 3.182m0-4.991v4.99" />
                        </svg>
                    </button>
                    <button
                        class="copy-user-message-btn message-action-btn flex items-center justify-center w-7 h-7 rounded-md transition-colors hover:bg-muted/80 text-muted-foreground hover:text-foreground"
                        data-message-id="${message.id}"
                        data-tooltip="Copy prompt"
                        aria-label="Copy prompt"
                    >
                        <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor" class="w-4 h-4">
                            <path stroke-linecap="round" stroke-linejoin="round" d="M15.666 3.888A2.25 2.25 0 0 0 13.5 2.25h-3c-1.03 0-1.9.693-2.166 1.638m7.332 0c.055.194.084.4.084.612v0a.75.75 0 0 1-.75.75H9a.75.75 0 0 1-.75-.75v0c0-.212.03-.418.084-.612m7.332 0c.646.049 1.288.11 1.927.184 1.1.128 1.907 1.077 1.907 2.185V19.5a2.25 2.25 0 0 1-2.25 2.25H6.75A2.25 2.25 0 0 1 4.5 19.5V6.257c0-1.108.806-2.057 1.907-2.185a48.208 48.208 0 0 1 1.927-.184" />
                        </svg>
                    </button>
                    <button
                        class="edit-prompt-btn message-action-btn flex items-center justify-center w-7 h-7 rounded-md transition-colors hover:bg-muted/80 text-muted-foreground hover:text-foreground"
                        data-message-id="${message.id}"
                        data-tooltip="Edit prompt"
                        aria-label="Edit prompt"
                    >
                        <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor" class="w-4 h-4">
                            <path stroke-linecap="round" stroke-linejoin="round" d="M16.862 4.487l1.687-1.688a1.875 1.875 0 112.652 2.652L10.582 16.07a4.5 4.5 0 01-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 011.13-1.897l8.932-8.931zm0 0L19.5 7.125M18 14v4.75A2.25 2.25 0 0115.75 21H5.25A2.25 2.25 0 013 18.75V8.25A2.25 2.25 0 015.25 6H10" />
                        </svg>
                    </button>
                </div>
            </div>
        </div>
    `;
}

/**
 * Builds token display HTML for assistant messages.
 * @param {Object} message - Message object with tokenCount and streamingTokens
 * @returns {string} HTML string or empty string
 */
function buildTokenDisplay(message) {
    if (message.tokenCount) {
        return `<span class="${CLASSES.assistantTokens}" style="font-size: 0.7rem;">${message.tokenCount}</span>`;
    }
    if (message.streamingTokens !== null && message.streamingTokens !== undefined) {
        return `<span class="${CLASSES.assistantTokens} streaming-token-count" style="font-size: 0.7rem;">${message.streamingTokens}</span>`;
    }
    return '';
}

/**
 * Extracts summaries from reasoning content (headings and bold text).
 * @param {string} reasoning - The reasoning content
 * @returns {Array} Array of summary objects
 */
function extractReasoningSummaries(reasoning) {
    if (!reasoning) return [];

    const lines = reasoning.trim().split('\n');
    const summaries = [];

    for (const line of lines) {
        const trimmedLine = line.trim();
        if (!trimmedLine) continue;

        // Check for markdown headings
        const headingMatch = trimmedLine.match(/^(#+)\s*(.+)$/);
        if (headingMatch) {
            const level = headingMatch[1].length;
            const text = headingMatch[2].trim();
            summaries.push({ type: 'heading', level, text });
            continue;
        }

        // Check for bold text (potential summary markers)
        // Match bold text that appears at the start or middle of a line
        const boldMatches = trimmedLine.matchAll(/\*\*(.+?)\*\*/g);
        for (const match of boldMatches) {
            const boldText = match[1].trim();
            // Only treat as summary if it's reasonably short and looks like a title
            if (boldText.length > 5 && boldText.length < 100 && !boldText.includes('.')) {
                summaries.push({ type: 'bold', text: boldText });
            }
        }
    }

    return summaries;
}

/**
 * Formats a duration in milliseconds to a human-readable string.
 * @param {number} durationMs - Duration in milliseconds
 * @returns {string} Formatted duration string
 */
function formatReasoningDuration(durationMs) {
    if (!Number.isFinite(durationMs) || durationMs <= 0) return '';

    const seconds = Math.round(durationMs / 1000);

    if (seconds < 60) {
        return `Thought for ${seconds}s`;
    } else {
        const minutes = Math.floor(seconds / 60);
        const remainingSeconds = seconds % 60;
        if (remainingSeconds === 0) {
            return `Thought for ${minutes}m`;
        }
        return `Thought for ${minutes}m ${remainingSeconds}s`;
    }
}

/**
 * Generates a subtitle for reasoning content.
 * Only uses explicit subtitle markers (## headings or **bold** text).
 * If none found, shows duration or generic completion text.
 * @param {string} reasoning - The reasoning content
 * @param {number} reasoningDuration - Duration in milliseconds (optional)
 * @returns {string} The subtitle text
 */
function generateReasoningSubtitle(reasoning, reasoningDuration) {
    // If duration is available, show timing (preferred for completed reasoning)
    if (reasoningDuration) {
        return formatReasoningDuration(reasoningDuration);
    }

    // This function is only called when NOT streaming.
    // If reasoning is empty, it means streaming was interrupted without capturing reasoning.
    if (!reasoning || reasoning.trim().length === 0) {
        return 'Reasoning incomplete';
    }

    const MAX_LENGTH = 150;
    const summaries = extractReasoningSummaries(reasoning);

    // Only use explicit subtitle markers (headings or bold text)
    // If none found, fall back to generic "Reasoning complete"
    if (summaries.length > 0) {
        const lastSummary = summaries[summaries.length - 1];
        const summaryText = lastSummary.text;

        return summaryText.length > MAX_LENGTH
            ? summaryText.substring(0, MAX_LENGTH - 3) + '...'
            : summaryText;
    }

    // No subtitle markers detected - use generic completion text
    return 'Reasoning complete';
}

/**
 * Builds HTML for a reasoning trace display (for thinking models like o1, o4).
 * @param {string} reasoning - The reasoning content
 * @param {string} messageId - The message ID for unique identification
 * @param {boolean} isStreaming - Whether reasoning is currently streaming
 * @param {function} processContent - Function to process and render reasoning content as HTML
 * @param {number} reasoningDuration - Duration in milliseconds (optional)
 * @param {Array} accessTrace - Private-access steps to show inside the trace (optional)
 * @param {{withheld?: boolean}} options - withheld: the provider reported thinking but kept the words
 * @returns {string} HTML string or empty string
 */
function buildReasoningTrace(reasoning, messageId, isStreaming = false, processContent, reasoningDuration, accessTrace = null, options = {}) {
    const reasoningId = `reasoning-${messageId}`;
    // Thinking happened, but the provider kept the words (encrypted reasoning
    // only): the header alone, timed, with nothing to open.
    if (!reasoning && options?.withheld) {
        // Streaming here means the model is thinking again after part of its answer.
        const subtitle = isStreaming ? 'Thinking...'
            : (formatReasoningDuration(reasoningDuration) || 'Thought');
        return `
        <div class="reasoning-trace reasoning-trace-withheld w-full" id="${reasoningId}">
            <div class="reasoning-toggle inline-flex items-center gap-2 px-2 py-1 text-left rounded">
                <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor" class="w-3.5 h-3.5 text-muted-foreground flex-shrink-0" aria-hidden="true">
                    <path stroke-linecap="round" stroke-linejoin="round" d="M9.813 15.904 9 18.75l-.813-2.846a4.5 4.5 0 0 0-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 0 0 3.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 0 0 3.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 0 0-3.09 3.09ZM18.259 8.715 18 9.75l-.259-1.035a3.375 3.375 0 0 0-2.455-2.456L14.25 6l1.036-.259a3.375 3.375 0 0 0 2.455-2.456L18 2.25l.259 1.035a3.375 3.375 0 0 0 2.456 2.456L21.75 6l-1.035.259a3.375 3.375 0 0 0-2.456 2.456ZM16.894 20.567 16.5 21.75l-.394-1.183a2.25 2.25 0 0 0-1.423-1.423L13.5 18.75l1.183-.394a2.25 2.25 0 0 0 1.423-1.423l.394-1.183.394 1.183a2.25 2.25 0 0 0 1.423 1.423l1.183.394-1.183.394a2.25 2.25 0 0 0-1.423 1.423Z" />
                </svg>
                <span id="reasoning-subtitle-${messageId}" class="text-xs text-muted-foreground${isStreaming ? ' reasoning-subtitle-streaming' : ''}">${escapeHtmlAttribute(subtitle)}</span>
            </div>
        </div>
    `;
    }
    if (!reasoning && !isStreaming) return '';

    const contentId = `reasoning-content-${messageId}`;
    const toggleId = `reasoning-toggle-${messageId}`;
    const subtitleId = `reasoning-subtitle-${messageId}`;

    // Check in-memory cache for expanded state (persists across session switches, not page reloads)
    const isExpanded = reasoningExpandedState.has(messageId);
    const chevronRotation = isExpanded ? 'style="transform: rotate(180deg)"' : '';

    // Trim whitespace and process content appropriately
    // During streaming, reasoning will be plain text
    // After streaming, it will be processed with markdown
    const trimmedReasoning = (reasoning || '').trim();
    // Loading indicator shown at bottom of content during streaming (shimmer animation)
    const loadingIndicator = '<span class="reasoning-loading-indicator reasoning-subtitle-streaming">Thinking...</span>';
    // For streaming: show existing reasoning content (if any) PLUS loading indicator
    // This ensures switching back to a streaming session shows accumulated reasoning
    let reasoningHtml;
    if (isStreaming) {
        if (trimmedReasoning) {
            // Convert basic markdown (bold) to HTML for streaming display and add loading indicator
            const escapedReasoning = trimmedReasoning
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;');
            const withBold = escapedReasoning.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
            const lines = withBold.split('\n').map(line => `<div class="streaming-line">${line}</div>`).join('');
            reasoningHtml = lines + loadingIndicator;
        } else {
            reasoningHtml = loadingIndicator;
        }
    } else {
        reasoningHtml = processContent ? processContent(trimmedReasoning) : trimmedReasoning;
    }
    // The private-access steps that secured this request open the same
    // stream as the thinking: one disclosure, steps first.
    reasoningHtml = buildKeptAccessTraceInline(accessTrace) + reasoningHtml;

    // Generate subtitle - show timing for completed reasoning, or compute from content during streaming
    // When switching back to a streaming session, compute subtitle from available reasoning content
    let subtitle;
    if (isStreaming) {
        // If we have reasoning content, try to extract a meaningful subtitle from it
        if (trimmedReasoning && trimmedReasoning.length > 20) {
            const summaries = extractReasoningSummaries(trimmedReasoning);
            if (summaries.length > 0) {
                const lastSummary = summaries[summaries.length - 1];
                subtitle = lastSummary.text.length > 150
                    ? lastSummary.text.substring(0, 147) + '...'
                    : lastSummary.text;
            } else {
                subtitle = 'Thinking...';
            }
        } else {
            subtitle = 'Thinking...';
        }
    } else {
        subtitle = generateReasoningSubtitle(reasoning, reasoningDuration);
    }

    // Full-width during streaming to show more subtitle, compact when finished
    const buttonWidthClass = isStreaming ? 'w-full' : '';
    const buttonFlexClass = isStreaming ? 'flex' : 'inline-flex';
    const spanFlexClass = isStreaming ? 'flex-1 truncate' : '';
    const spanAnimationClass = isStreaming ? 'reasoning-subtitle-streaming' : '';
    const contentStreamingClass = isStreaming ? 'streaming' : '';

    return `
        <div class="reasoning-trace w-full" id="${reasoningId}">
            <button
                class="reasoning-toggle ${buttonFlexClass} items-center gap-2 ${buttonWidthClass} px-2 py-1 text-left hover:bg-slate-2 rounded transition-colors"
                id="${toggleId}"
                onclick="window.toggleReasoning('${messageId}')"
            >
                <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor" class="w-3.5 h-3.5 text-muted-foreground flex-shrink-0">
                    <path stroke-linecap="round" stroke-linejoin="round" d="M9.813 15.904 9 18.75l-.813-2.846a4.5 4.5 0 0 0-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 0 0 3.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 0 0 3.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 0 0-3.09 3.09ZM18.259 8.715 18 9.75l-.259-1.035a3.375 3.375 0 0 0-2.455-2.456L14.25 6l1.036-.259a3.375 3.375 0 0 0 2.455-2.456L18 2.25l.259 1.035a3.375 3.375 0 0 0 2.456 2.456L21.75 6l-1.035.259a3.375 3.375 0 0 0-2.456 2.456ZM16.894 20.567 16.5 21.75l-.394-1.183a2.25 2.25 0 0 0-1.423-1.423L13.5 18.75l1.183-.394a2.25 2.25 0 0 0 1.423-1.423l.394-1.183.394 1.183a2.25 2.25 0 0 0 1.423 1.423l1.183.394-1.183.394a2.25 2.25 0 0 0-1.423 1.423Z" />
                </svg>
                <span id="${subtitleId}" class="text-xs text-muted-foreground ${spanFlexClass} ${spanAnimationClass}">${escapeHtmlAttribute(subtitle)}</span>
                <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor" class="w-3.5 h-3.5 text-muted-foreground reasoning-chevron transition-transform flex-shrink-0" ${chevronRotation}>
                    <path stroke-linecap="round" stroke-linejoin="round" d="m19.5 8.25-7.5 7.5-7.5-7.5" />
                </svg>
            </button>
            <div class="reasoning-body" data-open="${isExpanded ? 'true' : 'false'}">
            <div class="reasoning-content ${contentStreamingClass} text-xs text-muted-foreground overflow-auto max-h-96" id="${contentId}">${reasoningHtml}</div>
            </div>
        </div>
    `;
}


/**
 * Inserts plain text citation markers [1], [2] into raw content at specified positions.
 * This should be called BEFORE HTML/Markdown processing.
 * @param {string} content - The raw message content
 * @param {Array} citations - Array of citation objects with startIndex/endIndex
 * @returns {string} Content with [1], [2] markers inserted
 */
function insertRawCitationMarkers(content, citations) {
    if (!content || !citations || citations.length === 0) return content;

    // Filter citations that have valid text ranges
    const citationsWithRanges = citations.filter(c =>
        c.startIndex !== null &&
        c.endIndex !== null &&
        c.startIndex >= 0 &&
        c.endIndex <= content.length
    );

    if (citationsWithRanges.length === 0) return content;

    // Sort by startIndex in reverse order to avoid offset issues
    const sortedCitations = [...citationsWithRanges].sort((a, b) => b.startIndex - a.startIndex);

    let markedContent = content;
    sortedCitations.forEach(citation => {
        // Insert plain text marker [1], [2], etc.
        const marker = `[${citation.index}]`;
        markedContent = markedContent.slice(0, citation.endIndex) +
                       marker +
                       markedContent.slice(citation.endIndex);
    });

    return markedContent;
}

/**
 * Converts citation markers like [1], [2] into styled, clickable elements.
 * This should be called AFTER HTML/Markdown processing.
 * @param {string} content - The HTML-processed message content
 * @param {string} messageId - The message ID
 * @returns {string} Content with styled citation markers
 */
function addInlineCitationMarkers(content, messageId) {
    if (!content) return content;

    if (typeof DOMParser === 'undefined' ||
        typeof NodeFilter === 'undefined' ||
        typeof Node === 'undefined') {
        return content;
    }

    const parser = new DOMParser();
    const doc = parser.parseFromString(content, 'text/html');
    const textNodes = [];
    const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
            if (!node?.textContent || !/\[\d+\]/.test(node.textContent)) {
                return NodeFilter.FILTER_REJECT;
            }
            const parent = node.parentElement;
            if (!parent || parent.closest('pre, code, a, button, script, style, textarea')) {
                return NodeFilter.FILTER_REJECT;
            }
            return NodeFilter.FILTER_ACCEPT;
        }
    });

    let currentNode = walker.nextNode();
    while (currentNode) {
        textNodes.push(currentNode);
        currentNode = walker.nextNode();
    }

    textNodes.forEach(node => {
        const text = node.textContent;
        const fragment = doc.createDocumentFragment();
        let lastIndex = 0;
        let hasReplacement = false;

        text.replace(/\[(\d+)\]/g, (match, num, offset) => {
            if (offset > lastIndex) {
                fragment.appendChild(doc.createTextNode(text.slice(lastIndex, offset)));
            }

            const citation = doc.createElement('sup');
            citation.className = 'inline-citation';
            citation.dataset.citation = num;
            citation.dataset.messageId = messageId;
            citation.title = `View source ${num}`;
            citation.textContent = match;
            fragment.appendChild(citation);

            lastIndex = offset + match.length;
            hasReplacement = true;
            return match;
        });

        if (!hasReplacement) return;

        if (lastIndex < text.length) {
            fragment.appendChild(doc.createTextNode(text.slice(lastIndex)));
        }

        node.parentNode.replaceChild(fragment, node);
    });

    return doc.body.innerHTML;
}


/**
 * Transforms regular anchor links into elegant button-style citations with hover previews.
 * This should be called AFTER HTML/Markdown processing.
 * @param {string} content - The HTML-processed message content
 * @param {string} messageId - The message ID for unique identification
 * @returns {string} Content with enhanced inline links
 */
function enhanceInlineLinks(content, messageId) {
    if (!content) return content;
    if (typeof DOMParser === 'undefined' || typeof Node === 'undefined') {
        return content;
    }

    // Parse HTML to find all <a> tags
    const parser = new DOMParser();
    const doc = parser.parseFromString(content, 'text/html');
    const links = doc.querySelectorAll('a[href]');

    if (links.length === 0) return content;

    // Transform each link
    links.forEach((link, index) => {
        const url = link.href;
        const originalText = link.textContent;
        const domain = extractDomain(url);
        const safeUrl = sanitizeUrl(url, { allowData: false, allowBlob: false, allowHash: true });

        // Skip javascript: and internal links
        if (url.startsWith('javascript:') || url.startsWith('#')) {
            return;
        }
        if (!safeUrl) {
            return;
        }

        // Check for surrounding parentheses and remove them
        const prevSibling = link.previousSibling;
        const nextSibling = link.nextSibling;

        if (prevSibling && prevSibling.nodeType === Node.TEXT_NODE &&
            prevSibling.textContent.endsWith('(')) {
            prevSibling.textContent = prevSibling.textContent.slice(0, -1);
        }

        if (nextSibling && nextSibling.nodeType === Node.TEXT_NODE &&
            nextSibling.textContent.startsWith(')')) {
            nextSibling.textContent = nextSibling.textContent.slice(1);
        }

        // Create the enhanced link button with space before
        const linkId = `inline-link-${messageId}-${index}`;
        const inlineIconUrl = citationIconUrl(safeUrl);
        const enhancedLink = doc.createElement('span');
        enhancedLink.className = 'inline-link-citation';

        enhancedLink.innerHTML = `<a href="${escapeHtmlAttribute(safeUrl)}"
            target="_blank"
            rel="noopener noreferrer"
            class="inline-link-button"
            data-link-id="${escapeHtmlAttribute(linkId)}"
            data-url="${escapeHtmlAttribute(safeUrl)}"
            data-domain="${escapeHtmlAttribute(domain)}">
            ${inlineIconUrl ? `<img class="inline-link-icon" src="${escapeHtmlAttribute(inlineIconUrl)}" alt="" aria-hidden="true" loading="lazy" decoding="async" referrerpolicy="no-referrer" onerror="this.style.display='none';this.nextElementSibling.style.display='';">` : ''}
            <svg class="inline-link-icon-fallback" aria-hidden="true"${inlineIconUrl ? ' style="display:none"' : ''} xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor">
                <path stroke-linecap="round" stroke-linejoin="round" d="M13.19 8.688a4.5 4.5 0 0 1 1.242 7.244l-4.5 4.5a4.5 4.5 0 0 1-6.364-6.364l1.757-1.757m13.35-.622 1.757-1.757a4.5 4.5 0 0 0-6.364-6.364l-4.5 4.5a4.5 4.5 0 0 0 1.242 7.244" />
            </svg>
            <span class="inline-link-domain">${escapeHtml(domain)}</span>
        </a>`;

        // Keep trailing punctuation on the badge's line, outside the clickable link.
        if (nextSibling?.nodeType === Node.TEXT_NODE) {
            const punctuation = nextSibling.data.match(/^[.,!?;:…”)’\]]+/u);
            if (punctuation) {
                enhancedLink.append(punctuation[0]);
                nextSibling.deleteData(0, punctuation[0].length);
            }
        }
        link.replaceWith(' ', enhancedLink);
    });

    return doc.body.innerHTML;
}

/**
 * Builds HTML for citations toggle button with stacked source favicons.
 * @param {Array} citations - Array of citation objects
 * @param {string} messageId - The message ID for unique identification
 * @returns {string} HTML string for toggle button
 */
function buildCitationsToggleButton(citations, messageId) {
    if (!citations || citations.length === 0) return '';

    const toggleId = `citations-toggle-${messageId}`;

    // Stack the first four sites' icons (see citationIcons.js for what the
    // icon service learns when these load).
    const seenDomains = new Set();
    const uniqueDomains = [];
    for (const c of citations) {
        const domain = extractDomain(c.url);
        if (!seenDomains.has(domain)) {
            seenDomains.add(domain);
            uniqueDomains.push(domain);
            if (uniqueDomains.length >= 4) break;
        }
    }

    const faviconsHtml = uniqueDomains.map((domain, i) => {
        return `<span class="citations-toggle-favicon"
            title="${escapeHtmlAttribute(domain)}"
            aria-hidden="true"
            style="z-index: ${uniqueDomains.length - i};">${citationIconHtml(`https://${domain}`)}</span>`;
    }).join('');

    return `
        <button
            class="citations-toggle-btn t-acc inline-flex items-center gap-1.5 px-2 py-1 text-left hover:bg-muted/80 rounded transition-colors"
            id="${toggleId}"
            data-open="false"
            aria-expanded="false"
            aria-controls="citations-content-${messageId}"
            data-message-id="${messageId}"
        >
            <span class="citations-toggle-favicons">${faviconsHtml}</span>
            <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor" class="w-4 h-4 text-muted-foreground">
                <path stroke-linecap="round" stroke-linejoin="round" d="M12 21a9.004 9.004 0 0 0 8.716-6.747M12 21a9.004 9.004 0 0 1-8.716-6.747M12 21c2.485 0 4.5-4.03 4.5-9S14.485 3 12 3m0 18c-2.485 0-4.5-4.03-4.5-9S9.515 3 12 3m0 0a8.997 8.997 0 0 1 7.843 4.582M12 3a8.997 8.997 0 0 0-7.843 4.582m15.686 0A11.953 11.953 0 0 1 12 10.5c-2.998 0-5.74-1.1-7.843-2.918m15.686 0A8.959 8.959 0 0 1 21 12c0 .778-.099 1.533-.284 2.253m0 0A17.919 17.919 0 0 1 12 16.5c-3.162 0-6.133-.815-8.716-2.247m0 0A9.015 9.015 0 0 1 3 12c0-1.605.42-3.113 1.157-4.418" />
            </svg>
            <span class="text-xs text-muted-foreground font-medium">${citations.length} source${citations.length > 1 ? 's' : ''}</span>
            <span class="t-acc-chevron citations-chevron flex-shrink-0" aria-hidden="true">
                <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 16 16" stroke-width="1.5" stroke="currentColor" class="w-3.5 h-3.5 text-muted-foreground">
                    <path stroke-linecap="round" stroke-linejoin="round" d="M4 6.5L8 10.5L12 6.5" />
                </svg>
            </span>
        </button>
    `;
}

/**
 * Builds HTML for web search citations carousel.
 * @param {Array} citations - Array of citation objects with url, title, description, favicon, index
 * @param {string} messageId - The message ID for unique identification
 * @returns {string} HTML string or empty string
 */
function buildCitationsSection(citations, messageId) {
    if (!citations || citations.length === 0) return '';

    const citationsId = `citations-${messageId}`;

    // Build modern horizontal citation cards with proper metadata
    const citationCards = citations.map((citation, idx) => {
        const displayIndex = idx + 1;
        const domain = citation.domain || extractDomain(citation.url);

        // Use actual title from annotations or metadata
        let title = citation.title;

        // Clean up title - remove "Page not found", empty strings, etc.
        if (title && (title.toLowerCase().includes('page not found') ||
                     title.toLowerCase().includes('404') ||
                     title.toLowerCase().includes('error') ||
                     title.trim().length < 3)) {
            title = null;
        }

        // If no title or title is just the domain/URL, create a descriptive title
        if (!title || title === domain || title === citation.url || title.toLowerCase() === domain.toLowerCase()) {
            // If we have content snippet, use first part of it
            if (citation.content && citation.content.trim().length > 10) {
                // Clean up content and use as title
                let contentTitle = citation.content.trim();
                // Remove citation markers [1], [2], etc.
                contentTitle = contentTitle.replace(/\[\d+\]/g, '').trim();
                // Take first sentence or 60 chars
                const firstSentence = contentTitle.match(/^[^.!?]+[.!?]?/);
                title = firstSentence ? firstSentence[0] : contentTitle.substring(0, 60);
                if (contentTitle.length > 60 && !firstSentence) {
                    title += '...';
                }
            } else {
                // Last resort - use domain name with proper formatting
                title = domain.charAt(0).toUpperCase() + domain.slice(1);
            }
        }

        const safeCitationUrl = sanitizeUrl(citation.url, { allowData: false, allowBlob: false });
        const linkHref = safeCitationUrl || '#';
        const linkExtras = safeCitationUrl ? ' target="_blank" rel="noopener noreferrer"' : ' aria-disabled="true"';

        // Get description/preview from content or description (enrichment), distinct from title
        let description = '';
        const rawDescription = citation.description || citation.content || '';
        if (rawDescription.trim().length > 0) {
            description = rawDescription.trim().replace(/\[\d+\]/g, '').trim();
            // Truncate description
            if (description.length > 120) {
                description = description.substring(0, 117) + '...';
            }
        }

        return `
            <a href="${escapeHtmlAttribute(linkHref)}"${linkExtras}
               id="citation-${messageId}-${displayIndex}"
               class="citation-card-modern group"
               data-citation-index="${displayIndex}"
               title="${escapeHtmlAttribute(citation.url)}">
                <div class="citation-card-header">
                    <div class="citation-favicon-fallback" style="display: flex;" aria-hidden="true">
                        ${citationIconHtml(citation.url)}
                    </div>
                    <span class="citation-domain">${escapeHtml(domain)}</span>
                </div>
                <div class="citation-title">
                    ${escapeHtml(title.substring(0, 80))}${title.length > 80 ? '...' : ''}
                </div>
                ${description ? `<div class="citation-description">${escapeHtml(description)}</div>` : ''}
                <div class="citation-number">
                    ${displayIndex}
                </div>
            </a>
        `;
    }).join('');

    return `
        <div class="citations-section t-acc w-full" id="${citationsId}" data-open="false">
            <div class="t-acc-panel">
                <div class="t-acc-panel-inner" inert aria-hidden="true">
                    <div class="citations-carousel" id="citations-content-${messageId}">
                        ${citationCards}
                    </div>
                </div>
            </div>
        </div>
    `;
}

function buildCitationScopeId(messageId, scope = '') {
    const normalizedScope = String(scope || 'sources')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '');
    return normalizedScope ? `${messageId}-${normalizedScope}` : `${messageId}-sources`;
}

/**
 * Extracts just the model name from a full "Provider: ModelName" string.
 * @param {string} fullName - Full model name (e.g., "OpenAI: GPT-5.1 Thinking")
 * @returns {string} Short model name (e.g., "GPT-5.1 Thinking")
 */
export function extractShortModelName(fullName) {
    if (!fullName || typeof fullName !== 'string') return fullName;

    const standardized = getStandardizedModelDisplayName(fullName);
    if (standardized) {
        fullName = standardized;
    }

    // Handle "Provider: ModelName" format
    const colonIdx = fullName.indexOf(': ');
    if (colonIdx !== -1) {
        return fullName.slice(colonIdx + 2);
    }
    // Handle "provider/model-id" format (e.g., "google/gemini-3-pro-preview" -> "Gemini 3 Pro Preview")
    const slashIdx = fullName.indexOf('/');
    if (slashIdx !== -1) {
        const modelPart = fullName.slice(slashIdx + 1);
        // Convert kebab-case to Title Case (e.g., "gemini-3-pro-preview" -> "Gemini 3 Pro Preview")
        return modelPart
            .split('-')
            .map(word => word.charAt(0).toUpperCase() + word.slice(1))
            .join(' ');
    }
    return fullName;
}

function resolveCouncilProviderName(modelName, modelId = '') {
    const candidates = [modelId, modelName].filter(candidate =>
        typeof candidate === 'string' && candidate.trim()
    );

    for (const candidate of candidates) {
        const resolved = resolveProviderFromModelReference(candidate);
        if (resolved.displayName && resolved.displayName !== 'Unknown') {
            return resolved.displayName;
        }
    }

    return null;
}

function buildCouncilLaneActionRow(entry, messageId, citationsToggle = '') {
    const hasImages = Array.isArray(entry?.images) && entry.images.length > 0;
    const hasReasoning = typeof entry?.reasoning === 'string' && entry.reasoning.trim().length > 0;
    // A finished lane with output, or a lane stopped after showing something
    // (text, an image, or reasoning), gets copy and regenerate.
    const settled = entry?.status === 'complete' || entry?.status === 'cancelled';
    const failed = entry?.status === 'error';
    if (!failed && (!settled || !(entry.response || hasImages || getMessageChartArtifact(entry) || (entry.status === 'cancelled' && hasReasoning)))) {
        return '';
    }

    const laneId = entry.laneId || '';
    const label = entry.label || laneId || 'response';
    const laneAttributes = `
        data-message-id="${escapeHtmlAttribute(messageId)}"
        data-council-lane-id="${escapeHtmlAttribute(laneId)}"
        data-council-label="${escapeHtmlAttribute(label)}"
    `;

    return `
        <div class="assistant-actions-anchor assistant-actions-row council-response-actions flex items-center justify-between gap-2 w-full -mt-1" aria-label="${escapeHtmlAttribute(`${label} actions`)}">
            <div class="flex items-center gap-1">
                ${entry.response?.trim() || getMessageChartArtifact(entry) ? `<button
                    class="message-action-btn council-lane-action-btn copy-council-lane-btn flex items-center justify-center w-7 h-7 rounded-md transition-colors hover:bg-muted/80 text-muted-foreground hover:text-foreground"
                    ${laneAttributes}
                    ${getMessageChartArtifact(entry) ? `data-chart-response-copy="${escapeHtmlAttribute(getMessageCopyText({ content: entry.response, artifacts: entry.artifacts }))}"` : ''}
                    data-tooltip="Copy response">
                    <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor" class="w-4 h-4">
                        <path stroke-linecap="round" stroke-linejoin="round" d="M15.666 3.888A2.25 2.25 0 0 0 13.5 2.25h-3c-1.03 0-1.9.693-2.166 1.638m7.332 0c.055.194.084.4.084.612v0a.75.75 0 0 1-.75.75H9a.75.75 0 0 1-.75-.75v0c0-.212.03-.418.084-.612m7.332 0c.646.049 1.288.11 1.927.184 1.1.128 1.907 1.077 1.907 2.185V19.5a2.25 2.25 0 0 1-2.25 2.25H6.75A2.25 2.25 0 0 1 4.5 19.5V6.257c0-1.108.806-2.057 1.907-2.185a48.208 48.208 0 0 1 1.927-.184" />
                    </svg>
                </button>` : ''}
                <button
                    class="message-action-btn council-lane-action-btn regenerate-council-lane-btn flex items-center justify-center w-7 h-7 rounded-md transition-colors hover:bg-muted/80 text-muted-foreground hover:text-foreground"
                    ${laneAttributes}
                    aria-label="Regenerate this response"
                    data-tooltip="Regenerate this response">
                    <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor" class="w-4 h-4">
                        <path stroke-linecap="round" stroke-linejoin="round" d="M16.023 9.348h4.992v-.001M2.985 19.644v-4.992m0 0h4.992m-4.993 0 3.181 3.183a8.25 8.25 0 0 0 13.803-3.7M4.031 9.865a8.25 8.25 0 0 1 13.803-3.7l3.181 3.182m0-4.991v4.99" />
                    </svg>
                </button>
            </div>
            ${citationsToggle}
        </div>
    `;
}

// A failed lane states the error itself: the HTTP status by its standard
// name, the code as the detail. No interpretation of what it might mean.

export function describeCouncilLaneError(errorText) {
    const full = typeof errorText === 'string' ? errorText.trim() : '';
    // Older saved lanes can contain a requested-wait sentence. Drop it on
    // render as well as on new failures, without rewriting chat history.
    const waitMatch = full.match(/\s*(The provider asked to wait [^.]+\.)$/);
    const raw = waitMatch ? full.slice(0, waitMatch.index).trim() : full;
    return describeCouncilLaneStatus(raw);
}

function describeCouncilLaneStatus(raw) {
    const httpMatch = raw.match(/HTTP\s+(\d{3})/i);
    const code = httpMatch ? Number(httpMatch[1]) : null;
    const providerMatch = raw.match(/\((PROVIDER_(?:CODE_\d{3}|STREAM_ERROR))\)$/);
    const provider = providerMatch ? parseProviderErrorDiagnostic(providerMatch[1]) : null;
    if (code === 429 || (!code && provider?.status === 429)) {
        return { message: describeInferenceFailure({ status: 429 }), detail: '' };
    }
    if (!code && provider) {
        return {
            message: (provider.status && HTTP_STATUS_NAMES[provider.status]) || 'The provider reported an error.',
            detail: provider.status ? `Provider error ${provider.status}` : ''
        };
    }
    // Stored errors read "Request failed. (HTTP 429, CODE)"; the lead line
    // is the error's own text when there is no status to name.
    const stripped = raw.replace(/\s*\([^)]*\)\s*$/, '').trim();
    const message = (code && HTTP_STATUS_NAMES[code]) || stripped || 'Request failed.';
    return {
        message,
        detail: code ? `Error ${code}` : ''
    };
}

function buildCouncilLaneErrorBody(entry, messageId, options = {}) {
    const { showRetry = false } = options;
    const { message, detail, note } = describeCouncilLaneError(entry?.error);
    // Same line as a failed single reply; retry is the lane's regenerate action.
    return `
        <div class="council-response-body" data-council-lane-body="${escapeHtmlAttribute(entry?.laneId || entry?.label || 'lane')}">
            ${buildCouncilErrorNotice({ message, detail, note })}
        </div>
        ${showRetry ? buildCouncilLaneActionRow(entry, messageId) : ''}
    `;
}

function buildCouncilErrorNotice({ message, detail = '', note = '' }) {
    // Keep the error's origin in the compact line: a provider code inside
    // an HTTP 200 stream is not the HTTP response status.
    const source = detail.replace(/^Error /, 'HTTP ').replace(/^Provider /, 'provider ');
    const line = source ? `${message.replace(/\.$/, '')} (${source}).` : message;
    return buildResponseErrorHtml(note ? `${line} ${note}` : line);
}

function buildCouncilLaneWorkingIndicator(since) {
    // A re-render keeps the lane's count: it runs from the stored start time.
    const start = Number.isFinite(since) ? since : Date.now() - 1000;
    startStillWorkingClock();
    return `
        <div class="council-lane-working" role="status" data-council-lane-working${stillWorkingSinceAttribute(start)}>
            ${buildStillWorkingLabel(start)}
        </div>
    `;
}

// The model a lane shows: the one that answered when the stream named a
// concrete one, else the one that was asked for. A stored "unknown" (what the
// router puts on an error event; saved by builds before 2026-10-14) names
// nothing and is not shown.
function councilLaneResponseModel(entry) {
    return isReportedModelId(entry?.responseModel) ? entry.responseModel.trim() : '';
}

function buildCouncilStage1EntryBody(entry, processContentWithLatex, messageId, options = {}) {
    const { showLaneActions = false } = options;
    const status = typeof entry?.status === 'string' ? entry.status : 'pending';
    const laneImages = Array.isArray(entry?.images) ? entry.images : [];
    const hasRenderableOutput = !!(
        entry?.response ||
        laneImages.length > 0 ||
        getMessageChartArtifact(entry) ||
        entry?.reasoning ||
        entry?.streamingReasoning
    );
    if ((status === 'complete' || status === 'running' || status === 'cancelled' || status === 'error') && hasRenderableOutput) {
        const citations = Array.isArray(entry.citations) ? entry.citations : [];
        const citationScopeId = buildCitationScopeId(messageId, entry.laneId || entry.label || 'lane');
        const citationsToggle = buildCitationsToggleButton(citations, citationScopeId);
        const citationsSection = buildCitationsSection(citations, citationScopeId);
        let processedContent = '';
        let rawContent = entry.response || '';
        if (citations.length > 0) {
            rawContent = insertRawCitationMarkers(rawContent, citations);
        }
        if (entry.response) {
            processedContent = processContentWithLatex(rawContent);
            if (citations.length > 0) {
                processedContent = addInlineCitationMarkers(processedContent, citationScopeId);
            }
            processedContent = enhanceInlineLinks(processedContent, `${messageId}-${entry.label}`);
        }
        const reasoningHtml = buildReasoningTrace(
            entry.reasoning,
            `${messageId}-${entry.laneId || entry.label || 'lane'}`,
            entry.streamingReasoning || false,
            processContentWithLatex,
            entry.reasoningDuration,
            null,
            { withheld: entry.reasoningWithheld === true }
        );
        const contentHtml = entry.response
            ? `
                <div class="${CLASSES.assistantBubble} council-lane-content-shell">
                    <div class="${CLASSES.assistantContent} council-lane-content">
                        ${processedContent}
                    </div>
                </div>
            `
            : '';
        const imagesHtml = laneImages.length > 0
            ? `<div class="council-lane-images">${buildGeneratedImages(laneImages)}</div>`
            : '';
        // Text or an image can arrive before the model is finished; keep
        // saying it is still working until the lane completes.
        const isStillWorking = status === 'running'
            && entry.stillWorking === true
            && !entry.streamingReasoning;
        // Stopped mid-answer: everything it had shown stays, with one line
        // saying why it ends there. Retry lives in the lane actions.
        // A lane that failed after showing output keeps it, with its reason
        // below (as a single reply keeps a partial answer above its error).
        const laneError = status === 'error' ? describeCouncilLaneError(entry.error) : null;
        const stoppedNote = status === 'cancelled'
            ? '<div class="council-response-stopped" role="status">Stopped here.</div>'
            : laneError ? buildCouncilErrorNotice(laneError) : '';
        return `
            <div class="council-response-body" data-council-lane-body="${escapeHtmlAttribute(entry.laneId || entry.label || 'lane')}">
                ${reasoningHtml}
                ${contentHtml}
                ${renderMessageCharts(entry, { messageId: `${messageId}-${entry.laneId || entry.label}` })}
                ${imagesHtml}
                ${isStillWorking ? buildCouncilLaneWorkingIndicator(entry.stillWorkingSince) : ''}
                ${stoppedNote}
            </div>
            ${showLaneActions || status === 'cancelled' || status === 'error' ? buildCouncilLaneActionRow(entry, messageId, citationsToggle) : ''}
            ${!showLaneActions && status !== 'cancelled' && status !== 'error' && citationsToggle ? `<div class="council-response-sources-row">${citationsToggle}</div>` : ''}
            ${citationsSection}
        `;
    }

    if (entry?.status === 'error') {
        return buildCouncilLaneErrorBody(entry, messageId, { showRetry: showLaneActions });
    }

    if (entry?.status === 'cancelled') {
        // Stopped before it said anything: say so, and offer the lane again.
        const laneId = entry?.laneId || '';
        const label = entry?.label || laneId || 'response';
        const retryButton = laneId
            ? `
            <button
                type="button"
                class="council-lane-retry-btn regenerate-council-lane-btn"
                data-message-id="${escapeHtmlAttribute(messageId)}"
                data-council-lane-id="${escapeHtmlAttribute(laneId)}"
                data-council-label="${escapeHtmlAttribute(label)}"
            >
                <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.75" stroke="currentColor" aria-hidden="true">
                    <path stroke-linecap="round" stroke-linejoin="round" d="M16.023 9.348h4.992v-.001M2.985 19.644v-4.992m0 0h4.992m-4.993 0 3.181 3.183a8.25 8.25 0 0 0 13.803-3.7M4.031 9.865a8.25 8.25 0 0 1 13.803-3.7l3.181 3.182" />
                </svg>
                <span>Try again</span>
            </button>
        `
            : '';
        return `
            <div class="council-response-placeholder council-response-placeholder-stopped">
                <span>Stopped before this model answered.</span>
                ${retryButton}
            </div>
        `;
    }

    return `
        <div class="council-response-body" data-council-lane-body="${escapeHtmlAttribute(entry?.laneId || entry?.label || 'lane')}">
        <div class="council-response-pending px-2 py-1">
            ${buildPendingIndicatorContent('waiting-response')}
        </div>
        </div>
    `;
}

function buildCouncilSynthesisSection(synthesis, processContentWithLatex, message) {
    if (!synthesis || ['skipped', 'waiting', 'pending'].includes(synthesis.status)) return '';

    const messageId = message.id;
    const status = synthesis.status || 'pending';
    const statusHtml = buildCouncilResponseStatus(status);
    let bodyHtml = '';
    const synthesisModel = synthesis.responseModel || synthesis.model || synthesis.modelId || '';
    const synthesisModelHtml = synthesisModel
        ? buildCouncilModelLabel(synthesisModel, { roleLabel: 'Council', modelId: synthesis.responseModel ? '' : (synthesis.modelId || '') })
        : '';
    const showMeta = !!(synthesisModelHtml || statusHtml);
    const metaHtml = showMeta
        ? `
            <div class="council-response-meta">
                ${synthesisModelHtml ? `<span class="council-response-model council-synthesis-title">${synthesisModelHtml}</span>` : ''}
                ${statusHtml}
            </div>
        `
        : '';

    const hasRenderableOutput = !!(
        synthesis.response ||
        getMessageChartArtifact(synthesis) ||
        synthesis.reasoning ||
        synthesis.streamingReasoning
    );
    const citations = Array.isArray(synthesis.citations) ? synthesis.citations : [];
    const citationScopeId = buildCitationScopeId(messageId, 'synthesis');
    const citationsToggle = buildCitationsToggleButton(citations, citationScopeId);
    const citationsSection = buildCitationsSection(citations, citationScopeId);
    const synthesisActionsRow = shouldShowCouncilAssistantActions(synthesis)
        ? buildAssistantActionRow(message, citationsToggle, '', '', { includeFork: false })
        : '';

    if ((status === 'complete' || status === 'partial' || status === 'running') && hasRenderableOutput) {
        let processedContent = '';
        let rawContent = synthesis.response || '';
        if (citations.length > 0) {
            rawContent = insertRawCitationMarkers(rawContent, citations);
        }
        if (synthesis.response) {
            processedContent = processContentWithLatex(rawContent);
            if (citations.length > 0) {
                processedContent = addInlineCitationMarkers(processedContent, citationScopeId);
            }
            processedContent = enhanceInlineLinks(processedContent, `${messageId}-synthesis`);
        }
        const reasoningHtml = buildReasoningTrace(
            synthesis.reasoning,
            `${messageId}-synthesis`,
            synthesis.streamingReasoning || false,
            processContentWithLatex,
            synthesis.reasoningDuration,
            null,
            { withheld: synthesis.reasoningWithheld === true }
        );
        const contentHtml = synthesis.response
            ? `
                <div class="${CLASSES.assistantBubble} council-lane-content-shell">
                    <div class="${CLASSES.assistantContent} council-lane-content">
                        ${processedContent}
                    </div>
                </div>
            `
            : '';
        bodyHtml = `
            <div class="council-response-body" data-council-lane-body="synthesis">
                ${reasoningHtml}
                ${contentHtml}
                ${renderMessageCharts(synthesis, { messageId: `${messageId}-synthesis` })}
            </div>
            ${synthesisActionsRow}
            ${!synthesisActionsRow && citationsToggle ? `<div class="council-response-sources-row">${citationsToggle}</div>` : ''}
            ${citationsSection}
        `;
    } else if (status === 'error') {
        const fallbackLabel = synthesis.fallbackLabel || 'Response A';
        bodyHtml = `
            ${buildCouncilErrorNotice({
                message: `The Council review didn’t finish. Continuing from ${fallbackLabel}.`,
                detail: describeCouncilLaneError(synthesis.error).detail
            })}
            ${synthesisActionsRow}
        `;
    } else if (status === 'cancelled') {
        bodyHtml = `
            <div class="council-response-placeholder">
                Council synthesis was stopped. Continuing from the completed first response.
            </div>
            ${synthesisActionsRow}
        `;
    } else {
        bodyHtml = `
            <div class="council-response-body" data-council-lane-body="synthesis">
            <div class="council-response-pending px-2 py-1">
                ${buildPendingIndicatorContent('waiting-response')}
            </div>
            </div>
        `;
    }

    return `
        <div class="council-synthesis-block" data-council-lane-id="synthesis">
            ${metaHtml}
            ${bodyHtml}
        </div>
    `;
}

function formatCouncilModelDisplayName(modelName, options = {}) {
    const { includeProvider = false } = options;
    if (!modelName || typeof modelName !== 'string') return modelName || '';

    const standardized = getStandardizedModelDisplayName(modelName) || modelName;
    const shortName = extractShortModelName(standardized);
    if (!includeProvider) {
        return shortName || standardized;
    }

    if (standardized.includes(': ')) {
        return standardized;
    }

    const provider = resolveCouncilProviderName(standardized, options.modelId || '');
    return provider && shortName
        ? `${provider}: ${shortName}`
        : standardized;
}

export function buildCouncilModelLabel(modelName, options = {}) {
    const { roleLabel = '', modelId = '' } = options;
    const displayName = formatCouncilModelDisplayName(modelName || '', options);
    const shortName = extractShortModelName(modelName || '');
    const provider = resolveCouncilProviderName(modelName || '', modelId);
    const iconData = provider ? getProviderIcon(provider, 'w-3 h-3') : { html: '', hasIcon: false };
    const bgClass = iconData.hasIcon ? 'bg-white' : 'bg-muted';
    const iconHtml = iconData.html || `<span class="text-[10px] font-semibold">${escapeHtml((shortName || displayName || '?').charAt(0).toUpperCase())}</span>`;
    return `
        <span class="council-response-model-label">
            <span class="council-response-icon ${bgClass}">${iconHtml}</span>
            <span class="council-response-model-name">${escapeHtml(displayName || modelName || '')}</span>
            ${roleLabel ? `<span class="council-response-role-label">${escapeHtml(roleLabel)}</span>` : ''}
        </span>
    `;
}

function formatCouncilResponseStatus(status, options = {}) {
    const normalizedStatus = typeof status === 'string'
        ? status.trim().toLowerCase()
        : '';
    const hiddenStatuses = new Set(['complete', 'pending', 'running', 'waiting', 'error']);
    // A failed lane explains itself in its body; a "Failed" tag beside the
    // model name only repeats it.
    const statusLabel = {
        cancelled: 'Cancelled',
        partial: 'Partial'
    }[normalizedStatus] || (normalizedStatus && !hiddenStatuses.has(normalizedStatus) ? status : '');
    const fallbackLabel = options.isFallbackContext ? 'Fallback context' : '';

    return [statusLabel, fallbackLabel].filter(Boolean).join(' · ');
}

function buildCouncilResponseStatus(status, options = {}) {
    const statusText = formatCouncilResponseStatus(status, options);
    return statusText
        ? `<span class="council-response-status">${escapeHtml(statusText)}</span>`
        : '';
}

function buildCouncilModeIconHtml() {
    return `
        <svg class="w-3.5 h-3.5 text-foreground" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="1.6">
            <path stroke-linecap="round" stroke-linejoin="round" d="M7.2 13.8H6.4a3.4 3.4 0 0 1-3.4-3.4V7.1a3.4 3.4 0 0 1 3.4-3.4h5.3a3.4 3.4 0 0 1 3.4 3.4v.55" />
            <path stroke-linecap="round" stroke-linejoin="round" d="M8.9 10.2a3.4 3.4 0 0 1 3.4-3.4h5.3a3.4 3.4 0 0 1 3.4 3.4v3.3a3.4 3.4 0 0 1-3.4 3.4h-2.1L12 20.3v-3.4h.3a3.4 3.4 0 0 1-3.4-3.4v-3.3Z" />
        </svg>
    `;
}

function buildAssistantActionRow(message, citationsToggle = '', extraButtonsHtml = '', noResponseNotice = '', options = {}) {
    const { includeFork = true } = options;
    const forkButtonHtml = includeFork ? `
                <button
                    class="message-action-btn fork-conversation-btn flex items-center justify-center w-7 h-7 rounded-md transition-colors hover:bg-muted/80 text-muted-foreground hover:text-foreground"
                    data-message-id="${message.id}"
                    aria-label="Fork conversation from here"
                    data-tooltip="Fork conversation from here">
                    <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor" class="w-4 h-4">
                        <path stroke-linecap="round" stroke-linejoin="round" d="M2 12h6c6 0 10-4 14-8m-4 0h4v4M8 12c6 0 10 4 14 8m-4 0h4v-4" />
                    </svg>
                </button>
    ` : '';

    return `
        <div class="assistant-actions-anchor assistant-actions-row flex items-center justify-between gap-2 w-full -mt-1">
            <div class="flex items-center gap-1">
                <button
                    class="message-action-btn copy-message-btn flex items-center justify-center w-7 h-7 rounded-md transition-colors hover:bg-muted/80 text-muted-foreground hover:text-foreground"
                    data-message-id="${message.id}"
                    aria-label="Copy message"
                    data-tooltip="Copy message">
                    <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor" class="w-4 h-4">
                        <path stroke-linecap="round" stroke-linejoin="round" d="M15.666 3.888A2.25 2.25 0 0 0 13.5 2.25h-3c-1.03 0-1.9.693-2.166 1.638m7.332 0c.055.194.084.4.084.612v0a.75.75 0 0 1-.75.75H9a.75.75 0 0 1-.75-.75v0c0-.212.03-.418.084-.612m7.332 0c.646.049 1.288.11 1.927.184 1.1.128 1.907 1.077 1.907 2.185V19.5a2.25 2.25 0 0 1-2.25 2.25H6.75A2.25 2.25 0 0 1 4.5 19.5V6.257c0-1.108.806-2.057 1.907-2.185a48.208 48.208 0 0 1 1.927-.184" />
                    </svg>
                </button>
                <button
                    class="message-action-btn regenerate-message-btn flex items-center justify-center w-7 h-7 rounded-md transition-colors hover:bg-muted/80 text-muted-foreground hover:text-foreground"
                    data-message-id="${message.id}"
                    aria-label="Regenerate response"
                    data-tooltip="Regenerate response">
                    <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor" class="w-4 h-4">
                        <path stroke-linecap="round" stroke-linejoin="round" d="M16.023 9.348h4.992v-.001M2.985 19.644v-4.992m0 0h4.992m-4.993 0 3.181 3.183a8.25 8.25 0 0 0 13.803-3.7M4.031 9.865a8.25 8.25 0 0 1 13.803-3.7l3.181 3.182m0-4.991v4.99" />
                    </svg>
                </button>
                ${forkButtonHtml}
                ${extraButtonsHtml}
                ${noResponseNotice}
            </div>
            ${citationsToggle}
        </div>
    `;
}

function buildAssistantCitationsOnlyRow(citationsToggle = '') {
    if (!citationsToggle) {
        return '';
    }

    return `
        <div class="assistant-actions-anchor assistant-actions-row flex items-center justify-between gap-2 w-full -mt-1">
            <div></div>
            ${citationsToggle}
        </div>
    `;
}

const COUNCIL_SYNTHESIS_ACTION_PENDING_STATUSES = new Set(['waiting', 'pending', 'running']);

function shouldShowCouncilAssistantActions(synthesis) {
    if (!synthesis) {
        return true;
    }

    const status = typeof synthesis.status === 'string'
        ? synthesis.status.trim().toLowerCase()
        : '';
    return !COUNCIL_SYNTHESIS_ACTION_PENDING_STATUSES.has(status);
}

/**
 * The one way a failed reply reads, wherever it fails: a plain answer-style
 * line, "Error: …", the same as a turn that failed before any text. Retry
 * lives in the reply's own action row (regenerate), not in a second button.
 */
export function buildResponseErrorHtml(text) {
    const value = String(text || '').trim() || 'The response failed.';
    return `
        <div class="${CLASSES.assistantBubble} response-error" role="status">
            <div class="min-w-0 w-full overflow-hidden prose"><p><strong>Error:</strong> ${escapeHtml(value)}</p></div>
        </div>
    `;
}



function buildCouncilAssistantMessage({
    message,
    processContentWithLatex
}) {
    const council = message.council || {};
    const stage1Entries = Array.isArray(council.stage1) ? council.stage1 : [];
    const activeLabel = stage1Entries[0]?.label || null;
    const hasSynthesis = !!council.synthesis;
    const stageLabel = !hasSynthesis || council.currentStage === 'stage1'
        ? 'Stage 1'
        : 'Council';
    const canonicalLabel = council.canonicalStage1Label || null;
    const synthesis = council.synthesis || null;
    const showLaneActions = !hasSynthesis;
    const useSideBySide = stage1Entries.length > 1 && stage1Entries.length <= 2;
    const stage1Tabs = stage1Entries.length > 1 && !useSideBySide
        ? `
            <div class="council-tabs" role="tablist" aria-label="Council first opinions">
                ${stage1Entries.map((entry) => {
                    const isActive = entry.label === activeLabel;
                    const stateLabel = entry.status === 'complete'
                        ? 'Ready'
                        : entry.status === 'error'
                            ? 'Failed'
                            : entry.status === 'cancelled'
                                ? 'Cancelled'
                                : 'Pending';
                    const shortName = extractShortModelName(councilLaneResponseModel(entry) || entry.model || '');
                    return `
                        <button
                            type="button"
                            class="council-tab-btn${isActive ? ' council-tab-btn-active' : ''}"
                            data-council-tab-label="${escapeHtmlAttribute(entry.label)}"
                            aria-selected="${isActive ? 'true' : 'false'}"
                        >
                            <span class="council-tab-label">${escapeHtml(entry.label)}</span>
                            <span class="council-tab-model">${escapeHtml(shortName || entry.model || '')}</span>
                            <span class="council-tab-state">${escapeHtml(stateLabel)}${canonicalLabel === entry.label ? ' · Context' : ''}</span>
                        </button>
                    `;
                }).join('')}
            </div>
        `
        : '';

    const stage1Panels = stage1Entries.map((entry) => {
        const isActive = useSideBySide || entry.label === activeLabel;
        const laneResponseModel = councilLaneResponseModel(entry);
        return `
            <div
                class="council-response-panel${isActive ? '' : ' hidden'}"
                data-council-panel-label="${escapeHtmlAttribute(entry.label)}"
                data-council-lane-id="${escapeHtmlAttribute(entry.laneId || '')}"
            >
                <div class="council-response-meta">
                    <span class="council-response-model">${buildCouncilModelLabel(laneResponseModel || entry.model || entry.modelId || '', { modelId: laneResponseModel ? '' : (entry.modelId || '') })}</span>
                    ${buildCouncilResponseStatus(entry.status || 'pending', {
                        isFallbackContext: synthesis?.status === 'error' && canonicalLabel === entry.label
                    })}
                </div>
                ${buildCouncilStage1EntryBody(entry, processContentWithLatex, message.id, { showLaneActions })}
            </div>
        `;
    }).join('');

    const { statusMessage, stage1Summary } = getCouncilDisplayState(council);
    const stagePillHtml = hasSynthesis
        ? `<span class="council-stage-pill">${escapeHtml(stageLabel)}</span>`
        : '';
    const stageStatusRow = statusMessage
        ? `
                    <div class="council-stage-row">
                        ${stagePillHtml}
                        <span class="council-stage-status">${escapeHtml(statusMessage)}</span>
                    </div>
        `
        : '';
    const stageNoteRow = stage1Summary
        ? `<div class="council-stage-note">${escapeHtml(stage1Summary)}</div>`
        : '';
    const synthesisSection = buildCouncilSynthesisSection(synthesis, processContentWithLatex, message);

    return `
        <div class="${CLASSES.assistantWrapper}" data-message-id="${message.id}"${getRawContentAttribute(message.content)}>
            <div class="${CLASSES.assistantGroup}">
                <div class="council-stage-block">
                    ${stageStatusRow}
                    ${stageNoteRow}
                    ${stage1Tabs}
                    <div class="${useSideBySide ? 'council-response-grid' : 'council-response-stack'}">
                        ${stage1Panels}
                    </div>
                    ${synthesisSection}
                </div>
            </div>
        </div>
    `;
}

/**
 * Builds HTML for an assistant message bubble.
 * @param {Object} message - Message object
 * @param {Object} helpers - Helper functions { processContentWithLatex, formatTime }
 * @param {string} providerName - Provider name (e.g., "OpenAI", "Anthropic")
 * @param {string} modelName - Model display name
 * @param {Object} options - Template options (e.g., isSessionStreaming)
 * @returns {string} HTML string
 */
function buildAssistantMessage(message, helpers, providerName, modelName, options = {}) {
    const { processContentWithLatex, formatTime } = helpers;
    // FEATURE DISABLED: Token count display - uncomment to re-enable
    // const tokenDisplay = buildTokenDisplay(message);
    const tokenDisplay = '';
    const iconData = getProviderIcon(providerName, 'w-3.5 h-3.5');
    const bgClass = iconData.hasIcon ? 'bg-white' : 'bg-muted';
    // Use short model name for display (without provider prefix)
    const displayModelName = extractShortModelName(modelName);
    const lowerModelName = typeof displayModelName === 'string' ? displayModelName.trim().toLowerCase() : '';
    const isMemoryAgent = lowerModelName === 'memory agent';
    const assistantTimeClass = CLASSES.assistantTime;
    const scrubberRestoredAttribute = message.scrubber?.restored ? ' data-scrubber-restored="true"' : '';
    const memoryAgentIcon = `
        <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.8" stroke="currentColor" class="w-3.5 h-3.5 text-primary">
            <path stroke-linecap="round" stroke-linejoin="round" d="M12 6.042A8.967 8.967 0 0 0 6 3.75c-1.052 0-2.062.18-3 .512v14.25A8.987 8.987 0 0 1 6 18c2.305 0 4.408.867 6 2.292m0-14.25a8.966 8.966 0 0 1 6-2.292c1.052 0 2.062.18 3 .512v14.25A8.987 8.987 0 0 0 18 18a8.967 8.967 0 0 0-6 2.292m0-14.25v14.25" />
        </svg>
    `;

    // If message is pending (waiting for first chunk), show header with typing indicator
    if (message.streamingPending) {
        const pendingPhase = message.streamingPhase || options.pendingPhase || 'requesting-key';
        return `
            <div class="${CLASSES.assistantWrapper}" data-message-id="${message.id}" data-streaming-pending="true" data-pending-session-id="${escapeHtmlAttribute(message.sessionId || '')}"${scrubberRestoredAttribute}${getRawContentAttribute(message.content)}>
                <div class="${CLASSES.assistantGroup}">
                    <div class="${CLASSES.assistantHeader}" data-assistant-header>
                        <div data-assistant-model-icon class="flex items-center justify-center w-6 h-6 flex-shrink-0 rounded-full border border-border/50 shadow ${bgClass}">
                            ${iconData.html}
                        </div>
                        <span data-assistant-model-name class="${CLASSES.assistantModelName}" style="font-size: 0.7rem;">${escapeHtml(displayModelName)}</span>
                        <span class="${assistantTimeClass}" style="font-size: 0.7rem;">${formatTime(message.timestamp)}</span>
                    </div>
                    <div class="px-2 py-1">
                        ${buildPendingIndicatorContent(pendingPhase, options.pendingProgress, message.sessionId || '')}
                    </div>
                    <div class="assistant-actions-anchor assistant-actions-placeholder w-full -mt-1" aria-hidden="true"></div>
                </div>
            </div>
        `;
    }

    if (message.council?.enabled) {
        return buildCouncilAssistantMessage({
            message,
            processContentWithLatex
        });
    }

    // The private-access steps that secured this request stay with the
    // message: inside its thinking disclosure when there is one, as their
    // own disclosure when the model showed no thinking.
    // Wordless thinking (the provider withheld the words) has no disclosure to hold the access steps.
    const hasReasoningStream = Boolean((message.reasoning || '').trim())
        || (Boolean(message.streamingReasoning) && message.reasoningWithheld !== true);
    // Once the response has started every stage is finished, whatever step
    // its last report was on.
    const accessStages = keptAccessStages(message.accessTrace, !message.streamingPending);
    const accessTraceBubble = hasReasoningStream ? '' : buildKeptAccessTrace(accessStages, message.id);
    // Build reasoning trace if present
    const reasoningBubble = accessTraceBubble + buildReasoningTrace(
        message.reasoning,
        message.id,
        message.streamingReasoning || false,
        processContentWithLatex,
        message.reasoningDuration,
        accessStages,
        { withheld: message.reasoningWithheld === true }
    );
    const hasAgentTrace = message.agentTraceStreaming || (Array.isArray(message.agentTrace) && message.agentTrace.length > 0);
    const agentTraceBubble = hasAgentTrace
        ? buildAgentTrace(message.agentTrace || [], message.id, message.agentTraceStreaming || false)
        : '';

    // Build text bubble if there's content
    let processedContent = message.content;
    const confidenceBadgeHtml = isMemoryAgent
        ? renderMemoryConfidenceBadgeHtml(message.memoryRetrievalAssessment || message.ciPromptDraft?.memoryRetrievalAssessment)
        : '';
    const ciFullPrompt = message.ciPromptDraft?.fullPrompt || message.ciPromptDraft?.editedFullPrompt;
    const hasCiPromptForPreview = ciFullPrompt && !!message.ciPromptDraft && (
        (message.memoryApprovalPrompt?.status === 'pending') ||
        (message.memoryApprovalPrompt?.status === 'approved')
    );
    if (hasCiPromptForPreview) {
        // Show file list + full crafted prompt with user_data tags rendered inline
        const memFiles = message.ciPromptDraft?.memoryFiles || [];
        const fileListHtml = memFiles.length
            ? `<p class="mem-prompt-files text-muted-foreground">Retrieved ${memFiles.length} memory file${memFiles.length === 1 ? '' : 's'}: ${memFiles.map(f => `<code class="mem-prompt-file" data-mem-file="${escapeHtml(f)}">${escapeHtml(f)}</code>`).join(', ')}</p>`
            : '';
        processedContent = `<div class="mem-prompt-preview leading-relaxed">
            ${fileListHtml}
            <div class="mem-prompt-box">
                <div class="mem-prompt-header-row">
                    <span class="mem-prompt-header text-muted-foreground">Revised prompt with added context</span>
                    <span class="mem-prompt-header-meta">
                        ${confidenceBadgeHtml}
                        <span class="mem-prompt-legend"><span class="mem-prompt-legend-swatch"></span> from private local memory</span>
                    </span>
                </div>
                <div class="mem-prompt-body">${renderTaggedPromptInline(ciFullPrompt)}</div>
            </div>
        </div>`;
    } else if (processedContent) {
        // First insert raw citation markers [1], [2] at correct positions (before HTML processing)
        if (message.citations && message.citations.length > 0) {
            processedContent = insertRawCitationMarkers(processedContent, message.citations);
        }

        // Then process with LaTeX/Markdown
        processedContent = processContentWithLatex(processedContent);

        // Style the citation markers [1], [2] into clickable elements
        if (message.citations && message.citations.length > 0) {
            processedContent = addInlineCitationMarkers(processedContent, message.id);
        }

        // Finally, enhance inline links into elegant button-style citations
        processedContent = enhanceInlineLinks(processedContent, message.id);
    }

    const textBubble = processedContent ? `
        <div class="${CLASSES.assistantBubble}">
            <div class="${CLASSES.assistantContent}">
                ${processedContent}
            </div>
        </div>
    ` : '';
    // Build imported thumbnails (small horizontal row before text)
    const thumbnailsBubble = buildImportedThumbnails(message.images);

    // Client-rendered chart (after the text, before generated images). The
    // spec is validated data rendered here as SVG; a chart whose data is
    // still streaming shows a placeholder in the same slot.
    const chartHtml = renderMessageCharts(message, { messageId: message.id })
        || (message.pendingArtifact === 'chart' ? renderChartPlaceholder() : '');
    const chartBubble = chartHtml ? `
        <div class="font-normal message-assistant-chart w-full" data-message-chart="${escapeHtmlAttribute(message.id)}">
            ${chartHtml}
        </div>
    ` : '';

    // Build image bubble for generated images (large, after text)
    const generatedImagesHtml = buildGeneratedImages(message.images);
    const imageBubble = generatedImagesHtml ? `
        <div class="font-normal message-assistant-images w-full">
            ${generatedImagesHtml}
        </div>
    ` : '';

    // Check if message is complete but has no user-visible output (no text, no reasoning, no images).
    // Reasoning-only responses can happen when generation is manually interrupted.
    const hasReasoningOutput = typeof message.reasoning === 'string' && message.reasoning.trim().length > 0;
    const hasNoOutput = !processedContent && !hasReasoningOutput && (!message.images || message.images.length === 0) && !hasAgentTrace && !chartHtml;
    const hasRenderableAssistantOutput = !!processedContent || !!generatedImagesHtml || !!thumbnailsBubble || !!chartHtml;
    const hideAssistantActionsDuringReasoning = !!message.streamingReasoning && !hasRenderableAssistantOutput;
    // Painted from storage while another tab writes it (restoredResponse.js):
    // what has arrived so far, no actions yet, and where the rest comes from.
    const isAnsweringElsewhere = message.answeringElsewhere === true;
    // Message is complete if:
    // - Not actively streaming reasoning
    // - streamingTokens is null/undefined (finalized)
    // - The session itself is not streaming (prevents false positives when switching sessions)
    const isMessageComplete = !message.streamingReasoning &&
        (message.streamingTokens === null || message.streamingTokens === undefined);
    const isSessionStreaming = options.isSessionStreaming || false;
    const noResponseNotice = (hasNoOutput && isMessageComplete && !isSessionStreaming && !message.inferenceError && !isAnsweringElsewhere) ? `
        <span class="text-xs text-muted-foreground opacity-70">[Model provider returned no response. Try a new prompt or a new session.]</span>
    ` : '';

    // Build citations section if there are citations
    const citationsBubble = buildCitationsSection(message.citations, message.id);
    const citationsToggle = buildCitationsToggleButton(message.citations, message.id);
    const hasCiPromptDraft = !!message.ciPromptDraft;
    const memoryPromptStatus = message.memoryApprovalPrompt?.status;
    const memoryFeatureEnabled = options.memoryFeatureEnabled !== false;
    const hasMemoryApprovalPrompt = memoryFeatureEnabled && hasCiPromptDraft && memoryPromptStatus === 'pending';
    const hasMemoryApprovedPrompt = hasCiPromptDraft && memoryPromptStatus === 'approved';
    const isMemoryStatusMessage = isMemoryAgent || Boolean(message.isLocalOnly && (hasAgentTrace || hasCiPromptDraft));
    let memoryApprovalActions = '';
    if (hasMemoryApprovalPrompt) {
        memoryApprovalActions = `
            <div class="flex items-center flex-wrap gap-1.5 w-full -mt-1 px-2">
                <button
                    type="button"
                    class="memory-approval-btn memory-approval-primary btn-ghost-hover inline-flex items-center gap-1 justify-center rounded-md text-[10px] font-medium transition-all duration-200 border px-2 py-1 shadow-sm"
                    data-message-id="${message.id}"
                    data-decision="yes"
                >
                    <svg class="w-2.5 h-2.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M4.5 12.75l6 6 9-13.5"></path></svg>
                    Include memory
                </button>
                <button
                    type="button"
                    class="memory-approval-btn memory-approval-secondary btn-ghost-hover inline-flex items-center gap-1 justify-center rounded-md text-[10px] font-medium transition-all duration-200 border px-2 py-1 shadow-sm"
                    data-message-id="${message.id}"
                    data-decision="always"
                >
                    <svg class="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="1.5"><path stroke-linecap="round" stroke-linejoin="round" d="M1.5 14l4 4 8-9.5"></path><path stroke-linecap="round" stroke-linejoin="round" d="M10.5 14l4 4 8-9.5"></path></svg>
                    Always include
                </button>
                <button
                    type="button"
                    class="memory-approval-btn btn-ghost-hover inline-flex items-center justify-center rounded-md text-[10px] font-medium transition-all duration-200 border border-border bg-background px-2 py-1 shadow-sm text-muted-foreground hover:text-foreground"
                    data-message-id="${message.id}"
                    data-decision="no"
                >
                    Skip
                </button>
                <button
                    type="button"
                    class="memory-preview-btn btn-ghost-hover inline-flex items-center gap-1 justify-center rounded-md text-[10px] transition-all duration-200 border border-border bg-background px-2 py-1 shadow-sm text-muted-foreground hover:text-foreground"
                    data-message-id="${message.id}"
                >
                    <svg class="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="1.5"><path stroke-linecap="round" stroke-linejoin="round" d="M2.036 12.322a1.012 1.012 0 010-.639C3.423 7.51 7.36 4.5 12 4.5c4.64 0 8.577 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.64 0-8.577-3.007-9.963-7.178z"></path><path stroke-linecap="round" stroke-linejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"></path></svg>
                    Edit prompt
                </button>
            </div>
        `;
    } else if (hasMemoryApprovedPrompt) {
        const approvedLabel = message.memoryApprovalPrompt?.autoIncluded ? 'Always include on' : 'Added context';
        memoryApprovalActions = `
            <div class="flex items-center flex-wrap gap-1.5 w-full -mt-1 px-2">
                <button
                    type="button"
                    class="memory-approval-btn memory-approval-success inline-flex items-center gap-1 justify-center rounded-md text-[10px] font-medium border px-2 py-1 shadow-sm cursor-default"
                    disabled
                >
                    <svg class="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="1.5"><path stroke-linecap="round" stroke-linejoin="round" d="M4.5 12.75l6 6 9-13.5"></path></svg>
                    ${approvedLabel}
                </button>
            </div>
        `;
    }
    const canRestoreScrubber = message.scrubber?.canRestore || message.scrubber?.redactedPrompt;
    const scrubberToggleButton = canRestoreScrubber ? `
        <button
            class="message-action-btn scrubber-restore-btn flex items-center justify-center w-7 h-7 rounded-md transition-colors hover:bg-muted/80 text-muted-foreground hover:text-foreground"
            data-message-id="${message.id}"
            aria-label="${message.scrubber?.restored ? 'Show redacted' : 'Restore PII'}"
            data-tooltip="${message.scrubber?.restored ? 'Show redacted' : 'Restore PII'}">
            <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor" class="w-4 h-4">
                <path stroke-linecap="round" stroke-linejoin="round" d="M9 15 3 9m0 0 6-6M3 9h12a6 6 0 0 1 0 12h-3" />
            </svg>
        </button>
    ` : '';
    const outputLimitAction = message.finishReason === 'length' ? `
        <span class="response-limit-notice inline-flex items-center gap-1.5 rounded-md border border-amber-300/70 bg-amber-50/70 px-2 py-1 text-[10px] text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-100">
            Output limit reached
        </span>
        <button
            class="message-action-btn continue-message-btn inline-flex h-7 items-center gap-1.5 rounded-md border border-border bg-background px-2 text-[10px] font-medium text-foreground transition-colors hover:bg-muted/80"
            data-message-id="${escapeHtmlAttribute(message.id)}"
            aria-label="Continue this response"
            data-tooltip="Continue this response">
            Continue
            <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor" class="h-3.5 w-3.5">
                <path stroke-linecap="round" stroke-linejoin="round" d="m9 18 6-6-6-6" />
            </svg>
        </button>
    ` : '';
    // Copy/Retry belong to a reply that has ended. While text is arriving the
    // row's footprint is reserved; finalizeStreamingMessage swaps in the row.
    const replyStillArriving = !replyHasEnded(message);
    const shouldShowMemoryStatusSpacer = (hideAssistantActionsDuringReasoning || isAnsweringElsewhere || replyStillArriving)
        && !isMemoryStatusMessage;
    const assistantActionsRow = (shouldShowMemoryStatusSpacer || isMemoryStatusMessage) ? (
        isMemoryStatusMessage
            ? ''
            : `
        <div class="assistant-actions-anchor assistant-actions-placeholder w-full -mt-1" aria-hidden="true"></div>
    `
    ) : `
        <div class="assistant-actions-anchor assistant-actions-row flex items-center justify-between gap-2 w-full -mt-1">
            <div class="flex items-center gap-1">
                <button
                    class="message-action-btn copy-message-btn flex items-center justify-center w-7 h-7 rounded-md transition-colors hover:bg-muted/80 text-muted-foreground hover:text-foreground"
                    data-message-id="${message.id}"
                    aria-label="Copy message"
                    data-tooltip="Copy message">
                    <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor" class="w-4 h-4">
                        <path stroke-linecap="round" stroke-linejoin="round" d="M15.666 3.888A2.25 2.25 0 0 0 13.5 2.25h-3c-1.03 0-1.9.693-2.166 1.638m7.332 0c.055.194.084.4.084.612v0a.75.75 0 0 1-.75.75H9a.75.75 0 0 1-.75-.75v0c0-.212.03-.418.084-.612m7.332 0c.646.049 1.288.11 1.927.184 1.1.128 1.907 1.077 1.907 2.185V19.5a2.25 2.25 0 0 1-2.25 2.25H6.75A2.25 2.25 0 0 1 4.5 19.5V6.257c0-1.108.806-2.057 1.907-2.185a48.208 48.208 0 0 1 1.927-.184" />
                    </svg>
                </button>
                <button
                    class="message-action-btn regenerate-message-btn flex items-center justify-center w-7 h-7 rounded-md transition-colors hover:bg-muted/80 text-muted-foreground hover:text-foreground"
                    data-message-id="${message.id}"
                    aria-label="Regenerate response"
                    data-tooltip="Regenerate response">
                    <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor" class="w-4 h-4">
                        <path stroke-linecap="round" stroke-linejoin="round" d="M16.023 9.348h4.992v-.001M2.985 19.644v-4.992m0 0h4.992m-4.993 0 3.181 3.183a8.25 8.25 0 0 0 13.803-3.7M4.031 9.865a8.25 8.25 0 0 1 13.803-3.7l3.181 3.182m0-4.991v4.99" />
                    </svg>
                </button>
                <button
                    class="message-action-btn fork-conversation-btn flex items-center justify-center w-7 h-7 rounded-md transition-colors hover:bg-muted/80 text-muted-foreground hover:text-foreground"
                    data-message-id="${message.id}"
                    aria-label="Fork conversation from here"
                    data-tooltip="Fork conversation from here">
                    <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor" class="w-4 h-4">
                        <path stroke-linecap="round" stroke-linejoin="round" d="M2 12h6c6 0 10-4 14-8m-4 0h4v4M8 12c6 0 10 4 14 8m-4 0h4v-4" />
                    </svg>
                </button>
                ${scrubberToggleButton}
                ${outputLimitAction}
                ${noResponseNotice}
            </div>
            ${citationsToggle}
        </div>
    `;

    return `
        <div class="${CLASSES.assistantWrapper}" data-message-id="${message.id}"${message.isLocalOnly ? ' data-auxiliary-reply' : ''}${scrubberRestoredAttribute}${getRawContentAttribute(message.content)}>
            <div class="${CLASSES.assistantGroup}">
                ${isMemoryAgent ? `
                <div class="${CLASSES.assistantHeader}" data-assistant-header>
                    <div class="flex items-center justify-center w-6 h-6 flex-shrink-0 rounded-full border border-border/50 shadow bg-muted">
                        ${memoryAgentIcon}
                    </div>
                    <span class="${CLASSES.assistantModelName}" style="font-size: 0.7rem;">Memory Agent <span class="text-muted-foreground" onmouseenter="this.classList.remove('text-muted-foreground')" onmouseleave="this.classList.add('text-muted-foreground')">(<a href="https://www.nvidia.com/en-us/data-center/solutions/confidential-computing/" target="_blank" style="text-decoration: none; color: inherit;">TEE</a>)</span></span>
                    <span class="${assistantTimeClass}" style="font-size: 0.7rem;">${formatTime(message.timestamp)}</span>
                </div>
                ` : `
                <div class="${CLASSES.assistantHeader}" data-assistant-header>
                    <div data-assistant-model-icon class="flex items-center justify-center w-6 h-6 flex-shrink-0 rounded-full border border-border/50 shadow ${bgClass}">
                        ${iconData.html}
                    </div>
                    <span data-assistant-model-name class="${CLASSES.assistantModelName}" style="font-size: 0.7rem;">${escapeHtml(displayModelName)}</span>
                    <span class="${assistantTimeClass}" style="font-size: 0.7rem;">${formatTime(message.timestamp)}</span>
                    ${tokenDisplay}
                </div>
                `}
                ${reasoningBubble}
                ${agentTraceBubble}
                ${thumbnailsBubble}
                ${textBubble}
                ${chartBubble}
                ${imageBubble}
                ${message.inferenceError ? buildResponseErrorHtml(message.inferenceError) : ''}
                ${isAnsweringElsewhere ? `<div class="px-2 py-1 answering-elsewhere" role="status" aria-live="polite">
                    <div class="pending-response-line"><span class="pending-response-label pending-response-streaming">Answering in another tab</span></div>
                </div>` : ''}
                ${memoryApprovalActions}
                ${assistantActionsRow}
                ${citationsBubble}
            </div>
        </div>
    `;
}

/**
 * Builds HTML for a typing indicator.
 * @param {string} id - Unique ID for the indicator element
 * @param {string} providerName - Provider name (e.g., "OpenAI", "Anthropic")
 * @returns {string} HTML string
 */
function buildTypingIndicator(id, providerName, modelName, timestamp, phase = 'requesting-key', progress = null, sessionId = '', { pdfPreview = false } = {}) {
    const isCouncil = providerName === 'LLM Council'
        || modelName === 'LLM Council'
        || providerName === 'Council'
        || modelName === 'Council'
        || providerName === 'Compare'
        || modelName === 'Compare'
        || providerName === 'Parallel'
        || modelName === 'Parallel';
    const iconData = isCouncil
        ? { html: buildCouncilModeIconHtml(), hasIcon: false }
        : getProviderIcon(providerName, 'w-3.5 h-3.5');
    const bgClass = iconData.hasIcon ? 'bg-white' : 'bg-muted';
    const displayModelName = isCouncil ? '' : extractShortModelName(modelName);
    const modelNameHtml = displayModelName
        ? `<span data-assistant-model-name class="${CLASSES.assistantModelName}" style="font-size: 0.7rem;">${escapeHtml(displayModelName)}</span>`
        : '';
    return `
        <div id="${id}" class="${pdfPreview ? 'pdf-preparation-indicator' : 'typing-indicator'} ${CLASSES.typingWrapper}"${pdfPreview ? ' role="status"' : ''} data-provider-name="${escapeHtmlAttribute(providerName)}" data-phase="${escapeHtmlAttribute(normalizePendingPhase(phase))}"${sessionId ? ` data-pending-session-id="${escapeHtmlAttribute(sessionId)}"` : ''}>
            <div class="${CLASSES.assistantGroup}">
                <div class="${CLASSES.assistantHeader}" data-assistant-header>
                    <div data-assistant-model-icon class="flex items-center justify-center w-6 h-6 flex-shrink-0 rounded-full border border-border/50 shadow ${bgClass} p-0.5">
                        ${iconData.html}
                    </div>
                    ${modelNameHtml}
                    <span class="${CLASSES.assistantTime}" style="font-size: 0.7rem;">${formatPendingTimestamp(timestamp)}</span>
                </div>
                <div class="px-2 py-1">
                    ${buildPendingIndicatorContent(phase, progress, sessionId)}
                </div>
                <div class="assistant-actions-anchor assistant-actions-placeholder w-full -mt-1" aria-hidden="true"></div>
            </div>
        </div>
    `;
}

/**
 * Builds HTML for the empty state (no messages).
 * Uses WELCOME_CONTENT configuration for customizable intro text.
 * Parses markdown content using marked.js for rich formatting support.
 * @returns {string} HTML string
 */
function buildEmptyState() {
    const welcomeContent = getWelcomeContent();
    // Parse markdown content using marked (loaded from CDN)
    const contentHtml = typeof marked !== 'undefined'
        ? marked.parse(welcomeContent.content)
        : escapeHtml(welcomeContent.content);

    // Parse title as inline markdown (for monospace/bold/italic support)
    const titleHtml = typeof marked !== 'undefined' && marked.parseInline
        ? marked.parseInline(welcomeContent.title)
        : escapeHtml(welcomeContent.title);

    // Parse optional subtitle as inline markdown
    const subtitleHtml = welcomeContent.subtitle
        ? (typeof marked !== 'undefined' && marked.parseInline
            ? marked.parseInline(welcomeContent.subtitle)
            : escapeHtml(welcomeContent.subtitle))
        : '';

    // Logo SVG - shown when WELCOME_SHOW_LOGO is true
    const logoHtml = WELCOME_SHOW_LOGO ? `
            <svg xmlns="http://www.w3.org/2000/svg" class="${CLASSES.emptyStateIcon}" viewBox="0 0 24 24" fill="currentColor">
                <path d="M8.7,14.2C8,14.7,7.1,15,6.2,15H4c-0.6,0-1,0.4-1,1s0.4,1,1,1h2.2c1.3,0,2.6-0.4,3.7-1.2c0.4-0.3,0.5-1,0.2-1.4C9.7,13.9,9.1,13.8,8.7,14.2z"/>
                <path d="M13,10.7c0.3,0,0.6-0.1,0.8-0.3C14.5,9.5,15.6,9,16.8,9h0.8l-0.3,0.3c-0.4,0.4-0.4,1,0,1.4c0.2,0.2,0.5,0.3,0.7,0.3s0.5-0.1,0.7-0.3l2-2c0.1-0.1,0.2-0.2,0.2-0.3c0.1-0.2,0.1-0.5,0-0.8c-0.1-0.1-0.1-0.2-0.2-0.3l-2-2c-0.4-0.4-1-0.4-1.4,0s-0.4,1,0,1.4L17.6,7h-0.8c-1.8,0-3.4,0.8-4.6,2.1c-0.4,0.4-0.3,1,0.1,1.4C12.5,10.7,12.8,10.7,13,10.7z"/>
                <path d="M20.7,15.3l-2-2c-0.4-0.4-1-0.4-1.4,0s-0.4,1,0,1.4l0.3,0.3h-1.5c-1.6,0-2.9-0.9-3.6-2.3l-1.2-2.4C10.3,8.3,8.2,7,5.9,7H4C3.4,7,3,7.4,3,8s0.4,1,1,1h1.9c1.6,0,2.9,0.9,3.6,2.3l1.2,2.4c1,2.1,3.1,3.4,5.4,3.4h1.5l-0.3,0.3c-0.4,0.4-0.4,1,0,1.4c0.2,0.2,0.5,0.3,0.7,0.3s0.5-0.1,0.7-0.3l2-2C21.1,16.3,21.1,15.7,20.7,15.3z"/>
            </svg>` : '';

    return `
        <div class="${CLASSES.emptyStateWrapper} welcome-landing">
            ${logoHtml}
            <p class="welcome-title">${titleHtml}</p>
            ${subtitleHtml ? `<p class="welcome-subtitle">${subtitleHtml}</p>` : ''}
            ${contentHtml ? `<div class="max-w-2xl px-20 mx-auto mt-6 prose prose-sm text-left"><div class="welcome-content">${contentHtml}</div></div>` : ''}
        </div>
    `;
}

/**
 * Builds HTML for a divider message (e.g., for forked sessions).
 * @param {Object} message - Message object with content and metadata
 * @returns {string} HTML string
 */
function buildDividerMessage(message) {
    return `
        <div class="w-full flex items-center justify-center gap-4 select-none fade-in opacity-80">
            <div class="h-px bg-muted-foreground/20 flex-1 max-w-[100px] sm:max-w-[140px]"></div>
            <div class="flex items-center gap-1 text-xs text-muted-foreground">
                <span class="opacity-70">Branched from</span>
                <button
                    onclick="window.app.switchSession('${message.forkedFromSessionId}')"
                    class="hover:text-foreground dark:hover:text-gray-200 font-medium underline underline-offset-2 transition-colors cursor-pointer"
                    title="Go back to original session"
                >
                    this past session
                </button>
            </div>
            <div class="h-px bg-muted-foreground/20 flex-1 max-w-[100px] sm:max-w-[140px]"></div>
        </div>
    `;
}

/**
 * Builds HTML for a "shared" indicator at the end of messages.
 * Shows that chat is shared up until this point.
 * @param {string} shareId - The share ID for the session
 * @returns {string} HTML string
 */
export function buildSharedIndicator() {
    return `
        <div class="w-full flex items-center justify-center gap-4 select-none fade-in opacity-80 mt-4 mb-4">
            <div class="h-px bg-primary/30 flex-1 max-w-[80px] sm:max-w-[120px]"></div>
            <div class="flex items-center gap-1.5 text-xs text-muted-foreground">
                <!-- Arrow up from box icon -->
                <svg class="w-3.5 h-3.5 text-primary flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="1.5">
                    <path stroke-linecap="round" stroke-linejoin="round" d="M3 16.5v2.25A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75V16.5m-13.5-9L12 3m0 0 4.5 4.5M12 3v13.5" />
                </svg>
                <span><span onclick="document.getElementById('share-btn')?.click()" class="cursor-pointer hover:text-foreground transition-colors underline underline-offset-2" title="Open share settings">Shared content</span> ends here and messages below are private</span>
            </div>
            <div class="h-px bg-primary/30 flex-1 max-w-[80px] sm:max-w-[120px]"></div>
        </div>
    `;
}

/**
 * Builds HTML for an "imported" indicator showing where the shared content ends.
 * Displayed at the point where imported messages end and new messages begin.
 * @param {number} importedCount - Number of messages that were imported
 * @returns {string} HTML string
 */
export function buildImportedIndicator(importedCount) {
    return `
        <div class="w-full flex items-center justify-center gap-4 select-none fade-in opacity-80 mt-4 mb-4">
            <div class="h-px bg-muted-foreground/30 flex-1 max-w-[80px] sm:max-w-[120px]"></div>
            <div class="flex items-center gap-1.5 text-xs text-muted-foreground">
                <!-- Arrow down to box icon (imported) -->
                <svg class="w-3.5 h-3.5 text-muted-foreground flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="1.5">
                    <path stroke-linecap="round" stroke-linejoin="round" d="M3 16.5v2.25A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75V16.5M16.5 12 12 16.5m0 0L7.5 12m4.5 4.5V3" />
                </svg>
                <span>Imported content ends here and messages below are private</span>
            </div>
            <div class="h-px bg-muted-foreground/30 flex-1 max-w-[80px] sm:max-w-[120px]"></div>
        </div>
    `;
}

// Resolve the same model name and provider for full renders and live headers.
export function resolveAssistantModel(message, models, sessionModelName) {
    // Determine provider name and model name
    const defaultModelName = window.app && typeof window.app.getDefaultModelName === 'function'
        ? window.app.getDefaultModelName()
        : 'OpenAI: GPT-5.3 Instant';
    // For assistant messages, prefer the model stored on the message itself
    const storedModel = message.model || sessionModelName || defaultModelName;
    const isModelId = typeof storedModel === 'string' && storedModel.includes('/');
    const modelsArray = Array.isArray(models) ? models : [];

    // Resolve model: storedModel can be either a model ID (e.g., "openai/gpt-5.2-chat")
    // or a display name (e.g., "OpenAI: GPT-5.2 Instant"). Look up by ID first, then by name.
    // Note: O(n) lookup per message - acceptable for typical chat sizes (<100 messages)
    const modelOption = isModelId
        ? modelsArray.find(m => m.id === storedModel)
        : modelsArray.find(m => m.name === storedModel);

    // Get display name: prefer model lookup, then API display name override, then stored value
    let modelName;
    if (modelOption) {
        modelName = modelOption.name;
    } else if (isModelId && typeof openRouterAPI !== 'undefined' && openRouterAPI.getDisplayName) {
        // Try to get display name from API overrides (e.g., "openai/gpt-5.2-chat" -> "OpenAI: GPT-5.2 Instant")
        modelName = openRouterAPI.getDisplayName(storedModel, storedModel);
    } else {
        modelName = storedModel;
    }
    const providerName = modelOption?.provider
        ? resolveProvider(modelOption.provider).displayName
        : resolveProviderFromModelReference(isModelId ? storedModel : modelName).displayName;
    return { providerName, modelName };
}

/**
 * Builds HTML for a single message (user or assistant).
 * @param {Object} message - Message object with role, content, etc.
 * @param {Object} helpers - Helper functions { processContentWithLatex, formatTime }
 * @param {Array} models - Array of model objects for provider lookup
 * @param {string} sessionModelName - Current session's model name
 * @param {Object} options - Template options (e.g., isEditing for user messages)
 * @returns {string} HTML string
 */
export function buildMessageHTML(message, helpers, models, sessionModelName, options = {}) {
    if (message.role === 'system' && message.type === 'divider') {
        return buildDividerMessage(message);
    } else if (message.role === 'user') {
        return buildUserMessage(message, options);
    } else {
        const { providerName, modelName } = resolveAssistantModel(message, models, sessionModelName);

        return buildAssistantMessage(message, helpers, providerName, modelName, options);
    }
}

export {
    buildTypingIndicator,
    buildEmptyState,
    buildGeneratedImages,
    buildReasoningTrace,
    buildCitationsSection,
    buildCitationsToggleButton,
    CLASSES
};

// Make functions available globally for ChatArea and reasoning toggle
if (typeof window !== 'undefined') {
    window.MessageTemplates = window.MessageTemplates || {};
    window.MessageTemplates.buildGeneratedImages = buildGeneratedImages;
    window.MessageTemplates.buildReasoningTrace = buildReasoningTrace;
    window.MessageTemplates.buildCitationsSection = buildCitationsSection;
    window.MessageTemplates.buildCitationsToggleButton = buildCitationsToggleButton;
    window.MessageTemplates.insertRawCitationMarkers = insertRawCitationMarkers;
    window.MessageTemplates.addInlineCitationMarkers = addInlineCitationMarkers;
    window.MessageTemplates.enhanceInlineLinks = enhanceInlineLinks;
    window.buildMessageHTML = buildMessageHTML; // Make buildMessageHTML globally available

    // A trace opens and closes by height (grid rows 0fr ↔ 1fr on its body),
    // a transition rather than a display flip, so a second press mid-way
    // reverses from wherever it is. The fade edge is re-synced once the
    // box has its final height. Returns whether the trace is now opening.
    function openTraceBody(contentEl) {
        const body = contentEl.closest('.reasoning-body');
        const opening = body ? body.dataset.open !== 'true' : false;
        if (!body) return opening;
        body.dataset.open = String(opening);
        if (opening) {
            syncScrollFade(contentEl);
            body.addEventListener('transitionend', event => {
                if (event.target === body && event.propertyName === 'grid-template-rows') syncScrollFade(contentEl);
            }, { once: true });
        }
        return opening;
    }

    // Global function to toggle reasoning trace visibility
    window.toggleReasoning = function(messageId) {
        const contentEl = document.getElementById(`reasoning-content-${messageId}`);
        const chevronEl = document.querySelector(`#reasoning-toggle-${messageId} .reasoning-chevron`);

        if (contentEl && chevronEl) {
            const opening = openTraceBody(contentEl);
            chevronEl.style.transform = opening ? 'rotate(180deg)' : 'rotate(0deg)';
            if (opening) reasoningExpandedState.add(messageId);
            else reasoningExpandedState.delete(messageId);

            // Update scroll button visibility after content change
            if (window.app && window.app.updateScrollButtonVisibility) {
                window.app.updateScrollButtonVisibility();
            }
        }
    };

    window.toggleAgentTrace = function(messageId) {
        const contentEl = document.getElementById(`agent-trace-content-${messageId}`);
        const chevronEl = document.querySelector(`#agent-trace-toggle-${messageId} .reasoning-chevron`);

        if (contentEl && chevronEl) {
            const opening = openTraceBody(contentEl);
            chevronEl.style.transform = opening ? 'rotate(180deg)' : '';
            preferencesStore.savePreference(PREF_KEYS.agentTraceExpanded, opening);
        }
    };
}
