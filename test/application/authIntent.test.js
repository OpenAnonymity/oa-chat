import assert from 'node:assert/strict';
import test from 'node:test';

import {
    accountMatchesAuthenticationIntent,
    clearAuthenticationIntent,
    getAuthenticationIntent,
    getOAuthCompletionToken,
    getUsernameAuthenticationValue,
    routeAuthenticationIntent
} from '../../chat/application/authIntent.js';

function createHarness(state, search = '?auth=google&billingDemo=1', hash = '#latest') {
    let currentState = { ...state };
    let releaseBootstrap;
    const bootstrap = new Promise(resolve => { releaseBootstrap = resolve; });
    const replacements = [];
    let opens = 0;
    let lastOpen = null;
    let clears = 0;
    const usernameOpens = [];
    const usernameOptions = [];
    const completions = [];
    const accountService = {
        getState: () => ({ ...currentState }),
        waitForAuthBootstrap: () => bootstrap,
        async clearLocalAccount() {
            clears += 1;
            currentState = {
                accountId: null,
                username: null,
                googleLinked: false,
                oauthProvider: null,
                sessionVerified: false,
                status: 'none'
            };
        }
    };
    const locationImpl = {
        pathname: '/chat/',
        search,
        hash
    };
    const historyImpl = {
        state: { preserved: true },
        replaceState(...args) { replacements.push(args); }
    };
    return {
        accountService,
        accountModal: {
            open(_returnFocusEl, options = {}) { opens += 1; lastOpen = options; },
            openForUsername(username, returnFocusEl, options) {
                usernameOpens.push(username);
                usernameOptions.push(options);
                options?.beforeContinue?.();
                return new Promise(() => {}); // A native prompt must not block Chat startup.
            },
            openForOAuthCompletion(provider, token, returnFocusEl, { beforeComplete } = {}) {
                completions.push([provider, token]);
                beforeComplete?.();
                return new Promise(() => {});
            }
        },
        locationImpl,
        historyImpl,
        releaseBootstrap,
        replacements,
        usernameOpens,
        usernameOptions,
        completions,
        get opens() { return opens; },
        get lastOpen() { return lastOpen; },
        get clears() { return clears; }
    };
}

test('authentication intent parsing and cleanup preserve unrelated route state', () => {
    const locationImpl = {
        pathname: '/chat/',
        search: '?auth=google&billingDemo=1',
        hash: '#latest'
    };
    const calls = [];
    const historyImpl = {
        state: { route: 'chat' },
        replaceState(...args) { calls.push(args); }
    };

    assert.equal(getAuthenticationIntent(locationImpl), 'google');
    assert.equal(clearAuthenticationIntent(locationImpl, historyImpl), true);
    assert.deepEqual(calls, [[{ route: 'chat' }, '', '/chat/?billingDemo=1#latest']]);
    assert.equal(getAuthenticationIntent({ search: '?auth=unknown' }), null);
});

test('username authentication intent normalizes its value and removes it from the route', () => {
    const locationImpl = {
        pathname: '/chat/',
        search: '?auth=username&billingDemo=1',
        hash: '#username=%20Winter-OWL%20&section=latest'
    };
    const calls = [];
    const historyImpl = {
        state: { route: 'chat' },
        replaceState(...args) { calls.push(args); }
    };

    assert.equal(getAuthenticationIntent(locationImpl), 'username');
    assert.equal(getUsernameAuthenticationValue(locationImpl), 'Winter-OWL');
    assert.equal(clearAuthenticationIntent(locationImpl, historyImpl), true);
    assert.deepEqual(calls, [[{ route: 'chat' }, '', '/chat/?billingDemo=1#section=latest']]);
    assert.equal(getUsernameAuthenticationValue({ search: '?auth=google', hash: '#username=keep' }), null);
});

