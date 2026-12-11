import { setFeatureUsageReporter } from '../../chat/services/featureUsage.js';
import test from 'node:test';
import assert from 'node:assert/strict';

const storageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: () => null, setItem() {}, removeItem() {} }
});
const { default: ChatInput, trimPastedText } = await import('../../chat/components/ChatInput.js');
const { default: scrubberService } = await import('../../chat/services/scrubberService.js');
const { chatDB } = await import('../../chat/db.js');
if (storageDescriptor) Object.defineProperty(globalThis, 'localStorage', storageDescriptor);
else delete globalThis.localStorage;

test('Tab-Tab replaces retired saved models while preserving hosted selections', async () => {
    const old = { db: chatDB.db, get: chatDB.getSetting, save: chatDB.saveSetting, model: scrubberService.selectedModel };
    let stored;
    const writes = [];
    chatDB.db = {};
    chatDB.getSetting = async () => stored;
    chatDB.saveSetting = async (key, value) => writes.push([key, value]);
    try {
        for (const retired of ['kimi-k2-5', 'gpt-oss-safeguard-120b']) {
            stored = retired;
            assert.equal(await scrubberService.loadSelectedModel(), 'gpt-oss-120b');
            assert.deepEqual(writes.at(-1), ['scrubberModel', 'gpt-oss-120b']);
            await scrubberService.setSelectedModel(retired);
            assert.equal(scrubberService.getSelectedModel(), 'gpt-oss-120b');
        }
        stored = 'kimi-k3';
        const count = writes.length;
        assert.equal(await scrubberService.loadSelectedModel(), 'kimi-k3');
        assert.equal(writes.length, count);
        scrubberService.selectedModel = 'kimi-k2-5';
        assert.equal(scrubberService.getSelectedModel(), 'gpt-oss-120b');
    } finally {
        chatDB.db = old.db;
        chatDB.getSetting = old.get;
        chatDB.saveSetting = old.save;
        scrubberService.selectedModel = old.model;
    }
});

function element(dataset = {}) {
    const attributes = new Map();
    const classes = new Set();
    return {
        dataset,
        style: {},
        disabled: false,
        value: '',
        classList: {
            add: (...names) => names.forEach(name => classes.add(name)),
            remove: (...names) => names.forEach(name => classes.delete(name)),
            toggle(name, enabled) { if (enabled) classes.add(name); else classes.delete(name); },
            contains: name => classes.has(name)
        },
        setAttribute: (name, value) => attributes.set(name, value),
        getAttribute: name => attributes.get(name),
        removeAttribute: name => attributes.delete(name),
        querySelector: () => null,
        dispatchEvent() {},
        setSelectionRange() {}
    };
}

function fixture({ backend = 'openrouter', globalMemory = true } = {}) {
    const chatButton = element({ modeOption: 'chat' });
    const parallelButton = element({ modeOption: 'parallel' });
    const memoryButton = element();
    // The button's own hover card; the reason is written into its text line.
    const memoryTooltipText = { textContent: '' };
    memoryButton.querySelector = selector => (selector === '[data-memory-tooltip-text]' ? memoryTooltipText : null);
    memoryButton.tooltipText = memoryTooltipText;
    const modeControl = element();
    modeControl.querySelectorAll = () => [chatButton, parallelButton];
    const messageInput = element();
    const writes = [];
    const toasts = [];
    let current = { id: 'owner', inferenceBackend: backend, responseMode: 'council', councilConfig: { enabled: true } };
    const reservations = new Set();
    const app = {
        elements: { memoryToggle: modeControl, memoryContextToggle: memoryButton, messageInput, inputCard: element() },
        features: { memory: true, council: true, scrubber: true },
        memoryFeatureEnabled: globalMemory,
        memoryMode: true,
        sessionNavigationGeneration: 1,
        getCurrentSession: () => current,
        getPendingCouncilConfig: () => ({ enabled: true }),
        supportsFeature: (_feature, session = current) => (session?.inferenceBackend || backend) === 'openrouter',
        getFeatureUnavailableReason: feature => `${feature} requires Tickets.`,
        data: { saveSetting: async (...args) => writes.push(args) },
        showToast: (...args) => toasts.push(args),
        showLoadingToast: () => () => {},
        beginFeatureOperation(feature, session) {
            const controller = new AbortController();
            const operation = { feature, sessionId: session?.id, signal: controller.signal, controller };
            reservations.add(operation);
            return operation;
        },
        bindFeatureOperation(operation, session) { operation.sessionId = session.id; return true; },
        finishFeatureOperation: operation => reservations.delete(operation)
    };
    const input = Object.create(ChatInput.prototype);
    input.app = app;
    input.scrubberState = { isRunning: false, draftRevision: 0 };
    input.scrubberDiffState = {};
    input.updateScrubberHintVisibility = () => {};
    input.updateScrubberPreviewHintVisibility = () => {};
    return { input, app, chatButton, parallelButton, memoryButton, modeControl, messageInput, writes, toasts, reservations,
        navigate(session) { current = session; app.sessionNavigationGeneration += 1; },
        setCurrent(session) { current = session; } };
}

