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

// The message the model receives for "Add to chat" annotations: each quote,
// then its optional comment, then whatever was typed in the composer. With no
// annotations the typed text is returned unchanged.
export function composeAnnotatedMessage(annotations, text) {
    const typed = String(text ?? '');
    const list = (Array.isArray(annotations) ? annotations : [])
        .filter(annotation => String(annotation?.quote || '').trim());
    if (!list.length) return typed;
    const parts = list.map(annotation => {
        const comment = String(annotation.comment || '').trim();
        return formatSelectionQuote(annotation.quote) + (comment ? `${comment}\n\n` : '');
    });
    return `${parts.join('')}${typed.trim()}`.trim();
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
