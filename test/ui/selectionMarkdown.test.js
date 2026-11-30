import test from 'node:test';
import assert from 'node:assert/strict';
import { capSelectionMarkdown, selectionToMarkdown } from '../../chat/ui/selectionMarkdown.js';

// Minimal DOM-like nodes: enough for the serializer, no browser needed.
function link(children, parent) {
    children.forEach((child, i) => {
        child.parentNode = parent;
        child.previousSibling = children[i - 1] || null;
    });
    return children;
}
const t = value => ({ nodeType: 3, nodeName: '#text', nodeValue: value });
function h(tag, attrs = {}, ...kids) {
    const children = kids.map(kid => (typeof kid === 'string' ? t(kid) : kid));
    const classes = String(attrs.class || '').split(/\s+/).filter(Boolean);
    const node = {
        nodeType: 1, nodeName: tag.toUpperCase(), childNodes: children,
        classList: { contains: name => classes.includes(name) },
        getAttribute: name => attrs[name] ?? null,
        get textContent() { return children.map(c => c.nodeType === 3 ? c.nodeValue : c.textContent).join(''); },
        querySelector(selector) {
            for (const child of children) {
                if (child.nodeType !== 1) continue;
                if (selector.startsWith('annotation') && child.nodeName === 'ANNOTATION') return child;
                const found = child.querySelector(selector);
                if (found) return found;
            }
            return null;
        }
    };
    link(children, node);
    return node;
}
const fragment = (...kids) => { const node = h('div', {}, ...kids); node.nodeType = 11; return node; };
const katex = (tex, visible) => h('span', { class: 'katex' },
    h('span', { class: 'katex-mathml' }, h('math', {}, h('semantics', {}, h('mrow', {}, visible), h('annotation', { encoding: 'application/x-tex' }, tex)))),
    h('span', { class: 'katex-html', 'aria-hidden': 'true' }, visible));

test('formulas become their TeX once, not the visible and hidden copies', () => {
    const root = fragment(h('p', {}, 'where ', katex('E=mc^2', 'E=mc2'), ' holds'));
    assert.equal(selectionToMarkdown(root), 'where $E=mc^2$ holds');
    const display = fragment(h('p', {}, 'So'), h('span', { class: 'katex-display' }, katex('\\sum_i x_i', 'Σxi')));
    assert.equal(selectionToMarkdown(display), 'So\n\n$$\n\\sum_i x_i\n$$');
});

test('code blocks lose their header and keep every space and blank line', () => {
    const code = '# setup\ndef a():\n    pass  \n\n\ndef b():\n    return 1';
    const block = h('div', { class: 'code-block-wrapper' },
        h('div', { class: 'code-block-header' }, h('span', { class: 'code-block-lang' }, 'python'), h('button', {}, 'Copy code')),
        h('pre', {}, h('code', { class: 'hljs language-python' }, code)));
    const root = fragment(h('p', {}, 'Try   this:'), block, h('p', {}, 'Then run it.'));
    assert.equal(selectionToMarkdown(root), `Try this:\n\n\`\`\`python\n${code}\n\`\`\`\n\nThen run it.`);
});

test('a fence is longer than any backtick run inside the code', () => {
    const root = fragment(h('pre', {}, h('code', {}, '```inner\nx\n```')));
    assert.equal(selectionToMarkdown(root), '````\n```inner\nx\n```\n````');
});

test('a selection inside one code block is fenced, or inline when one line', () => {
    assert.equal(selectionToMarkdown(fragment(t('  x = 1\n  y = 2')), { inCode: true, language: 'js' }), '```js\n  x = 1\n  y = 2\n```');
    assert.equal(selectionToMarkdown(fragment(t('value')), { inCode: true, language: 'js' }), '`value`');
    assert.equal(selectionToMarkdown(fragment(t('  ')), { inCode: true }), '');
});