function deferred() {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
}

test('disabled scrubber model explains its payment restriction on the focusable wrapper and restores Tickets', () => {
    const previousDocument = globalThis.document;
    globalThis.document = { getElementById: () => null, querySelectorAll: () => [] };
    try {
        const f = fixture({ backend: 'zkapi' });
        const wrapper = element();
        const tooltip = { id: 'scrubber-model-unavailable', hidden: true, textContent: '' };
        wrapper.querySelector = () => tooltip;
        const select = element();
        select.closest = () => wrapper;
        f.input.scrubberModelSelect = select;
        f.input.refreshMemorySettingsUI();
        assert.equal(select.disabled, true);
        assert.equal(wrapper.getAttribute('tabindex'), '0');
        assert.equal(wrapper.getAttribute('aria-describedby'), tooltip.id);
        assert.equal(tooltip.textContent, 'scrubber requires Tickets.');
        assert.equal(tooltip.hidden, false);
        assert.equal(select.title, '');
        f.app.getCurrentSession().inferenceBackend = 'openrouter';
        f.input.refreshMemorySettingsUI();
        assert.equal(select.disabled, false);
        assert.equal(wrapper.getAttribute('tabindex'), undefined);
        assert.equal(wrapper.getAttribute('aria-describedby'), undefined);
        assert.equal(tooltip.hidden, true);
        assert.equal(tooltip.textContent, '');
        assert.equal(f.writes.length, 0);
    } finally {
        globalThis.document = previousDocument;
    }
});

test('composer restores ticket features and remembered choices after an unsupported payment mode', () => {
    const previousDocument = globalThis.document;
    globalThis.document = { documentElement: { dataset: {} } };
    try {
        const f = fixture();
        f.input.updateMemoryToggleUI();
        assert.equal(f.modeControl.dataset.mode, 'parallel');
        assert.equal(f.memoryButton.getAttribute('aria-checked'), 'true');
        assert.equal(f.parallelButton.disabled, false);

        f.app.getCurrentSession().inferenceBackend = 'zkapi';
        f.input.updateMemoryToggleUI();
        assert.equal(f.modeControl.dataset.mode, 'chat');
        assert.equal(f.parallelButton.disabled, true);
        assert.equal(f.parallelButton.getAttribute('aria-disabled'), 'true');
        assert.match(f.parallelButton.dataset.tooltip, /requires Tickets/);
        assert.equal(f.parallelButton.getAttribute('title'), undefined, 'no native title doubling the app tooltip');
        assert.equal(f.memoryButton.disabled, true);
        assert.equal(f.memoryButton.getAttribute('aria-checked'), 'false');
        assert.equal(f.app.memoryMode, true);
        assert.equal(f.app.getCurrentSession().councilConfig.enabled, true);
        assert.equal(f.writes.length, 0);

        f.app.getCurrentSession().inferenceBackend = 'openrouter';
        f.input.updateMemoryToggleUI();
        assert.equal(f.modeControl.dataset.mode, 'parallel');
        assert.equal(f.parallelButton.disabled, false);
        assert.equal(f.memoryButton.disabled, false);
        assert.equal(f.memoryButton.getAttribute('aria-checked'), 'true');
    } finally {
        globalThis.document = previousDocument;
    }
});

