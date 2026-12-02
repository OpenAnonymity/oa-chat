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

// The label is painted by CSS so copying or selecting answer text excludes it.
export function linkReplyAnnotations(row) {
    const prompt = adjacentTurnRow(row, 'previousElementSibling');
    const details = prompt?.querySelector(':scope > div > details.sent-annotations');
    if (!details || row.hasAttribute('data-streaming-pending') || row.hasAttribute('data-auxiliary-reply')) return;
    const synthesis = row.querySelector('[data-council-lane-body="synthesis"] .message-content');
    const answers = synthesis ? [synthesis] : row.querySelectorAll('.message-assistant .message-content');
    for (const answer of answers) {
        if (!answer.textContent.trim() || answer.querySelector('.sent-annotation-ref')) continue;
        const tail = answer.lastElementChild;
        const host = tail?.tagName === 'P' ? tail : answer;
        for (const item of details.querySelectorAll('[data-annotation-number]')) {
            const link = document.createElement('a');
            const itemId = item.id;
            link.className = 'sent-annotation-ref';
            link.href = '#' + encodeURIComponent(itemId);
            link.setAttribute('aria-label', 'Annotation ' + item.dataset.annotationNumber);
            link.addEventListener('click', event => {
                event.preventDefault();
                // Editing or refreshing the prompt can replace the disclosure.
                const target = document.getElementById(itemId);
                const disclosure = target?.closest('details.sent-annotations');
                if (!disclosure) return;
                const reveal = () => {
                    const source = target.querySelector('.sent-annotation-source');
                    target.focus({ preventScroll: Boolean(source) });
                    source?.click();
                };
                if (disclosure.open) {
                    reveal();
                } else {
                    // The shared disclosure controller clears inert on toggle.
                    disclosure.addEventListener('toggle', () => {
                        if (disclosure.open) reveal();
                    }, { once: true });
                    disclosure.open = true;
                }
            });
            host.appendChild(link);
        }
    }
}