test('tight, loose and nested lists keep markers on their text', () => {
    const tight = fragment(h('ol', {}, h('li', {}, 'First'), h('li', {}, 'Second')), h('ul', {}, h('li', {}, 'Dot')));
    assert.equal(selectionToMarkdown(tight), '1. First\n2. Second\n\n- Dot');
    const loose = fragment(h('ol', { start: '3' }, h('li', {}, h('p', {}, 'Third')), h('li', {}, h('p', {}, 'Fourth'))));
    assert.equal(selectionToMarkdown(loose), '3. Third\n\n4. Fourth');
    const nested = fragment(h('ul', {}, h('li', {}, 'Parent', h('ul', {}, h('li', {}, 'child')))));
    assert.equal(selectionToMarkdown(nested), '- Parent\n   - child');
});

test('inline code, links and link chips keep their markup', () => {
    const chip = h('span', { class: 'inline-link-citation' }, ' ',
        h('a', { class: 'inline-link-button', href: 'https://example.com/a', 'data-url': 'https://example.com/a' },
            h('svg', { 'aria-hidden': 'true' }), h('span', { class: 'inline-link-domain' }, 'example.com')));
    const root = fragment(h('p', {}, 'Use ', h('code', {}, 'foo()'), ', see ', h('a', { href: 'https://docs.test/x' }, 'the docs'), ' and', chip, '.'));
    assert.equal(selectionToMarkdown(root), 'Use `foo()`, see [the docs](https://docs.test/x) and [example.com](https://example.com/a).');
    assert.equal(selectionToMarkdown(fragment(h('p', {}, h('a', { href: 'javascript:alert(1)' }, 'x')))), 'x');
});

test('tables become GFM tables; headings, quotes, rules and breaks keep their marks', () => {
    const table = h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'A'), h('th', {}, 'B'))),
        h('tbody', {}, h('tr', {}, h('td', {}, '1'), h('td', {}, 'x|y')), h('tr', {}, h('td', {}, '3'), h('td', {}, '4'))));
    assert.equal(selectionToMarkdown(fragment(table)), '| A | B |\n| --- | --- |\n| 1 | x\\|y |\n| 3 | 4 |');
    const root = fragment(h('h2', {}, 'Title'), h('p', {}, 'one', h('br'), 'two'), h('blockquote', {}, h('p', {}, 'q1'), h('p', {}, 'q2')), h('hr'));
    assert.equal(selectionToMarkdown(root), '## Title\n\none\ntwo\n\n> q1\n>\n> q2\n\n---');
});

test('link URLs and labels are escaped', () => {
    const root = fragment(h('p', {}, h('a', { href: 'https://a.com/x)y z' }, 'see [1')));
    assert.equal(selectionToMarkdown(root), '[see \\[1](https://a.com/x%29y%20z)');
});

test('items selected inside one list keep their live numbers', () => {
    const items = fragment(h('li', {}, 'third'), h('li', {}, 'fourth'));
    assert.equal(selectionToMarkdown(items, { rootList: 'OL', firstItemNumber: 3 }), '3. third\n4. fourth');
    assert.equal(selectionToMarkdown(fragment(h('li', {}, 'a'), h('li', {}, 'b')), { rootList: 'UL' }), '- a\n- b');
    const partial = fragment(h('p', {}, 'x'), h('ol', {}, h('li', {}, 'five'), h('li', {}, 'six')));
    assert.equal(selectionToMarkdown(partial, { firstItemNumber: 5 }), 'x\n\n5. five\n6. six');
});

test('long selections are capped and an open fence is closed with the same fence', () => {
    assert.equal(capSelectionMarkdown('short', 10), 'short');
    assert.equal(capSelectionMarkdown('abcdefghijkl', 5), 'abcde…');
    assert.equal(capSelectionMarkdown('```js\nconst value = 1;\n```', 12), '```js\nconst…\n```');
    assert.equal(capSelectionMarkdown('````\n```\nlong body here', 14), '````\n```\nlong…\n````');
});