test('global Memory off remains disabled when ticket feature support returns', () => {
    const previousDocument = globalThis.document;
    globalThis.document = { documentElement: { dataset: {} } };
    try {
        const f = fixture({ globalMemory: false });
        f.input.updateMemoryToggleUI();
        assert.equal(f.memoryButton.disabled, true);
        assert.match(f.memoryButton.tooltipText.textContent, /off in settings/);
        assert.equal(f.parallelButton.disabled, false);
    } finally {
        globalThis.document = previousDocument;
    }
});

test('unsupported composer actions cannot mutate saved Memory or Parallel preferences or redeem a key', async () => {
    const f = fixture({ backend: 'zkapi' });
    f.messageInput.value = 'A draft';
    await f.input.setMemoryContextEnabled(true);
    await f.input.setCouncilModeFromComposer(true);
    await f.input.setCouncilReviewEnabledFromSettings(true);
    await f.input.persistCouncilSelectionFromControls();
    await f.input.runScrubberShortcut();
    assert.equal(f.writes.length, 0);
    assert.equal(f.reservations.size, 0);
    assert.equal(f.app.memoryMode, true);
    assert.ok(f.toasts.every(([message]) => /requires Tickets/.test(message)));
});

test('scrubber keeps its owner reserved and discards late results after navigation', async () => {
    const originalRedact = scrubberService.redactPrompt;
    const result = deferred();
    const f = fixture();
    f.messageInput.value = 'Original private draft';
    let owner;
    scrubberService.redactPrompt = async (_text, session) => { owner = session; return result.promise; };
    try {
        const work = f.input.runScrubberShortcut();
        assert.equal(owner.id, 'owner');
        assert.equal(f.reservations.size, 1);
        f.navigate({ id: 'other', inferenceBackend: 'zkapi' });
        f.messageInput.value = 'Other draft';
        result.resolve({ success: true, text: 'Redacted' });
        await work;
        assert.equal(f.messageInput.value, 'Other draft');
        assert.equal(f.app.scrubberPending, undefined);
        assert.equal(f.reservations.size, 0);
    } finally {
        scrubberService.redactPrompt = originalRedact;
    }
});

test('scrubber does not replace a draft edited and changed back during its request', async () => {
    const originalRedact = scrubberService.redactPrompt;
    const result = deferred();
    const f = fixture();
    f.messageInput.value = 'Original draft';
    scrubberService.redactPrompt = () => result.promise;
    try {
        const work = f.input.runScrubberShortcut();
        f.input.scrubberState.draftRevision += 2;
        result.resolve({ success: true, text: 'Redacted' });
        await work;
        assert.equal(f.messageInput.value, 'Original draft');
        assert.equal(f.app.scrubberPending, undefined);
        assert.equal(f.reservations.size, 0);
    } finally {
        scrubberService.redactPrompt = originalRedact;
    }
});

test('scrubber binds a new chat before session persistence and updates only its unchanged draft', async () => {
    const originalRedact = scrubberService.redactPrompt;
    const persisted = deferred();
    const f = fixture();
    f.setCurrent(null);
    f.messageInput.value = 'Original draft';
    const created = { id: 'created', inferenceBackend: 'openrouter' };
    f.app.createSession = async (_title, options) => {
        f.setCurrent(created);
        options.onCreated(created);
        assert.equal([...f.reservations][0].sessionId, 'created');
        await persisted.promise;
        return created;
    };
    scrubberService.redactPrompt = async (_text, session) => {
        assert.equal(session, created);
        return { success: true, text: 'Redacted' };
    };
    try {
        const work = f.input.runScrubberShortcut();
        assert.equal(f.reservations.size, 1);
        persisted.resolve();
        await work;
        assert.equal(f.messageInput.value, 'Redacted');
        assert.equal(f.app.scrubberPending.original, 'Original draft');
        assert.equal(f.reservations.size, 0);
    } finally {
        scrubberService.redactPrompt = originalRedact;
    }
});


