import test from 'node:test';
import assert from 'node:assert/strict';
import SelectionAnnotations from '../../chat/components/selectionAnnotations.js';
import { composeAnnotatedMessage } from '../../chat/domain/quickAsk.js';

// No DOM here: notes are seeded directly; refresh() must cope with no
// composer, no highlights API and quotes it cannot find.
function withStubs(run) {
    const previous = { window: globalThis.window, document: globalThis.document };
    globalThis.window = { innerWidth: 1000, innerHeight: 800 };
    globalThis.document = { getElementById: () => null };
    try { run(); } finally {
        globalThis.window = previous.window;
        globalThis.document = previous.document;
    }
}

function harness(sessionId = 's1') {
    let updates = 0;
    const app = {
        current: sessionId,
        elements: {},
        getCurrentSession() { return this.current ? { id: this.current } : null; },
        updateInputState() { updates += 1; }
    };
    const annotations = new SelectionAnnotations(app);
    const seed = (session, quote, comment = '') => {
        const notes = annotations.bySession.get(session) || [];
        const note = { id: annotations.nextId++, sessionId: session, messageId: 'm1', text: quote, offset: 0, quote, comment, range: null, mark: null };
        notes.push(note);
        annotations.bySession.set(session, notes);
        return note;
    };
    return { app, annotations, seed, updates: () => updates };
}

test('annotations belong to their conversation and go out in order', () => withStubs(() => {
    const { app, annotations, seed } = harness();
    const first = seed('s1', 'First quote', 'Why?');
    const second = seed('s1', 'Second quote');
    seed('s2', 'Other chat');
    assert.equal(annotations.hasAny(), true);
    assert.deepEqual(annotations.forSend(), {
        ids: [first.id, second.id],
        sources: [first, second].map(note => ({ messageId: note.messageId, laneId: undefined,
            offset: note.offset, length: note.text.length })),
        annotations: [{ quote: 'First quote', comment: 'Why?' }, { quote: 'Second quote', comment: '' }]
    });
    assert.equal(
        composeAnnotatedMessage(annotations.forSend().annotations, 'Thanks'),
        '> First quote\n\nWhy?\n\n> Second quote\n\nThanks'
    );
    app.current = 's2';
    assert.deepEqual(annotations.forSend().annotations, [{ quote: 'Other chat', comment: '' }]);
    app.current = null;
    assert.equal(annotations.hasAny(), false);
    assert.deepEqual(annotations.forSend(), { ids: [], sources: [], annotations: [] });
}));

test('an accepted send clears only the annotations it carried', () => withStubs(() => {
    const { annotations, seed, updates } = harness();
    const sent = seed('s1', 'Sent');
    const later = seed('s1', 'Added while sending');
    seed('s2', 'Other chat');
    annotations.clear([sent.id], 's1');
    assert.deepEqual(annotations.notes('s1').map(note => note.id), [later.id]);
    assert.equal(annotations.notes('s2').length, 1);
    assert.ok(updates() > 0, 'the send button state is refreshed');
    annotations.clear([later.id], 's1');
    assert.equal(annotations.bySession.has('s1'), false);
}));

test('a quote that cannot be found again keeps its place in the message', () => withStubs(() => {
    const { annotations, seed } = harness();
    seed('s1', 'Gone after re-render');
    annotations.refresh();
    assert.equal(annotations.notes()[0].range, null);
    assert.equal(annotations.forSend().annotations[0].quote, 'Gone after re-render');
}));

test('selection begins only inside a response in an open conversation', () => withStubs(() => {
    const { app, annotations } = harness();
    assert.equal(annotations.begin(null, 'text'), false);
    app.current = null;
    assert.equal(annotations.begin({ commonAncestorContainer: null }, 'text'), false);
    assert.equal(annotations.isBusy(), false);
}));

// An editor open when a render begins is settled when that render finishes.
test('a re-render keeps a typed comment when its editor cannot reopen', () => withStubs(() => {
    const { annotations, seed } = harness();
    const pending = (sessionId, text) => ({
        mode: 'new', text,
        note: { sessionId, messageId: 'm1', text: 'Quoted', offset: 0, quote: 'Quoted', complete: true, comment: '', range: null }
    });
    annotations.resume = pending('s2', 'Typed in another chat');
    annotations.refresh();
    assert.equal(annotations.notes('s2').length, 0, 'only the end of a render settles the editor');
    annotations.resumeField();
    assert.deepEqual(annotations.notes('s2').map(note => note.comment), ['Typed in another chat']);
    assert.equal(annotations.resume, null);

    annotations.resume = pending('s1', 'Passage gone');
    annotations.resumeField();
    assert.deepEqual(annotations.notes('s1').map(note => note.comment), ['Passage gone']);

    annotations.resume = pending('s1', '   ');
    annotations.resumeField();
    assert.equal(annotations.notes('s1').length, 1, 'an empty new card is dropped');

    const saved = seed('s2', 'Saved quote', 'Old comment');
    annotations.resume = { mode: 'edit', note: saved, text: 'New comment' };
    annotations.resumeField();
    assert.equal(saved.comment, 'New comment');
    annotations.resume = { mode: 'edit', note: saved, text: '' };
    annotations.resumeField();
    assert.equal(saved.comment, '', 'a cleared comment is kept as cleared');

    const removed = { ...saved, id: 999 };
    annotations.resume = { mode: 'edit', note: removed, text: 'Too late' };
    annotations.resumeField();
    assert.equal(removed.comment, '', 'a note removed meanwhile is not revived');
    assert.equal(annotations.isBusy(), false);
}));

test('clearing a conversation or all history discards its pending editor during redraw', () => withStubs(() => {
    const { annotations } = harness();
    for (const clear of [() => annotations.clear(undefined, 's1'), () => annotations.clearAll()]) {
        annotations.resume = { mode: 'new', text: 'Pending comment',
            note: { sessionId: 's1', messageId: 'm1', quote: 'Old text', text: 'Old text' } };
        annotations.clear(undefined, 's2');
        assert.ok(annotations.resume);
        clear();
        annotations.resumeField();
        assert.equal(annotations.notes('s1').length, 0);
        assert.equal(annotations.resume, null);
    }
}));
