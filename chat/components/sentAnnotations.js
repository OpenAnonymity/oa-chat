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

// Match against the rendered answer on this device, including historical replies.
// A tie or a weak match leaves the annotation in its disclosure.
const COMMON_WORDS = new Set('a an and are as at be been but by can could did do does for from had has have how i if in into is it its me more my of on or our please should so than that the their them then there these they this those to us was we were what when which who why will with would you your'.split(' '));
const PASSAGE = 'p, li, td, th, dd, dt, h1, h2, h3, h4, h5, h6';

function words(text) {
    return text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
}

function replyPassages(answer) {
    const texts = new Map();
    const walker = document.createTreeWalker(answer, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const parent = node.parentElement;
        if (parent.closest('pre, button, [aria-hidden="true"], .katex-mathml, .sent-annotation-ref')) continue;
        const block = parent.closest(PASSAGE);
        const host = block && answer.contains(block) ? block : answer;
        if (!texts.has(host)) texts.set(host, []);
        texts.get(host).push(node.nodeValue);
    }
    return Array.from(texts, ([host, parts]) => {
        const tokens = words(parts.join(''));
        return { host, phrase: ' ' + tokens.join(' ') + ' ', terms: new Set(tokens) };
    });
}

function matchingPassage(passages, item) {
    const parts = ['blockquote', 'p'].map(selector => words(item.querySelector(selector)?.textContent || ''));
    const terms = new Set(parts.flat().filter(word => !COMMON_WORDS.has(word)));
    if (!terms.size) return null;
    const phrases = parts.filter((tokens, index) => {
        const meaningful = tokens.filter(word => !COMMON_WORDS.has(word));
        // A short selected name can identify its passage. A one-word comment
        // like "Explain" cannot identify what the user wanted explained.
        return meaningful.length >= (index === 0 ? 1 : 2);
    }).map(tokens => ' ' + tokens.join(' ') + ' ');
    let best = null;
    let bestScore = 0;
    for (const passage of passages) {
        let shared = 0;
        for (const word of terms) if (passage.terms.has(word)) shared++;
        const exact = phrases.some(phrase => passage.phrase.includes(phrase));
        if (!exact && shared < 2) continue;
        // An explicit quotation outranks partial overlap with another passage.
        const score = shared + (exact ? terms.size + 1 : 0);
        if (score > bestScore) {
            bestScore = score;
            best = passage.host;
        } else if (score === bestScore) {
            best = null;
        }
    }
    return best;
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
        const passages = replyPassages(answer);
        for (const item of details.querySelectorAll('[data-annotation-number]')) {
            const host = matchingPassage(passages, item);
            if (!host) continue;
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
            host.insertBefore(link, host.querySelector(':scope > ul, :scope > ol'));
        }
    }
}