test('first-use ticket charge is reported with the result, not over the scrubbing spinner', async () => {
    const originalRedact = scrubberService.redactPrompt;
    const scrub = deferred();
    const f = fixture();
    const loading = [];
    f.app.showLoadingToast = message => {
        const entry = { message, stopped: 0 };
        loading.push(entry);
        return () => { entry.stopped += 1; };
    };
    f.messageInput.value = 'My name is Alex';
    scrubberService.redactPrompt = async (_text, _session, options) => {
        options.onTicketSpent(1);
        return scrub.promise;
    };
    try {
        const work = f.input.runScrubberShortcut();
        await Promise.resolve();
        assert.equal(loading.length, 1);
        assert.match(loading[0].message, /^Scrubbing input query/);
        assert.equal(loading[0].stopped, 0, 'the spinner stays up while the scrub runs');
        assert.equal(f.toasts.length, 0, 'no toast replaces the spinner when the ticket is charged');
        scrub.resolve({ success: true, text: 'My name is [PERSON_1]' });
        await work;
        assert.equal(loading[0].stopped, 1);
        assert.deepEqual(f.toasts, [['PII removed · 1 ticket used', 'success']]);
    } finally {
        scrubberService.redactPrompt = originalRedact;
    }
});

test('scrubs on an existing key report no ticket', async () => {
    const originalRedact = scrubberService.redactPrompt;
    const f = fixture();
    f.messageInput.value = 'Plain draft';
    scrubberService.redactPrompt = async () => ({ success: true, text: 'Plain draft' });
    try {
        await f.input.runScrubberShortcut();
        assert.deepEqual(f.toasts, [['No PII detected', 'success']]);
    } finally {
        scrubberService.redactPrompt = originalRedact;
    }
});

test('pending scrub resizes newly wrapped text without another draft input', () => {
    const previousWindow = globalThis.window;
    globalThis.window = { innerHeight: 900 };
    try {
        const f = fixture();
        f.messageInput.value = 'My name is [PERSON_1] and I live in [PLACE_1].';
        f.messageInput.style.height = '24px';
        f.messageInput.dispatchEvent = () => { throw new Error('Layout must not trigger draft input'); };
        f.app.resetMessageInputLayout = () => { f.messageInput.style.height = '24px'; };
        Object.defineProperty(f.messageInput, 'scrollHeight', {
            get: () => f.app.elements.inputCard.classList.contains('has-scrubber-pending') ? 48 : 24
        });
        f.app.scrubberPending = { original: 'My name is Alex and I live in Paris.', redacted: f.messageInput.value };
        ChatInput.prototype.updateScrubberPreviewHintVisibility.call(f.input);
        assert.equal(f.messageInput.style.height, '48px');
        assert.equal(f.input.scrubberState.draftRevision, 0);

        f.app.scrubberPending = null;
        ChatInput.prototype.updateScrubberPreviewHintVisibility.call(f.input);
        assert.equal(f.messageInput.style.height, '24px');
        assert.equal(f.input.scrubberState.draftRevision, 0);
    } finally {
        globalThis.window = previousWindow;
    }
});


test('scrubber ticket feedback only follows new issuance, including downstream failures', async () => {
    const saved = { request: scrubberService.requestConfidentialKey, backend: scrubberService.ensureBackend, save: chatDB.saveSession };
    const charges = [];
    let requests = 0;
    scrubberService.requestConfidentialKey = async () => { requests++; return { key: 'fixture-key', expires_at: Date.now() / 1000 + 1200 }; };
    scrubberService.ensureBackend = async () => {};
    chatDB.saveSession = async () => {};
    try {
        const session = {};
        const options = { onTicketSpent: count => charges.push(count) };
        await scrubberService.ensureApiKey(session, options);
        await scrubberService.ensureApiKey(session, options);
        assert.deepEqual(charges, [1]);
        assert.equal(requests, 1);
        scrubberService.requestConfidentialKey = async () => { throw new Error('issuance failed'); };
        await assert.rejects(scrubberService.ensureApiKey({}, options), /issuance failed/);
        assert.deepEqual(charges, [1]);
        scrubberService.requestConfidentialKey = saved.request;
        scrubberService.requestConfidentialKey = async () => ({ key: 'second-fixture-key' });
        scrubberService.ensureBackend = async () => { throw new Error('backend unavailable'); };
        await assert.rejects(scrubberService.ensureApiKey({}, options), /backend unavailable/);
        assert.deepEqual(charges, [1, 1], 'issued tickets are reported even if a later operation fails');
        scrubberService.ensureBackend = async () => {};
        assert.equal(await scrubberService.ensureApiKey({}, { onTicketSpent() { throw new Error('UI failure'); } }), 'second-fixture-key');
    } finally {
        scrubberService.requestConfidentialKey = saved.request;
        scrubberService.ensureBackend = saved.backend;
        chatDB.saveSession = saved.save;
    }
});

