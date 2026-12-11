import test from 'node:test';
import assert from 'node:assert/strict';
import {
    formatSelectionQuote, buildAnnotatedMessage, readSentAnnotations, composeAnnotatedMessage, locateTextSpan,
    buildQuickAskMessages,
    buildQuickAskQuestion,
    normalizeQuickAskSelection
} from '../../chat/domain/quickAsk.js';

test('normalizeQuickAskSelection trims whitespace and bounds selected text', () => {
    assert.equal(normalizeQuickAskSelection('  Open\n\nAnonymity\tProject  '), 'Open Anonymity Project');
    assert.equal(normalizeQuickAskSelection(''), '');
    assert.equal(normalizeQuickAskSelection('abcdef', { maxChars: 4 }), 'abcd...');
});

test('buildQuickAskQuestion asks for a concise contextual explanation', () => {
    assert.equal(buildQuickAskQuestion('Privacy Pass'), 'Briefly explain "Privacy Pass" in context.');
});

test('buildQuickAskMessages appends an unsaved user question to existing context', () => {
    const baseMessages = [
        { role: 'user', content: 'Explain tickets' },
        { role: 'assistant', content: 'They use blind signatures.' }
    ];

    const result = buildQuickAskMessages(baseMessages, 'blind signatures');

    assert.deepEqual(result, [
        ...baseMessages,
        { role: 'user', content: 'Briefly explain "blind signatures" in context.' }
    ]);
    assert.equal(baseMessages.length, 2);
});

test('Add to chat quotes the selection as Markdown, keeping its lines', () => {
    assert.equal(formatSelectionQuote('One line'), '> One line\n\n');
    assert.equal(formatSelectionQuote('\n  First  \r\nSecond\n\n\n\nThird\n\n'), '>   First\n> Second\n>\n> Third\n\n');
    assert.equal(formatSelectionQuote('   \n\t'), '');
    assert.equal(formatSelectionQuote(null), '');
});

test('Annotations go first as quotes with their comments, then the typed message', () => {
    assert.equal(composeAnnotatedMessage([], 'Hello '), 'Hello ');
    assert.equal(composeAnnotatedMessage(null, ''), '');
    assert.equal(
        composeAnnotatedMessage([
            { quote: 'First line\nSecond line', comment: '  Why? ' },
            { quote: 'Other part', comment: '' },
            { quote: '   ', comment: 'dropped' }
        ], '  Thanks  '),
        '> First line\n> Second line\n\nWhy?\n\n> Other part\n\nThanks'
    );
    assert.equal(composeAnnotatedMessage([{ quote: 'Only a quote' }], ''), '> Only a quote');
});

test('Annotation text is found again across text nodes, nearest its old place', () => {
    const nodes = ['The cat sat. ', 'The cat ', 'ran.'];
    assert.deepEqual(locateTextSpan(nodes, 'cat ran', 0), { start: { node: 1, offset: 4 }, end: { node: 2, offset: 3 }, index: 17 });
    assert.equal(locateTextSpan(nodes, 'The cat', 20).index, 13);
    assert.equal(locateTextSpan(nodes, 'The cat', 0).index, 0);
    assert.deepEqual(locateTextSpan(['ab', '', 'cd'], 'ab', 0), { start: { node: 0, offset: 0 }, end: { node: 0, offset: 2 }, index: 0 });
    assert.equal(locateTextSpan(nodes, 'dog', 0), null);
    assert.equal(locateTextSpan(nodes, '', 0), null);
});

test('Add to chat keeps code inside fences exactly', () => {
    assert.equal(
        formatSelectionQuote('Intro  \n\n```py\na = 1  \n\n\nb = 2\n```\n\n\nAfter'),
        '> Intro\n>\n> ```py\n> a = 1  \n>\n>\n> b = 2\n> ```\n>\n> After\n\n'
    );
});

test('sent annotation layout recovers only the annotated sections of the canonical prompt', () => {
    const notes = [{ quote: 'yellow\nblue', comment: 'why?\n\nMore' }, { quote: 'second', comment: '' }];
    for (const typed of ['', '> user-authored quote\n\n🟡']) {
        const { content, layout } = buildAnnotatedMessage(notes, typed);
        assert.deepEqual(readSentAnnotations(content, layout), { notes, text: typed });
        assert.equal(layout.flat().every(Number.isSafeInteger), true);
        assert.equal(readSentAnnotations('ordinary prompt', layout), null);
    }
    assert.equal(readSentAnnotations('> old quote', undefined), null);
    assert.equal(readSentAnnotations('> old quote', [[99, 0]]), null);
});
