import test, { describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import markedApi from '../../chat/vendor/marked/marked.min.js';

function installBrowser() {
    const keys = ['window', 'location', 'localStorage', 'sessionStorage', 'document', 'fetch', 'requestAnimationFrame'];
    const descriptors = new Map(keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
    const storage = { getItem: () => null, setItem() {}, removeItem() {} };
    const events = { addEventListener() {}, removeEventListener() {}, dispatchEvent() {} };
    const location = { href: 'http://localhost/', hostname: 'localhost', origin: 'http://localhost', search: '', pathname: '/' };
    const values = {
        window: { ...events, location, localStorage: storage, sessionStorage: storage },
        location, localStorage: storage, sessionStorage: storage,
        document: { ...events, querySelector: () => null, getElementById: () => null,
            documentElement: { classList: { contains: () => false }, dataset: {} } },
        fetch: async () => { throw new Error('These controller tests must never use the network.'); },
        requestAnimationFrame: callback => callback()
    };
    for (const [key, value] of Object.entries(values)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    return () => {
        for (const [key, descriptor] of descriptors) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else delete globalThis[key];
        }
    };
}

// Import the real production controller without booting an app, opening
// IndexedDB, synchronizing accounts or using a browser-wallet singleton.
const restoreImport = installBrowser();
const { default: preferencesStore } = await import('../../chat/services/preferencesStore.js');
const getPreference = preferencesStore.getPreference;
preferencesStore.getPreference = async () => false;
const { ChatApp } = await import('../../chat/app.js');
const { OpenRouterAPI } = await import('../../chat/api.js');
const readiness = await import('../../chat/services/inference/keyReadiness.js');
const { default: ticketClient } = await import('../../chat/services/ticketClient.js');
const { default: ChatArea } = await import('../../chat/components/ChatArea.js');
const { chatDB } = await import('../../chat/db.js');
const { createInferenceService } = await import('../../chat/publicInferenceApi.js');
const { default: RightPanel } = await import('../../chat/components/RightPanel.js');
const { default: zeroDataRetention } = await import('../../chat/services/zeroDataRetention.js');
const { default: CouncilController } = await import('../../chat/application/councilController.js');
const { createModelPickerInterface, createComponentAppFacade } = await import('../../chat/ui/appInterface.js');
preferencesStore.getPreference = getPreference;
restoreImport();

function deferred() {
    let resolve;
    const promise = new Promise(value => { resolve = value; });
    return { promise, resolve };
}

function appHarness() {
    return Object.assign(Object.create(ChatApp.prototype), {
        runtime: {},
        signInPolicy: { required: false },
        state: { currentSessionId: 'one', pendingModelName: 'Model one', models: [], sessions: [],
            sessionsById: new Map([['one', { id: 'one', model: 'Model one' }], ['two', { id: 'two' }]]) },
        elements: { messageInput: { value: 'Original prompt', focus() {} } },
        uploadedFiles: [],
        sendSubmissionsInFlight: new Map(),
        accessAcquisitionInFlight: new Map(),
        sessionStreamingStates: new Map(),
        titleGenerationJobs: new Map(),
        quickAskJobs: new Map(),
        regenerationJobs: new Map(),
        sessionMutationOwners: new Map(),
        exclusiveSessionMutationOwners: new Map(),
        deletingSessionIds: new Set(),
        deletedSessionIds: new Set(),
        sessionMutationReservations: new Map(),
        sessionNavigationGeneration: 0,
        searchEnabled: true,
        reasoningEnabled: true,
        reasoningEffort: 'high',
        memoryMode: false,
        memoryFeatureEnabled: true,
        updateInputState() {},
        getCurrentSession() { return this.state.sessionsById.get(this.state.currentSessionId) || null; },
        showToast() {},
        clearMemoryApiOverrideContent() {},
        announceChatOperation() {}
    });
}

describe('ZDR send preflight and ownership', () => {
    let restore;
    let fetches;
    const catalog = { data: [
        { model_id: 'test/one', tag: 'safe/one', safety_retention: false },
        { model_id: 'test/two', tag: 'safe/two', safety_retention: false }
    ] };
    beforeEach(async () => {
        restore = installBrowser();
        fetches = 0;
        zeroDataRetention.configure({
            settingsStore: { getSetting: async () => true, saveSetting: async () => {} },
            fetchJson: async () => { fetches++; return catalog; }
        });
        await zeroDataRetention.restore();
        await zeroDataRetention.ensureCatalog({ force: true });
        fetches = 0;
    });
    afterEach(async () => { await zeroDataRetention.setEnabled(false); restore(); });

    function harness() {
        const app = appHarness();
        app.state.models = [
            { id: 'test/one', name: 'Allowed one' },
            { id: 'test/two', name: 'Allowed two' },
            { id: 'test/blocked', name: 'Blocked model' }
        ];
        app.state.pendingModelName = 'Allowed one';
        app.state.sessionsById.get('one').model = 'Allowed one';
        app.getModelsForSession = () => app.state.models;
        app.normalizeModelName = name => name;
        app.supportsFeature = () => true;
        app.councilController = new CouncilController({ app, chatDB });
        return app;
    }

    test('a pending preference preserves duplicate/Stop ownership without starting captured work', async () => {
        const app = harness();
        const loading = deferred();
        zeroDataRetention.configure({ settingsStore: { getSetting: () => loading.promise, saveSetting: async () => {} } });
        app.sendCapturedMessage = async () => assert.fail('canceled send must not start');
        const sending = app.sendMessage();
        const owner = app.getPendingSend('one');
        assert.ok(owner);
        await app.sendMessage();
        assert.equal(app.getPendingSend('one'), owner);
        app.stopCurrentSessionStreaming();
        assert.equal(owner.controller.signal.aborted, true);
        loading.resolve(true);
        await sending;
        assert.equal(app.getPendingSend('one'), null);
        assert.equal(app.elements.messageInput.value, 'Original prompt');
    });

    test('failed preference reads release the send reservation and keep the draft', async () => {
        const app = harness();
        const notices = [];
        app.showToast = message => notices.push(message);
        zeroDataRetention.configure({ settingsStore: { getSetting: async () => { throw new Error('unreadable'); }, saveSetting: async () => {} } });
        app.sendCapturedMessage = async () => assert.fail('unresolved privacy must not send');
        await app.sendMessage();
        assert.equal(app.sendSubmissionsInFlight.size, 0);
        assert.equal(app.elements.messageInput.value, 'Original prompt');
        assert.match(notices[0], /couldn't load your Zero data retention setting/);
    });

    for (const usePending of [true, false]) {
        test(`new-chat Parallel checks its second model from ${usePending ? 'pending selection' : 'remembered defaults'}`, async () => {
            const app = harness();
            app.state.currentSessionId = null;
            const notices = [];
            app.showToast = message => notices.push(message);
            if (usePending) app.pendingCouncilConfig = { enabled: true, members: ['Allowed one', 'Blocked model'], outputMode: 'parallel' };
            else { app.parallelModeEnabled = true; app.parallelSecondaryModel = 'Blocked model'; }
            app.sendCapturedMessage = async () => assert.fail('blocked group must not reach session creation or paid access');
            await app.sendMessage();
            assert.match(notices[0], /Blocked model/);
            assert.equal(app.sendSubmissionsInFlight.size, 0);
        });
    }

    test('Council checks synthesis, Parallel ignores unused synthesis, and warm checks fetch nothing', async () => {
        const app = harness();
        app.state.currentSessionId = null;
        app.pendingCouncilConfig = { enabled: true, members: ['Allowed one', 'Allowed two'], synthesisModel: 'Blocked model', outputMode: 'synthesis' };
        const submission = { model: 'Allowed one', inferenceBackend: 'openrouter' };
        assert.match((await app.checkZeroDataRetentionForSend(submission)).message, /Blocked model/);
        app.pendingCouncilConfig.outputMode = 'parallel';
        assert.equal(await app.checkZeroDataRetentionForSend(submission), null);
        assert.equal(await app.checkZeroDataRetentionForSend(submission), null);
        assert.equal(fetches, 0, 'warmed group checks must not add network round trips');
    });

    for (const existing of [false, true]) {
        test(`${existing ? 'existing' : 'new'} Parallel checks the automatic secondary even with one configured member`, async () => {
            const app = harness();
            app.state.models = app.state.models.filter(model => model.name !== 'Allowed two');
            if (existing) {
                const session = app.state.sessionsById.get('one');
                session.responseMode = 'council';
                session.councilConfig = { enabled: true, members: ['Allowed one'], outputMode: 'parallel' };
            } else {
                app.state.currentSessionId = null;
                app.parallelModeEnabled = true;
            }
            const notices = [];
            app.showToast = message => notices.push(message);
            app.sendCapturedMessage = async () => assert.fail('inferred blocked lane must not reach paid access');
            await app.sendMessage();
            assert.match(notices[0], /Blocked model/);
            assert.equal(app.sendSubmissionsInFlight.size, 0);
        });
    }

    test('the actual newly created group is rechecked before spending', async () => {
        const app = harness();
        app.state.currentSessionId = null;
        app.ensureDatabaseReady = async () => true;
        app.createSession = async () => {
            const session = { id: 'new', model: 'Allowed one', responseMode: 'council',
                councilConfig: { enabled: true, members: ['Allowed one', 'Blocked model'], outputMode: 'parallel' } };
            app.state.sessionsById.set(session.id, session);
            return session;
        };
        app.preflightTurnTicketBudget = async () => assert.fail('must reject before spending');
        await assert.rejects(app.sendCapturedMessage({ sessionId: null, generation: 0,
            controller: new AbortController(), rawContent: 'test', files: [], model: 'Allowed one', inferenceBackend: 'openrouter' }),
            error => error.reason === 'model' && /Blocked model/.test(error.message));
    });

    for (const eligible of [true, false]) {
        test(`regenerate checks the saved message model before side effects (${eligible})`, async t => {
            const app = harness();
            const session = app.state.sessionsById.get('one');
            session.model = eligible ? 'Blocked model' : 'Allowed one';
            session.importedFrom = 'shared';
            const originalModel = eligible ? 'Allowed one' : 'Blocked model';
            t.mock.method(chatDB, 'getSessionMessages', async () => [{ id: 'u', role: 'user', model: originalModel, content: 'test' }]);
            const effects = [];
            app.clearMemoryApiOverrideContent = () => effects.push('memory');
            app.markImportedSessionAsForked = async () => effects.push('fork');
            app.updateUrlWithSession = () => {};
            app.preflightTurnTicketBudget = async (_session, _content, options) => { effects.push(options.modelName); return false; };
            const notices = [];
            app.showToast = message => notices.push(message);
            await app.regenerateResponse();
            assert.deepEqual(effects, eligible ? ['memory', 'fork', 'Allowed one'] : []);
            assert.equal(notices.length, eligible ? 0 : 1);
            assert.equal(app.regenerationJobs.size, 0);
        });
    }

    test('Parallel lane preflight checks its saved model rather than the current group', async t => {
        const app = harness();
        const session = app.state.sessionsById.get('one');
        session.model = 'Blocked model';
        session.responseMode = 'council';
        session.councilConfig = { enabled: true, members: ['Blocked model', 'Allowed two'], outputMode: 'parallel' };
        t.mock.method(chatDB, 'getSessionMessages', async () => [
            { id: 'u', role: 'user', content: 'test' },
            { id: 'a', role: 'assistant', council: { stage1: [{ laneId: 'primary', model: 'Allowed one', modelId: 'test/one', response: 'saved' }] } }
        ]);
        app.reserveAccessAcquisitionHandoff = () => {};
        let checked = false;
        app.preflightTurnTicketBudget = async () => { checked = true; return false; };
        app.showToast = message => assert.fail(message);
        await app.regenerateCouncilLane('a', 'primary');
        assert.equal(checked, true);
    });

    const luna = { id: 'openai/gpt-6-luna', name: 'GPT-6 Luna' };
    const small = { id: 'mistralai/mistral-small-3.2-24b-instruct', name: 'Mistral Small 3.2' };
    const micro = { id: 'amazon/nova-micro-v1', name: 'Nova Micro' };
    const lowRates = { prompt: '0.000000075', completion: '0.0000002' };

    async function quickAskHarness(eligible) {
        const app = harness();
        app.state.models.push({...luna}, {...small, pricing: lowRates}, {...micro, pricing: lowRates});
        app.modelConfiguration = { getDisabledModels: () => [] };
        app.usesTicketAccess = session => session.inferenceBackend !== 'zkapi';
        app.inferenceService = {
            getDefaultBackendId: () => 'openrouter',
            getAccessTicketCost: async () => 1
        };
        zeroDataRetention.configure({ fetchJson: async () => ({
            data: eligible.map(model => ({ model_id: model.id, tag: 'safe/one', safety_retention: false }))
        }) });
        await zeroDataRetention.ensureCatalog({ force: true });
        return app;
    }

    for (const backend of ['openrouter', 'zkapi']) {
        for (const expected of [luna, small]) {
            test(`Quick Ask uses ${expected.name} for access and inference on ${backend}`, async t => {
                const app = await quickAskHarness([expected, micro]);
                const session = app.getCurrentSession();
                session.inferenceBackend = backend;
                t.mock.method(chatDB, 'getSessionMessages', async () => []);
                app.ensureQuickAskAccess = async (owner, model) => {
                    assert.equal(owner, session);
                    assert.deepEqual(model, { modelId: expected.id, modelName: expected.name });
                    return session;
                };
                app.sanitizeMessagesForApi = app.processMessagesWithFiles = messages => messages;
                app.generateId = () => 'ask';
                app.inferenceService.getDisplayName = (_id, fallback) => fallback;
                app.streamCompletionWithRuntime = async (messages, id, owner, onChunk) => {
                    assert.equal(owner, session);
                    assert.equal(id, expected.id);
                    assert.match(messages.at(-1).content, /Explain this text/);
                    assert.deepEqual(zeroDataRetention.applyToBody({ model: id }).provider.only, ['safe/one']);
                    await onChunk('Answer');
                    return { model: id };
                };
                assert.equal((await app.inlineQuickAsk('Explain this text')).content, 'Answer');
                assert.equal(session.model, 'Allowed one');
            });
        }
    }

    test('Quick Ask skips disabled models, unverified prices and expensive catalog tiers', async () => {
        const app = await quickAskHarness([luna, small, micro]);
        app.modelConfiguration.getDisabledModels = () => [luna.id];
        const model = app.state.models.find(entry => entry.id === small.id);
        const session = app.getCurrentSession();
        for (const pricing of [undefined, { prompt: '', completion: 0 }, { ...lowRates, overrides: [{ completion: 0.01 }] }]) {
            model.pricing = pricing;
            assert.equal((await app.resolveModelForQuickAsk(session)).modelId, micro.id);
        }
        model.pricing = lowRates;
        app.inferenceService.getAccessTicketCost = async (_session, { modelId }) => modelId === small.id ? 5 : 1;
        assert.equal((await app.resolveModelForQuickAsk(session)).modelId, micro.id);
    });

    test('Quick Ask with ZDR off prefers Luna without requiring a ZDR route', async () => {
        const app = await quickAskHarness([micro]);
        await zeroDataRetention.setEnabled(false);
        assert.equal((await app.resolveModelForQuickAsk(app.getCurrentSession())).modelId, luna.id);
    });

    test('Quick Ask stops before paid access when only the main chat model qualifies for ZDR', async () => {
        const app = await quickAskHarness([{ id: 'test/one' }]);
        app.runtime.prepareTurn = async () => assert.fail('must not prepare paid turn');
        app.ensureQuickAskAccess = async () => assert.fail('must not acquire access');
        await assert.rejects(app.inlineQuickAsk('Explain this text'), { code: 'quick_ask_model_unavailable' });
    });

    test('an unavailable Ask model survives rerenders and reopening the selection retries it once', async () => {
        const area = Object.create(ChatArea.prototype);
        const panel = { classList: { remove() {} }, setAttribute() {}, querySelector: () => ({}) };
        area.quickAsk = { window: panel, activeKey: 'one::message::phrase', activeRequestId: 1,
            messageId: 'message', selectedText: 'phrase' };
        area.app = {
            getCurrentSession: () => ({ id: 'one' }),
            inlineQuickAsk: async () => { throw Object.assign(new Error('Unavailable'), { code: 'quick_ask_model_unavailable' }); }
        };
        area.updateQuickAskError = message => assert.equal(message, 'Unavailable');
        await area.startQuickAskRequest(1);
        assert.equal(area.shouldPreserveQuickAskWindowForRender('one'), true);
        window.getSelection = () => null;
        area.ensureQuickAskWindow = () => panel;
        area.updateQuickAskLayerState = area.positionQuickAskWindow = () => {};
        area.updateQuickAskAnswer = area.updateQuickAskCitations = area.updateQuickAskReasoning = () => {};
        const requests = [];
        area.startQuickAskRequest = id => requests.push(id);
        area.openQuickAskWindow();
        area.openQuickAskWindow();
        assert.deepEqual(requests, [2]);
    });
});

function streamHarness(stream) {
    const app = appHarness();
    const records = new Map();
    let sequence = 0;
    app.state.models = [{ id: 'accepted-model', name: 'Accepted model' }];
    app.state.sessionsById.get('one').model = 'Accepted model';
    app.generateId = () => `message-${++sequence}`;
    app.ensureDatabaseReady = async () => true;
    app.preflightTurnTicketBudget = async () => true;
    app.activateCouncilLayoutForSubmittedTurn = async () => {};
    app.reserveAccessAcquisitionHandoff = () => {};
    app.resolvePendingPhaseForSession = () => 'waiting-response';
    app.showTypingIndicator = () => null;
    app.setSessionStreamingState = (id, active, controller) => app.sessionStreamingStates.set(id, { isStreaming: active, abortController: controller });
    app.renderFilePreviews = app.updateFileCountBadge = app.resetMessageInputLayout = app.startPromptSlideUpEffect = () => {};
    app.updateScrollButtonVisibility = () => {};
    app.normalizeModelName = value => value;
    app.isCouncilModeActive = () => false;
    app.generateSessionTitleIfNeeded = async () => {};
    app.getMessageTextContent = value => value;
    app.sanitizeMessagesForApi = app.processMessagesWithFiles = messages => messages;
    app.hasScrubberContext = () => false;
    app.createAssistantScrubberMetadata = () => null;
    app.refreshProcessedMessagesIfMemoryOverrideChanged = messages => ({ processedMessages: messages });
    app.refreshSessionConversationSearchText = async () => {};
    app.triggerPostTurnMemoryExtraction = () => {};
    app.addImagesWithDedup = (target, images) => target.push(...images);
    app.setSessionPendingProgress = () => {};
    chatDB.getSessionMessages = async () => [...records.values()].map(message => structuredClone(message));
    chatDB.saveMessage = async message => { records.set(message.id, structuredClone(message)); };
    chatDB.deleteMessage = async id => { records.delete(id); };
    chatDB.saveSession = async () => {};
    app.addMessage = async (role, content, metadata, session) => {
        const message = { id: app.generateId(), sessionId: session.id, role, content, ...metadata, ...metadata.extra };
        delete message.extra;
        delete message.onPersisted;
        await chatDB.saveMessage(message);
        metadata.onPersisted?.(message);
        return message;
    };
    app.inferenceService = {
        getVerificationAdapter: () => ({ supports: false }), getAccessInfo: () => null,
        getAccessToken: () => 'opaque', isAccessExpired: () => false,
        getAccessLabel: () => 'access', getDisplayName: () => 'Accepted model',
        streamCompletion: stream
    };
    return { app, records };
}

function backendHarness() {
    const app = appHarness();
    app.features = { tickets: true };
    app.uiOptions = {};
    app.inferenceService = createInferenceService({ backends: ['ticket', 'paid'].map(id => ({
        id,
        getAccessToken: session => session.apiKey,
        setAccessInfo: (session, info) => { session.apiKey = info.token; },
        clearAccessInfo: session => { session.apiKey = null; session.apiKeyInfo = null; session.expiresAt = null; }
    })) });
    app.state.sessionsById.get('one').inferenceBackend = 'paid';
    app.state.sessionsById.get('two').inferenceBackend = 'ticket';
    app.refreshBackendPresentation = async () => {};
    app.normalizeModelName = value => value;
    return app;
}

describe('production ChatApp runtime ownership', () => {
    function searchHarness() {
        const app = appHarness();
        app.sessionSearchRequestId = 0;
        app.sessionSearchQuery = 'needle';
        app.sessionFilters = { starredOnly: false, dateMode: 'all', customDate: '' };
        app.renderSessions = () => {};
        app.cacheSessions = () => {};
        app.refreshSessionConversationSearchText = () => assert.fail('already-indexed history must not read messages');
        return app;
    }

    function searchDeletionHarness() {
        const app = searchHarness();
        const sessions = ['one', 'two'].map(id => ({
            id, title: 'needle', conversationSearchText: '', starred: true, updatedAt: Date.now()
        }));
        app.state.sessions = [...sessions];
        app.state.sessionsById = new Map(sessions.map(session => [session.id, session]));
        app.state.currentSessionId = 'two';
        app.state.sessionSearchResults = [...sessions];
        app.state.sessionSearchResultsKey = app.getSessionResultsKey();
        app.sessionScrollPositions = new Map();
        app.sessionPromptScrollAnchors = new Map();
        app.clearChatbarStateForSession = () => {};
        app.cacheSessions = rows => rows.forEach(row => app.state.sessionsById.set(row.id, row));
        return app;
    }

    for (const criteria of ['query', 'starred']) {
        test(`deleting a chat removes it from cached ${criteria} results before rendering`, async t => {
            const app = searchDeletionHarness();
            if (criteria === 'starred') {
                app.sessionSearchQuery = '';
                app.sessionFilters.starredOnly = true;
                app.state.sessionSearchResultsKey = app.getSessionResultsKey();
            }
            t.mock.method(chatDB, 'deleteSessionWithMessages', async () => {});
            let rendered;
            app.renderSessions = () => { rendered = app.getFilteredSessions().map(row => row.id); };
            await app.deleteIdleSession('one');
            assert.deepEqual(rendered, ['two']);
            assert.equal(app.state.currentSessionId, 'two');
        });
    }

    test('a search snapshot from before deletion cannot restore the deleted chat', async t => {
        const app = searchDeletionHarness();
        const snapshot = [...app.state.sessions];
        const pending = deferred();
        t.mock.method(chatDB, 'getAllSessions', () => pending.promise);
        t.mock.method(chatDB, 'deleteSessionWithMessages', async () => {});
        const searching = app.updateSessionSearchResults();
        await app.deleteIdleSession('one');
        pending.resolve(snapshot);
        await searching;
        assert.deepEqual(app.getFilteredSessions().map(row => row.id), ['two']);
        assert.equal(app.state.sessionsById.has('one'), false);
        assert.equal(app.state.sessionSearchPending, false);
    });

    test('failed storage deletion preserves searchable results', async t => {
        const app = searchDeletionHarness();
        t.mock.method(chatDB, 'deleteSessionWithMessages', async () => { throw new Error('storage failed'); });
        await assert.rejects(app.deleteIdleSession('one'), /storage failed/);
        assert.deepEqual(app.getFilteredSessions().map(row => row.id), ['one', 'two']);
        assert.equal(app.deletedSessionIds.has('one'), false);
    });

    test('deletion during lazy indexing removes a match already collected by the search', async t => {
        const app = searchDeletionHarness();
        const pending = deferred();
        const indexing = deferred();
        const snapshot = [
            { ...app.state.sessions[0], updatedAt: 2 },
            { ...app.state.sessions[1], title: 'other', conversationSearchText: undefined, updatedAt: 1 }
        ];
        t.mock.method(chatDB, 'getAllSessions', async () => snapshot);
        t.mock.method(chatDB, 'deleteSessionWithMessages', async () => {});
        app.refreshSessionConversationSearchText = async session => {
            indexing.resolve();
            await pending.promise;
            session.conversationSearchText = 'needle';
        };
        const searching = app.updateSessionSearchResults();
        await indexing.promise;
        await app.deleteIdleSession('one');
        pending.resolve();
        await searching;
        assert.deepEqual(app.getFilteredSessions().map(row => row.id), ['two']);
        assert.equal(app.state.sessionsById.has('one'), false);
    });

    test('long indexed history yields to input and returns ordered matches', async t => {
        const app = searchHarness();
        const sessions = Array.from({ length: 350 }, (_, i) => ({
            id: `history-${i}`, updatedAt: i + 1,
            title: i === 0 || i === 349 ? 'needle' : 'other', conversationSearchText: ''
        }));
        t.mock.method(chatDB, 'getAllSessions', async () => sessions);
        let completed = false, inputRan = false;
        const search = app.updateSessionSearchResults().then(() => { completed = true; });
        setTimeout(() => { inputRan = true; assert.equal(completed, false); }, 0);
        await search;
        assert.equal(inputRan, true);
        assert.deepEqual(app.state.sessionSearchResults.map(s => s.id), ['history-349', 'history-0']);
        assert.equal(app.state.sessionSearchPending, false);
    });

    test('a new query interrupts a history scan without publishing old matches', async t => {
        const app = searchHarness();
        t.mock.method(chatDB, 'getAllSessions', async () => Array.from({ length: 350 }, (_, i) => ({
            id: `history-${i}`, updatedAt: i, title: 'other', conversationSearchText: ''
        })));
        let scanned = 0;
        app.sessionMatchesSearchQuery = () => { scanned++; return false; };
        const search = app.updateSessionSearchResults();
        const cleared = new Promise(resolve => setTimeout(() => {
            app.sessionSearchQuery = '';
            resolve(app.updateSessionSearchResults());
        }, 0));
        await Promise.all([search, cleared]);
        assert.ok(scanned > 0 && scanned < 350, `obsolete query scanned ${scanned} rows`);
        assert.equal(app.state.sessionSearchResults, null);
        assert.equal(app.state.sessionSearchPending, false);
    });

    test('an obsolete database result is discarded before sorting or matching', async t => {
        const app = searchHarness();
        const pending = deferred();
        t.mock.method(chatDB, 'getAllSessions', () => pending.promise);
        const search = app.updateSessionSearchResults();
        app.sessionSearchQuery = '';
        await app.updateSessionSearchResults();
        pending.resolve({ sort: () => assert.fail('obsolete history must not be sorted') });
        await search;
        assert.equal(app.state.sessionSearchResults, null);
    });

    function reasoningHarness(t, council = false) {
        t.mock.timers.enable({ apis: ['setTimeout'] });
        // Node 24 MockTimers reschedules an interval cleared inside its own
        // callback. Use a cancellable interval clock for this exact lifecycle.
        const intervals = new Map();
        let sequence = 0;
        t.mock.method(globalThis, 'setInterval', callback => { intervals.set(++sequence, callback); return sequence; });
        t.mock.method(globalThis, 'clearInterval', id => intervals.delete(id));
        const tick = ms => {
            for (let i = 0; i < ms; i += 16) {
                t.mock.timers.tick(16);
                for (const callback of [...intervals.values()]) callback();
            }
        };
        const app = { updateActivePromptScrollSpacer() {}, updateScrollButtonVisibility() {} };
        const area = Object.assign(Object.create(ChatArea.prototype), {
            app, settledReasoningIds: new Map(), councilReasoningStreams: new Map(),
            reasoningBuffer: { content: '', timeout: null, messageId: null },
            typewriter: { targetContent: '', displayedLength: 0, interval: null, messageId: null, charsPerTick: 3, tickMs: 16 },
            reasoningAutoScrollPaused: false, ensureCouncilLaneReasoningTrace() {}
        });
        let writes = 0, rendered = '', present = true;
        const indicator = {};
        const content = {
            dataset: {}, classList: { contains: () => true, add() {} },
            childNodes: [indicator], querySelector: () => indicator, addEventListener() {},
            scrollTop: 0, scrollHeight: 200, clientHeight: 100
        };
        document.getElementById = id => present && id.startsWith('reasoning-content-') ? content : null;
        document.createElement = () => ({ set innerHTML(html) { writes++; rendered = html; }, firstChild: null });
        return {
            area, content, tick, writes: () => writes, rendered: () => rendered,
            detach: () => { present = false; },
            update: text => council ? area.updateCouncilLaneReasoning('m', 'primary', text) : area.updateStreamingReasoning('m', text),
            advance() { t.mock.timers.tick(80); tick(192); }
        };
    }

    for (const council of [false, true]) {
        test(`${council ? 'Council' : 'single'} reasoning stops idle rewrites and resumes for new text and corrections`, t => {
            const h = reasoningHarness(t, council);
            h.update('abc'); h.advance();
            assert.match(h.rendered(), />abc</);
            const idleWrites = h.writes();
            h.tick(5000);
            assert.equal(h.writes(), idleWrites, 'waiting for the provider must not repeatedly rebuild identical text');
            h.update('abcdef'); h.advance();
            assert.match(h.rendered(), />abcdef</);
            h.update('<tag>!'); h.advance();
            assert.match(h.rendered(), /&lt;tag&gt;!/, 'same-length corrections still render and stay escaped');
            const finalWrites = h.writes();
            h.tick(5000);
            assert.equal(h.writes(), finalWrites);
        });

        test(`${council ? 'Council' : 'single'} detached reasoning stops its timer`, t => {
            const h = reasoningHarness(t, council);
            h.update('abcdef');
            t.mock.timers.tick(80);
            h.detach(); h.tick(16);
            assert.equal(council ? h.area.councilReasoningStreams.size : h.area.typewriter.interval, council ? 0 : null);
            assert.equal(h.writes(), 0);
        });
    }

    test('restored pages resume pending-turn cleanup; canceled navigation never marks unloading', async t => {
        const app = appHarness();
        const events = new EventTarget();
        window.addEventListener = events.addEventListener.bind(events);
        app.setupPageLifecycleListeners();
        events.dispatchEvent(new Event('beforeunload'));
        assert.notEqual(app.pageUnloading, true);
        const deleted = [];
        t.mock.method(chatDB, 'deleteMessage', async id => deleted.push(id));
        const pending = { id: 'interrupted', pendingTurn: true };
        events.dispatchEvent(new Event('pagehide'));
        await app.discardPendingTurn(pending);
        assert.deepEqual(deleted, []);
        assert.equal(pending.pendingTurn, true);
        events.dispatchEvent(new Event('pageshow'));
        assert.equal(app.pageUnloading, false);
        await app.discardPendingTurn(pending);
        assert.deepEqual(deleted, ['interrupted']);
        assert.equal(pending.pendingTurn, undefined);
    });

    let restore;
    let databaseMethods;
    beforeEach(() => {
        restore = installBrowser();
        databaseMethods = Object.fromEntries(['saveMessage', 'deleteMessage', 'getSession', 'getSessionMessages', 'getAllSessions', 'getSessionsPage', 'saveSession', 'saveSessionWithMessages', 'getSetting', 'saveSetting'].map(name => [name, chatDB[name]]));
    });
    afterEach(() => { Object.assign(chatDB, databaseMethods); restore(); });

    function installNavigation(url = 'http://localhost/?c=one', state = {}) {
        window.location = new URL(url);
        window.history = {
            state,
            replaceState(nextState, _, nextUrl) {
                this.state = nextState;
                window.location = new URL(nextUrl, window.location);
            }
        };
    }

    test('reload of a locally visited chat deleted in another tab never tries a share download', async () => {
        const app = appHarness();
        app.state.sessions = [{ id: 'one' }];
        // A pre-rename `?s=` address: writing the current chat replaces it with `?c=`.
        installNavigation('http://localhost/?s=one&view=test#billing', { unrelated: true });
        app.updateUrlWithSession('one');
        assert.equal(window.location.search, '?view=test&c=one');
        // Model a fresh startup after the IndexedDB row was removed elsewhere.
        const restored = appHarness();
        restored.state.sessions = [];
        chatDB.getSession = async () => undefined;
        restored.importSharedSession = () => assert.fail('Deleted local chats must not contact the share service');
        const notices = [];
        restored.showToast = (...args) => notices.push(args);
        await restored.checkForUrlSession();
        assert.equal(window.location.search, '?view=test');
        assert.equal(window.location.hash, '#billing');
        assert.deepEqual(window.history.state, { unrelated: true });
        assert.deepEqual(notices, [['This chat is no longer saved in this browser.', 'info']]);
    });

    test('an existing local URL receives reload provenance even when already selected', async () => {
        const app = appHarness();
        app.state.sessions = [{ id: 'one' }];
        installNavigation();
        app.switchSession = async id => assert.equal(id, 'one');
        await app.checkForUrlSession();
        assert.equal(window.history.state.oaLocalSessionId, 'one');
        app.updateUrlWithSession(null);
        assert.equal(window.history.state.oaLocalSessionId, undefined);
        assert.equal(window.location.search, '');
    });

    for (const [marker, param] of [[undefined, 'c'], ['different-chat', 'c'], [undefined, 's'], ['different-chat', 's']]) {
        test(`external and legacy share links (?${param}=) still load with marker ${marker}`, async t => {
            const app = appHarness();
            app.state.sessions = [];
            installNavigation(`http://localhost/?${param}=shared-chat`, { oaLocalSessionId: marker });
            for (const method of ['getSession', 'findSessionByShareId', 'findSessionByImportedFrom', 'findSessionByForkedFrom']) {
                t.mock.method(chatDB, method, async () => undefined);
            }
            const imports = [];
            app.importSharedSession = async id => imports.push(id);
            await app.checkForUrlSession();
            assert.deepEqual(imports, ['shared-chat']);
        });
    }

    test('storage errors do not get misreported as a deleted local chat', async () => {
        const app = appHarness();
        app.state.sessions = [];
        installNavigation('http://localhost/?c=one', { oaLocalSessionId: 'one' });
        chatDB.getSession = async () => { throw new Error('IndexedDB unavailable'); };
        app.showToast = () => assert.fail('Do not report missing data when storage fails');
        app.importSharedSession = () => assert.fail('Storage failure must not become a share lookup');
        await assert.rejects(app.checkForUrlSession(), /IndexedDB unavailable/);
        assert.equal(window.location.search, '?c=one');
    });

    test('an old search result stays in the normal sidebar after opening and new activity', async () => {
        const app = appHarness();
        const today = Date.now();
        const recent = Array.from({ length: 80 }, (_, i) => ({ id: `recent-${i}`, updatedAt: today - i, title: 'Recent', conversationSearchText: '' }));
        const old = { id: 'old-search-hit', updatedAt: today - 7 * 86400000, title: 'Unique old chat', conversationSearchText: '' };
        app.state.sessions = recent;
        app.state.sessionsById = new Map(recent.map(s => [s.id, s]));
        app.sessionSearchQuery = 'Unique';
        app.sessionSearchRequestId = 0;
        app.hasActiveSessionListCriteria = () => Boolean(app.sessionSearchQuery);
        app.getSessionResultsKey = () => app.sessionSearchQuery;
        app.getNormalizedSessionSearchQuery = () => app.sessionSearchQuery.toLowerCase();
        app.sessionMatchesSidebarFilters = () => true;
        app.sanitizePersistedSessionAccess = () => {};
        app.normalizeSessionCouncilState = () => {};
        app.migrateSessionsInBackground = () => {};
        app.renderSessions = () => {};
        chatDB.getAllSessions = async () => [...recent, old];
        chatDB.getSession = async () => { throw new Error('A cached search result should not need another database read.'); };

        await app.updateSessionSearchResults();
        assert.ok(app.getFilteredSessions().some(s => s.id === old.id));
        await app.ensureSessionLoaded(old.id);
        old.updatedAt = today + 1000;
        app.sessionSearchQuery = '';
        await app.updateSessionSearchResults();
        assert.equal(app.getFilteredSessions().filter(s => s.id === old.id).length, 1);
        assert.equal(app.getFilteredSessions().find(s => s.id === old.id), old);
        await app.ensureSessionLoaded(old.id);
        assert.equal(app.state.sessions.filter(s => s.id === old.id).length, 1);
    });

    test('pagination includes search-cached sessions without duplicating opened chats or replacing live state', async () => {
        const app = appHarness();
        const opened = { id: 'opened', updatedAt: 300 };
        const cached = { id: 'cached-only', updatedAt: 200, title: 'Live title' };
        app.state.sessions = [opened];
        app.state.sessionsById = new Map([[opened.id, opened], [cached.id, cached]]);
        app.state.hasMoreSessions = true;
        app.state.sessionsPageCursor = 'next';
        app.hasActiveSessionListCriteria = () => false;
        app.sanitizePersistedSessionAccess = () => {};
        app.normalizeSessionCouncilState = () => {};
        app.migrateSessionsInBackground = () => {};
        app.renderSessions = () => {};
        chatDB.getSessionsPage = async () => ({ sessions: [{ ...opened }, { ...cached, title: 'Stale title' }, { id: 'uncached', updatedAt: 100 }], nextCursor: null });
        await app.loadMoreSessions();
        assert.deepEqual(app.state.sessions.map(s => s.id), ['opened', 'cached-only', 'uncached']);
        assert.equal(app.state.sessions[1], cached);
        assert.equal(app.state.sessions[1].title, 'Live title');
        assert.equal(app.state.hasMoreSessions, false);
    });

    test('silence warnings belong to their request and disappear on recovery or navigation', () => {
        const app = appHarness();
        let nodes = [];
        const container = {querySelectorAll: () => [...nodes], appendChild(node) { nodes.push(node); }};
        document.createElement = () => { const node = {dataset:{},setAttribute(){},remove(){nodes=nodes.filter(n=>n!==node);}}; return node; };
        app.elements.messagesContainer = container;
        const warning = { kind: 'silence', message: 'Taking longer than usual.' };
        app.setInferenceHealth('one', 'a', warning);
        assert.equal(nodes.length, 1);
        app.setInferenceHealth('two', 'b', warning);
        assert.equal(nodes.length, 1);
        app.state.currentSessionId = 'two'; app.renderInferenceWarnings();
        assert.equal(nodes[0].dataset.inferenceWarning, 'b');
        app.setInferenceHealth('one', 'a', null);
        assert.equal(nodes.length, 1);
        app.setInferenceHealth('two', 'b', null);
        assert.equal(nodes.length, 0);
    });

    test('a pre-output stream failure is persisted to its original background chat', async () => {
        const { app, records } = streamHarness(async () => {
            app.state.currentSessionId = 'two';
            throw Object.assign(new Error('Response timed out'), { retryable: false, isStreamError: true });
        });
        await app.sendMessage();
        const error = [...records.values()].find(m => m.role === 'assistant');
        assert.equal(error.sessionId, 'one');
        assert.match(error.content, /timed out/);
        assert.equal(app.getSessionStreamingState('one').isStreaming, false);
    });

    for (const action of ['send', 'retry']) {
        for (const partial of [false, true]) {
            test(`${action} handles structured errors with partial=${partial} without hiding the original failure`, async () => {
                let calls = 0;
                const { app, records } = streamHarness(async (...args) => {
                    calls++;
                    if (partial) await args[3]('Partial answer');
                    throw { message: { detail: [{ msg: 'Model unavailable', input: 'private input' }] },
                        status: 400, retryable: false };
                });
                if (action === 'retry') {
                    records.set('accepted', { id: 'accepted', role: 'user', content: 'Earlier prompt', model: 'Accepted model', memoryMode: false });
                    await app.regenerateResponse();
                } else await app.sendMessage();
                const assistant = [...records.values()].find(message => message.role === 'assistant');
                assert.ok(assistant);
                assert.match(partial ? assistant.inferenceError : assistant.content, /Model unavailable/);
                assert.doesNotMatch(JSON.stringify(assistant), /private input|\[object Object\]|includes is not a function/);
                if (partial) assert.equal(assistant.content, 'Partial answer');
                else assert.equal(assistant.isLocalOnly, true);
                assert.equal(calls, 1, 'permanent errors must not replay inference');
                assert.equal(app.getSessionStreamingState('one').isStreaming, false);
            });
        }
    }

    test('null and string throws leave a readable local error and release the composer', async () => {
        for (const failure of [null, 'Request rejected']) {
            const { app, records } = streamHarness(async () => { throw failure; });
            await app.sendMessage();
            const assistant = [...records.values()].find(message => message.role === 'assistant');
            assert.match(assistant.content, failure ? /Request rejected/ : /The request failed/);
            assert.equal(assistant.isLocalOnly, true);
            assert.equal(app.getSessionStreamingState('one').isStreaming, false);
        }
    });

    test('a structured key-acquisition failure is shown without sending inference', async () => {
        const { app, records } = streamHarness(async () => assert.fail('No inference without access'));
        app.inferenceService.getAccessToken = () => null;
        app.acquireAndSetAccess = async () => { throw { detail: { message: 'Tickets are being moved. Please retry.' } }; };
        await app.sendMessage();
        const assistant = [...records.values()].find(message => message.role === 'assistant');
        assert.match(assistant.content, /Tickets are being moved/);
        assert.equal(assistant.isLocalOnly, true);
        assert.equal(app.getSessionStreamingState('one').isStreaming, false);
    });

    test('structured legacy ticket errors keep recovery metadata and ambiguous failures never consume tickets', () => {
        const priceChange = ticketClient.createTicketRedemptionError({ detail: 'Invalid ticket count' }, 400, 'fallback');
        const structuredPriceChange = ticketClient.createTicketRedemptionError({ detail: {
            error_code: 'TIER_TICKETS_MISMATCH', message: 'A localized pricing mismatch'
        } }, 400, 'fallback');
        assert.equal(ticketClient.createTicketRedemptionError({
            detail: 'Invalid ticket count', error_code: 'TIER_TICKETS_MISMATCH'
        }, 400, 'fallback').code, 'TICKET_PRICE_CHANGED');
        assert.equal(structuredPriceChange.code, 'TICKET_PRICE_CHANGED');
        assert.notEqual(structuredPriceChange.consumeTickets, true);
        assert.equal(priceChange.code, 'TICKET_PRICE_CHANGED');
        assert.notEqual(priceChange.consumeTickets, true);
        const ambiguous = ticketClient.createTicketRedemptionError({ detail: 'Invalid ticket count' }, 500, 'fallback');
        assert.notEqual(ambiguous.code, 'TICKET_PRICE_CHANGED');
        const keyId = 'ab'.repeat(32);
        const legacy = ticketClient.createTicketRedemptionError({ detail: {
            error_code: 'TICKET_KEY_LEGACY', legacy_key_id: keyId,
            message: { message: 'Legacy ticket' }
        } }, 409, 'fallback');
        assert.equal(legacy.code, 'TICKET_KEY_LEGACY');
        assert.equal(legacy.legacyKeyId, keyId);
        assert.equal(legacy.status, 409);
        assert.notEqual(legacy.consumeTickets, true);
        const invalidated = ticketClient.createTicketRedemptionError({ detail: {
            error_code: 'TICKET_KEY_INVALIDATED', invalidated_key_id: keyId,
            message: { message: 'Old signing key' }
        } }, 409, 'fallback');
        assert.equal(invalidated.code, 'TICKET_KEY_INVALIDATED');
        assert.equal(invalidated.invalidatedKeyId, keyId);
        for (const data of [{ detail: { message: { message: 'Service unavailable' } } },
            { detail: { message: { message: 'Authentication refused' } } },
            { detail: [{ msg: 'Invalid request', input: 'private ticket' }] },
            { detail: { input: 'private ticket' } }]) {
            for (const status of [400, 401]) {
                const error = ticketClient.createTicketRedemptionError(data, status, 'fallback');
                assert.equal(typeof error.message, 'string');
                assert.notEqual(error.consumeTickets, true);
                assert.notEqual(error.code, 'TICKET_USED');
                assert.doesNotMatch(error.message, /private ticket|\[object Object\]/);
            }
        }
    });

    test('a failed credit refresh preserves its structured error without repeating access or inference', async () => {
        let calls = 0, refreshes = 0;
        const { app, records } = streamHarness(async () => {
            calls++;
            throw Object.assign(new Error('Key limit exceeded'), { status: 402,
                data: { error: { metadata: { limit_source: 'openrouter_key_limit' } } } });
        });
        app.refreshAccessAfterCreditExhaustion = async () => {
            refreshes++;
            throw { message: { detail: 'Ticket service unavailable' }, status: 400 };
        };
        await app.sendMessage();
        const assistant = [...records.values()].find(message => message.role === 'assistant');
        assert.match(assistant.content, /Ticket service unavailable/);
        assert.equal(calls, 1);
        assert.equal(refreshes, 1);
        assert.equal(app.getSessionStreamingState('one').isStreaming, false);
    });

    // Inference HTTP 401: the real send loop, the real OpenRouter client and
    // its rejected-request boundary, with only the network transport stubbed.
    function authRetryHarness(respond, { delays = [1, 2, 4], acquireRequestAccess, authClock } = {}) {
        const requests = [];
        const api = new OpenRouterAPI({
            ...(acquireRequestAccess ? { acquireRequestAccess } : {}),
            inferenceTiming: { authRetryDelaysMs: delays, ...(authClock ? { authClock } : {}) },
            networkTransport: { async fetchWithRetry(url, init) {
                requests.push({ url, at: authClock?.now(), authorization: init.headers.Authorization || init.headers.authorization, body: init.body });
                return respond(requests.length);
            } }
        });
        const harness = streamHarness((messages, modelId, session, ...rest) =>
            api.streamCompletion(messages, modelId, 'ticket-key', ...rest));
        harness.app.acquireAndSetAccess = async () => assert.fail('A 401 retry must not acquire new access');
        harness.app.refreshAccessAfterCreditExhaustion = async () => assert.fail('A 401 retry must not redeem tickets');
        return { ...harness, requests };
    }
    const rejected = () => new Response(JSON.stringify({ error: { code: 401, message: 'PRIVATE_PROVIDER_BODY' } }), { status: 401 });
    const answered = text => new Response(`data: {"choices":[{"delta":{"content":"${text}"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n`);

    test('a transient inference 401 resends the identical request with the same key and no new access', async () => {
        const { app, records, requests } = authRetryHarness(call => call <= 2 ? rejected() : answered('Recovered answer'));
        await app.sendMessage();
        const assistant = [...records.values()].find(message => message.role === 'assistant');
        assert.equal(assistant.content, 'Recovered answer');
        assert.equal(requests.length, 3);
        assert.deepEqual(new Set(requests.map(request => request.authorization)), new Set(['Bearer ticket-key']));
        assert.equal(new Set(requests.map(request => request.body)).size, 1, 'same model, payload and conversation');
        assert.equal(requests[0].url, 'https://openrouter.ai/api/v1/chat/completions');
        assert.equal(app.getSessionStreamingState('one').isStreaming, false);
    });

    // Fresh-key readiness with the real deferred title job: the real send and
    // Retry loops, the real OpenRouter client and title request, only the
    // network transport stubbed.
    let freshKeySequence = 0;
    function freshKeyHarness(respondStream, { hangPauses = false } = {}) {
        const key = `sk-or-v1-app-fresh-key-${String(++freshKeySequence).padStart(4, '0')}`;
        // Virtual offsets from the real clocks, which the app's own readiness
        // check (deciding whether to defer the title) reads.
        let t = 0;
        const monotonicBase = performance.now();
        const wallBase = Date.now();
        const abortError = () => new DOMException('Request aborted', 'AbortError');
        const authClock = {
            now: () => monotonicBase + t,
            wallNow: () => wallBase + t,
            sleep: (ms, signal) => new Promise((resolve, reject) => {
                if (signal?.aborted) { reject(abortError()); return; }
                signal?.addEventListener('abort', () => reject(abortError()), { once: true });
                if (!hangPauses) { t += ms; resolve(); }
            })
        };
        const streams = [];
        const titles = [];
        const api = new OpenRouterAPI({
            inferenceTiming: { authClock },
            networkTransport: {
                async fetchWithRetry(url, init) {
                    streams.push({ at: t, authorization: init.headers.Authorization, body: init.body });
                    return respondStream(t, streams.length);
                },
                async fetchWithRetryJson(url, init) {
                    titles.push({ at: t, authorization: init.headers.Authorization });
                    return { response: { ok: true, status: 200 }, data: { choices: [{ message: { content: 'Generated title' } }] } };
                }
            }
        });
        const harness = streamHarness((messages, modelId, session, ...rest) => api.streamCompletion(messages, modelId, key, ...rest));
        const { app } = harness;
        const session = app.state.sessionsById.get('one');
        Object.assign(session, { title: 'Local title', titleSource: 'local', titleGenerationPending: true });
        app.inferenceService.getAccessToken = () => key;
        app.inferenceService.generateSessionTitle = (target, prompt, options) => api.generateSessionTitle(prompt, key, options);
        // The real title job, not the harness stub.
        app.generateSessionTitleIfNeeded = ChatApp.prototype.generateSessionTitleIfNeeded;
        app.getModelsForSession = () => app.state.models;
        app.cleanGeneratedSessionTitle = value => String(value || '').trim();
        app.clearSessionTitleGenerationPending = async () => {};
        app.tryRecordRuntimeUsage = async () => {};
        app.renderSessions = () => {};
        app.acquireAndSetAccess = async () => assert.fail('A 401 resend must not acquire new access');
        app.refreshAccessAfterCreditExhaustion = async () => assert.fail('A 401 resend must not redeem tickets');
        return { ...harness, key, session, streams, titles, markFresh: () => readiness.markFreshInferenceKey(key,
            { clock: authClock, receivedAt: monotonicBase, expiresAt: wallBase + 20 * 60_000 }) };
    }
    const settleTitleJobs = async app => { await Promise.all([...app.titleGenerationJobs.values()].map(job => job.promise.catch(() => {}))); };

    test('a fresh verified key rejected for its first 30 s is answered, and its title starts only after acceptance', async () => {
        const h = freshKeyHarness(t => t >= 30_000 ? answered('Recovered answer') : rejected());
        h.markFresh();
        await h.app.sendMessage();
        await settleTitleJobs(h.app);
        const assistant = [...h.records.values()].find(message => message.role === 'assistant');
        assert.equal(assistant.content, 'Recovered answer');
        assert.deepEqual(h.streams.map(request => request.at), [0, 1000, 3000, 7000, 12000, 17000, 22000, 27000, 32000]);
        assert.equal(new Set(h.streams.map(request => request.authorization + request.body)).size, 1);
        assert.equal(h.titles.length, 1, 'one title request, never a rejected one');
        assert.equal(h.titles[0].at, 32000);
        assert.equal(h.session.title, 'Generated title');
        assert.equal(readiness.getFreshKeyReadiness(h.key), null);
    });

    test('Stop during fresh-key readiness leaves no title job: the chat is free at once and nothing is billed later', async () => {
        let accept = false;
        const h = freshKeyHarness(() => accept ? answered('Follow-up answer') : rejected(), { hangPauses: true });
        h.markFresh();
        const first = h.app.sendMessage();
        for (let i = 0; i < 50 && h.streams.length === 0; i++) await new Promise(resolve => setImmediate(resolve));
        assert.equal(h.streams.length, 1);
        assert.equal(h.app.titleGenerationJobs.size, 0, 'no title job waits on the unaccepted key');
        h.app.stopCurrentSessionStreaming();
        await first;
        assert.equal(h.app.titleGenerationJobs.size, 0);
        assert.equal(h.app.isSessionBusy('one'), false, 'the composer is free immediately');
        await new Promise(resolve => setTimeout(resolve, 20));
        assert.equal(h.titles.length, 0, 'no background title after Stop');
        assert.equal(h.streams.length, 1);
        // An immediate follow-up in the same chat is accepted.
        accept = true;
        h.app.elements.messageInput.value = 'Follow-up prompt';
        await h.app.sendMessage();
        await settleTitleJobs(h.app);
        assert.ok([...h.records.values()].some(message => message.role === 'assistant' && message.content === 'Follow-up answer'));
        assert.equal(h.app.titleGenerationJobs.size, 0);
    });

    test('an early primary failure starts no title; Retry is accepted and only then titles the chat', async () => {
        let mode = 'fail';
        const h = freshKeyHarness(() => mode === 'fail' ? new Response('{"error":{"message":"Bad request"}}', { status: 400 }) : answered('Retried answer'));
        h.markFresh();
        await h.app.sendMessage();
        assert.equal(h.app.titleGenerationJobs.size, 0);
        assert.equal(h.titles.length, 0, 'a failed turn never titles in the background');
        assert.equal(h.session.titleGenerationPending, true, 'the title is still owed to the chat');
        mode = 'accept';
        await h.app.regenerateResponse();
        await settleTitleJobs(h.app);
        assert.ok([...h.records.values()].some(message => message.role === 'assistant' && message.content === 'Retried answer'));
        assert.equal(h.titles.length, 1);
        assert.equal(h.session.title, 'Generated title');
    });

    test('a key with no readiness window titles at once, as before', async () => {
        const h = freshKeyHarness(() => answered('Answer'));
        await h.app.sendMessage();
        await settleTitleJobs(h.app);
        assert.equal(h.titles.length, 1);
    });

    test('a persistent inference 401 stops after three resends with plain copy and no provider text', async () => {
        const { app, records, requests } = authRetryHarness(() => rejected());
        await app.sendMessage();
        const assistant = [...records.values()].find(message => message.role === 'assistant');
        assert.equal(requests.length, 4, 'one request plus three same-key resends');
        assert.match(assistant.content, /provider rejected this chat's access key 4 times \(HTTP 401\)\. Try again in a moment\./);
        assert.doesNotMatch(assistant.content, /PRIVATE_PROVIDER_BODY|Bearer|ticket-key/);
        assert.equal(assistant.isLocalOnly, true);
        assert.equal(app.getSessionStreamingState('one').isStreaming, false);
    });

    test('mixed gateway and auth rejections stay bounded by both retry budgets', async () => {
        const { app, records, requests } = authRetryHarness(call => call === 1
            ? new Response('{}', { status: 503 }) : rejected());
        await app.sendMessage();
        assert.equal(requests.length, 5, 'one 503, then one request plus three auth resends');
        const assistant = [...records.values()].find(message => message.role === 'assistant');
        assert.match(assistant.content, /HTTP 401/);
    });

    test('stopping during the 401 backoff cancels the wait and sends nothing more', async () => {
        const { app, records, requests } = authRetryHarness(() => {
            setTimeout(() => app.sessionStreamingStates.get('one').abortController.abort(), 5);
            return rejected();
        }, { delays: [60000, 60000, 60000] });
        const started = Date.now();
        await app.sendMessage();
        await new Promise(resolve => setTimeout(resolve, 30));
        assert.ok(Date.now() - started < 5000, 'the backoff must not hold the composer');
        assert.equal(requests.length, 1);
        assert.equal([...records.values()].some(message => message.role === 'assistant' && /401/.test(message.content || '')), false);
        assert.equal(app.getSessionStreamingState('one').isStreaming, false);
    });

    test('a 401 reported after output keeps the partial reply and is never replayed', async () => {
        const { app, records, requests } = authRetryHarness(() => new Response(
            'data: {"choices":[{"delta":{"content":"Partial answer"}}]}\n\n'
            + 'data: {"error":{"code":401,"message":"PRIVATE_PROVIDER_BODY"}}\n\n'));
        await app.sendMessage();
        const assistant = [...records.values()].find(message => message.role === 'assistant');
        assert.equal(requests.length, 1);
        assert.equal(assistant.content, 'Partial answer');
        assert.ok(assistant.inferenceError);
    });

    test('a private-access issuance 401 is not resent and keeps the existing authentication copy', async () => {
        let acquired = 0;
        const { app, records, requests } = authRetryHarness(() => assert.fail('No inference without access'), {
            acquireRequestAccess: async () => {
                acquired++;
                throw Object.assign(new Error('Invalid org signature'), { name: 'BrowserWalletHttpError', status: 401 });
            }
        });
        await app.sendMessage();
        const assistant = [...records.values()].find(message => message.role === 'assistant');
        assert.equal(acquired, 1);
        assert.equal(requests.length, 0);
        assert.match(assistant.content, /^Authentication error\./);
    });

    test('wide mode updates the action label and icon immediately in both directions', () => {
        const classes = new Set();
        document.documentElement.classList = {
            contains: name => classes.has(name),
            toggle(name, enabled) { enabled ? classes.add(name) : classes.delete(name); }
        };
        const attrs = new Map();
        const iconAttrs = new Map();
        const app = appHarness();
        app.elements.wideModeBtn = {
            classList: { add() {}, remove() {}, toggle() {} },
            setAttribute: (name, value) => attrs.set(name, value),
            querySelector: () => ({ setAttribute: (name, value) => iconAttrs.set(name, value) })
        };
        app.isMobileView = () => false;
        app.sessionUsesCouncilLayout = () => false;
        for (const wide of [true, false, true]) {
            app.applyWideMode(wide);
            assert.equal(attrs.get('data-tooltip'), wide ? 'Narrow chat' : 'Widen chat');
            assert.equal(attrs.get('aria-pressed'), String(wide));
            assert.equal(iconAttrs.get('data-state'), wide ? 'b' : 'a');
        }
    });

    test('sidebar retains the same available toggle through rapid open-close reversals', () => {
        const app = appHarness();
        const classes = new Set();
        const attrs = new Map();
        const label = { textContent: '' };
        const button = {
            setAttribute: (name, value) => attrs.set(name, value),
            querySelector: () => label,
            classList: { add() { assert.fail('Do not hide the persistent toggle'); }, remove() { assert.fail('Do not replace toggle visibility'); } }
        };
        const captures = [];
        app.preserveChatBottomDuringWidthChange = () => captures.push(classes.has('sidebar-hidden'));
        app.elements.showSidebarBtn = button;
        app.elements.sidebar = {
            classList: { contains: name => classes.has(name), add: name => classes.add(name), remove: name => classes.delete(name) }
        };
        app.updateWideModeButtonVisibility = app.updateToolbarDivider = () => {};
        document.documentElement.setAttribute = document.documentElement.removeAttribute = () => {};
        try {
            for (const mobile of [false, true]) {
                app.isMobileView = () => mobile;
                for (const open of [false, true, false, true]) {
                    app[open ? 'showSidebar' : 'hideSidebar']({ persist: false, predictToolbar: false });
                    assert.equal(app.elements.showSidebarBtn, button);
                    assert.equal(attrs.get('aria-expanded'), String(open));
                    assert.equal(label.textContent, open ? 'Collapse sidebar' : 'Expand sidebar');
                    assert.equal(app.elements.sidebar.inert, !open);
                    assert.equal(classes.has('mobile-visible'), mobile && open);
                }
            }
            assert.deepEqual(captures, [false, true, false, true], 'Capture before desktop width changes; ignore overlay changes');
        } finally {
            clearTimeout(app.sidebarToggleButtonTimer);
        }
    });

    test('right panel captures bottom through the component facade before desktop layout changes', () => {
        const app = appHarness();
        let hidden = false;
        const captures = [];
        app.preserveChatBottomDuringWidthChange = () => captures.push(hidden);
        const element = { style: {} };
        document.getElementById = id => id === 'right-panel' ? element : null;
        document.documentElement.setAttribute = () => { hidden = true; };
        document.documentElement.removeAttribute = () => { hidden = false; };
        const panel = Object.assign(Object.create(RightPanel.prototype), {
            app: createComponentAppFacade(app), isDesktop: true, isVisible: true, lastAppliedVisibility: true
        });
        panel.isVisible = false; panel.updatePanelVisibility();
        panel.updatePanelVisibility(); // Rendering without a visibility change must not restart anchoring.
        panel.isVisible = true; panel.updatePanelVisibility();
        panel.isDesktop = false;
        panel.isVisible = false; panel.updatePanelVisibility();
        panel.isVisible = true; panel.updatePanelVisibility();
        assert.deepEqual(captures, [false, true]);
    });

    test('restaurant price ratings preserve every Markdown table row', () => {
        const previousMarked = globalThis.marked;
        globalThis.marked = markedApi;
        const app = appHarness();
        app.escapeHtml = value => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        try {
            const source = [
                '| Restaurant | Why go |', '| --- | --- |',
                '| Evvia | Greek food. **$$$** · [Guide](https://example.com/evvia) |',
                '| Protégé | Tasting menu. **$$$$** · [Guide](https://example.com/protege) |',
                '| Ettan | Indian food. **$$$** |', '| Cafe | **$$** |'
            ].join('\n');
            const html = app.processContentWithLatex(source);
            assert.equal((html.match(/<tr>/g) || []).length, 5);
            assert.match(html, /<strong>\$\$\$<\/strong>/);
            assert.match(html, /<strong>\$\$\$\$<\/strong>/);
            assert.match(html, /<strong>\$\$<\/strong>/);
            assert.match(html, /href="https:\/\/example.com\/protege"/);
            assert.equal(app.processContentWithLatex('`$$x$$`').trim(), '<p><code>$$x$$</code></p>');
        } finally { globalThis.marked = previousMarked; }
    });

    test('removed link anchors cannot open a delayed preview', t => {
        t.mock.timers.enable({ apis: ['setTimeout'] });
        const app = appHarness();
        let attached = true;
        let shown = 0;
        const link = { getAttribute: () => 'https://example.com/' };
        app.elements.messagesContainer = { contains: () => attached };
        app.showLinkPreview = () => { shown++; };
        app.handleLinkMouseEnter({ target: { closest: () => link } });
        attached = false;
        t.mock.timers.tick(201);
        assert.equal(shown, 0);
    });

    test('transcript removal and window blur dismiss a visible preview and cancel pending work', t => {
        t.mock.timers.enable({ apis: ['setTimeout'] });
        const app = appHarness();
        const classes = new Set(['visible']);
        app.linkPreviewCard = {
            classList: { add: x => classes.add(x), remove: x => classes.delete(x) },
            addEventListener() {}
        };
        let attached = true;
        app.elements.messagesContainer = { contains: () => attached, addEventListener() {} };
        let mutation;
        let blur;
        const previousObserver = globalThis.MutationObserver;
        globalThis.MutationObserver = class { constructor(fn) { mutation = fn; } observe() {} disconnect() {} };
        window.addEventListener = (name, fn) => { if (name === 'blur') blur = fn; };
        try {
            app.setupLinkPreviewListeners();
            app.currentPreviewLink = {};
            app.isHoveringPreviewCard = true;
            app.linkPreviewTimeout = setTimeout(() => assert.fail('stale preview reopened'), 200);
            attached = false;
            mutation();
            t.mock.timers.tick(201);
            assert.equal(classes.has('visible'), false);
            assert.equal(classes.has('hidden'), true);
            assert.equal(app.currentPreviewLink, null);
            classes.add('visible');
            app.currentPreviewLink = {};
            blur();
            assert.equal(classes.has('visible'), false);
            assert.equal(app.currentPreviewLink, null);
        } finally { globalThis.MutationObserver = previousObserver; }
    });

    test('math restoration keeps distinct values beyond nine inline, block, and literal-dollar tokens', () => {
        const previousMarked = Object.getOwnPropertyDescriptor(globalThis, 'marked');
        globalThis.marked = markedApi;
        const app = appHarness();
        app.escapeHtml = value => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        try {
            for (const delimit of [value => `$${value}$`, value => `\\(${value}\\)`, value => `$$${value}$$`, value => `\\[${value}\\]`]) {
                const expressions = Array.from({ length: 25 }, (_, index) => delimit(`${index}.123\\text{ CAD}`));
                const html = app.processContentWithLatex(expressions.join('\n\n'));
                for (const expression of expressions) {
                    assert.equal(html.split(expression).length - 1, 1, `Preserve exactly one ${expression}`);
                }
                assert.doesNotMatch(html, /OAMATH/);
            }
            const escapedPrices = Array.from({ length: 25 }, (_, index) => `\\$${index}.50`);
            const prices = app.processContentWithLatex(escapedPrices.join('; '));
            for (let index = 0; index < 25; index += 1) {
                assert.ok(prices.includes(`<span class="math-literal-dollar">$</span>${index}.50`));
            }
            assert.doesNotMatch(prices, /OAMATH/);
        } finally {
            if (previousMarked) Object.defineProperty(globalThis, 'marked', previousMarked);
            else delete globalThis.marked;
        }
    });

    test('real streaming lifecycle updates sidebar activity independently for each chat', () => {
        const app = appHarness();
        const updates = [];
        app.pendingProgress = new Map();
        app.elements.messagesContainer = { querySelectorAll: () => [] };
        app.sidebar = { updateSessionActivity: id => updates.push([id, app.isSessionStreaming(id)]) };
        app.flushPendingStorageRefresh = () => {};
        app.updateScrollButtonVisibility = () => {};
        try {
            app.setSessionStreamingState('one', true);
            app.setSessionStreamingState('two', true);
            app.setSessionStreamingState('one', false);
            assert.equal(app.isSessionStreaming('two'), true);
            app.setSessionStreamingState('two', false);
            assert.deepEqual(updates, [['one', true], ['two', true], ['one', false], ['two', false]]);
            const size = app.sessionStreamingStates.size;
            assert.equal(app.isSessionStreaming('missing'), false);
            assert.equal(app.sessionStreamingStates.size, size);
        } finally {
            clearInterval(app.scrollButtonCheckInterval);
        }
    });

    test('switching stages settlement metadata and preserves transcript, draft and navigation', async () => {
        const app = backendHarness();
        const session = app.getCurrentSession();
        Object.assign(session, { zkapiSessionId: 'lease', apiKey: 'old', councilAccess: { primary: { apiKey: 'old' } },
            shareInfo: { apiKeyShared: true } });
        const settlement = deferred();
        let staged;
        let persisted;
        app.runtime.beforeBackendChange = async args => {
            staged = args.session;
            assert.equal(args.previousBackendId, 'paid');
            assert.equal(args.backendId, 'ticket');
            delete staged.zkapiSessionId;
            await settlement.promise;
        };
        chatDB.saveSession = async record => { persisted = structuredClone(record); };
        const switching = app.changeSessionBackend('ticket');
        await Promise.resolve();
        assert.notEqual(staged, session);
        assert.equal(session.zkapiSessionId, 'lease');
        assert.equal(app.isSessionBusy('one'), true);
        let sent = false;
        app.sendCapturedMessage = async () => { sent = true; };
        await app.sendMessage();
        assert.equal(sent, false);
        await assert.rejects(app.inlineQuickAsk('selection'), /current chat action/);
        await assert.rejects(app.acquireAndSetAccess(session), /cancelled/);
        await app.generateSessionTitleIfNeeded('one', 'prompt');
        assert.equal(app.titleGenerationJobs.size, 0);
        await assert.rejects(app.changeSessionBackend('ticket'), /current chat action/);
        app.state.currentSessionId = 'two';
        app.elements.messageInput.value = 'Draft in chat two';
        settlement.resolve();
        await switching;
        assert.equal(session.inferenceBackend, 'ticket');
        assert.equal(persisted.zkapiSessionId, undefined);
        assert.equal(session.zkapiSessionId, undefined);
        assert.equal(session.councilAccess, undefined);
        assert.equal(session.shareInfo.apiKeyShared, false);
        assert.equal(session.apiKey, null);
        assert.equal(app.state.currentSessionId, 'two');
        assert.equal(app.elements.messageInput.value, 'Draft in chat two');
        assert.equal(app.isSessionBusy('one'), false);
    });

    test('failed settlement or storage retains the original backend and its recovery metadata', async () => {
        for (const failure of ['hook', 'storage']) {
            const app = backendHarness();
            const session = app.getCurrentSession();
            Object.assign(session, { zkapiSessionId: 'recoverable', apiKey: 'old' });
            const snapshot = structuredClone(session);
            app.runtime.beforeBackendChange = async ({ session: staged }) => {
                delete staged.zkapiSessionId;
                if (failure === 'hook') throw new Error('settlement failed');
            };
            chatDB.saveSession = async () => { throw new Error('storage failed'); };
            await assert.rejects(app.changeSessionBackend('ticket'), /failed/);
            assert.deepEqual(session, snapshot);
            assert.equal(app.isSessionBusy('one'), false);
        }
    });

    test('switch drains a captured Quick Ask before settlement and Delete waits for its reservation', async () => {
        const app = backendHarness();
        const controller = new AbortController();
        app.quickAskJobs.set('one', new Set([{ controller }]));
        controller.signal.addEventListener('abort', () => app.quickAskJobs.delete('one'));
        const settlement = deferred();
        let entered = false;
        app.runtime.beforeBackendChange = async () => { entered = true; await settlement.promise; };
        let saves = 0;
        chatDB.saveSession = async () => { saves++; };
        const switching = app.changeSessionBackend('ticket');
        await Promise.resolve();
        assert.equal(controller.signal.aborted, true);
        assert.equal(entered, true);
        let deleted = false;
        app.deleteIdleSession = async () => { deleted = true; };
        const deleting = app.deleteSession('one');
        assert.equal(deleted, false);
        settlement.resolve();
        await assert.rejects(switching, /unavailable/);
        assert.equal(await deleting, true);
        assert.equal(deleted, true);
        assert.equal(saves, 0);
    });

    test('empty composer default is captured by Send before database or preference delays', async () => {
        const app = backendHarness();
        app.state.currentSessionId = null;
        await app.changeSessionBackend('paid');
        assert.equal(app.state.sessionsById.get('two').inferenceBackend, 'ticket');
        const gate = deferred();
        let captured;
        app.sendCapturedMessage = async submission => { captured = submission; await gate.promise; };
        const sending = app.sendMessage();
        await assert.rejects(app.changeSessionBackend('ticket'), /finish sending/);
        app.inferenceService.setDefaultBackendId('ticket');
        assert.equal(captured.inferenceBackend, 'paid');
        gate.resolve();
        await sending;
    });

    test('valid chat and Council keys do not depend on pricing availability', async () => {
        let fetches = 0;
        globalThis.fetch = async () => { fetches++; return new Response('{}', { status: 400 }); };
        const app = Object.create(ChatApp.prototype);
        const session = { id: 'reuse', model: 'Model A' };
        app.getModelsForSession = () => [{ id: 'model-a', name: 'Model A' }];
        app.inferenceService = { getAccessToken: () => 'usable-key', isAccessExpired: () => false };
        app.isCouncilModeActive = () => false;
        assert.equal((await app.getFreshInferenceTicketRequirement(session)).tickets, 0);
        app.isCouncilModeActive = () => true;
        app.councilController = {
            resolveModelEntries: () => [{ id: 'model-a', name: 'Model A' }],
            resolveEntryForStage1Entry: () => ({ id: 'model-a', name: 'Model A' }),
            getFreshEntriesForAccess: () => [],
            calculateCouncilTicketRequirement: () => assert.fail('No pricing needed for reused keys')
        };
        assert.equal((await app.getFreshInferenceTicketRequirement(session)).tickets, 0);
        assert.equal((await app.getFreshInferenceTicketRequirement(session, { councilStageEntry: {} })).tickets, 0);
        assert.equal(fetches, 0);
    });

    test('per-session ticket policy keeps paid access off the ticket pricing and redemption path', async () => {
        const app = backendHarness();
        app.runtime.usesTicketAccess = session => session.inferenceBackend === 'ticket';
        const paid = app.getCurrentSession();
        assert.equal(app.usesTicketAccess(paid), false);
        assert.equal(app.usesTicketAccess(app.state.sessionsById.get('two')), true);
        let checked;
        app.runtime.checkCanSend = async args => { checked = args.session; return true; };
        assert.equal(await app.preflightTurnTicketBudget(paid, 'prompt'), true);
        assert.equal(checked, paid);
        app.runtime.acquireAccess = async () => ({ token: 'paid-key' });
        chatDB.saveSession = async () => {};
        assert.equal(await app.acquireAndSetAccess(paid), 'paid-key');
        assert.equal(paid.inferenceBackend, 'paid');
        delete app.runtime.checkCanSend;
        await assert.rejects(app.preflightTurnTicketBudget(paid, 'prompt'), /not configured/);
    });

    test('model refresh cannot replace the catalog after navigation to another backend', async () => {
        const app = backendHarness();
        const gate = deferred();
        app.inferenceService.fetchModels = () => gate.promise;
        app.filterDisabledModels = models => models;
        app.state.models = [{ id: 'current' }];
        const refresh = app.loadModels();
        app.state.currentSessionId = 'two';
        gate.resolve([{ id: 'stale-paid-model' }]);
        await refresh;
        assert.deepEqual(app.state.models, [{ id: 'current' }]);
        assert.equal(app.state.modelsLoading, false);
    });

    test('all configured verifier caches initialize even when paid is the new-chat default', async () => {
        const app = backendHarness();
        const calls = [];
        const verifier = { supports: true, init: async () => { calls.push('init'); },
            setBannedWarningCallback() {}, startBroadcastCheck() { calls.push('broadcast'); } };
        app.inferenceService.getBackend('ticket').verification = verifier;
        app.inferenceService.setDefaultBackendId('paid');
        await app.initVerifier();
        await app.initVerifier({ inferenceBackend: 'ticket' });
        assert.deepEqual(calls, ['init', 'broadcast']);
    });

    test('ticket key request reserves its captured session across animations and navigation', async t => {
        t.mock.timers.enable({ apis: ['setTimeout'] });
        const app = backendHarness();
        const session = app.getCurrentSession();
        session.inferenceBackend = 'ticket';
        const panel = Object.assign(Object.create(RightPanel.prototype), {
            app, currentSession: session, currentTicket: {},
            renderTopSectionOnly() {}, loadNextTicket() {}, startExpirationTimer() {}, updateStatusIndicator() {}
        });
        app.services = { inference: app.inferenceService };
        let acquired;
        app.acquireAndSetAccess = async target => { acquired = target; target.apiKey = 'new-ticket-key'; };
        const requesting = panel.handleRequestApiKey();
        assert.equal(app.isSessionBusy('one'), true);
        await assert.rejects(app.changeSessionBackend('paid'), /current chat action/);
        app.state.currentSessionId = 'two';
        panel.currentSession = app.getCurrentSession();
        panel.apiKey = 'chat-two-key';
        t.mock.timers.tick(500);
        await Promise.resolve();
        t.mock.timers.tick(1000);
        await requesting;
        assert.equal(acquired, session);
        assert.equal(session.apiKey, 'new-ticket-key');
        assert.equal(panel.apiKey, 'chat-two-key');
        assert.equal(app.isSessionBusy('one'), false);
    });

    test('backend navigation immediately replaces the prior model catalog while fetching current data', async () => {
        const app = backendHarness();
        app.state.modelsBackendId = 'paid';
        app.state.models = [{ id: 'paid-model' }];
        app.state.currentSessionId = 'two';
        const fresh = deferred();
        app.inferenceService.getBackend('ticket').getCachedModels = () => [{ id: 'ticket-cached' }];
        app.inferenceService.getBackend('ticket').fetchModels = () => fresh.promise;
        app.filterDisabledModels = models => models;
        app.renderCurrentModel = () => {};
        const refreshing = app.refreshModelsForSessionBackend();
        assert.deepEqual(app.state.models, [{ id: 'ticket-cached' }]);
        assert.equal(app.state.modelsBackendId, 'ticket');
        fresh.resolve([{ id: 'ticket-fresh' }]);
        await refreshing;
        assert.deepEqual(app.state.models, [{ id: 'ticket-fresh' }]);
    });

    test('backend settlement serializes rename, star and model changes without overwriting metadata', async () => {
        const app = backendHarness();
        const session = app.getCurrentSession();
        Object.assign(session, { title: 'Original title', starred: true });
        app.state.sessions = [session];
        app.acknowledgeSessionMutationBusy = async () => {};
        const settlement = deferred();
        app.runtime.beforeBackendChange = () => settlement.promise;
        chatDB.saveSession = async () => {};
        const switching = app.changeSessionBackend('ticket');
        await Promise.resolve();
        assert.equal(await app.updateSessionTitle('one', 'Concurrent title'), false);
        assert.equal(await app.toggleSessionStar('one'), false);
        const picker = createModelPickerInterface(app, { chatDBImpl: {
            saveSetting: () => assert.fail('A blocked model change must not persist preferences'),
            saveSession: () => assert.fail('A blocked model change must not overwrite the session')
        } });
        assert.equal((await picker.actions.selectModel('Concurrent model')).busy, true);
        settlement.resolve();
        await switching;
        assert.equal(session.title, 'Original title');
        assert.equal(session.starred, true);
        assert.equal(session.model, 'Model one');
    });

    test('a deferred key acquisition and response retain their backend model after navigation', async () => {
        let streamed;
        const { app } = streamHarness(async (...args) => { streamed = args; return { totalTokens: 1 }; });
        const session = app.getCurrentSession();
        session.inferenceBackend = 'ticket';
        app.features = { tickets: false };
        app.state.modelsBackendId = 'ticket';
        app.modelCatalogsByBackend = new Map([['ticket', app.state.models]]);
        app.state.sessionsById.get('two').inferenceBackend = 'paid';
        app.inferenceService.getDefaultBackendId = () => 'ticket';
        app.inferenceService.getAccessToken = target => target.apiKey || null;
        app.inferenceService.setAccessInfo = (target, info) => { target.apiKey = info.token; };
        app.inferenceService.getCachedModels = () => [];
        const entered = deferred();
        const acquisition = deferred();
        let accessModels;
        app.runtime.acquireAccess = async ({ models }) => {
            accessModels = models;
            entered.resolve();
            await acquisition.promise;
            return { token: 'ticket-key' };
        };
        const sending = app.sendMessage();
        await entered.promise;
        app.state.currentSessionId = 'two';
        app.state.modelsBackendId = 'paid';
        app.state.models = [{ id: 'paid-model', name: 'Paid model' }];
        acquisition.resolve();
        await sending;
        assert.equal(accessModels[0].id, 'accepted-model');
        assert.equal(streamed[1], 'accepted-model');
        assert.equal(streamed[2], session);
        assert.equal(session.model, 'Accepted model');
    });

    test('a dual runtime can preserve ticket streaming on New Chat while retiring paid work', async () => {
        const app = backendHarness();
        const canceled = [];
        const notified = [];
        app.runtime.onNewChat = ({ sessionId }) => notified.push(sessionId);
        app.runtime.shouldCancelOnNewChat = ({ session }) => session?.inferenceBackend === 'paid';
        app.cancelSessionWork = async id => canceled.push(id);
        app.clearCurrentSession = async () => {};
        app.isMobileView = () => false;
        app.state.currentSessionId = 'two';
        await app.handleNewChatRequest();
        assert.deepEqual(canceled, []);
        app.state.currentSessionId = 'one';
        await app.handleNewChatRequest();
        assert.deepEqual(canceled, ['one']);
        assert.deepEqual(notified, ['two', 'one']);
    });

    test('composer announcements reuse one screen-reader-only status node', () => {
        const nodes = [];
        document.getElementById = id => nodes.find(node => node.id === id) || null;
        document.createElement = tagName => ({
            tagName, attributes: {},
            setAttribute(name, value) { this.attributes[name] = value; }
        });
        const app = { elements: { inputCard: { append: node => nodes.push(node) } } };

        ChatApp.prototype.announceChatOperation.call(app, 'Message accepted.');
        const status = nodes[0];
        assert.equal(status.textContent, 'Message accepted.');
        ChatApp.prototype.announceChatOperation.call(app, 'Response complete.');

        assert.equal(nodes.length, 1);
        assert.equal(nodes[0], status);
        assert.equal(status.id, 'chat-operation-status');
        assert.equal(status.tagName, 'span');
        assert.equal(status.className, 'sr-only');
        assert.equal(status.attributes.role, 'status');
        assert.equal(status.attributes['aria-hidden'], undefined);
        assert.equal(status.attributes.hidden, undefined);
        assert.equal(status.textContent, 'Response complete.');
    });

    test('Send captures composer state before awaits and deduplicates only its owned session', async () => {
        const app = appHarness();
        const gate = deferred();
        const submissions = [];
        const firstFile = { name: 'original.txt' };
        app.uploadedFiles = [firstFile];
        app.memoryMode = true;
        app.sendCapturedMessage = async submission => { submissions.push(submission); await gate.promise; };
        const first = app.sendMessage();
        app.elements.messageInput.value = 'New draft';
        app.reasoningEffort = 'low';
        app.memoryMode = false;
        app.memoryFeatureEnabled = false;
        app.uploadedFiles.push({ name: 'later.txt' });
        await app.sendMessage();
        assert.equal(submissions.length, 1);
        assert.equal(submissions[0].rawContent, 'Original prompt');
        assert.equal(submissions[0].reasoningEffort, 'high');
        assert.equal(submissions[0].memoryMode, true);
        assert.equal(submissions[0].memoryFeatureEnabled, true);
        assert.deepEqual(submissions[0].files, [firstFile]);
        app.state.currentSessionId = 'two';
        const second = app.sendMessage();
        assert.equal(submissions.length, 2);
        assert.equal(submissions[1].sessionId, 'two');
        gate.resolve();
        await Promise.all([first, second]);
        assert.equal(app.sendSubmissionsInFlight.size, 0);
    });

    test('new-chat sends run independently and keep duplicate and Stop ownership per chat', async () => {
        const app = appHarness();
        app.state.currentSessionId = null;
        const gates = [deferred(), deferred()];
        const submissions = [];
        app.sendCapturedMessage = async submission => {
            const index = submissions.length;
            submissions.push(submission);
            submission.sessionId = index === 0 ? 'one' : 'two';
            app.state.currentSessionId = submission.sessionId;
            await gates[index].promise;
        };
        const first = app.sendMessage();
        await app.sendMessage(); // Same created chat is still owned.
        assert.equal(submissions.length, 1);
        app.sessionNavigationGeneration++;
        app.state.currentSessionId = null;
        app.elements.messageInput.value = 'Second chat';
        const second = app.sendMessage();
        await app.sendMessage();
        assert.equal(submissions.length, 2);
        assert.equal(app.getPendingSend('one'), submissions[0]);
        assert.equal(app.getPendingSend('two'), submissions[1]);
        app.stopCurrentSessionStreaming();
        assert.equal(submissions[1].controller.signal.aborted, true);
        assert.equal(submissions[0].controller.signal.aborted, false);
        gates[0].resolve();
        await first;
        assert.equal(app.getPendingSend('two'), submissions[1], 'late A cleanup must retain B ownership');
        gates[1].resolve();
        await second;
        assert.equal(app.sendSubmissionsInFlight.size, 0);
    });

    test('uncreated submissions deduplicate their own composer but not later new chats or existing chats', async () => {
        const app = appHarness();
        app.state.currentSessionId = null;
        const gate = deferred();
        const submissions = [];
        app.sendCapturedMessage = async submission => { submissions.push(submission); await gate.promise; };
        const first = app.sendMessage();
        await app.sendMessage();
        assert.equal(submissions.length, 1);
        app.sessionNavigationGeneration++;
        assert.equal(app.getPendingSend(null), null, 'old uncreated submission does not own the new draft');
        const second = app.sendMessage();
        await app.sendMessage();
        assert.equal(submissions.length, 2);
        app.sessionNavigationGeneration++;
        const third = app.sendMessage();
        assert.equal(submissions.length, 3);
        app.state.currentSessionId = 'two';
        assert.equal(app.getPendingSend('two'), null, 'an uncreated submission does not own an existing chat');
        const existing = app.sendMessage();
        assert.equal(submissions.length, 4);
        gate.resolve();
        await Promise.all([first, second, third, existing]);
        assert.equal(app.sendSubmissionsInFlight.size, 0);
    });

    test('abandoned session creation never sends the old prompt in the newly selected chat', async () => {
        const app = appHarness();
        app.state.currentSessionId = null;
        app.ensureDatabaseReady = async () => true;
        const creating = deferred();
        const entered = deferred();
        app.createSession = async () => { entered.resolve(); return creating.promise; };
        app.inferenceService = { getVerificationAdapter: () => ({ supports: false }), getAccessInfo: () => null };
        let validated = 0;
        app.validateCapturedInput = async () => { validated++; };
        app.preflightTurnTicketBudget = async () => false;
        const sending = app.sendMessage();
        await entered.promise;
        app.sessionNavigationGeneration++;
        app.state.currentSessionId = 'two';
        creating.resolve(null);
        await sending;
        assert.equal(validated, 0, 'abandoned prompt never reaches validation or spending in another session');
        assert.equal(app.elements.messageInput.value, 'Original prompt');
        assert.equal(app.sendSubmissionsInFlight.size, 0);
    });

    test('New Chat cancels only the departing submission when the runtime requires retirement', async () => {
        const app = appHarness();
        app.state.currentSessionId = null;
        app.runtime.onNewChat = () => {};
        app.runtime.shouldCancelOnNewChat = () => true;
        app.clearCurrentSession = async () => { app.state.currentSessionId = null; };
        app.isMobileView = () => false;
        const gate = deferred();
        const submissions = [];
        app.sendCapturedMessage = async submission => { submissions.push(submission); await gate.promise; };
        const first = app.sendMessage();
        await app.handleNewChatRequest();
        assert.equal(submissions[0].controller.signal.aborted, true);
        const second = app.sendMessage();
        assert.equal(submissions.length, 2, 'retiring A does not reserve B composer');
        assert.equal(submissions[1].controller.signal.aborted, false);
        gate.resolve();
        await Promise.all([first, second]);
    });

    test('oversized conversation keeps the draft and history without spending tickets', async () => {
        const app = appHarness();
        const draft = 'a'.repeat((64_000 - 8) * 4);
        app.elements.messageInput.value = draft;
        const files = [{ name: 'notes.txt', size: 10, type: 'text/plain' }];
        app.uploadedFiles = files;
        app.ensureDatabaseReady = async () => true;
        app.getModelsForSession = () => [{ name: 'Model one', context_length: 64_000 }];
        app.inferenceService = { getVerificationAdapter: () => ({ supports: false }), getAccessInfo: () => null };
        const history = [];
        chatDB.getSessionMessages = async () => history;
        chatDB.saveMessage = async () => assert.fail('Rejected input must not append to history');
        app.preflightTurnTicketBudget = async () => assert.fail('Rejected input must not begin ticket spending');
        const notices = [];
        app.showToast = message => notices.push(message);
        await app.sendMessage();
        assert.equal(app.elements.messageInput.value, draft);
        assert.equal(app.uploadedFiles, files);
        assert.equal(history.length, 0);
        assert.match(notices[0], /model’s context limit/);
        assert.equal(app.sendSubmissionsInFlight.size, 0);
    });

    test('database delay cannot redirect an existing-chat Send to the newly selected chat', async () => {
        const app = appHarness();
        const gate = deferred();
        let checkedSession;
        app.ensureDatabaseReady = () => gate.promise;
        app.validateCapturedInput = async () => {};
        app.inferenceService = { getVerificationAdapter: () => ({ supports: false }), getAccessInfo: () => null };
        app.preflightTurnTicketBudget = async session => { checkedSession = session.id; return false; };
        const sending = app.sendMessage();
        app.state.currentSessionId = 'two';
        gate.resolve(true);
        await sending;
        assert.equal(checkedSession, 'one');
        assert.equal(app.getBannedAccessWarning(app.state.sessionsById.get('one')), null);
    });

    test('New Chat on an empty composer does not start an all-session cancellation loop', async () => {
        const app = appHarness();
        app.state.currentSessionId = null;
        app.runtime.onNewChat = () => {};
        const canceled = [];
        app.cancelSessionWork = async id => canceled.push(id);
        app.clearCurrentSession = async () => {};
        app.isMobileView = () => false;
        await app.handleNewChatRequest();
        assert.deepEqual(canceled, []);
    });

    test('an exclusive timeline mutation blocks Send before any asynchronous work', async () => {
        const app = appHarness();
        const token = app.beginSessionMutation('one', { exclusive: true });
        assert.ok(token);
        let sends = 0;
        app.sendCapturedMessage = async () => { sends += 1; };
        await app.sendMessage();
        assert.equal(sends, 0);
        assert.equal(app.beginSessionMutation('one', { exclusive: true }), null);
        app.endSessionMutation('one', token);
        await app.sendMessage();
        assert.equal(sends, 1);
    });

    test('timeline actions may interrupt a live stream but cannot compete with another reservation', () => {
        const app = appHarness();
        app.sessionStreamingStates.set('one', { isStreaming: true, abortController: new AbortController() });
        assert.equal(app.beginSessionMutation('one', { exclusive: true }), null);
        const token = app.beginSessionMutation('one', { exclusive: true, interruptStreaming: true });
        assert.ok(token);
        assert.equal(app.beginSessionMutation('one', { exclusive: true, interruptStreaming: true }), null);
        assert.equal(app.beginSessionMutation('one'), null);
        app.endSessionMutation('one', token);
        assert.ok(app.beginSessionMutation('one', { exclusive: true, interruptStreaming: true }));
    });

    test('stopping a session drains a pending Send before its stream has mounted', async () => {
        const app = appHarness();
        let signal;
        app.sendCapturedMessage = async submission => {
            signal = submission.controller.signal;
            await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
        };
        const sending = app.sendMessage();
        assert.equal(app.getSessionStreamingState('one').isStreaming, false);
        const stopped = app.stopSessionStreamingAndWait('one');
        assert.equal(signal.aborted, true);
        assert.equal(await stopped, true);
        await sending;
        assert.equal(app.sendSubmissionsInFlight.size, 0);
    });

    test('deletion draining waits for in-flight timeline reservations to release', async () => {
        const app = appHarness();
        const token = app.beginSessionMutation('one', { exclusive: true });
        let drained = false;
        const draining = app.cancelSessionWork('one', { waitForMutations: true }).then(() => { drained = true; });
        await Promise.resolve();
        assert.equal(drained, false);
        app.endSessionMutation('one', token);
        await draining;
        assert.equal(drained, true);
    });

    test('deleting history blocks a blank-composer Send before it creates another session', async () => {
        const app = appHarness();
        app.state.currentSessionId = null;
        app.historyDeletionInProgress = true;
        let sends = 0;
        app.sendCapturedMessage = async () => { sends += 1; };
        await app.sendMessage();
        assert.equal(sends, 0);
        assert.equal(app.sendSubmissionsInFlight.size, 0);
    });

    test('accepting an earlier draft preserves later text/files and passes captured Memory intent to preflight', async () => {
        const app = appHarness();
        const writing = deferred();
        const entered = deferred();
        const initialFile = { name: 'initial.txt' };
        const laterFile = { name: 'later.txt' };
        app.uploadedFiles = [initialFile];
        app.memoryMode = true;
        app.ensureDatabaseReady = async () => true;
        app.inferenceService = { getVerificationAdapter: () => ({ supports: false }), getAccessInfo: () => null };
        let preflight;
        app.preflightTurnTicketBudget = async (_session, _content, options) => { preflight = options; return true; };
        app.activateCouncilLayoutForSubmittedTurn = async () => {};
        app.reserveAccessAcquisitionHandoff = () => {};
        app.resolvePendingPhaseForSession = () => 'requesting-key';
        app.setSessionStreamingState = () => {};
        app.buildMessageFileMetadata = async files => files;
        app.addMessage = async (_role, _content, metadata) => {
            entered.resolve(); await writing.promise;
            const message = { id: 'accepted', metadata };
            metadata.onPersisted?.(message);
            return message;
        };
        app.ensureMessageFileMetadata = async () => [];
        app.renderFilePreviews = app.updateFileCountBadge = app.resetMessageInputLayout = app.startPromptSlideUpEffect = () => {};
        app.buildConversationText = () => '';
        chatDB.getSessionMessages = async () => [];
        let memoryOptions;
        app.runMemoryAugmentFlow = async (_content, _message, _session, options) => {
            memoryOptions = options;
            throw Object.assign(new Error('Stop after acceptance'), { isCancelled: true });
        };
        app.updateScrollButtonVisibility = () => {};
        const sending = app.sendMessage();
        await entered.promise;
        app.elements.messageInput.value = 'Later draft';
        app.uploadedFiles.push(laterFile);
        app.memoryMode = false;
        writing.resolve();
        await sending;
        assert.equal(app.elements.messageInput.value, 'Later draft');
        assert.deepEqual(app.uploadedFiles, [laterFile]);
        assert.equal(preflight.memoryMode, true);
        assert.equal(memoryOptions.memoryMode, true);
        assert.equal(memoryOptions.memoryFeatureEnabled, true);
    });

    test('a stale thumbnail render cannot retain an attachment removed while decoding', async () => {
        const app = appHarness();
        const decoding = deferred();
        const photo = new File(['fixture'], 'photo.png', { type: 'image/png' });
        const revoked = [], created = [];
        const { createComposerImageUrls } = await import('../../chat/services/composerImageUrls.js');
        app.composerImageUrls = createComposerImageUrls({
            createObjectURL(file) { created.push(file); return 'blob:fixture'; },
            revokeObjectURL(url) { revoked.push(url); }
        });
        app.filePreviewRenderVersion = 0;
        app.uploadedFiles = [photo];
        app.createComposerThumbnail = () => decoding.promise;
        app.elements.filePreviewsContainer = { innerHTML: 'old preview', classList: { add() {}, remove() {} } };
        const rendering = app.renderFilePreviews();
        app.uploadedFiles = [];
        await app.renderFilePreviews();
        decoding.resolve('data:image/png,thumbnail');
        await rendering;
        assert.equal(app.elements.filePreviewsContainer.innerHTML, '');
        assert.deepEqual(created, [], 'stale work must not allocate a browser-owned URL');
        assert.deepEqual(revoked, []);
    });

    test('a rejected PDF restores its own draft while switching back to that chat', () => {
        const app = appHarness();
        const pdf = new File(['fixture'], 'report.pdf', { type: 'application/pdf' });
        app.sessionSwitchInFlight = { targetSessionId: 'one' };
        app.elements.messageInput.value = 'Still displaying chat two';
        app.sessionChatbarStates = new Map([['one', { text: 'Next question', uploadedFiles: [pdf], fileUndoStack: [1] }]]);
        app.restorePendingPdfDraft({ sessionId: 'one', pdfDraft: {
            text: 'First question', uploadedFiles: [pdf], fileUndoStack: [1], scrubberPending: null
        } });
        const restored = app.sessionChatbarStates.get('one');
        assert.equal(restored.text, 'First question\n\nNext question');
        assert.deepEqual(restored.uploadedFiles, [pdf, pdf]);
        assert.deepEqual(restored.fileUndoStack, [1, 1]);
        assert.equal(app.elements.messageInput.value, 'Still displaying chat two');
    });

    test('an image Send saves the picked file as bytes, never as a File object', async () => {
        const app = appHarness();
        const photo = new File([new Uint8Array([1, 2, 3])], 'IMG_4917.jpeg', { type: 'image/jpeg' });
        app.uploadedFiles = [photo];
        app.elements.messageInput.value = '';
        app.ensureDatabaseReady = async () => true;
        app.validateCapturedInput = async () => {};
        app.inferenceService = { getVerificationAdapter: () => ({ supports: false }), getAccessInfo: () => null };
        app.preflightTurnTicketBudget = async () => true;
        app.activateCouncilLayoutForSubmittedTurn = async () => {};
        app.reserveAccessAcquisitionHandoff = () => {};
        app.resolvePendingPhaseForSession = () => 'requesting-key';
        app.setSessionStreamingState = () => {};
        app.renderFilePreviews = app.updateFileCountBadge = app.resetMessageInputLayout = app.startPromptSlideUpEffect = () => {};
        app.updateScrollButtonVisibility = () => {};
        let saved;
        app.addMessage = async (_role, _content, metadata) => {
            saved = structuredClone(metadata.extra);
            const message = { id: 'accepted' };
            metadata.onPersisted?.(message);
            return message;
        };
        let readFiles;
        app.ensureMessageFileMetadata = async (_message, files) => {
            readFiles = files;
            throw Object.assign(new Error('Stop after acceptance'), { isCancelled: true });
        };
        await app.sendMessage();
        const [stored] = saved.pendingFileObjects;
        assert.ok(!(stored instanceof Blob));
        assert.deepEqual([...new Uint8Array(stored.bytes)], [1, 2, 3]);
        assert.equal(stored.name, 'IMG_4917.jpeg');
        assert.deepEqual(readFiles, [photo], 'this Send still reads the picked file itself');
        assert.deepEqual(app.uploadedFiles, []);
    });

    test('session creation cannot restore an old URL after navigation during settings persistence', async () => {
        const app = appHarness();
        const saving = deferred();
        const entered = deferred();
        const urls = [];
        app.ensureDatabaseReady = async () => true;
        app.normalizeModelName = value => value;
        app.upgradeDefaultModelPreference = value => value;
        app.buildPersistedParallelCouncilConfig = () => ({ enabled: false });
        app.inferenceService = { getDefaultBackendId: () => 'test' };
        app.generateId = () => 'created-session';
        app.chatInput = { updateSearchToggleUI() {}, updateMemoryToggleUI() {} };
        app.updateUrlWithSession = id => urls.push(id);
        app.hideScrollToBottomButton = () => {};
        app.renderSessions = app.renderMessages = app.renderCurrentModel = app.updateShareButtonUI = () => {};
        chatDB.getSetting = async () => 'Model one';
        chatDB.saveSession = async () => {};
        chatDB.saveSetting = async () => { entered.resolve(); await saving.promise; };
        const creating = app.createSession();
        await entered.promise;
        app.state.currentSessionId = 'two';
        app.sessionNavigationGeneration += 1;
        saving.resolve();
        await creating;
        assert.deepEqual(urls, []);
    });

    test('title jobs are owned before asynchronous reads and deduplicate while canceling cleanly', async () => {
        const app = appHarness();
        const gate = deferred();
        let calls = 0;
        let signal;
        app.generateSessionTitleForJob = async (_id, _message, options) => {
            calls += 1;
            signal = options.signal;
            await gate.promise;
        };
        const first = app.generateSessionTitleIfNeeded('one', 'message');
        const second = app.generateSessionTitleIfNeeded('one', 'message');
        assert.equal(calls, 1);
        assert.equal(app.titleGenerationJobs.size, 1);
        const cancellation = app.cancelSessionWork('one');
        assert.equal(signal.aborted, true);
        gate.resolve();
        await Promise.all([first, second, cancellation]);
        assert.equal(app.titleGenerationJobs.size, 0);
    });

    test('an older session load cannot override a newer navigation intent with the same previous chat', async () => {
        const app = appHarness();
        const loading = deferred();
        app.ensureSessionLoaded = () => loading.promise;
        const switching = app.switchSession('two');
        app.sessionNavigationGeneration += 1;
        loading.resolve();
        await switching;
        assert.equal(app.state.currentSessionId, 'one');
    });

    test('A to B to A navigation cancels the stale load and Send waits for the selected transcript', async () => {
        const app = appHarness();
        const loading = deferred();
        app.ensureSessionLoaded = () => loading.promise;
        const staleB = app.switchSession('two');
        assert.equal(app.sessionSwitchInFlight.targetSessionId, 'two');
        await app.switchSession('one');
        assert.equal(app.sessionSwitchInFlight, null);
        loading.resolve();
        await staleB;
        assert.equal(app.state.currentSessionId, 'one');

        const rendering = deferred();
        const entered = deferred();
        app.ensureSessionLoaded = async () => {};
        app.saveCurrentSessionScrollPosition = app.saveChatbarStateForSession = () => {};
        app.editDrafts = new Map();
        app.inferenceService = { getCachedModels: () => [] };
        app.chatInput = { updateSearchToggleUI() {} };
        app.updateUrlWithSession = app.hideScrollToBottomButton = app.renderSessions = app.renderCurrentModel = () => {};
        app.resetMessageInputLayout = app.restoreChatbarStateForSession = app.updateShareButtonUI = () => {};
        app.isMobileView = () => false;
        chatDB.saveSetting = async () => {};
        app.renderMessages = async () => { entered.resolve(); await rendering.promise; };
        let sent = false;
        app.sendCapturedMessage = async () => { sent = true; };
        const switching = app.switchSession('two');
        await entered.promise;
        await app.sendMessage();
        assert.equal(sent, false);
        assert.equal(app.sessionSwitchInFlight.targetSessionId, 'two');
        rendering.resolve();
        await switching;
        assert.equal(app.sessionSwitchInFlight, null);
        await app.sendMessage();
        assert.equal(sent, true);
    });

    test('clearing a chat resets immediately but cannot overwrite navigation after settings normalization', async () => {
        const app = appHarness();
        const saving = deferred();
        const entered = deferred();
        app.saveChatbarStateForSession = app.saveCurrentSessionScrollPosition = app.updateUrlWithSession = () => {};
        app.resetMessageInputLayout = () => {};
        app.applyChatbarState = () => { app.elements.messageInput.value = ''; };
        app.normalizeModelName = value => value;
        app.upgradeDefaultModelPreference = () => 'Upgraded model';
        chatDB.getSetting = async () => 'Old model';
        chatDB.saveSetting = async () => { entered.resolve(); await saving.promise; };
        const clearing = app.clearCurrentSession();
        assert.equal(app.state.currentSessionId, null);
        assert.equal(app.elements.messageInput.value, '');
        app.elements.messageInput.value = 'Brand new draft';
        await entered.promise;
        app.state.currentSessionId = 'two';
        app.sessionNavigationGeneration += 1;
        app.state.pendingModelName = 'Destination model';
        saving.resolve();
        await clearing;
        assert.equal(app.state.pendingModelName, 'Destination model');
        assert.equal(app.elements.messageInput.value, 'Brand new draft');
    });

    test('actual title generation attributes provider usage to its original session and a distinct request', async () => {
        const app = appHarness();
        const session = app.state.sessionsById.get('one');
        Object.assign(session, { title: 'Local title', titleSource: 'local', titleGenerationPending: true });
        const updates = [];
        chatDB.getSessionMessages = async () => [{ id: 'prompt-one', role: 'user', content: 'Explain HTTPS' }];
        chatDB.saveSession = async () => {};
        app.getMessageTextContent = text => text;
        app.cleanGeneratedSessionTitle = title => title;
        app.renderSessions = () => {};
        app.runtime.recordUsage = async data => updates.push(data);
        app.inferenceService = { getAccessToken: () => 'key', isAccessExpired: () => false,
            generateSessionTitle: async (accessSession, _prompt, options) => {
                assert.equal(accessSession, session);
                assert.ok(options.signal);
                app.state.currentSessionId = 'two';
                await options.onUsage({ model: 'cheap-title-model', promptTokens: 15, completionTokens: 3 });
                return 'HTTPS explained';
            } };
        await app.generateSessionTitleIfNeeded('one', 'prompt-one');
        assert.equal(session.title, 'HTTPS explained');
        assert.deepEqual(updates.map(update => [update.sessionId, update.requestId, update.kind, update.usage.model]),
            [['one', 'title-prompt-one', 'title', 'cheap-title-model']]);
    });

    test('actual Quick Ask waits for the runtime barrier and records separate owned usage', async () => {
        const app = appHarness();
        const barrier = deferred();
        const entered = deferred();
        const updates = [];
        let acquisitions = 0;
        let requests = 0;
        let requestNumber = 0;
        app.generateId = () => `quick-${++requestNumber}`;
        app.resolveModelForQuickAsk = async () => ({ modelId: 'instant-model', modelName: 'Instant' });
        app.runtime.prepareTurn = async options => { assert.equal(options.sessionId, 'one'); entered.resolve(); await barrier.promise; };
        app.ensureQuickAskAccess = async session => { acquisitions += 1; return session; };
        app.getQuickAskConversationMessages = messages => messages;
        app.sanitizeMessagesForApi = app.processMessagesWithFiles = messages => messages;
        app.normalizeModelName = value => value;
        app.runtime.recordUsage = async data => updates.push(data);
        chatDB.getSessionMessages = async id => { assert.equal(id, 'one'); return [{ role: 'user', content: 'Explain HTTPS' }]; };
        app.inferenceService = {
            getDisplayName: () => 'Instant',
            streamCompletion: async (...args) => {
                requests += 1;
                assert.equal(args[2].id, 'one');
                assert.equal(args[0][0].content, 'Explain HTTPS');
                await args[3]('It encrypts the connection.');
                return { model: 'instant-model', promptTokens: 20, completionTokens: 8, totalTokens: 28 };
            }
        };
        const first = app.inlineQuickAsk('HTTPS');
        await entered.promise;
        app.state.currentSessionId = 'two';
        assert.equal(acquisitions, 0);
        assert.equal(requests, 0);
        barrier.resolve();
        assert.equal((await first).content, 'It encrypts the connection.');
        app.state.currentSessionId = 'one';
        await app.inlineQuickAsk('Encryption');
        assert.deepEqual(updates.map(update => [update.sessionId, update.requestId, update.kind]),
            [['one', 'quick-1', 'quick-ask'], ['one', 'quick-2', 'quick-ask']]);
    });

    test('Quick Ask offers chart tools and returns a chart-only answer instead of an empty reply', async () => {
        const app = appHarness();
        app.state.models = [{ id: 'chart-model', name: 'Charts', supported_parameters: ['tools'] }];
        app.resolveModelForQuickAsk = async () => ({ modelId: 'chart-model', modelName: 'Charts' });
        app.ensureQuickAskAccess = async session => session;
        app.getQuickAskConversationMessages = messages => messages;
        app.sanitizeMessagesForApi = app.processMessagesWithFiles = messages => messages;
        app.normalizeModelName = value => value;
        chatDB.getSessionMessages = async () => [];
        const spec = { chartType: 'bar', title: 'Quick data', xLabels: ['A'], series: [{ name: 'Count', values: [3] }] };
        app.inferenceService = { getDisplayName: () => 'Charts', streamCompletion: async (...args) => {
            assert.equal(args[15].tools[0].function.name, 'render_chart');
            await args[3](null, { toolCallPending: true });
            return { toolCalls: [{ id: 'call', function: { name: 'render_chart', arguments: JSON.stringify(spec) } }] };
        } };
        const result = await app.inlineQuickAsk('Chart A: 3');
        assert.equal(result.content, '');
        assert.deepEqual(result.artifacts[0].spec, spec);
    });

    test('message render invokes captured-session recovery without blocking the visible transcript', async () => {
        const app = appHarness();
        const reading = deferred();
        const recovered = deferred();
        const session = app.state.sessionsById.get('one');
        app.chatArea = { render: async () => {} };
        app.updateWideModeButtonVisibility = () => {};
        chatDB.getSessionMessages = () => reading.promise;
        app.runtime.restoreSession = async (owner, messages) => { recovered.resolve({ owner, messages }); };
        await app.renderMessages();
        app.state.currentSessionId = 'two';
        reading.resolve([{ id: 'history' }]);
        assert.deepEqual(await recovered.promise, { owner: session, messages: [{ id: 'history' }] });
    });

    test('late history recovery cannot call the runtime for a deleted session', async () => {
        const app = appHarness();
        const reading = deferred();
        chatDB.getSessionMessages = () => reading.promise;
        let recovered = false;
        app.runtime.restoreSession = () => { recovered = true; };
        const recovery = app.restoreRuntimeSession(app.state.sessionsById.get('one'));
        app.state.sessionsById.delete('one');
        reading.resolve([]);
        await recovery;
        assert.equal(recovered, false);
    });

    test('Quick Ask acquires session ownership before model lookup and receives an owned abort signal', async () => {
        const app = appHarness();
        const gate = deferred();
        let captured;
        app.performInlineQuickAsk = async (_text, options) => { captured = options; await gate.promise; };
        const quickAsk = app.inlineQuickAsk('Selected phrase');
        assert.equal(app.quickAskJobs.get('one').size, 1);
        app.state.currentSessionId = 'two';
        const cancellation = app.cancelSessionWork('one');
        assert.equal(captured.sessionId, 'one');
        assert.equal(captured.abortController.signal.aborted, true);
        gate.resolve();
        await Promise.all([quickAsk, cancellation]);
        assert.equal(app.quickAskJobs.size, 0);
    });

    test('finishing one session removes only its own pending placeholder and progress', () => {
        const app = appHarness();
        const removed = [];
        app.pendingProgress = new Map([['one', { phase: 'working' }], ['two', { phase: 'working' }]]);
        app.elements.messagesContainer = { querySelectorAll: selector => selector === '.typing-indicator' ? ['one', 'two'].map(id => ({
            dataset: { pendingSessionId: id }, remove: () => removed.push(id)
        })) : [] };
        app.flushPendingStorageRefresh = () => {};
        app.setSessionStreamingState('one', false);
        assert.deepEqual(removed, ['one']);
        assert.equal(app.pendingProgress.has('one'), false);
        assert.equal(app.pendingProgress.has('two'), true);
    });

    test('preparation errors are attached to the captured chat and cancellation adds no error bubble', async () => {
        const app = appHarness();
        const added = [];
        app.runtime.prepareTurn = async () => { throw new Error('Could not settle'); };
        app.addMessage = async (_role, _text, metadata, session) => added.push({ metadata, session });
        const owner = app.state.sessionsById.get('one');
        app.state.currentSessionId = 'two';
        await assert.rejects(app.prepareRuntimeTurn(owner, new AbortController().signal), /Could not settle/);
        assert.equal(added[0].session, owner);
        assert.equal(added[0].metadata.isLocalOnly, true);
        const controller = new AbortController();
        controller.abort();
        await assert.rejects(app.prepareRuntimeTurn(owner, controller.signal), error => error.name === 'AbortError' || error.isCancelled);
        assert.equal(added.length, 1);
    });

    test('a captured-session message is not appended to another chat after a database delay', async () => {
        const app = appHarness();
        const gate = deferred();
        const appended = [];
        chatDB.saveSessionWithMessages = async () => gate.promise;
        chatDB.getSessionMessages = async () => [];
        chatDB.saveSession = async () => {};
        app.generateId = () => 'owned-message';
        app.applySessionConversationSearchText = () => {};
        app.renderSessions = () => {};
        app.chatArea = { appendMessage: async message => appended.push(message) };
        const owner = app.state.sessionsById.get('one');
        const saving = app.addMessage('assistant', 'Owned status', { isLocalOnly: true }, owner);
        app.state.currentSessionId = 'two';
        gate.resolve();
        const message = await saving;
        assert.equal(message.sessionId, 'one');
        assert.deepEqual(appended, []);
    });

    test('successful streaming remains successful when final usage persistence fails', async () => {
        const app = appHarness();
        const result = { completionTokens: 5, promptTokens: 10 };
        app.runtime.recordUsage = async options => { if (options.final !== false) throw new Error('Storage temporarily unavailable'); };
        app.inferenceService = { streamCompletion: async (...args) => { await args[4](result); return result; } };
        assert.deepEqual(await app.streamCompletionWithRuntime([], 'model', { id: 'one' }, () => {}, () => {},
            [], false, new AbortController(), null, null, true, 'high', 'message'),
        { ...result, model: 'model', pricing: null });
    });

    test('late response model metadata reprices the same request without resetting tokens or provider cost', async () => {
        const app = appHarness();
        const usageRecords = [];
        const tokenUpdates = [];
        const routerPricing = { prompt: '0.001', completion: '0.002' };
        const routedPricing = { prompt: '0.000003', completion: '0.000015' };
        const initialUsage = { promptTokens: 20, completionTokens: 7, cost: 0, pricing: routerPricing,
            model: 'openrouter/auto', estimated: false, isStreaming: false };
        // Metadata is not a new usage sample. Its empty counters/cost must not
        // erase the provider's preceding sample when cancellation follows it.
        const modelUpdate = { model: 'anthropic/routed-model', pricing: routedPricing,
            promptTokens: 0, completionTokens: 0, cost: null, modelOnly: true, estimated: true, isStreaming: true };
        const cancellation = Object.assign(new Error('Canceled by user'), { isCancelled: true });
        app.runtime.recordUsage = async options => usageRecords.push(options);
        app.inferenceService = { streamCompletion: async (...args) => {
            await args[4](initialUsage);
            await args[3]('Partial answer');
            await args[4](modelUpdate);
            throw cancellation;
        } };

        await assert.rejects(app.streamCompletionWithRuntime([], 'openrouter/auto', { id: 'one' }, () => {},
            update => tokenUpdates.push(update), [], false, new AbortController(), null, null,
            true, 'high', 'routed-request'), error => error === cancellation);

        assert.equal(tokenUpdates.length, 2);
        assert.equal(tokenUpdates[1].model, modelUpdate.model);
        assert.equal(tokenUpdates[1].modelOnly, true);
        assert.equal(usageRecords.length, 3, 'model metadata replaces the live preview before final persistence');
        assert.deepEqual(usageRecords.map(record => record.requestId), Array(3).fill('routed-request'));
        assert.deepEqual(usageRecords.map(record => record.final === false), [true, true, false]);
        for (const record of usageRecords.slice(1)) {
            assert.equal(record.usage.model, 'anthropic/routed-model');
            assert.equal(record.usage.promptTokens, 20);
            assert.equal(record.usage.completionTokens, 7);
            assert.equal(record.usage.cost, 0);
            assert.equal(record.usage.modelOnly, undefined);
            assert.deepEqual(record.usage.pricing, routedPricing);
            assert.notDeepEqual(record.pricing, routerPricing, 'the requested model must not override response pricing');
        }
    });

    test('router model metadata alone never creates a usage preview or durable charge', async () => {
        const app = appHarness();
        const records = [];
        const discarded = [];
        const failure = new Error('Provider unavailable');
        app.runtime.recordUsage = async record => records.push(record);
        app.runtime.discardUsagePreview = record => discarded.push(record);
        app.inferenceService = { streamCompletion: async (...args) => {
            await args[4]({ model: 'provider/routed', modelOnly: true,
                pricing: { prompt: '0.000003', completion: '0.000015' } });
            throw failure;
        } };
        await assert.rejects(app.streamCompletionWithRuntime([], 'openrouter/auto', { id: 'one' }, null, null,
            [], false, new AbortController(), null, null, true, 'high', 'metadata-only'), error => error === failure);
        assert.deepEqual(records, []);
        assert.deepEqual(discarded, [{ sessionId: 'one', requestId: 'metadata-only' }]);
    });

    test('final usage without model metadata retains the observed routed model and pricing', async () => {
        const app = appHarness();
        const records = [];
        const routedPricing = { prompt: '0.000003', completion: '0.000015' };
        app.state.models = [
            { id: 'openrouter/auto', pricing: { prompt: '0.001', completion: '0.002' } },
            { id: 'provider/routed', pricing: { prompt: '0.000002', completion: '0.000006' } }
        ];
        app.runtime.recordUsage = async record => records.push(record);
        app.inferenceService = { streamCompletion: async (...args) => {
            await args[4]({ model: 'provider/routed', pricing: routedPricing, modelOnly: true });
            assert.equal(records.length, 0, 'attribution alone does not create an estimate');
            await args[3]('Answer');
            return { promptTokens: 20, completionTokens: 7 };
        } };
        const result = await app.streamCompletionWithRuntime([], 'openrouter/auto', { id: 'one' }, null, null,
            [], false, new AbortController(), null, null, true, 'high', 'metadata-then-result');
        assert.equal(result.model, 'provider/routed');
        assert.deepEqual(result.pricing, routedPricing);
        assert.equal(records.length, 1);
        assert.deepEqual(records[0].usage.pricing, routedPricing);
    });

    test('routed accounting uses the owning catalog after navigation and preserves the exact variant', async () => {
        for (const [reportedModel, expectedPricing] of [
            ['provider/routed:batch', { prompt: '0.000001', completion: '0.000003' }],
            ['provider/routed:online', { prompt: '0.000002', completion: '0.000006' }]
        ]) {
            const app = appHarness();
            const records = [];
            const session = { id: 'one', inferenceBackend: 'paid', model: 'Auto Router' };
            const ownCatalog = [
                { id: 'openrouter/auto', pricing: { prompt: '0.001', completion: '0.002' } },
                { id: 'provider/routed', pricing: { prompt: '0.000002', completion: '0.000006' } },
                { id: 'provider/routed:batch', pricing: { prompt: '0.000001', completion: '0.000003' } }
            ];
            app.state.models = ownCatalog;
            app.state.modelsBackendId = 'paid';
            app.modelCatalogsByBackend = new Map([['paid', ownCatalog]]);
            app.runtime.recordUsage = async record => records.push(record);
            app.inferenceService = { streamCompletion: async (...args) => {
                app.state.currentSessionId = 'two';
                app.state.modelsBackendId = 'other';
                app.state.models = [{ id: reportedModel, pricing: { prompt: '9', completion: '9' } }];
                const usage = { model: reportedModel, promptTokens: 20, completionTokens: 7, isStreaming: false };
                await args[4](usage);
                return usage;
            } };
            const result = await app.streamCompletionWithRuntime([], 'openrouter/auto', session, null, null,
                [], false, new AbortController(), null, null, true, 'high', 'routed-owner');
            await app.recordRuntimeUsage(session, { id: 'routed-owner', model: 'Routed model' }, result);
            assert.equal(records.length, 3, 'preview, final ledger, and saved message accounting all run');
            for (const record of records) {
                assert.equal(record.sessionId, 'one');
                assert.equal(record.usage.model, reportedModel);
                assert.deepEqual(record.usage.pricing, expectedPricing);
            }
            assert.equal(session.model, 'Auto Router');
        }
    });

    test('explicit response pricing and unavailable pricing survive both final accounting writes', async () => {
        const catalogPricing = { prompt: '0.001', completion: '0.002' };
        const responsePricing = { prompt: '0.000003', completion: '0.000015' };
        for (const [model, pricing] of [
            ['provider/routed', responsePricing],
            ['provider/routed', null],
            ['provider/unknown', undefined]
        ]) {
            for (const cost of [0, 0.017]) {
                const app = appHarness();
                const session = { id: 'one' };
                const records = [];
                app.state.models = [
                    { id: 'openrouter/auto', pricing: catalogPricing },
                    { id: 'provider/routed', pricing: catalogPricing }
                ];
                app.runtime.recordUsage = async record => records.push(record);
                const usage = { model, promptTokens: 20, completionTokens: 7, cost, isStreaming: false };
                if (pricing !== undefined) usage.pricing = pricing;
                app.inferenceService = { streamCompletion: async (...args) => {
                    await args[4](usage);
                    return usage;
                } };
                const result = await app.streamCompletionWithRuntime([], 'openrouter/auto', session, null, null,
                    [], false, new AbortController(), null, null, true, 'high', 'routed-final');
                await app.recordRuntimeUsage(session, { id: 'routed-final', model: 'Routed model' }, result);
                for (const record of records) {
                    assert.deepEqual(record.usage.pricing, pricing ?? null);
                    assert.equal(record.usage.cost, cost);
                    assert.equal(record.usage.promptTokens, 20);
                    assert.equal(record.usage.completionTokens, 7);
                    assert.notDeepEqual(record.pricing, catalogPricing);
                }
            }
        }
    });

    for (const action of ['send', 'regenerate']) {
        for (const stopped of [false, true]) {
            test(`${action} clears the chart placeholder after ${stopped ? 'Stop' : 'transport failure'}`, async () => {
                const { app, records } = streamHarness(async (...args) => {
                    await args[3]('Partial answer');
                    await args[3](null, { toolCallPending: true });
                    throw Object.assign(new Error('Interrupted'), stopped ? { isCancelled: true } : {});
                });
                app.chatArea = { appendMessage() {}, updateStreamingMessage() {},
                    finalizeStreamingMessage() {}, showPendingArtifact() {} };
                if (action === 'regenerate') {
                    records.set('accepted', { id: 'accepted', role: 'user', content: 'Earlier prompt',
                        model: 'Accepted model', memoryMode: false });
                    await app.regenerateResponse();
                } else await app.sendMessage();
                const assistant = [...records.values()].find(message => message.role === 'assistant');
                assert.ok(assistant);
                assert.equal(assistant.content, 'Partial answer');
                assert.equal(assistant.pendingArtifact, undefined);
                assert.equal(assistant.streamingPending, false);
            });
        }
    }

    for (const action of ['send', 'regenerate']) {
        for (const interrupted of [false, true]) {
            test(`${action} preserves the routed model on ${interrupted ? 'stopped partial output' : 'completed output'}`, async () => {
                const headerUpdates = [];
                let requestedModel;
                let renderedModelDuringStream;
                const { app, records } = streamHarness(async (...args) => {
                    requestedModel = args[1];
                    await args[3]('A routed answer');
                    await args[4]({ completionTokens: 7, estimated: true, isStreaming: true });
                    await args[4]({ model: 'anthropic/routed-model:online', modelOnly: true });
                    renderedModelDuringStream = headerUpdates.at(-1)?.model;
                    if (interrupted) throw Object.assign(new Error('Canceled by user'), { isCancelled: true });
                    return {};
                });
                app.state.models = [
                    { id: 'openrouter/auto', name: 'Auto Router' },
                    { id: 'anthropic/routed-model', name: 'Anthropic: Routed model' }
                ];
                const session = app.state.sessionsById.get('one');
                session.model = 'Auto Router';
                app.inferenceService.getDisplayName = (_id, fallback) => fallback;
                app.chatArea = {
                    appendMessage() {}, updateStreamingMessage() {}, finalizeStreamingMessage() {},
                    updateMessageModel: message => headerUpdates.push(structuredClone(message))
                };
                if (action === 'regenerate') {
                    records.set('accepted', { id: 'accepted', role: 'user', content: 'Earlier prompt',
                        model: 'Auto Router', memoryMode: false });
                    await app.regenerateResponse();
                } else await app.sendMessage();

                const assistant = [...records.values()].find(message => message.role === 'assistant');
                assert.ok(assistant);
                assert.equal(assistant.model, 'Anthropic: Routed model');
                assert.equal(assistant.content, 'A routed answer');
                assert.equal(renderedModelDuringStream, 'Anthropic: Routed model',
                    'the active header must update before the stream finishes');
                assert.equal(session.model, 'Auto Router');
                assert.equal(requestedModel, 'openrouter/auto');
                if (interrupted) assert.equal(assistant.isLocalOnly, false);
                else assert.equal(assistant.tokenCount, 7, 'model-only metadata must retain the streamed token count');
            });
        }
    }

    test('separate Auto Router turns persist their own final response models and keep routing subsequent requests', async () => {
        const requestedModels = [];
        const reportedModels = ['anthropic/routed-model', 'new-provider/uncatalogued-model'];
        const { app, records } = streamHarness(async (...args) => {
            requestedModels.push(args[1]);
            await args[3]('Answer');
            return { model: reportedModels[requestedModels.length - 1], completionTokens: 3 };
        });
        app.state.models = [
            { id: 'openrouter/auto', name: 'Auto Router' },
            { id: 'anthropic/routed-model', name: 'Anthropic: Routed model' }
        ];
        const session = app.state.sessionsById.get('one');
        session.model = 'Auto Router';
        app.inferenceService.getDisplayName = (_id, fallback) => fallback;

        await app.sendMessage();
        app.elements.messageInput.value = 'A follow-up prompt';
        await app.sendMessage();

        assert.deepEqual(requestedModels, ['openrouter/auto', 'openrouter/auto']);
        assert.equal(session.model, 'Auto Router');
        assert.deepEqual([...records.values()].filter(message => message.role === 'assistant').map(message => message.model),
            ['Anthropic: Routed model', 'new-provider/uncatalogued-model']);
        assert.deepEqual([...records.values()].filter(message => message.role === 'user').map(message => message.model),
            ['Auto Router', 'Auto Router']);
    });

    test('an edited prompt renews a spent key once and answers with the model on the edit card', async () => {
        const attempts = [];
        const { app, records } = streamHarness(async (messages, model, session, onChunk) => {
            attempts.push({ content: messages.at(-1).content, model, key: session.apiKey });
            if (attempts.length === 1) throw Object.assign(new Error('Key limit exceeded (total limit).'), { status: 403 });
            await onChunk('An answer from the newly selected model');
            return { completionTokens: 3 };
        });
        app.state.models = [
            { id: 'vendor/first-model', name: 'First model' },
            { id: 'vendor/second-model', name: 'Second model' }
        ];
        app.inferenceService.getDisplayName = (_id, fallback) => fallback;
        app.chatArea = { appendMessage() {}, updateStreamingMessage() {}, finalizeStreamingMessage() {},
            updateMessage() {}, removeMessagesAfter() {}, updateMessageModel() {} };
        records.set('prompt', { id: 'prompt', sessionId: 'one', role: 'user', content: 'Earlier prompt',
            model: 'First model', memoryMode: false, reasoningEnabled: false, timestamp: 1 });
        records.set('answer', { id: 'answer', sessionId: 'one', role: 'assistant', content: 'From the first model',
            model: 'First model', timestamp: 2 });
        // The model picker was switched while the edit card was open; its chip mirrors the session model.
        app.state.sessionsById.get('one').model = 'Second model';
        const session = app.getCurrentSession();
        session.apiKey = 'spent';
        app.inferenceService.clearAccessInfo = owner => { owner.apiKey = null; };
        app.acquireAndSetAccess = async (owner, options) => {
            assert.equal(owner, session);
            assert.equal(owner.apiKey, null);
            assert.equal(options.modelNameOverride, 'Second model');
            assert.equal(options.reasoningEnabled, false);
            owner.apiKey = 'replacement';
            options.onGranted();
        };
        app.editDrafts = new Map([['prompt', { content: 'Edited prompt', files: [] }]]);
        app.editingMessageId = 'prompt';
        app.stopSessionStreamingAndWait = async () => true;
        app.recomputeSessionCouncilTranscriptHint = async () => {};
        app.applySessionConversationSearchText = () => {};
        app.renderSessions = () => {};
        globalThis.document.querySelector = selector => (selector.includes('edit-prompt-textarea')
            ? { value: 'Edited prompt' }
            : null);

        await app.confirmEditPrompt('prompt');

        const prompt = records.get('prompt');
        assert.equal(prompt.content, 'Edited prompt');
        assert.equal(prompt.model, 'Second model', 'the stored prompt records the model it was resubmitted to');
        assert.equal(records.has('answer'), false, 'the earlier reply is truncated');
        assert.deepEqual(attempts, ['spent', 'replacement'].map(key => ({
            content: 'Edited prompt', model: 'vendor/second-model', key
        })));
        assert.equal(records.size, 2);
        assert.equal([...records.values()].find(message => message.role === 'assistant')?.content,
            'An answer from the newly selected model');
        const assistant = [...records.values()].find(message => message.role === 'assistant');
        assert.equal(assistant?.model, 'Second model');
        assert.equal(app.editingMessageId, null);
        assert.equal(app.exclusiveSessionMutationOwners.has('one'), false, 'the edit releases its exclusive reservation');
    });

    test('pre-output response metadata patches only its session pending header in place', () => {
        const makePending = sessionId => {
            const label = { textContent: 'Auto Router' };
            const classes = new Set(['bg-muted']);
            const icon = {
                innerHTML: '<span>Router icon</span>', dataset: {},
                classList: { toggle(name, enabled) { if (enabled) classes.add(name); else classes.delete(name); } }
            };
            const phase = { textContent: 'Waiting for response' };
            const content = { textContent: 'Pending progress content' };
            const placeholder = {
                dataset: { pendingSessionId: sessionId, phase: 'waiting-response' },
                children: [label, icon, phase, content],
                querySelector: selector => ({
                    '[data-assistant-model-name]': label,
                    '[data-assistant-model-icon]': icon
                })[selector] || null,
                set innerHTML(_value) { assert.fail('Model metadata must preserve pending content nodes'); },
                replaceWith() { assert.fail('Model metadata must preserve the pending placeholder'); }
            };
            return { placeholder, label, icon, phase, content, classes };
        };
        const owned = makePending('one');
        const other = makePending('two');
        const nodes = new Map([
            ['.typing-indicator', other.placeholder],
            ['.typing-indicator[data-pending-session-id="one"]', owned.placeholder],
            ['.typing-indicator[data-pending-session-id="two"]', other.placeholder]
        ]);
        document.querySelector = selector => nodes.get(selector) || null;
        const area = Object.assign(Object.create(ChatArea.prototype), { app: { state: { models: [
            { id: 'anthropic/example', name: 'Anthropic: Claude Example', provider: 'Anthropic' }
        ] } } });
        const originalChildren = [...owned.placeholder.children];

        area.updateMessageModel({ id: 'not-mounted-yet', sessionId: 'one', role: 'assistant',
            model: 'Anthropic: Claude Example', streamingPending: true });

        assert.equal(owned.label.textContent, 'Claude Example');
        assert.match(owned.icon.innerHTML, /img\/claude\.svg/);
        assert.equal(owned.icon.dataset.provider, 'Anthropic');
        assert.ok(owned.classes.has('bg-white'));
        assert.ok(!owned.classes.has('bg-muted'));
        assert.equal(nodes.get('.typing-indicator[data-pending-session-id="one"]'), owned.placeholder);
        originalChildren.forEach((node, index) => assert.equal(owned.placeholder.children[index], node));
        assert.equal(owned.placeholder.dataset.phase, 'waiting-response');
        assert.equal(owned.phase.textContent, 'Waiting for response');
        assert.equal(owned.content.textContent, 'Pending progress content');
        assert.equal(other.label.textContent, 'Auto Router');
        assert.equal(other.icon.innerHTML, '<span>Router icon</span>');

        area.updateMessageModel({ id: 'old-completed-message', sessionId: 'one', role: 'assistant',
            model: 'OpenAI: GPT Example', streamingPending: false });

        assert.equal(owned.label.textContent, 'Claude Example',
            'an unmounted completed message must not overwrite a later pending response');
        assert.match(owned.icon.innerHTML, /img\/claude\.svg/);
        assert.equal(other.label.textContent, 'Auto Router');
    });

    test('an opaque session binding remains securing until the backend reports real transport access', () => {
        const app = appHarness();
        let ready = false;
        app.inferenceService = { isTransportAccessReady: () => ready };
        const phases = [];
        app.updateSessionStreamingPhase = (_id, phase) => phases.push(phase);
        app.updateTypingIndicator = () => {};
        assert.equal(app.advancePendingStateAfterAccessGranted('one'), 'requesting-key');
        ready = true;
        assert.equal(app.advancePendingStateAfterAccessGranted('one'), 'waiting-response');
        assert.deepEqual(phases, ['requesting-key', 'waiting-response']);
    });

    test('credit refresh keeps the owned signal/settings and cannot repaint a different selected chat', async () => {
        const app = appHarness();
        const controller = new AbortController();
        const session = app.state.sessionsById.get('one');
        app.state.currentSessionId = 'two';
        app.inferenceService = { getAccessLabel: () => 'access', clearAccessInfo() {} };
        app.updateSessionStreamingPhase = () => {};
        app.rightPanel = { onSessionChange: () => assert.fail('Background access must not replace the visible chat panel') };
        chatDB.saveSession = async () => {};
        let acquired;
        app.acquireAndSetAccess = async (_session, options) => { acquired = options; };
        await app.refreshAccessAfterCreditExhaustion(session, { signal: controller.signal,
            modelNameOverride: 'Accepted model', reasoningEnabled: false });
        assert.equal(acquired.signal, controller.signal);
        assert.equal(acquired.modelNameOverride, 'Accepted model');
        assert.equal(acquired.reasoningEnabled, false);
        acquired = null;
        chatDB.saveSession = async () => { controller.abort(); };
        await assert.rejects(app.refreshAccessAfterCreditExhaustion(session, { signal: controller.signal }),
            error => error.isCancelled || error.name === 'AbortError');
        assert.equal(acquired, null, 'canceled replacement must not issue another key');
    });

    for (const action of ['send', 'retry']) {
        for (const payload of ['image-cancel', 'text-reasoning-error']) {
            test(`${action} persists ${payload} partial output without replacing it with an error`, async () => {
                const failure = payload === 'image-cancel'
                    ? Object.assign(new Error('Canceled by user'), { isCancelled: true })
                    : Object.assign(new Error('Provider failed mid-stream'), { status: 400 });
                const { app, records } = streamHarness(async (...args) => {
                    if (payload === 'image-cancel') await args[3]('', { images: [{ image_url: { url: 'data:image/png;base64,test' } }] });
                    else { await args[3]('Partial answer'); await args[9]('Partial reasoning'); }
                    throw failure;
                });
                if (action === 'retry') {
                    records.set('accepted', { id: 'accepted', role: 'user', content: 'Earlier prompt', model: 'Accepted model', memoryMode: false });
                    await app.regenerateResponse();
                } else await app.sendMessage();
                const assistant = [...records.values()].find(message => message.role === 'assistant');
                assert.ok(assistant, 'partial provider output must remain in durable history');
                assert.equal(assistant.streamingPending, false);
                assert.equal(assistant.streamingPhase, null);
                assert.equal(assistant.isLocalOnly, false);
                if (payload === 'image-cancel') assert.equal(assistant.images.length, 1);
                else { assert.equal(assistant.content, 'Partial answer'); assert.equal(assistant.reasoning, 'Partial reasoning'); assert.match(assistant.inferenceError, /Provider failed mid-stream/); }
                assert.equal(app.regenerationJobs.size, 0);
                assert.equal(app.sendSubmissionsInFlight.size, 0);
            });
        }
    }

    for (const { scenario, attempts, renewals } of [
        { scenario: 'replacement key also spent', attempts: 2, renewals: 1 },
        { scenario: 'permission denied', attempts: 1, renewals: 0 },
        { scenario: 'partial reply', attempts: 1, renewals: 0 },
        { scenario: 'Stop during renewal', attempts: 1, renewals: 1 }
    ]) {
        test(`regeneration bounds key renewal for ${scenario}`, async () => {
            let streamCalls = 0;
            let refreshCalls = 0;
            const { app, records } = streamHarness(async (...args) => {
                streamCalls++;
                if (scenario === 'partial reply') await args[3]('Partial answer');
                const detail = scenario === 'permission denied' ? 'Permission denied' : 'Key limit exceeded (total limit).';
                throw Object.assign(new Error(detail), { status: 403 });
            });
            records.set('prompt', { id: 'prompt', role: 'user', content: 'Edited prompt', model: 'Accepted model' });
            app.refreshAccessAfterCreditExhaustion = async session => {
                refreshCalls++;
                if (scenario === 'Stop during renewal') app.regenerationJobs.get(session.id).controller.abort();
            };
            await app.regenerateResponse({ userMessageId: 'prompt' });
            assert.equal(streamCalls, attempts);
            assert.equal(refreshCalls, renewals);
            const replies = [...records.values()].filter(message => message.role === 'assistant');
            if (scenario === 'Stop during renewal') assert.deepEqual(replies, []);
            else {
                assert.equal(replies.length, 1);
                if (scenario === 'partial reply') assert.equal(replies[0].content, 'Partial answer');
                else assert.match(replies[0].content, scenario === 'permission denied' ? /Permission denied/ : /Key limit exceeded/);
            }
        });
    }

    test('explicit retry with unavailable selected pricing never streams or falls back', async () => {
        let streams = 0;
        const { app, records } = streamHarness(async () => { streams++; return {}; });
        app.state.models.push({ id: 'selected-model', name: 'Selected model' });
        records.set('accepted', { id: 'accepted', role: 'user', content: 'Earlier prompt', model: 'Accepted model' });
        app.hasEligibleModelAccess = (_session, model) => {
            assert.equal(model, 'Selected model');
            return false;
        };
        let purchases = 0;
        app.acquireAndSetAccess = async (_session, options) => {
            purchases++;
            assert.equal(options.modelNameOverride, 'Selected model');
            throw Object.assign(new Error('Selected model has no price'), { code: 'MODEL_TIER_UNAVAILABLE' });
        };
        await app.regenerateResponse({ modelNameOverride: 'Selected model' });
        assert.equal(purchases, 1);
        assert.equal(streams, 0);
        assert.ok([...records.values()].some(m => m.isLocalOnly && m.content.includes('Selected model has no price')));
        assert.equal(app.regenerationJobs.size, 0);
    });

    test('explicit retry model uses the selected model for preflight, access and inference', async () => {
        let streamed, preflight, acquired;
        const { app, records } = streamHarness(async (...args) => { streamed = args; return { totalTokens: 1 }; });
        app.state.models.push({ id: 'selected-model', name: 'Selected model' });
        app.state.sessionsById.get('one').model = 'Selected model';
        records.set('accepted', { id: 'accepted', role: 'user', content: 'Earlier prompt', model: 'Unavailable model',
            searchEnabled: true, memoryMode: false, reasoningEnabled: false, reasoningEffort: 'low' });
        app.preflightTurnTicketBudget = async (_session, _content, options) => { preflight = options; return true; };
        app.hasEligibleModelAccess = (_session, model) => {
            assert.equal(model, 'Selected model');
            return false;
        };
        app.acquireAndSetAccess = async (_session, options) => { acquired = options.modelNameOverride; };
        await app.regenerateResponse({ modelNameOverride: 'Selected model' });
        assert.equal(preflight.modelName, 'Selected model');
        assert.equal(acquired, 'Selected model');
        assert.equal(streamed[1], 'selected-model');
        assert.equal(streamed[6], true);
        assert.equal(streamed[10], false);
        assert.equal(records.get('accepted').model, 'Unavailable model', 'original prompt metadata remains historical');
    });

    for (const action of ['handleResendMessage', 'handleRegenerateMessage']) {
        test(`${action} captures the Cmd+K model before asynchronous work`, async () => {
            const area = Object.create(ChatArea.prototype);
            const session = { id: 'one', model: 'Selected model' };
            const owner = {};
            let requested;
            area.setMessageActionBusy = () => {};
            area.render = async () => {};
            area.app = {
                getCurrentSession: () => session,
                beginSessionMutation: () => owner,
                endSessionMutation: () => {},
                stopSessionStreamingAndWait: async () => { session.model = 'Later selection'; return true; },
                isSessionDeleted: () => false,
                data: {
                    getSessionMessages: async () => [
                        { id: 'question', role: 'user', model: 'Unavailable model' },
                        { id: 'error', role: 'assistant', isLocalOnly: true }
                    ],
                    deleteMessage: async () => {}
                },
                regenerateResponse: async options => { requested = options; }
            };
            await area[action](action === 'handleResendMessage' ? 'question' : 'error');
            assert.equal(requested.modelNameOverride, 'Selected model');
            assert.equal(requested.sessionId, 'one');
        });
    }

    test('Retry uses accepted model/search/Memory/reasoning and prepares recoverable files before inference', async () => {
        let streamed;
        const { app, records } = streamHarness(async (...args) => { streamed = args; return { totalTokens: 1 }; });
        const fileGate = deferred();
        const fileEntered = deferred();
        app.state.sessionsById.get('one').model = 'Later model';
        app.searchEnabled = false;
        app.reasoningEnabled = true;
        app.reasoningEffort = 'high';
        app.memoryMode = true;
        records.set('accepted', { id: 'accepted', role: 'user', content: 'Earlier prompt', model: 'Accepted model',
            searchEnabled: true, memoryMode: false, reasoningEnabled: false, reasoningEffort: 'low',
            pendingFileObjects: [{ name: 'recovery.txt' }] });
        app.ensureMessageFileMetadata = async message => {
            fileEntered.resolve(); await fileGate.promise;
            delete message.pendingFileObjects;
            message.files = [{ name: 'recovery.txt', content: 'File content' }];
            await chatDB.saveMessage(message);
        };
        app.runMemoryAugmentFlow = async () => assert.fail('The accepted prompt had Memory disabled');
        let preflight;
        app.preflightTurnTicketBudget = async (_session, _content, options) => { preflight = options; return true; };
        const retrying = app.regenerateResponse();
        await fileEntered.promise;
        assert.equal(streamed, undefined);
        fileGate.resolve();
        await retrying;
        assert.equal(streamed[1], 'accepted-model');
        assert.equal(streamed[6], true);
        assert.equal(streamed[10], false);
        assert.equal(streamed[11], 'low');
        assert.equal(preflight.memoryMode, false);
        assert.equal(preflight.modelName, 'Accepted model');
        assert.equal(streamed[0][0].files[0].name, 'recovery.txt');
    });

    test('an initial prompt estimate is not committed as usage when HTTP fails before provider output', async () => {
        const app = appHarness();
        const updates = [];
        const discarded = [];
        const failure = Object.assign(new Error('Credit unavailable'), { status: 402 });
        app.runtime.recordUsage = async options => updates.push(options);
        app.runtime.discardUsagePreview = options => discarded.push(options);
        app.inferenceService = { streamCompletion: async (...args) => {
            await args[4]({ promptTokens: 200, completionTokens: 0, estimated: true, isStreaming: true });
            throw failure;
        } };
        await assert.rejects(app.streamCompletionWithRuntime([], 'model', { id: 'one' }, () => {}, () => {},
            [], false, new AbortController(), null, null, true, 'high', 'failed-request'), error => error === failure);
        assert.equal(updates.filter(update => update.final !== false).length, 0);
        assert.deepEqual(discarded, [{ sessionId: 'one', requestId: 'failed-request' }]);
    });

    test('cancellation is not replaced by a usage-persistence error', async () => {
        const app = appHarness();
        const cancellation = Object.assign(new Error('Canceled by user'), { name: 'AbortError', isCancelled: true });
        app.runtime.recordUsage = async options => { if (options.final !== false) throw new Error('Storage temporarily unavailable'); };
        app.inferenceService = { streamCompletion: async (...args) => {
            await args[4]({ completionTokens: 1 });
            throw cancellation;
        } };
        await assert.rejects(app.streamCompletionWithRuntime([], 'model', { id: 'one' }, () => {}, () => {},
            [], false, new AbortController(), null, null, true, 'high', 'message'), error => error === cancellation);
    });

    test('a canceled partial response still persists its latest usage estimate', async () => {
        const app = appHarness();
        const updates = [];
        const cancellation = Object.assign(new Error('Canceled'), { name: 'AbortError', isCancelled: true });
        app.runtime.recordUsage = async data => updates.push(data);
        app.inferenceService = { streamCompletion: async (...args) => {
            await args[3]('Partial response');
            await args[4]({ promptTokens: 100, completionTokens: 4, estimated: true, isStreaming: true });
            throw cancellation;
        } };
        await assert.rejects(app.streamCompletionWithRuntime([], 'model', { id: 'one' }, null, null,
            [], false, new AbortController(), null, null, true, 'high', 'partial'), error => error === cancellation);
        assert.equal(updates.filter(update => update.final !== false).length, 1);
        assert.equal(updates.at(-1).usage.completionTokens, 4);
    });

    test('authoritative provider usage persists even if canceled before a visible chunk', async () => {
        const app = appHarness();
        const updates = [];
        const cancellation = Object.assign(new Error('Canceled'), { name: 'AbortError', isCancelled: true });
        app.runtime.recordUsage = async data => updates.push(data);
        app.inferenceService = { streamCompletion: async (...args) => {
            await args[4]({ promptTokens: 100, completionTokens: 0, cost: 0.001, isStreaming: false });
            throw cancellation;
        } };
        await assert.rejects(app.streamCompletionWithRuntime([], 'model', { id: 'one' }, null, null,
            [], false, new AbortController(), null, null, true, 'high', 'charged'), error => error === cancellation);
        assert.equal(updates.filter(update => update.final !== false).length, 1);
        assert.equal(updates.at(-1).usage.cost, 0.001);
    });

    test('runtime capabilities follow the captured session without changing preferences or Parallel history', async () => {
        const app = backendHarness();
        app.features = { memory: true, scrubber: true, council: true };
        app.runtime.supportsFeature = (feature, session) => session?.inferenceBackend !== 'paid';
        app.runtime.getFeatureUnavailableReason = () => 'Switch to Tickets.';
        const paid = app.state.sessionsById.get('one');
        const ticket = app.state.sessionsById.get('two');
        app.memoryMode = true;
        paid.responseMode = 'council';
        paid.councilConfig = { enabled: true, members: ['Model one', 'Model two'] };
        assert.equal(app.supportsFeature('memory', paid), false);
        assert.equal(app.supportsFeature('memory', ticket), true);
        assert.equal(app.getFeatureUnavailableReason('scrubber', paid), 'Switch to Tickets.');
        assert.equal(app.isCouncilModeActive(paid), false);
        assert.equal(app.memoryMode, true);
        assert.equal(paid.councilConfig.enabled, true);
        assert.equal(app.messageUsesCouncilLayout({ council: { enabled: true } }), true);
        let read = false;
        chatDB.getSessionMessages = async () => { read = true; return []; };
        assert.deepEqual(await app.runPostTurnMemoryExtraction(paid), { status: 'disabled', writeCalls: 0 });
        assert.equal(read, false, 'a paid response cannot start confidential memory work');
        app.memoryExtractionInFlight = new Set();
        app.memoryExtractionAbortControllers = new Map();
        app.normalizeMessagesForMemory = messages => messages;
        await app.runPostTurnMemoryExtraction(ticket);
        assert.equal(read, true, 'a captured ticket owner remains available while viewing a paid chat');
    });

    test('confidential operations block switches until fully drained and reject paid or changing owners', async () => {
        const app = backendHarness();
        app.runtime.supportsFeature = (feature, session) => session?.inferenceBackend !== 'paid';
        const ticket = app.state.sessionsById.get('two');
        const operation = app.beginFeatureOperation('scrubber', ticket);
        assert.ok(operation);
        assert.equal(app.isSessionBusy(ticket.id), true);
        assert.equal(app.beginFeatureOperation('scrubber', app.getCurrentSession()), null);
        let drained = false;
        const wait = app.cancelSessionWork(ticket.id).then(() => { drained = true; });
        await Promise.resolve();
        assert.equal(operation.signal.aborted, true);
        assert.equal(drained, false, 'aborting cannot release an uncancelable provider request');
        app.finishFeatureOperation(operation);
        await wait;
        assert.equal(drained, true);
        const reservation = app.beginSessionMutation(ticket.id, { exclusive: true });
        assert.equal(app.beginFeatureOperation('memory', ticket), null, 'new confidential work cannot enter an exclusive timeline mutation');
        reservation.backendChange = true;
        assert.equal(app.beginFeatureOperation('memory', ticket), null);
        app.endSessionMutation(ticket.id, reservation);
    });

    test('an empty-draft feature operation captures its backend and binds the created session', async () => {
        const app = backendHarness();
        app.state.currentSessionId = null;
        app.inferenceService.setDefaultBackendId('ticket');
        app.runtime.supportsFeature = (feature, session) => (session?.inferenceBackend || app.inferenceService.getDefaultBackendId()) === 'ticket';
        const operation = app.beginFeatureOperation('memory', null);
        assert.equal(operation.session.inferenceBackend, 'ticket');
        await assert.rejects(app.changeSessionBackend('paid'), /finish sending/);
        assert.equal(operation.setSession(app.state.sessionsById.get('one')), false);
        assert.equal(operation.setSession(app.state.sessionsById.get('two')), true);
        assert.equal(operation.sessionId, 'two');
        operation.release();
        assert.equal(app.featureOperations.size, 0);
    });

    test('Memory overrides remain owner-scoped and cannot enter a paid request after a mode change', () => {
        const app = backendHarness();
        app.memoryWorkGeneration = 1;
        app.memoryApiOverrides = new Map();
        app.clearMemoryApiOverrideContent = ChatApp.prototype.clearMemoryApiOverrideContent;
        app.runtime.supportsFeature = (feature, session) => session?.inferenceBackend !== 'paid';
        assert.equal(app.setMemoryApiOverrideContent('private', 1, 'one'), false);
        assert.equal(app.setMemoryApiOverrideContent('approved ticket context', 1, 'two'), true);
        assert.equal(app.getMemoryApiOverrideContent('two'), 'approved ticket context');
        app.state.sessionsById.get('two').inferenceBackend = 'paid';
        assert.equal(app.getMemoryApiOverrideContent('two'), null);
    });

    test('backfill markers merge the live session and cannot recreate deleted or switching chats', async () => {
        const app = backendHarness();
        const live = app.state.sessionsById.get('one');
        live.zkapiSessionId = 'current-lease';
        const writes = [];
        chatDB.saveSession = async session => writes.push(structuredClone(session));
        assert.equal(await app.updateMemoryProcessedAt('one', 123), true);
        assert.equal(writes[0].zkapiSessionId, 'current-lease');
        assert.equal(writes[0].inferenceBackend, 'paid');
        const reservation = app.beginSessionMutation('one', { exclusive: true });
        assert.equal(await app.updateMemoryProcessedAt('one', 456), false);
        app.endSessionMutation('one', reservation);
        app.deletedSessionIds.add('one');
        assert.equal(await app.updateMemoryProcessedAt('one', 789), false);
        assert.equal(writes.length, 1);
    });

    test('uncached scrubber restoration is unavailable on paid history while cached restoration stays local', async () => {
        const app = backendHarness();
        app.runtime.supportsFeature = (feature, session) => session?.inferenceBackend !== 'paid';
        const message = { id: 'answer', sessionId: 'one', role: 'assistant', content: 'redacted',
            scrubber: { canRestore: true, redactedResponse: 'redacted' } };
        chatDB.getSessionMessages = async () => [message];
        let saved = 0;
        chatDB.saveMessage = async () => { saved += 1; };
        app.scrubberService = { restoreResponse: () => { throw new Error('Must not request confidential inference'); } };
        await app.toggleScrubberRestore('answer');
        await app.preCacheScrubberRestore(message);
        assert.equal(saved, 0);
        message.scrubber.restoredResponse = 'cached original';
        await app.toggleScrubberRestore('answer');
        assert.equal(message.content, 'cached original');
        assert.equal(saved, 1);
    });


    test('backfill markers update uncached history from its latest record without loading the sidebar', async () => {
        const app = backendHarness();
        const read = deferred();
        chatDB.getSession = async id => { assert.equal(id, 'older'); return read.promise; };
        let persisted;
        chatDB.saveSession = async record => { persisted = structuredClone(record); };
        const writing = app.updateMemoryProcessedAt('older', 4321);
        assert.equal(app.beginSessionMutation('older', { exclusive: true }), null);
        read.resolve({ id: 'older', inferenceBackend: 'paid', zkapiSessionId: 'latest-lease' });
        assert.equal(await writing, true);
        assert.deepEqual(persisted, { id: 'older', inferenceBackend: 'paid', zkapiSessionId: 'latest-lease', memoryProcessedAt: 4321 });
        assert.equal(app.state.sessionsById.has('older'), false);
    });


    test('historical Parallel lane regeneration cannot request access or mutate paid history', async () => {
        const app = backendHarness();
        app.runtime.supportsFeature = (feature, session) => session?.inferenceBackend !== 'paid';
        let touched = false;
        app.reserveAccessAcquisitionHandoff = () => { touched = true; };
        app.councilController = { runRegenerateLaneTurn: () => { touched = true; } };
        chatDB.getSessionMessages = async () => { touched = true; return []; };
        chatDB.deleteMessage = async () => { touched = true; };
        await app.regenerateCouncilLane('old-parallel-answer', 'primary');
        assert.equal(touched, false);
    });

});


test('shared conversation arrival skips startup sign-in but still requires sign-in to send', async () => {
    const restore = installBrowser();
    const { default: accountService } = await import('../../chat/services/accountService.js');
    const originalWait = accountService.waitForAuthBootstrap;
    const originalReconcile = accountService.reconcileSharedAccount;
    const originalState = accountService.getState;
    let opened = 0;
    try {
        accountService.reconcileSharedAccount = async () => {};
        accountService.waitForAuthBootstrap = async () => ({ accountId: null });
        accountService.getState = () => ({ accountId: null });
        const app = Object.create(ChatApp.prototype);
        app.signInPolicy = { required: true };
        app.getPaymentMode = () => 'tickets';
        app.accountModal = { open() { opened += 1; } };
        for (const search of ['?c=01m24-vns1h-1jeze-svet6e', '?c=shared&view=read', '?s=01m24-vns1h-1jeze-svet6e', '?s=shared&view=read']) {
            window.location.search = search;
            assert.equal(await app.openSignInIfRequired(), false);
        }
        assert.equal(opened, 0);
        assert.equal(app.signInRequiredNow(), true);
        // This must stop before any wallet, model, or inference work.
        assert.equal(await app.preflightTurnTicketBudget({}, 'Continue this conversation'), false);
        assert.equal(opened, 1);
        for (const search of ['', '?c=', '?c=%20', '?s=', '?s=%20', '?subject=shared']) {
            window.location.search = search;
            assert.equal(await app.openSignInIfRequired(), true);
        }
        assert.equal(opened, 7);
    } finally {
        accountService.waitForAuthBootstrap = originalWait;
        accountService.reconcileSharedAccount = originalReconcile;
        accountService.getState = originalState;
        restore();
    }
});

test('send waits for shared account reconciliation and blocks locked or incomplete accounts', async () => {
    const restore = installBrowser();
    const { default: accountService } = await import('../../chat/services/accountService.js');
    const originalState = accountService.getState;
    const originalReconcile = accountService.reconcileSharedAccount;
    const originalWait = accountService.waitForAuthBootstrap;
    let current;
    let reconciled = false;
    let opened = 0;
    let notices = 0;
    let waits = 0;
    try {
        accountService.waitForAuthBootstrap = async () => current;
        accountService.reconcileSharedAccount = async () => { await Promise.resolve(); reconciled = true; };
        accountService.getState = () => { assert.ok(reconciled); return current; };
        const app = Object.create(ChatApp.prototype);
        app.signInPolicy = { required: true };
        app.getPaymentMode = () => 'tickets';
        app.accountModal = { open() { opened += 1; } };
        app.showToast = () => { notices += 1; };
        // A start-up wait that runs out (the account did not become ready).
        app.waitForAccountState = async () => { waits += 1; return current; };
        // No model or wallet methods: reaching them would fail this test,
        // even when a stale UI had displayed a positive ticket balance.
        const ready = { accountId: 'account-y', sessionVerified: true, status: 'unlocked', accountScopeReady: true, ticketSyncReady: true };
        for (const patch of [
            { sessionVerified: false }, { status: 'locked' },
            { accountHandoffPending: true }, { accountScopeReady: false }
        ]) {
            current = { ...ready, ...patch };
            reconciled = false;
            assert.equal(await app.preflightTurnTicketBudget({}, 'Hello'), false);
        }
        assert.equal(opened, 2);
        assert.equal(notices, 2);
        assert.equal(waits, 2, 'a handoff or an inactive scope is waited for before the notice');
        // The first encrypted sync still running is not a reason to refuse: a
        // wallet that covers the turn sends; the budget check is reached.
        current = { ...ready, ticketSyncReady: false };
        reconciled = false;
        let priced = 0;
        app.runtime = {};
        app.features = { tickets: true };
        app.memoryFeatureEnabled = false;
        app.memoryMode = false;
        app.getFreshInferenceTicketRequirement = async () => { priced += 1; return { tickets: 1, label: 'Model one' }; };
        const { default: ticketClient } = await import('../../chat/services/ticketClient.js');
        const wallet = { getTicketCount: ticketClient.getTicketCount, getHeldTicketCount: ticketClient.getHeldTicketCount, isLegacyTransferRunning: ticketClient.isLegacyTransferRunning };
        Object.assign(ticketClient, { getTicketCount: () => 3, getHeldTicketCount: () => 0, isLegacyTransferRunning: () => false });
        try {
            assert.equal(await app.preflightTurnTicketBudget({}, 'Hello'), true);
        } finally {
            Object.assign(ticketClient, wallet);
        }
        assert.equal(priced, 1);
        assert.equal(waits, 2);
    } finally {
        accountService.getState = originalState;
        accountService.reconcileSharedAccount = originalReconcile;
        accountService.waitForAuthBootstrap = originalWait;
        restore();
    }
});


test('automatic composer focus never opens the phone keyboard or interrupts an account dialog', () => {
    const restore = installBrowser();
    try {
        const app = appHarness(); let focuses = 0;
        const input = app.elements.messageInput;
        input.ownerDocument = document;
        input.offsetParent = {}; input.focus = () => focuses++;
        document.defaultView = window;
        window.innerWidth = 390;
        app.focusMessageInput({ force: true }); app.focusMessageInput();
        assert.equal(focuses, 0);
        window.innerWidth = 1200; app.focusMessageInput();
        assert.equal(focuses, 1);
        app.accountModal = { isOpen: true }; app.focusMessageInput({ force: true });
        assert.equal(focuses, 1);
    } finally { restore(); }
});

for (const failure of ['notice', 'metadata', 'none']) {
    test(`regeneration restores the visible original even when ${failure} persistence fails`, async t => {
        const restore = installBrowser();
        try {
            const app = appHarness(); let renders = 0;
            const draft = {sessionId:'one', messageId:'original', createdIds:new Set(), retainedIds:new Set(),
                baseline:[{id:'original',role:'assistant',content:'A real answer.'}], messages:()=>[]};
            t.mock.method(chatDB, 'beginMessageReplacement', async () => draft);
            t.mock.method(chatDB, 'finishMessageReplacement', async (_draft, options) => {
                assert.equal(options, undefined, 'a stopped replacement keeps the saved reply as it was');
                if (failure === 'notice') throw Error('Synthetic quota failure');
            });
            app.chatArea = {render: async()=>renders++};
            app.regenerateCapturedResponse = async ({abortController}) => { abortController.abort(); };
            app.recomputeSessionCouncilTranscriptHint = async()=>{if(failure === 'metadata')throw Error('Synthetic metadata failure');};
            app.refreshSessionConversationSearchText = async()=>{};
            app.showToast = ()=>{};
            await app.regenerateResponse({sessionId:'one',replaceFromMessageId:'original'});
            assert.equal(renders,2,'original view restored after the draft view');
            assert.equal(app.regenerationJobs.size,0);
        } finally { restore(); }
    });
}

test('search and council metadata never persist an unfinished replacement', async () => {
    const restore = installBrowser();
    try {
        const app = appHarness(), session=app.state.sessionsById.get('one');
        session.conversationSearchText='original index';
        chatDB.messageReplacements.set('one',{});
        assert.equal(app.applySessionConversationSearchText(session,[{content:'draft'}]),null);
        assert.equal(await app.refreshSessionConversationSearchText(session,null,{persist:true}),null);
        assert.equal(await app.setSessionCouncilTranscriptHint(session,true,{persist:true}),false);
        assert.equal(session.conversationSearchText,'original index');
        assert.equal(session.hasCouncilTranscript,undefined);
    } finally { chatDB.messageReplacements.delete('one'); restore(); }
});

for (const outcome of ['complete', 'failed', 'empty', 'stopped']) {
    test(`regeneration ${outcome} selects the correct durable replacement outcome`, async t => {
        const restore = installBrowser();
        try {
            const app = appHarness();
            const draft = { sessionId: 'one', messageId: 'original', createdIds: new Set(), retainedIds: new Set(),
                baseline: [{ id: 'original', role: 'assistant', content: 'A real answer.' }], messages: () => [] };
            const finishes = [], toasts = [];
            app.showToast = (text, kind) => toasts.push([text, kind]);
            let renders = 0, extractions = 0;
            t.mock.method(chatDB, 'beginMessageReplacement', async (sessionId, messageId) => {
                assert.equal(sessionId, 'one');
                assert.equal(messageId, 'original');
                return draft;
            });
            t.mock.method(chatDB, 'finishMessageReplacement', async (received, options) => {
                assert.equal(received, draft);
                finishes.push(options);
            });
            app.chatArea = { render: async () => { renders++; } };
            app.regenerateCapturedResponse = async ({ abortController }) => {
                if (outcome === 'stopped') abortController.abort();
                return outcome === 'empty' ? undefined : { completed: outcome === 'complete' || outcome === 'stopped' };
            };
            app.recomputeSessionCouncilTranscriptHint = async () => {};
            app.refreshSessionConversationSearchText = async () => {};
            app.triggerPostTurnMemoryExtraction = () => { extractions++; };
            await app.regenerateResponse({ sessionId: 'one', replaceFromMessageId: 'original' });
            // No status box: a kept answer carries no notice; a failure says why once.
            assert.deepEqual(finishes, [outcome === 'complete' ? { commit: true } : undefined]);
            // Nothing was produced and nothing thrown: the regenerate never ran
            // (or said why itself), so no second message.
            assert.deepEqual(toasts, []);
            assert.equal(extractions, outcome === 'complete' ? 1 : 0);
            assert.equal(renders, 2);
            assert.equal(app.regenerationJobs.size, 0);
        } finally { restore(); }
    });
}

test('a regenerate that fails over an earlier error row shows the new reason in that row', async t => {
    const restore = installBrowser();
    try {
        const app = appHarness();
        const failure = { id: 'new-error', role: 'assistant', isLocalOnly: true, content: '**Error:** Too many requests (HTTP 429).' };
        const draft = { sessionId: 'one', messageId: 'original', createdIds: new Set(['new-error']), retainedIds: new Set(),
            baseline: [{ id: 'original', role: 'assistant', isLocalOnly: true, content: '⚠️ **Error** (after 2 retries): Provider returned error' }],
            messages: () => [failure] };
        const finishes = [], toasts = [];
        app.showToast = (text, kind) => toasts.push([text, kind]);
        t.mock.method(chatDB, 'beginMessageReplacement', async () => draft);
        t.mock.method(chatDB, 'finishMessageReplacement', async (received, options) => { finishes.push(options); });
        app.chatArea = { render: async () => {} };
        app.regenerateCapturedResponse = async () => ({ completed: false });
        app.recomputeSessionCouncilTranscriptHint = async () => {};
        app.refreshSessionConversationSearchText = async () => {};
        await app.regenerateResponse({ sessionId: 'one', replaceFromMessageId: 'original' });
        assert.deepEqual(finishes, [{ commit: true }]);
        assert.deepEqual(toasts, []);
    } finally { restore(); }
});

test('a regenerate that fails over a real answer keeps it and names the reason once', async t => {
    const restore = installBrowser();
    try {
        const app = appHarness();
        const failure = { id: 'new-error', role: 'assistant', isLocalOnly: true, content: '**Error:** Too many requests (HTTP 429).' };
        const draft = { sessionId: 'one', messageId: 'original', createdIds: new Set(['new-error']), retainedIds: new Set(),
            baseline: [{ id: 'original', role: 'assistant', content: 'A real answer.' }], messages: () => [failure] };
        const finishes = [], toasts = [];
        app.showToast = (text, kind) => toasts.push([text, kind]);
        t.mock.method(chatDB, 'beginMessageReplacement', async () => draft);
        t.mock.method(chatDB, 'finishMessageReplacement', async (received, options) => { finishes.push(options); });
        app.chatArea = { render: async () => {} };
        app.regenerateCapturedResponse = async () => ({ completed: false });
        app.recomputeSessionCouncilTranscriptHint = async () => {};
        app.refreshSessionConversationSearchText = async () => {};
        await app.regenerateResponse({ sessionId: 'one', replaceFromMessageId: 'original' });
        assert.deepEqual(finishes, [undefined]);
        assert.deepEqual(toasts, [["Couldn't regenerate: Too many requests (HTTP 429). Your answer is unchanged.", 'error']]);
    } finally { restore(); }
});

test('a failed regenerate of an older error reply keeps every later turn', async t => {
    const restore = installBrowser();
    try {
        const app = appHarness();
        const failure = { id: 'new-error', role: 'assistant', isLocalOnly: true, content: '**Error:** Too many requests (HTTP 429).' };
        const draft = { sessionId: 'one', messageId: 'original', createdIds: new Set(['new-error']), retainedIds: new Set(['u1']),
            baseline: [{ id: 'u1', role: 'user' }, { id: 'original', role: 'assistant', isLocalOnly: true, content: '**Error:** Gateway timeout (provider 504).' },
                { id: 'u2', role: 'user' }, { id: 'a2', role: 'assistant', content: 'A later real answer.' }],
            messages: () => [{ id: 'u1', role: 'user' }, failure] };
        const finishes = [], toasts = [];
        app.showToast = (text, kind) => toasts.push([text, kind]);
        t.mock.method(chatDB, 'beginMessageReplacement', async () => draft);
        t.mock.method(chatDB, 'finishMessageReplacement', async (received, options) => { finishes.push(options); });
        app.chatArea = { render: async () => {} };
        app.regenerateCapturedResponse = async () => ({ completed: false });
        app.recomputeSessionCouncilTranscriptHint = async () => {};
        app.refreshSessionConversationSearchText = async () => {};
        await app.regenerateResponse({ sessionId: 'one', replaceFromMessageId: 'original' });
        assert.deepEqual(finishes, [undefined], 'never committed: the draft has no later turns');
        assert.deepEqual(toasts, [["Couldn't regenerate: Too many requests (HTTP 429). The earlier reply is unchanged.", 'error']]);
    } finally { restore(); }
});

test('a refused commit over an error row still releases the draft', async t => {
    const restore = installBrowser();
    try {
        const app = appHarness();
        const failure = { id: 'new-error', role: 'assistant', isLocalOnly: true, content: '**Error:** Too many requests (HTTP 429).' };
        const draft = { sessionId: 'one', messageId: 'original', createdIds: new Set(['new-error']), retainedIds: new Set(),
            baseline: [{ id: 'original', role: 'assistant', isLocalOnly: true, content: '**Error:** x' }], messages: () => [failure] };
        const finishes = [];
        app.showToast = () => {};
        t.mock.method(chatDB, 'beginMessageReplacement', async () => draft);
        t.mock.method(chatDB, 'finishMessageReplacement', async (received, options) => {
            finishes.push(options);
            if (options?.commit) throw new Error('The chat changed during regeneration. The saved conversation was kept.');
        });
        app.chatArea = { render: async () => {} };
        app.regenerateCapturedResponse = async () => ({ completed: false });
        app.recomputeSessionCouncilTranscriptHint = async () => {};
        app.refreshSessionConversationSearchText = async () => {};
        await app.regenerateResponse({ sessionId: 'one', replaceFromMessageId: 'original' });
        assert.deepEqual(finishes, [{ commit: true }, undefined]);
        assert.equal(app.regenerationJobs.size, 0);
    } finally { restore(); }
});

test('regenerate action never deletes the saved transcript before requesting its replacement', async () => {
    const area = Object.create(ChatArea.prototype);
    const messages = [
        { id: 'question', role: 'user' },
        { id: 'original', role: 'assistant' },
        { id: 'later', role: 'user' }
    ];
    let requested, ended = false;
    const owner = {};
    area.setMessageActionBusy = () => {};
    area.app = {
        getCurrentSession: () => ({ id: 'one' }),
        beginSessionMutation: () => owner,
        endSessionMutation: (_id, token) => { assert.equal(token, owner); ended = true; },
        stopSessionStreamingAndWait: async () => true,
        isSessionDeleted: () => false,
        data: {
            getSessionMessages: async () => structuredClone(messages),
            deleteMessage: async () => { throw new Error('Do not delete the previous answer before replacement succeeds'); }
        },
        regenerateResponse: async options => { requested = options; }
    };
    await area.handleRegenerateMessage('original');
    assert.deepEqual(requested, { sessionId: 'one', userMessageId: 'question', mutationToken: owner, replaceFromMessageId: 'original', modelNameOverride: undefined });
    assert.equal(ended, true);
});

test('Council Quick Ask restores retained access before building its inference session', async () => {
    const restore = installBrowser();
    try {
        const app = appHarness();
        const session = { id: 's' };
        let active = 'expired'; let restores = 0;
        app.inferenceService = { getAccessLabel: () => 'API key', getVerificationAdapter: () => null, getAccessInfo: () => ({}) };
        app.councilController = {
            seedPrimaryLaneAccessFromSession() {}, needsFreshLaneAccess: () => false,
            ensureAccessForEntries: async () => { restores++; active = 'retained-paid'; },
            buildLaneSession: () => ({ apiKey: active })
        };
        app.getBannedAccessWarning = () => null;
        const result = await app.ensureQuickAskAccess(session, { laneId: 'primary', laneEntry: { id: 'p/high', name: 'High' } }, new AbortController());
        assert.equal(restores, 1);
        assert.equal(result.apiKey, 'retained-paid');
    } finally { restore(); }
});