test('a paste loses the blank lines a page or bubble wrapped it in, and nothing else', () => {
    assert.equal(trimPastedText('Hello there.\n\n\n'), 'Hello there.');
    assert.equal(trimPastedText('\n \nHello there.\r\n'), 'Hello there.');
    assert.equal(trimPastedText('One.\n\nTwo.  \n'), 'One.\n\nTwo.  ', 'inner paragraph breaks and trailing spaces on a line survive');
    assert.equal(trimPastedText('  indented start'), '  indented start', 'leading spaces on the first line are content');
    assert.equal(trimPastedText('a\r\nb'), 'a\nb');
});

test('the composer rewrites only a paste that needs trimming, keeping native paste otherwise', () => {
    const calls = [];
    const oldDocument = globalThis.document;
    globalThis.document = { execCommand: (...args) => { calls.push(args); return true; } };
    try {
        const input = Object.create(ChatInput.prototype);
        const event = raw => ({
            clipboardData: { items: [{ kind: 'string' }], getData: () => raw },
            currentTarget: {},
            prevented: false,
            preventDefault() { this.prevented = true; }
        });
        const clean = event('Hello');
        input.handleTextPaste(clean);
        assert.equal(clean.prevented, false);
        assert.deepEqual(calls, []);
        const padded = event('Hello\n\n');
        input.handleTextPaste(padded);
        assert.equal(padded.prevented, true);
        assert.deepEqual(calls, [['insertText', false, 'Hello']]);
        const withFile = { clipboardData: { items: [{ kind: 'file' }], getData: () => 'x\n' }, prevented: false, preventDefault() { this.prevented = true; } };
        input.handleTextPaste(withFile);
        assert.equal(withFile.prevented, false, 'files stay with the document-level handler');
    } finally { globalThis.document = oldDocument; }
});


test('Tab Tab counts accepted operations and usable results without draft contents', async () => {
    const original = scrubberService.redactPrompt;
    try {
        for (const scenario of ['success', 'failed', 'navigated', 'unsupported', 'empty', 'busy']) {
            const f = fixture({ backend: scenario === 'unsupported' ? 'zkapi' : 'openrouter' });
            f.messageInput.value = scenario === 'empty' ? '' : 'Private draft';
            if (scenario === 'busy') f.input.scrubberState.isRunning = true;
            const calls = [];
            setFeatureUsageReporter((...args) => calls.push(args));
            scrubberService.redactPrompt = async () => {
                if (scenario === 'navigated') f.navigate({ id: 'other', inferenceBackend: 'openrouter' });
                return { success: scenario !== 'failed', text: 'Redacted draft' };
            };
            await f.input.runScrubberShortcut();
            assert.deepEqual(calls, (scenario === 'success' ? ['scrubber_started', 'scrubber_completed']
                : ['failed', 'navigated'].includes(scenario) ? ['scrubber_started'] : []).map(code => [code]), scenario);
        }
    } finally { scrubberService.redactPrompt = original; setFeatureUsageReporter(null); }
});


