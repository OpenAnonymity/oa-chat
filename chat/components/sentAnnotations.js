export const annotationIcon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M7.5 3.5h9A4.5 4.5 0 0 1 21 8v6a4.5 4.5 0 0 1-4.5 4.5h-.9c-.5 0-.9.2-1.3.5l-1.6 1.4a1.1 1.1 0 0 1-1.4 0L9.7 19c-.4-.3-.8-.5-1.3-.5h-.9A4.5 4.5 0 0 1 3 14V8a4.5 4.5 0 0 1 4.5-4.5Z"/>
    <path d="M8.5 8.5h7M8.5 12h4"/>
</svg>`;

// Ignore auxiliary rows (such as Memory retrieval) inside the same turn.
export function adjacentTurnRow(row, direction) {
    let next = row?.[direction];
    while (next && (!next.hasAttribute('data-message-id') || next.hasAttribute('data-auxiliary-reply'))) {
        next = next[direction];
    }
    return next;
}

// Older replies can contain model-written marks. Hide them in the rendered
// answer to an annotated prompt while preserving literal code and quotations.
export function hideLegacyAnnotationMarks(row) {
    const prompt = adjacentTurnRow(row, 'previousElementSibling');
    if (!prompt?.querySelector(':scope > div > details.sent-annotations') ||
        row.hasAttribute('data-auxiliary-reply')) return;
    for (const answer of row.querySelectorAll('.message-assistant .message-content')) {
        const walker = document.createTreeWalker(answer, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            if (node.data.includes('[Annotation ') &&
                !node.parentElement.closest('pre, code, a, button, blockquote, .katex, [aria-hidden="true"]')) {
                node.data = node.data.replace(/\[Annotation \d+\]/g, '');
            }
        }
    }
}