test('authentication intents match only the requested identity partition', () => {
    assert.equal(accountMatchesAuthenticationIntent({
        accountId: 'google-account',
        googleLinked: true
    }, 'google'), true);
    assert.equal(accountMatchesAuthenticationIntent({
        accountId: 'username-account',
        username: 'Winter-OWL'
    }, 'username', ' winter-owl '), false);
    assert.equal(accountMatchesAuthenticationIntent({
        accountId: 'username-account',
        username: 'winter-owl'
    }, 'google'), false);
    assert.equal(accountMatchesAuthenticationIntent({
        accountId: 'google-account',
        googleLinked: true
    }, 'username', 'winter-owl'), false);
    assert.equal(accountMatchesAuthenticationIntent({
        accountId: 'username-account',
        username: 'winter-owl'
    }, 'username', ''), false);
});

test('remembered unlocked Google account enters chat without opening Account', async () => {
    const harness = createHarness({
        accountId: '1234567890123456',
        googleLinked: true,
        sessionVerified: true,
        status: 'unlocked'
    });
    const routing = routeAuthenticationIntent(harness);

    await Promise.resolve();
    assert.equal(harness.opens, 0);
    assert.equal(harness.replacements.length, 0);

    harness.releaseBootstrap();
    assert.deepEqual(await routing, { handled: true, action: 'continue' });
    assert.equal(harness.opens, 0);
    assert.equal(harness.clears, 0);
    assert.equal(harness.replacements.length, 1);
});

test('Google intent opens the sign-in chooser while preserving a remembered username account', async () => {
    const harness = createHarness({
        accountId: 'username-account',
        username: 'winter-owl',
        googleLinked: false,
        sessionVerified: true,
        status: 'unlocked'
    });
    const routing = routeAuthenticationIntent(harness);
    harness.releaseBootstrap();

    assert.deepEqual(await routing, { handled: true, action: 'sign-in' });
    assert.equal(harness.clears, 0);
    assert.equal(harness.opens, 0);
    assert.deepEqual(harness.usernameOpens, ['']);
});

test('signed-out authentication intent opens only the Google sign-in surface', async () => {
    const harness = createHarness({
        accountId: null,
        sessionVerified: false,
        status: 'none'
    });
    const routing = routeAuthenticationIntent(harness);
    harness.releaseBootstrap();

    assert.deepEqual(await routing, { handled: true, action: 'sign-in' });
    assert.equal(harness.clears, 0);
    assert.equal(harness.opens, 1);
    assert.deepEqual(harness.lastOpen, { afterSignIn: true }, 'just signed in with Google: a new account may set up its passkey');
});

test('signed-out username intent starts the passkey handoff without blocking Chat startup', async () => {
    const harness = createHarness({
        accountId: null,
        sessionVerified: false,
        status: 'none'
    }, '?auth=username&billingDemo=1', '#username=Winter-OWL');
    const routing = routeAuthenticationIntent(harness);
    harness.releaseBootstrap();

    assert.deepEqual(await routing, { handled: true, action: 'sign-in' });
    assert.equal(harness.opens, 0);
    assert.deepEqual(harness.usernameOpens, ['Winter-OWL']);
    assert.equal(harness.usernameOptions[0].autoContinue, true);
    assert.equal(typeof harness.usernameOptions[0].onBlocked, 'function');
    assert.equal(harness.clears, 0);
    assert.deepEqual(harness.replacements, [[
        { preserved: true },
        '',
        '/chat/?billingDemo=1'
    ]]);
});

test('remembered unlocked username account consumes the handoff without opening Account', async () => {
    const harness = createHarness({
        accountId: '1234567890123456',
        username: 'winter-owl',
        sessionVerified: true,
        status: 'unlocked'
    }, '?auth=username', '#username=winter-owl');
    const routing = routeAuthenticationIntent(harness);
    harness.releaseBootstrap();

    assert.deepEqual(await routing, { handled: true, action: 'continue' });
    assert.equal(harness.clears, 0);
    assert.equal(harness.opens, 0);
    assert.deepEqual(harness.usernameOpens, []);
    assert.deepEqual(harness.replacements, [[{ preserved: true }, '', '/chat/']]);
});

test('username intent preserves a different remembered username until authentication', async () => {
    const harness = createHarness({
        accountId: 'summer-fox-account',
        username: 'winter-owl',
        sessionVerified: true,
        status: 'unlocked'
    }, '?auth=username', '#username=Winter-OWL');
    const routing = routeAuthenticationIntent(harness);
    harness.releaseBootstrap();

    assert.deepEqual(await routing, { handled: true, action: 'sign-in' });
    assert.equal(harness.clears, 0);
    assert.equal(harness.opens, 0);
    assert.deepEqual(harness.usernameOpens, ['Winter-OWL']);
});

