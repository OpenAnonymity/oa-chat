export const QUICK_ASK_MODEL_IDS = Object.freeze([
    'openai/gpt-6-luna',
    'mistralai/mistral-small-3.2-24b-instruct',
    'amazon/nova-micro-v1'
]);

// Fallback catalog rates in USD per token, including long-context tiers.
export function hasLowQuickAskRates(pricing) {
    const within = (rate, limit) => (
        (typeof rate === 'number' || (typeof rate === 'string' && rate.trim() !== '')) &&
        Number.isFinite(Number(rate)) && Number(rate) >= 0 && Number(rate) <= limit
    );
    const tiers = pricing?.overrides ?? [];
    return Array.isArray(tiers) && [pricing, ...tiers].every(tier =>
        tier && within(tier.prompt ?? pricing.prompt, 0.10 / 1_000_000) &&
        within(tier.completion ?? pricing.completion, 0.50 / 1_000_000));
}

const DEFAULT_MAX_SELECTION_CHARS = 240;

export function normalizeQuickAskSelection(text, options = {}) {
    const maxChars = Number.isFinite(options.maxChars)
        ? Math.max(1, options.maxChars)
        : DEFAULT_MAX_SELECTION_CHARS;
    const normalized = String(text || '')
        .replace(/\s+/g, ' ')
        .trim();

    if (!normalized) return '';
    if (normalized.length <= maxChars) return normalized;
    return `${normalized.slice(0, maxChars).trimEnd()}...`;
}

