// Turns a cloned selection (Range.cloneContents()) from a rendered assistant
// message back into Markdown for "Add to chat". Selection.toString() is not
// enough: KaTeX renders every formula twice (visible HTML plus a hidden
// MathML copy), code blocks carry a "python · Copy code" header, and links
// are shown as domain chips.
//
// Works on plain DOM-like nodes so it can be tested without a browser.

const ELEMENT = 1;
const TEXT = 3;
const FRAGMENT = 11;

const BLOCKS = new Set([
    'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'DD', 'DETAILS', 'DIV', 'DL', 'DT',
    'FIGCAPTION', 'FIGURE', 'FOOTER', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER',
    'HR', 'LI', 'OL', 'P', 'SECTION', 'SUMMARY', 'TABLE', 'UL'
]);
const SKIPPED = new Set(['BUTTON', 'SCRIPT', 'STYLE', 'SVG', 'IMG', 'TEMPLATE', 'INPUT', 'TEXTAREA', 'SELECT']);
const LIST_MARKER = /^(?:- |\d+\. )/;
const FENCE = /^ {0,3}(`{3,})/;

export const ADD_TO_CHAT_MAX_CHARS = 20000;

const tagOf = node => String(node?.nodeName || '').toUpperCase();
const hasClass = (node, name) => Boolean(node?.classList?.contains?.(name));

function texSource(katexNode) {
    const annotation = katexNode.querySelector?.('annotation[encoding="application/x-tex"]');
    return annotation?.textContent?.trim() || '';
}

// Raw text of a code element: whitespace kept, <br> as a newline.
function rawText(node) {
    if (!node) return '';
    if (node.nodeType === TEXT) return String(node.nodeValue || '');
    if (tagOf(node) === 'BR') return '\n';
    if (SKIPPED.has(tagOf(node))) return '';
    return Array.from(node.childNodes || []).map(rawText).join('');
}

function longestBacktickRun(text) {
    return Math.max(0, ...(String(text).match(/`+/g) || []).map(run => run.length));
}

export function fencedCode(code, language = '') {
    const body = String(code || '').replace(/^\n+/, '').replace(/\n+$/, '');
    if (!body.trim()) return '';
    const fence = '`'.repeat(Math.max(3, longestBacktickRun(body) + 1));
    return `${fence}${language}\n${body}\n${fence}`;
}

function inlineCode(code) {
    const text = String(code || '').replace(/\n/g, ' ');
    if (!text.trim()) return '';
    const ticks = '`'.repeat(longestBacktickRun(text) + 1);
    const pad = /^`|`$/.test(text) ? ' ' : '';
    return `${ticks}${pad}${text}${pad}${ticks}`;
}

