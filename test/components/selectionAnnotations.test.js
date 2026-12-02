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