// "Add to chat": the selection as a Markdown quote for the main composer.
// Keeps line breaks (unlike the Ask question) and ends ready to type. Lines
// inside code fences are kept exactly (spaces and blank lines).
export function formatSelectionQuote(text) {
    const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
    while (lines.length && !lines[0].trim()) lines.shift();
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    if (!lines.length) return '';
    const quoted = [];
    let openFence = '';
    for (const line of lines) {
        const fence = line.match(/^ {0,3}(`{3,})/)?.[1] || '';
        if (openFence) {
            quoted.push(line ? `> ${line}` : '>');
            if (fence && fence.length >= openFence.length && line.trim() === fence) openFence = '';
            continue;
        }
        if (fence) openFence = fence;
        const trimmed = line.trimEnd();
        const blank = !trimmed.trim();
        if (blank && quoted[quoted.length - 1] === '>') continue;
        quoted.push(blank ? '>' : `> ${trimmed}`);
    }
    return `${quoted.join('\n')}\n\n`;
}

// The canonical user message for "Add to chat" annotations: each quote,
// then its optional comment, then whatever was typed in the composer. With no
// annotations the typed text is returned unchanged.
export function composeAnnotatedMessage(annotations, text) {
    return buildAnnotatedMessage(annotations, text).content;
}

// Store section lengths so the transcript can fold the canonical user prompt.
export function buildAnnotatedMessage(annotations, text) {
    const typed = String(text ?? '');
    const parts = [];
    const layout = [];
    for (const note of Array.isArray(annotations) ? annotations : []) {
        const quoted = formatSelectionQuote(note?.quote).slice(0, -2);
        if (!quoted) continue;
        const comment = String(note.comment || '').trim();
        layout.push([quoted.length, comment.length]);
        parts.push(quoted);
        if (comment) parts.push(comment);
    }
    if (!layout.length) return { content: typed, layout };
    if (typed.trim()) parts.push(typed.trim());
    return { content: parts.join('\n\n').trim(), layout };
}

export function readSentAnnotations(content, layout) {
    if (typeof content !== 'string' || !Array.isArray(layout) || !layout.length) return null;
    let offset = 0;
    const notes = [];
    function readPart(length) {
        if (offset && content.slice(offset, offset + 2) !== '\n\n') return null;
        if (offset) offset += 2;
        const part = content.slice(offset, offset + length);
        offset += length;
        return part.length === length ? part : null;
    }
    for (const entry of layout) {
        if (!Array.isArray(entry) || entry.length !== 2) return null;
        const [quoteLength, commentLength] = entry;
        if (!Number.isSafeInteger(quoteLength) || quoteLength < 1 ||
            !Number.isSafeInteger(commentLength) || commentLength < 0) return null;
        const quoted = readPart(quoteLength);
        if (!quoted || !quoted.split('\n').every(line => line === '>' || line.startsWith('> '))) return null;
        const comment = commentLength ? readPart(commentLength) : '';
        if (comment === null) return null;
        notes.push({ quote: quoted.replace(/^> ?/gm, ''), comment });
    }
    if (offset < content.length && !content.startsWith('\n\n', offset)) return null;
    return { notes, text: content.slice(offset + 2) };
}

// Number only the active request. An edited Memory prompt is authoritative:
// add labels only if it still contains the complete, sanitized user prompt.
export function annotationPromptForModel(message, requestText = message?.content) {
    const content = message?.content;
    const annotation = readSentAnnotations(content, message?.annotationLayout);
    if (!annotation || typeof requestText !== 'string') return requestText;
    const start = requestText.indexOf(content);
    if (start < 0 || start !== requestText.lastIndexOf(content)) return requestText;

    const notes = annotation.notes.map(({ quote, comment }, index) => {
        const quoted = quote.split('\n').map(line => '> ' + line).join('\n');
        return `Annotation ${index + 1}:\n${quoted}${comment ? '\n\n' + comment : ''}`;
    });
    const instruction = 'For this reply, put [Annotation N] immediately after the punctuation of the sentence that directly answers annotation N. Use the number listed below, once per answered note. If one sentence answers two notes, put both marks there. Keep marks out of headings, code and end-of-reply lists. Omit the mark for any note you do not answer.';
    const numbered = [instruction, ...notes, annotation.text].filter(Boolean).join('\n\n');
    return requestText.slice(0, start) + numbered + requestText.slice(start + content.length);
}

// Finds `needle` in text split across nodes (the text nodes of a rendered
// message) and returns node indexes and offsets for a DOM Range, choosing the
// occurrence nearest `hintOffset` (where the annotation started before the
// message was re-rendered). Returns null when the text is gone.
export function locateTextSpan(nodeTexts, needle, hintOffset = 0) {
    const texts = (Array.isArray(nodeTexts) ? nodeTexts : []).map(value => String(value ?? ''));
    const target = String(needle ?? '');
    if (!target) return null;
    const whole = texts.join('');
    let best = -1;
    for (let at = whole.indexOf(target); at !== -1; at = whole.indexOf(target, at + 1)) {
        if (best === -1 || Math.abs(at - hintOffset) < Math.abs(best - hintOffset)) best = at;
    }
    if (best === -1) return null;
    const position = (offset, preferEnd) => {
        let consumed = 0;
        for (let index = 0; index < texts.length; index += 1) {
            const length = texts[index].length;
            const inside = preferEnd ? offset <= consumed + length : offset < consumed + length;
            if (inside && length) return { node: index, offset: offset - consumed };
            consumed += length;
        }
        return null;
    };
    const start = position(best, false);
    const end = position(best + target.length, true);
    return start && end ? { start, end, index: best } : null;
}

export function buildQuickAskQuestion(selection) {
    const normalized = normalizeQuickAskSelection(selection);
    return normalized ? `Briefly explain "${normalized}" in context.` : '';
}

function omitPdfAttachments(message) {
    if (!Array.isArray(message?.content)) return message;
    return {
        ...message,
        content: message.content.map(part => {
            const filename = part?.file?.filename;
            const fileData = part?.file?.file_data;
            const isPdf = part?.type === 'file' && (
                (typeof filename === 'string' && /\.pdf$/i.test(filename.trim())) ||
                (typeof fileData === 'string' && /^data:application\/pdf(?:;|,)/i.test(fileData))
            );
            // Quick Ask explains existing conversation text without reopening PDFs.
            // A text marker also keeps an attachment-only message nonempty.
            return isPdf
                ? { type: 'text', text: '[PDF attachment omitted from this quick explanation.]' }
                : part;
        })
    };
}

export function buildQuickAskMessages(conversationMessages, selection) {
    const question = buildQuickAskQuestion(selection);
    if (!question) return [];
    const baseMessages = Array.isArray(conversationMessages) ? conversationMessages : [];
    return [
        ...baseMessages.map(omitPdfAttachments),
        {
            role: 'user',
            content: question
        }
    ];
}