function codeLanguage(pre) {
    const code = Array.from(pre.childNodes || []).find(child => tagOf(child) === 'CODE');
    const match = String(code?.getAttribute?.('class') || '').match(/(?:^|\s)language-([\w+#.-]+)/);
    return match ? match[1] : '';
}

function linkTarget(node) {
    const url = node.getAttribute?.('data-url') || node.getAttribute?.('href') || '';
    if (!/^https?:\/\//i.test(url)) return '';
    return url.replace(/[\s()<>]/g, ch => `%${ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);
}

const escapeLabel = text => text.replace(/[[\]]/g, ch => `\\${ch}`);

function inlineText(node, ctx) {
    const inner = [];
    walkChildren(node, inner, { ...ctx, item: null });
    return inner.filter(part => typeof part === 'string').join('').replace(/\s+/g, ' ').trim();
}

function listItemNumber(node, ctx) {
    const parent = node.parentNode;
    let position = 0;
    for (let sibling = node.previousSibling; sibling; sibling = sibling.previousSibling) {
        if (tagOf(sibling) === 'LI') position += 1;
    }
    // The list holding the first selected item keeps its live numbering.
    const first = ctx.firstItem;
    if (first) {
        if (!first.list) {
            first.list = parent;
            first.base = first.number - position;
        }
        if (first.list === parent) return first.base + position;
    }
    const start = Number.parseInt(parent?.getAttribute?.('start'), 10);
    return (Number.isFinite(start) ? start : 1) + position;
}

function markStarted(ctx) {
    if (ctx.item) ctx.item.fresh = false;
}

// out holds strings and { code } blocks; only strings are reflowed later.
function walk(node, out, ctx) {
    if (!node) return;
    if (node.nodeType === TEXT) {
        const value = String(node.nodeValue || '').replace(/\s+/g, ' ');
        if (value.trim()) markStarted(ctx);
        out.push(value);
        return;
    }
    if (node.nodeType !== ELEMENT && node.nodeType !== FRAGMENT) return;

    if (node.nodeType === ELEMENT) {
        const tag = tagOf(node);
        if (SKIPPED.has(tag)) return;
        if (hasClass(node, 'code-block-header') || hasClass(node, 'katex-mathml')) return;
        if (node.getAttribute?.('aria-hidden') === 'true' && !hasClass(node, 'katex-html')) return;

        if (hasClass(node, 'katex')) {
            const tex = texSource(node);
            if (tex) {
                markStarted(ctx);
                out.push(ctx.display ? `\n$$\n${tex}\n$$\n` : `$${tex}$`);
                return;
            }
        }
        if (hasClass(node, 'katex-display')) {
            walkChildren(node, out, { ...ctx, display: true });
            return;
        }
        if (tag === 'BR') {
            out.push('\n');
            return;
        }
        if (tag === 'PRE') {
            markStarted(ctx);
            out.push({ code: rawText(node), language: codeLanguage(node) });
            return;
        }
        if (tag === 'CODE') {
            markStarted(ctx);
            out.push(inlineCode(rawText(node)));
            return;
        }
        if (tag === 'A' && hasClass(node, 'sent-annotation-ref')) return;
        if (tag === 'A') {
            const url = linkTarget(node);
            const label = inlineText(node, ctx);
            if (label || url) markStarted(ctx);
            out.push(url ? `[${escapeLabel(label || url)}](${url})` : label);
            return;
        }
        if (tag === 'TR') {
            const cells = Array.from(node.childNodes || [])
                .filter(cell => ['TD', 'TH'].includes(tagOf(cell)))
                .map(cell => inlineText(cell, ctx).replace(/\|/g, '\\|'));
            if (!cells.length) return;
            out.push(`\n| ${cells.join(' | ')} |`);
            // GFM needs a separator after the first row.
            if (ctx.table && !ctx.table.separated) {
                ctx.table.separated = true;
                out.push(`\n| ${cells.map(() => '---').join(' | ')} |`);
            }
            return;
        }
        if (tag === 'TABLE') {
            out.push('\n');
            walkChildren(node, out, { ...ctx, table: { separated: false } });
            out.push('\n');
            return;
        }
        if (/^H[1-6]$/.test(tag)) {
            out.push(`\n${'#'.repeat(Number(tag[1]))} ${inlineText(node, ctx)}\n`);
            markStarted(ctx);
            return;
        }
        if (tag === 'HR') {
            out.push('\n---\n');
            return;
        }
        if (tag === 'BLOCKQUOTE') {
            const inner = [];
            walkChildren(node, inner, { ...ctx, item: null });
            if (inner.every(part => typeof part === 'string')) {
                const quoted = reflow(inner.join('')).split('\n').map(line => (line ? `> ${line}` : '>')).join('\n');
                out.push(`\n${quoted}\n`);
                markStarted(ctx);
                return;
            }
            out.push(...inner);
            return;
        }
        if (tag === 'UL' || tag === 'OL') {
            // A nested list continues its parent item without a blank line.
            const nested = Boolean(ctx.item);
            if (!nested) out.push('\n');
            walkChildren(node, out, { ...ctx, depth: ctx.depth + 1, item: null });
            if (!nested) out.push('\n');
            return;
        }
        if (tag === 'LI') {
            const parentTag = tagOf(node.parentNode);
            // Items selected inside one list are cloned without their <ol>/<ul>.
            const ordered = parentTag === 'OL' || (parentTag !== 'UL' && ctx.rootList === 'OL');
            const index = ordered ? listItemNumber(node, ctx) : 0;
            const indent = '   '.repeat(Math.max(0, ctx.depth - 1));
            out.push(`\n${indent}${ordered ? `${index}. ` : '- '}`);
            walkChildren(node, out, { ...ctx, item: { fresh: true } });
            return;
        }
        if (BLOCKS.has(tag)) {
            // The first paragraph of a list item stays on the marker's line.
            if (!ctx.item?.fresh) out.push('\n');
            walkChildren(node, out, ctx);
            out.push('\n');
            return;
        }
    }
    walkChildren(node, out, ctx);
}

function walkChildren(node, out, ctx) {
    for (const child of Array.from(node.childNodes || [])) walk(child, out, ctx);
}

// Reflow a run of prose: one space between words, no padding at line ends,
// list indentation kept, at most one blank line in a row.
function reflow(text) {
    return text.split('\n').map(line => {
        const indent = line.match(/^ */)[0];
        const body = line.replace(/\s+/g, ' ').trim();
        return LIST_MARKER.test(body) ? `${indent}${body}` : body;
    }).join('\n').replace(/\n{3,}/g, '\n\n').replace(/^\n+|\n+$/g, '');
}

/**
 * @param {Node} root - usually range.cloneContents()
 * @param {{ inCode?: boolean, language?: string, rootList?: 'OL'|'UL'|'',
 *   firstItemNumber?: number }} [options] - inCode when the whole selection
 *   sits inside one code block (the clone then has no <pre>); rootList when
 *   it spans items of one list (the clone then has bare <li>s);
 *   firstItemNumber is the live number of the first selected ordered item.
 */
export function selectionToMarkdown(root, options = {}) {
    if (options.inCode) {
        const code = rawText(root);
        if (!code.trim()) return '';
        return code.trim().includes('\n') ? fencedCode(code, options.language || '') : inlineCode(code.trim());
    }
    const out = [];
    walk(root, out, {
        display: false,
        depth: options.rootList ? 1 : 0,
        item: null,
        rootList: options.rootList || '',
        firstItem: Number.isFinite(options.firstItemNumber) ? { number: options.firstItemNumber, list: null, base: 0 } : null
    });
    const segments = [];
    let prose = '';
    for (const part of out) {
        if (typeof part === 'string') {
            prose += part;
            continue;
        }
        segments.push(reflow(prose));
        prose = '';
        segments.push(fencedCode(part.code, part.language));
    }
    segments.push(reflow(prose));
    return segments.filter(Boolean).join('\n\n');
}

// Long selections are cut so Safari's insertText stays quick; a cut that
// leaves a code fence open gets it closed with the same fence.
export function capSelectionMarkdown(text, maxChars = ADD_TO_CHAT_MAX_CHARS) {
    const value = String(text || '');
    if (value.length <= maxChars) return value;
    const cut = `${value.slice(0, maxChars).trimEnd()}…`;
    let open = '';
    for (const line of cut.split('\n')) {
        const fence = line.match(FENCE)?.[1] || '';
        if (!fence) continue;
        if (!open) open = fence;
        else if (fence.length >= open.length && line.trim() === fence) open = '';
    }
    return open ? `${cut}\n${open}` : cut;
}