test('memory reply settings count deliberate transitions, not implicit panel enable or blocked actions', async () => {
    const f = fixture();
    f.input.updateMemoryToggleUI = () => {};
    f.app.memoryMode = false;
    const events = [];
    setFeatureUsageReporter(code => events.push(code));
    try {
        await f.input.setMemoryContextEnabled(true); // Panel open, not explicit preference toggle.
        assert.deepEqual(events, []);
        await f.input.setMemoryContextEnabled(false, { userAction: true });
        await f.input.setMemoryContextEnabled(false, { userAction: true });
        await f.input.setMemoryContextEnabled(true, { userAction: true });
        assert.deepEqual(events, ['settings_changed', 'setting_memory_replies_back', 'settings_changed', 'default_changed', 'setting_memory_replies_away']);
        events.length = 0;
        f.app.memoryFeatureEnabled = false;
        await f.input.setMemoryContextEnabled(true, { userAction: true });
        assert.deepEqual(events, []);
        f.app.memoryFeatureEnabled = true;
        f.app.data.saveSetting = async () => { throw new Error('storage failed'); };
        await assert.rejects(f.input.setMemoryContextEnabled(true, { userAction: true }), /storage failed/);
        assert.deepEqual(events, []);
    } finally { setFeatureUsageReporter(null); }
});


test('theme click analytics distinguish changing custom choices from restoring System', async () => {
    const { default: themeManager } = await import('../../chat/services/themeManager.js');
    const original = { preference: themeManager.preference, apply: themeManager.applyTheme, notify: themeManager.notify };
    const { default: preferencesStore } = await import('../../chat/services/preferencesStore.js');
    const save = preferencesStore.savePreference;
    const input = Object.create(ChatInput.prototype);
    let click;
    input.app = { elements: { themeToggle: { addEventListener: (_type, handler) => { click = handler; } } } };
    const events = [];
    preferencesStore.savePreference = async () => {};
    themeManager.applyTheme = () => {};
    themeManager.notify = () => {};
    themeManager.preference = 'system';
    setFeatureUsageReporter(code => events.push(code));
    try {
        input.setupThemeControls();
        const choose = value => click({ stopPropagation() {}, target: { closest: () => ({ dataset: { themeOption: value } }) } });
        choose('dark');
        choose('dark');
        choose('light');
        choose('system');
        assert.deepEqual(events, ['settings_changed', 'default_changed', 'setting_theme_away', 'settings_changed', 'setting_theme_other', 'settings_changed', 'setting_theme_back']);
        events.length = 0;
        themeManager.setPreference('dark'); // Sync/import callers bypass the UI hook.
        assert.deepEqual(events, []);
    } finally {
        themeManager.preference = original.preference;
        themeManager.applyTheme = original.apply;
        themeManager.notify = original.notify;
        preferencesStore.savePreference = save;
        setFeatureUsageReporter(null);
    }
});

test('Scrub covers annotation-only drafts and retains the original for review', async () => {
    const f = fixture();
    const originalRedact = scrubberService.redactPrompt;
    const note = { quote: 'Selected text', comment: 'mail@example.test' };
    const original = '> Selected text\n\nmail@example.test';
    const redacted = '> Selected text\n\n[EMAIL]';
    const cleared = [];
    f.app.composerAnnotations = {
        snapshot: () => ({ ids: [42], annotations: [note] }),
        changedSince: () => false,
        clear: (...args) => cleared.push(args)
    };
    scrubberService.redactPrompt = async text => {
        assert.equal(text, original);
        return { success: true, text: redacted };
    };
    try {
        await f.input.runScrubberShortcut();
        assert.deepEqual(cleared, [[[42], 'owner']]);
        assert.equal(f.messageInput.value, redacted);
        assert.equal(f.app.scrubberPending.original, original);
        assert.equal(f.app.scrubberPending.redacted, redacted);
    } finally {
        scrubberService.redactPrompt = originalRedact;
    }
});

test('an annotation edited during Scrub keeps the draft and discards the stale result', async () => {
    const f = fixture();
    const originalRedact = scrubberService.redactPrompt;
    const pending = deferred();
    let changed = false;
    f.messageInput.value = 'Follow up';
    f.app.composerAnnotations = {
        snapshot: () => ({ ids: [42], annotations: [{ quote: 'Selected text' }] }),
        changedSince: () => changed,
        clear: () => assert.fail('must keep edited annotations')
    };
    scrubberService.redactPrompt = () => pending.promise;
    try {
        const work = f.input.runScrubberShortcut();
        changed = true;
        pending.resolve({ success: true, text: 'Stale result' });
        await work;
        assert.equal(f.messageInput.value, 'Follow up');
        assert.equal(f.app.scrubberPending, undefined);
    } finally {
        scrubberService.redactPrompt = originalRedact;
    }
});
