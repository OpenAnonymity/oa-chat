export const annotationIcon = '<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.8" stroke="currentColor" width="15" height="15" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M4 5.5A1.5 1.5 0 0 1 5.5 4h13A1.5 1.5 0 0 1 20 5.5v10a1.5 1.5 0 0 1-1.5 1.5H9l-4 3.5V17a1 1 0 0 1-1-1z M8.5 9h7 M8.5 12.5h4.5" /></svg>';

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
                if (disclosure.open) {
                    target.focus();
                } else {
                    // The shared disclosure controller clears inert on toggle.
                    disclosure.addEventListener('toggle', () => {
                        if (disclosure.open) target.focus();
                    }, { once: true });
                    disclosure.open = true;
                }
            });
            host.appendChild(link);
        }
    }
}