test('username intent preserves a remembered Google account until authentication', async () => {
    const harness = createHarness({
        accountId: 'google-account',
        googleLinked: true,
        sessionVerified: true,
        status: 'unlocked'
    }, '?auth=username', '#username=winter-owl');
    const routing = routeAuthenticationIntent(harness);
    harness.releaseBootstrap();

    assert.deepEqual(await routing, { handled: true, action: 'sign-in' });
    assert.equal(harness.clears, 0);
    assert.deepEqual(harness.usernameOpens, ['winter-owl']);
});

test('username intent without a username keeps the remembered account binding', async () => {
    const harness = createHarness({
        accountId: 'summer-fox-account',
        username: 'summer-fox',
        sessionVerified: true,
        status: 'unlocked'
    }, '?auth=username', '');
    const routing = routeAuthenticationIntent(harness);
    harness.releaseBootstrap();

    assert.deepEqual(await routing, { handled: true, action: 'unlock' });
    assert.equal(harness.clears, 0);
    assert.deepEqual(harness.usernameOpens, ['']);
});

test('verified locked account opens the encryption-passkey surface', async () => {
    const harness = createHarness({
        accountId: '1234567890123456',
        googleLinked: true,
        sessionVerified: true,
        status: 'locked',
        oauthKeyringRequired: true
    });
    const routing = routeAuthenticationIntent(harness);
    harness.releaseBootstrap();

    assert.deepEqual(await routing, { handled: true, action: 'unlock' });
    assert.equal(harness.clears, 0);
    assert.equal(harness.opens, 1);
});

test('ordinary chat loads do not wait for auth or open a dialog', async () => {
    const harness = createHarness({}, '?billingDemo=1');
    assert.deepEqual(await routeAuthenticationIntent(harness), {
        handled: false,
        action: 'none'
    });
    assert.equal(harness.opens, 0);
    assert.equal(harness.replacements.length, 0);
});

const COMPLETION_TOKEN = 'b'.repeat(43);

test('a landing-page Google completion token rides in the fragment and is stripped from the route', () => {
    const locationImpl = {
        pathname: '/',
        search: '?auth=google',
        hash: `#oauth=${COMPLETION_TOKEN}&section=latest`
    };
    assert.equal(getOAuthCompletionToken(locationImpl), COMPLETION_TOKEN);
    assert.equal(getOAuthCompletionToken({ search: '?auth=username', hash: locationImpl.hash }), null);
    assert.equal(getOAuthCompletionToken({ search: '?auth=google', hash: '#oauth=short' }), null);
    assert.equal(getOAuthCompletionToken({ search: '?auth=google', hash: '' }), null);
    const calls = [];
    const historyImpl = { state: null, replaceState(...args) { calls.push(args); } };
    assert.equal(clearAuthenticationIntent(locationImpl, historyImpl), true);
    assert.deepEqual(calls, [[null, '', '/#section=latest']]);
});

test('signed-out Google intent with a completion token finishes the session instead of asking again', async () => {
    const harness = createHarness({
        accountId: null,
        sessionVerified: false,
        status: 'none'
    }, '?auth=google', `#oauth=${COMPLETION_TOKEN}`);
    const routing = routeAuthenticationIntent(harness);
    harness.releaseBootstrap();

    assert.deepEqual(await routing, { handled: true, action: 'complete' });
    assert.equal(harness.opens, 0);
    assert.deepEqual(harness.completions, [['google', COMPLETION_TOKEN]]);
    assert.match(harness.replacements[0][2], /^\/chat\/$/);
});

test('a completion token leaves the remembered username in place until passkey confirmation', async () => {
    const harness = createHarness({
        accountId: 'username-account',
        username: 'winter-owl',
        googleLinked: false,
        sessionVerified: true,
        status: 'unlocked'
    }, '?auth=google', `#oauth=${COMPLETION_TOKEN}`);
    const routing = routeAuthenticationIntent(harness);
    harness.releaseBootstrap();

    assert.deepEqual(await routing, { handled: true, action: 'complete' });
    assert.equal(harness.clears, 0);
    assert.equal(harness.opens, 0);
    assert.deepEqual(harness.completions, [['google', COMPLETION_TOKEN]]);
});

