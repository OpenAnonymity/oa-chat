import test from 'node:test';
import assert from 'node:assert/strict';
import scrubber from '../../chat/services/scrubberService.js';
import ticketClient from '../../chat/services/ticketClient.js';
import { TicketStore } from '../../chat/services/ticketStore.js';
import syncService from '../../chat/services/encryptedSyncService.js';
import networkProxy from '../../chat/services/networkProxy.js';
import { chatDB } from '../../chat/db.js';

const spent = { detail: { error_code: 'TICKET_ALREADY_SPENT', message: 'Ticket validation failed', failed_ticket: { index: 0 } } };

function setup(t, tokens, reply) {
    const store = new TicketStore();
    store.tickets = tokens.map(finalized_ticket => ({ finalized_ticket }));
    store.initPromise = Promise.resolve();
    t.mock.method(store, 'ensureDbReady', async () => {});
    t.mock.method(store, 'readFromDatabase', async () => ({ active: store.tickets, archived: store.archive }));
    t.mock.method(store, 'persistTickets', async (active, archived) => {
        store.tickets = active;
        store.archive = archived;
        return true;
    });
    const original = ticketClient.ticketStore;
    ticketClient.ticketStore = store;
    t.after(() => { ticketClient.ticketStore = original; });
    t.mock.method(syncService, 'getLocalAccountScope', () => 'fixture-account');
    t.mock.method(syncService, 'assertAccountDataAccess', async () => 'fixture-account');
    t.mock.method(chatDB, 'saveSession', async () => {});
    t.mock.method(scrubber, 'ensureBackend', async () => {});
    const submitted = [];
    t.mock.method(networkProxy, 'fetchWithRetryJson', async (url, request, config) => {
        assert.ok(url.endsWith('/api/request_confidential_key'));
        const token = request.headers.Authorization.match(/^InferenceTicket token=(.+)$/)[1];
        submitted.push(token);
        const data = reply(token, config);
        return { response: { ok: Boolean(data.key), status: data.key ? 200 : 401 }, data };
    });
    return { submitted, store };
}

test('one scrubber key acquisition skips stale tickets, charges once and reuses the key', async t => {
    const { submitted, store } = setup(t, ['stale-a', 'stale-b', 'fresh', 'spare'], token =>
        token === 'fresh' ? { key: 'scrubber-key', expires_at_unix: Date.now() / 1000 + 900 } : spent);
    const session = {};
    const charges = [];
    const options = { onTicketSpent: count => charges.push(count) };
    assert.equal(await scrubber.ensureApiKey(session, options), 'scrubber-key');
    assert.equal(await scrubber.ensureApiKey(session, options), 'scrubber-key');
    assert.deepEqual(submitted, ['stale-a', 'stale-b', 'fresh']);
    assert.deepEqual(store.tickets.map(ticket => ticket.finalized_ticket), ['spare']);
    assert.deepEqual(charges, [1]);
});

test('scrubber reports a shortage after the last spent ticket', async t => {
    const { submitted } = setup(t, ['stale'], () => spent);
    await assert.rejects(scrubber.requestConfidentialKey(), /Not enough tickets/);
    assert.deepEqual(submitted, ['stale']);
});

test('a generic validation failure preserves the ticket and stops the scrub', async t => {
    const { submitted, store } = setup(t, ['first', 'second'], () => ({ detail: 'Ticket validation refused' }));
    await assert.rejects(scrubber.requestConfidentialKey(), /Ticket validation refused/);
    assert.deepEqual(submitted, ['first']);
    assert.equal(store.tickets.length, 2);
});

test('scrubber stops if archiving the refused ticket fails', async t => {
    const { submitted, store } = setup(t, ['stale', 'fresh'], () => spent);
    store.persistTickets.mock.mockImplementation(async () => false);
    await assert.rejects(scrubber.requestConfidentialKey(), /update the tickets saved/);
    assert.deepEqual(submitted, ['stale']);
});

test('cancelling the scrub prevents a subsequent redemption', async t => {
    const controller = new AbortController();
    const { submitted } = setup(t, ['stale', 'fresh'], () => {
        controller.abort();
        return spent;
    });
    await assert.rejects(scrubber.requestConfidentialKey(controller.signal), { name: 'AbortError' });
    assert.deepEqual(submitted, ['stale']);
});

test('a scrub cannot retry a redemption in a different wallet', async t => {
    let account = 'fixture-account';
    const { submitted } = setup(t, ['stale', 'fresh'], () => {
        account = 'another-account';
        return spent;
    });
    syncService.assertAccountDataAccess.mock.mockImplementation(async () => account);
    await assert.rejects(scrubber.requestConfidentialKey(), /different account scope/);
    assert.deepEqual(submitted, ['stale']);
});

test('a stale tab balance does not hide spendable tickets added by sync', async t => {
    const { submitted, store } = setup(t, ['stale', 'fresh'], token =>
        token === 'fresh' ? { key: 'scrubber-key' } : spent);
    const durableActive = store.tickets;
    store.tickets = [durableActive[0]];
    store.readFromDatabase.mock.mockImplementationOnce(async () => ({ active: durableActive, archived: [] }));
    assert.equal((await scrubber.requestConfidentialKey()).key, 'scrubber-key');
    assert.deepEqual(submitted, ['stale', 'fresh']);
});

test('cancellation lets a dispatched purchase finish and saves the key before stopping the scrub', async t => {
    const controller = new AbortController();
    const { submitted } = setup(t, ['fresh', 'spare'], (_token, config) => {
        controller.abort();
        assert.ok(!config.signal?.aborted);
        return { key: 'paid-key', expires_at_unix: Date.now() / 1000 + 900 };
    });
    const session = {};
    await assert.rejects(scrubber.redactPrompt('sample prompt', session, { signal: controller.signal }), { name: 'AbortError' });
    assert.equal(chatDB.saveSession.mock.calls[0].arguments[0].scrubberKey, 'paid-key');
    assert.equal(await scrubber.ensureApiKey(session), 'paid-key');
    assert.deepEqual(submitted, ['fresh']);
});