test('the landing zkAPI entry opens chat in zkAPI mode, signed out, without a sign-in dialog', async () => {
    const harness = createHarness({ accountId: null, status: 'none' }, '?auth=zkapi', '');
    const modes = [];
    const pending = routeAuthenticationIntent({
        ...harness,
        changePaymentMode: async mode => { modes.push(mode); }
    });
    harness.releaseBootstrap({ accountId: null, status: 'none' });
    const route = await pending;
    assert.deepEqual(route, { handled: true, action: 'zkapi' });
    assert.deepEqual(modes, ['zkapi']);
    assert.equal(harness.opens, 0, 'no account dialog');
    assert.equal(harness.clears, 0, 'a remembered account is left alone');
    assert.equal(harness.replacements.at(-1)?.[2], '/chat/', 'the intent leaves the address');
});

test('a Google arrival leaves a remembered zkAPI mode for Tickets', async () => {
    const harness = createHarness({
        accountId: 'acct-1',
        username: 'winter-owl',
        googleLinked: true,
        sessionVerified: true,
        status: 'unlocked'
    }, '?auth=google', `#oauth=${COMPLETION_TOKEN}`);
    const modes = [];
    const pending = routeAuthenticationIntent({
        ...harness,
        getPaymentMode: () => 'zkapi',
        changePaymentMode: async mode => { modes.push(mode); }
    });
    harness.releaseBootstrap();
    assert.deepEqual(await pending, { handled: true, action: 'complete' });
    assert.deepEqual(modes, ['tickets']);
});

test('a username arrival leaves a remembered zkAPI mode for Tickets', async () => {
    const harness = createHarness({ accountId: null, status: 'none' }, '?auth=username&username=winter-owl', '');
    const modes = [];
    const pending = routeAuthenticationIntent({
        ...harness,
        getPaymentMode: () => 'zkapi',
        changePaymentMode: async mode => { modes.push(mode); }
    });
    harness.releaseBootstrap({ accountId: null, status: 'none' });
    await pending;
    assert.deepEqual(modes, ['tickets']);
});

test('a Google arrival already on Tickets changes nothing', async () => {
    const harness = createHarness({ accountId: null, status: 'none' }, '?auth=google', '');
    const modes = [];
    const pending = routeAuthenticationIntent({
        ...harness,
        getPaymentMode: () => 'tickets',
        changePaymentMode: async mode => { modes.push(mode); }
    });
    harness.releaseBootstrap({ accountId: null, status: 'none' });
    await pending;
    assert.deepEqual(modes, []);
});

test('the zkAPI entry on a build without payment modes is an ordinary visit', async () => {
    const harness = createHarness({ accountId: null, status: 'none' }, '?auth=zkapi', '');
    const route = await routeAuthenticationIntent({ ...harness });
    assert.deepEqual(route, { handled: false, action: 'none' });
    assert.equal(harness.replacements.length, 1, 'the address is still cleaned');
});

test('staging Apple handoff verifies the selected identity even when an Apple wallet is already unlocked', async () => {
    const harness = createHarness({
        accountId: '1234567890123456', appleLinked: true, sessionVerified: true, status: 'unlocked'
    }, '?auth=apple', `#oauth=${COMPLETION_TOKEN}`);
    harness.locationImpl.origin = 'https://staging.openanonymity.ai';
    const routing = routeAuthenticationIntent(harness);
    harness.releaseBootstrap();
    assert.deepEqual(await routing, { handled: true, action: 'complete' });
    assert.deepEqual(harness.completions, [['apple', COMPLETION_TOKEN]]);
    assert.equal(harness.clears, 0);
    assert.equal(harness.replacements[0][2].includes(COMPLETION_TOKEN), false);
    harness.locationImpl.origin = 'https://chat.openanonymity.ai';
    assert.equal(getAuthenticationIntent(harness.locationImpl), null);
});
