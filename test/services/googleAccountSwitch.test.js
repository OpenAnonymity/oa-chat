import test from 'node:test';
import assert from 'node:assert/strict';
import accountService from '../../chat/services/accountService.js';
import sessionService from '../../chat/services/sessionService.js';
import syncService from '../../chat/services/encryptedSyncService.js';
import storageEvents from '../../chat/services/storageEvents.js';
import { chatDB } from '../../chat/db.js';
import { ACCOUNT_LOGIN_PENDING_KEY } from '../../chat/services/accountDataLock.js';

const A = '1111111111111111';
const B = '2222222222222222';
const token = 'a'.repeat(43);

function fixture(t, target = B) {
    // Node 24 versions differ in whether navigator supplies a read-only Web Locks API.
    // Each scenario explicitly controls the browser capabilities it exercises.
    const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} });
    t.after(() => {
        if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
        else delete globalThis.navigator;
    });
    const saved = new Map([['account-settings', { accountId: A, username: 'olduser' }],
        ['account-key-bundle-v1', { accountId: A }]]);
    const calls = [];
    function mock(object, name, value) {
        const previous = object[name]; object[name] = value;
        t.after(() => { object[name] = previous; });
    }
    mock(globalThis, 'window', {location:{origin:'https://chat.openanonymity.ai'}});
    mock(chatDB, 'getSetting', async key => saved.get(key));
    mock(chatDB, 'saveSetting', async (key,value) => { calls.push(['save',key]); saved.set(key,value); });
    mock(chatDB, 'updateSettings', async (sets,deletes) => {
        calls.push(['commit']);
        for (const {key,value} of sets) saved.set(key,value);
        for (const key of deletes) saved.delete(key);
    });
    mock(sessionService, 'verifySession', async () => true);
    mock(sessionService, 'fetch', async url => {
        calls.push(['fetch',String(url)]);
        if (String(url).endsWith('/complete')) assert.ok(saved.has(ACCOUNT_LOGIN_PENDING_KEY));
        return new Response(JSON.stringify(String(url).endsWith('/session')
            ? {accountId:target,email:'member@example.test',encryptionMode:'PRF_PENDING'}
            : {success:true}), {status:200,headers:{'content-type':'application/json'}});
    });
    mock(storageEvents,'init',()=>{});
    mock(storageEvents,'broadcast',(event)=>calls.push(['broadcast',event]));
    mock(syncService,'clearCredentials',()=>{});
    mock(syncService,'deactivateAccountScope',async id=>calls.push(['snapshot',id]));
    mock(syncService,'clearAll',async()=>{});
    const service = Object.create(Object.getPrototypeOf(accountService));
    service.state = {accountId:A,username:'olduser',sessionVerified:true,busy:false,encryptionMode:'LEGACY_PASSKEY'};
    service.loginGeneration = 2;
    service.syncInitializationGeneration = 1;
    service.masterKey = new Uint8Array(32).fill(8);
    service.cryptoKey = service.syncDerivationKey = service.syncIdKey = {oldKey:true};
    service.setState = patch => Object.assign(service.state,patch);
    service.updateStatus = service.notify = () => {};
    service.persistSettings = async () => {};
    service.clearPersistedMasterKey = async () => {};
    service.loadMasterKey = async () => false;
    service.initializeSync = async () => true;
    service.fetchOAuthKeyring = async () => ({accountId:target,encryptionMode:'PRF_PENDING',wrappers:[]});
    return {service,saved,calls,mock};
}

test('Google can switch from a remembered username account without inheriting its keys', async t => {
    const {service,saved,calls} = fixture(t);
    const oldKey = service.masterKey;
    const result = await service.authenticateWithOAuth('google',{completionToken:token});
    assert.deepEqual(result,{status:'keyring_setup',accountId:B});
    assert.equal(service.state.accountId,B);
    assert.equal(service.state.username,null);
    assert.equal(service.localAccountContinuity,false);
    assert.equal(saved.has('account-key-bundle-v1'),false);
    assert.equal(service.state.oauthSetupRequired,true);
    assert.equal(service.cryptoKey,null);
    assert.ok(oldKey.every(n=>n===0));
    assert.equal(saved.get('account-settings').accountId, A);
    assert.ok(saved.get(ACCOUNT_LOGIN_PENDING_KEY).attemptId);
    assert.ok(calls.some(c=>c[0]==='snapshot' && c[1]===A));
    assert.ok(calls.findIndex(c=>c[0]==='commit') > calls.findIndex(c=>c[0]==='fetch'));
});

test('a lost OAuth exchange keeps a durable marker and blocks old local keys', async t => {
    const {service,saved,mock} = fixture(t);
    mock(sessionService,'fetch',async()=>{throw new Error('network interrupted');});
    assert.equal(await service.authenticateWithOAuth('google',{completionToken:token}),null);
    assert.equal(service.state.sessionVerified,false);
    assert.equal(service.cryptoKey,null);
    assert.ok(saved.has(ACCOUNT_LOGIN_PENDING_KEY));
});

test('a tab closed during the cookie exchange releases its marker for a new registration', async t => {
    const { service, saved, mock } = fixture(t);
    const owners = new Set();
    mock(navigator, 'locks', {
        request: async (name, options, run) => {
            if (!options.ifAvailable) return run({});
            if (owners.has(name)) return run(null);
            owners.add(name);
            try { return await run({}); } finally { owners.delete(name); }
        }
    });
    mock(sessionService, 'fetch', async () => {
        const marker = saved.get(ACCOUNT_LOGIN_PENDING_KEY);
        assert.ok(marker.attemptId && marker.ownerLock);
        throw new Error('Exchange reply lost');
    });
    await service.authenticateWithOAuth('google', {completionToken:token});
    const fresh = Object.create(service);
    fresh.pendingBrowserOAuth = null;
    let revocations = 0;
    mock(sessionService, 'signOut', async () => { revocations++; });
    await fresh.recoverAbandonedOAuthLocked({registering:true});
    assert.equal(revocations, 0, 'another open tab still owns the attempt');
    service.pendingBrowserOAuth.release();
    await new Promise(resolve => setImmediate(resolve));
    await fresh.recoverAbandonedOAuthLocked({registering:true});
    assert.equal(revocations, 1);
    assert.equal(saved.has(ACCOUNT_LOGIN_PENDING_KEY), false);
    assert.equal(saved.get('account-settings').accountId, A);
    mock(sessionService, 'fetch', async () => Response.json({code:'AUTHENTICATION_FAILED'}, {status:401}));
    assert.deepEqual(await fresh.prepareUsernameContinuation('OldUser', {lookupOnly:true}), {kind:'register'});
});

test('a failed durable marker write cannot change the shared server session', async t => {
    const {service,calls,mock} = fixture(t);
    mock(chatDB,'saveSetting',async()=>{throw new Error('storage unavailable');});
    assert.equal(await service.authenticateWithOAuth('google',{completionToken:token}),null);
    assert.equal(calls.some(c=>c[0]==='fetch'),false);
});

test('same-account Google completion preserves the matching saved key bundle', async t => {
    const {service,saved} = fixture(t,A);
    const key = {accountId:A}; saved.set('account-key-bundle-v1',key);
    await service.completeBrowserOAuthSession('google',token,{isCurrent:()=>true,onStarted:()=>{}});
    assert.equal(saved.get('account-key-bundle-v1'),key);
    assert.equal(saved.has(ACCOUNT_LOGIN_PENDING_KEY),false);
});

test('an account change during the exchange cannot commit its stale result', async t => {
    const {service,calls,mock} = fixture(t);
    mock(sessionService,'fetch',async url=>{
        if(String(url).endsWith('/session')) service.loginGeneration++;
        return new Response(JSON.stringify({accountId:B,email:'member@example.test',encryptionMode:'PRF_PENDING'}),{status:200});
    });
    assert.equal(await service.authenticateWithOAuth('google',{completionToken:token}),null);
    assert.equal(calls.some(c=>c[0]==='commit'),false);
});


test('a failed identity commit leaves the marker for safe reload recovery', async t => {
    const {service,saved,mock} = fixture(t);
    mock(chatDB,'updateSettings',async()=>{throw new Error('storage unavailable');});
    assert.equal(await service.authenticateWithOAuth('google',{completionToken:token}),null);
    assert.ok(saved.has(ACCOUNT_LOGIN_PENDING_KEY));
    assert.equal(saved.get('account-settings').accountId,A);
    assert.equal(service.state.sessionVerified,false);
    assert.equal(service.cryptoKey,null);
});

test('an account switch while the keyring loads never offers stale account setup', async t => {
    const {service} = fixture(t);
    service.fetchOAuthKeyring = async () => {
        service.lock({accountChanged:true});
        service.state.accountId=A;
        return {accountId:B,encryptionMode:'PRF_PENDING',wrappers:[]};
    };
    assert.equal(await service.authenticateWithOAuth('google',{completionToken:token}),null);
    assert.equal(service.state.accountId,A);
    assert.equal(service.state.oauthSetupRequired,false);
    assert.equal(service.state.busy,false);
    assert.equal(service.state.action,null);
});


test('a stale OAuth completion does not clear a newer operation busy state', async t => {
    const {service} = fixture(t);
    service.fetchOAuthKeyring = async () => {
        service.lock({accountChanged:true});
        service.oauthLoginOperation = {};
        service.state.action='google_login';
        service.state.busy=true;
        return {accountId:B,encryptionMode:'PRF_PENDING',wrappers:[]};
    };
    assert.equal(await service.authenticateWithOAuth('google',{completionToken:token}),null);
    assert.equal(service.state.busy,true);
    assert.equal(service.state.action,'google_login');
});

test('cancel the provider passkey, then create a new username in the same browser', async t => {
    const { service, saved, mock } = fixture(t);
    saved.clear();
    service.resetSavedAccountState();
    service.state.passkeySupported = true;
    service.pendingAccountGeneration = 0;
    delete service.persistSettings;
    window.PublicKeyCredential = class {};
    const storage = new Map();
    mock(globalThis, 'sessionStorage', {
        getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value),
        removeItem: key => storage.delete(key)
    });
    const newId = '3333333333333333';
    let signedOut = false;
    let registered = false;
    mock(sessionService, 'signOut', async () => { signedOut = true; });
    mock(sessionService, 'doesSessionExist', async () => registered);
    const credential = { id: 'bmV3', rawId: new Uint8Array([1]), type: 'public-key',
        response: { clientDataJSON: new Uint8Array([2]), attestationObject: new Uint8Array([3]) },
        getClientExtensionResults: () => ({ prf: { results: { first: new Uint8Array(32) } } }) };
    mock(navigator, 'credentials', { create: async ({publicKey}) => {
        if (publicKey.user.name === 'member@example.test') throw new DOMException('Dismissed', 'NotAllowedError');
        assert.equal(publicKey.user.name, 'tom12');
        return credential;
    } });
    assert.equal((await service.authenticateWithOAuth('google', {completionToken: token})).status, 'keyring_setup');
    assert.equal(saved.has('account-settings'), false);
    assert.equal(await service.setupOAuthKeyring(), false);
    assert.equal(signedOut, true);
    assert.equal(service.state.accountId, null);
    assert.equal(saved.has(ACCOUNT_LOGIN_PENDING_KEY), false);
    mock(sessionService, 'fetch', async (url, options) => {
        const body = JSON.parse(options.body);
        assert.equal(body.username, 'tom12');
        if (url.endsWith('/auth/challenge')) return Response.json({code:'AUTHENTICATION_FAILED'}, {status:401});
        if (url.endsWith('/auth/init')) return Response.json({accountId:newId, username:'tom12', challenge:'dGVzdA'});
        assert.ok(url.endsWith('/auth/register'));
        assert.equal(body.accountId, newId);
        registered = true;
        return Response.json({success:true});
    });
    assert.deepEqual(await service.prepareUsernameContinuation('tom12'), {kind:'register'});
    assert.equal(await service.registerPasskeyForPreparedAccount(), true);
    assert.equal(await service.completeAccountRegistration(), true);
    assert.ok(registered);
    assert.equal(saved.get('account-settings').accountId, newId);
    assert.equal(saved.get('account-key-bundle-v1').accountId, newId);
});

test('cancelling a different provider account restores the previously saved username locked', async t => {
    const {service, saved, mock} = fixture(t);
    mock(sessionService, 'signOut', async () => {});
    await service.authenticateWithOAuth('google', {completionToken:token});
    assert.ok(await service.cancelBrowserOAuthAttempt());
    assert.equal(saved.get('account-settings').accountId, A);
    assert.equal(service.state.username, 'olduser');
    assert.equal(service.state.sessionVerified, false);
    assert.equal(service.getSyncKeyMaterial(), null);
});

test('a newer tab owns the session when its attempt replaces the cancelled one', async t => {
    const {service, saved, mock} = fixture(t);
    await service.authenticateWithOAuth('google', {completionToken:token});
    saved.set(ACCOUNT_LOGIN_PENDING_KEY, {provider:'google', attemptId:'another-attempt'});
    mock(sessionService, 'signOut', () => assert.fail('must not revoke the newer session'));
    assert.equal(await service.cancelBrowserOAuthAttempt(), false);
    assert.equal(saved.get(ACCOUNT_LOGIN_PENDING_KEY).attemptId, 'another-attempt');
});

test('a confirmed provider passkey commits the account and key bundle together', async t => {
    const {service, saved} = fixture(t);
    await service.authenticateWithOAuth('google', {completionToken:token});
    assert.ok(await service.persistMasterKey(new Uint8Array(32), B, {authenticated:true}));
    assert.equal(saved.get('account-settings').accountId, B);
    assert.equal(saved.get('account-key-bundle-v1').accountId, B);
    assert.equal(saved.has(ACCOUNT_LOGIN_PENDING_KEY), false);
    assert.equal(await service.cancelBrowserOAuthAttempt(), false);
});

test('a previous build’s unfinished first-passkey record allows registration, while a saved key protects it', async t => {
    const {service, saved, mock} = fixture(t);
    const identity = {accountId:A, googleLinked:true, encryptionMode:'PRF_PENDING'};
    service.restoreSavedIdentity(identity);
    service.cryptoKey = null;
    saved.set('account-settings', identity);
    mock(sessionService, 'signOut', async () => {});
    mock(sessionService, 'fetch', async () => Response.json({code:'AUTHENTICATION_FAILED'}, {status:401}));
    assert.deepEqual(await service.prepareUsernameContinuation('tom12', {lookupOnly:true}), {kind:'register'});
    assert.equal(saved.get('account-settings').accountId, A);
    assert.ok(saved.get('account-key-bundle-v1'));
    saved.delete('account-key-bundle-v1');
    assert.deepEqual(await service.prepareUsernameContinuation('tom12', {lookupOnly:true}), {kind:'register'});
    assert.equal(saved.has('account-settings'), false);
});

test('a stale tab cannot overwrite settings or install a key during a different OAuth attempt', async t => {
    const {service, saved} = fixture(t);
    const stale = Object.create(Object.getPrototypeOf(service));
    stale.state = {...service.state};
    await service.authenticateWithOAuth('google', {completionToken:token});
    const pending = saved.get(ACCOUNT_LOGIN_PENDING_KEY);
    await assert.rejects(stale.persistSettings(), /Account changed/);
    assert.equal(await stale.persistMasterKey(new Uint8Array(32), A, {authenticated:true}), false);
    assert.equal(saved.get(ACCOUNT_LOGIN_PENDING_KEY), pending);
    assert.equal(saved.has('account-key-bundle-v1'), false);
    assert.equal(saved.get('account-settings').username, 'olduser');
});

test('an offline cancellation keeps ownership so a later username attempt can finish sign-out', async t => {
    const {service, saved, mock} = fixture(t);
    saved.clear();
    service.resetSavedAccountState();
    await service.authenticateWithOAuth('google', {completionToken:token});
    const marker = saved.get(ACCOUNT_LOGIN_PENDING_KEY);
    mock(sessionService, 'signOut', async () => { throw new Error('offline'); });
    assert.equal(await service.cancelBrowserOAuthAttempt(), false);
    assert.equal(service.pendingBrowserOAuth.id, marker.attemptId);
    assert.equal(saved.get(ACCOUNT_LOGIN_PENDING_KEY), marker);
    mock(sessionService, 'signOut', async () => {});
    mock(sessionService, 'fetch', async () => Response.json({code:'AUTHENTICATION_FAILED'}, {status:401}));
    assert.deepEqual(await service.prepareUsernameContinuation('tom12', {lookupOnly:true}), {kind:'register'});
    assert.equal(saved.has(ACCOUNT_LOGIN_PENDING_KEY), false);
    assert.equal(service.pendingBrowserOAuth, null);
});

test('untracked OAuth attempts from previous builds can be replaced only at registration with no saved identity', async t => {
    const {service, saved, mock} = fixture(t);
    const marker = {provider:'google', attemptId:'prior-build'};
    saved.set(ACCOUNT_LOGIN_PENDING_KEY, marker);
    let signOuts = 0;
    mock(sessionService, 'signOut', async () => { signOuts++; });
    await service.recoverAbandonedOAuthLocked({registering:true});
    assert.equal(signOuts, 0);
    saved.clear();
    saved.set(ACCOUNT_LOGIN_PENDING_KEY, marker);
    await service.recoverAbandonedOAuthLocked();
    assert.equal(signOuts, 0);
    await service.recoverAbandonedOAuthLocked({registering:true});
    assert.equal(signOuts, 1);
    assert.equal(saved.has(ACCOUNT_LOGIN_PENDING_KEY), false);

    saved.set(ACCOUNT_LOGIN_PENDING_KEY, {provider:'google'});
    await service.recoverAbandonedOAuthLocked({registering:true});
    assert.equal(signOuts, 1);
    assert.deepEqual(saved.get(ACCOUNT_LOGIN_PENDING_KEY), {provider:'google'});
});

test('startup revokes an interrupted pre-upgrade Google exchange under the origin lock', async t => {
    const { service, saved, mock } = fixture(t);
    saved.set(ACCOUNT_LOGIN_PENDING_KEY, {provider:'google'});
    mock(navigator, 'locks', { request: async (_name, _options, run) => run({}) });
    let revocations = 0;
    mock(sessionService, 'signOut', async () => { revocations++; });
    await service.recoverAbandonedOAuthLocked();
    assert.equal(revocations, 1);
    assert.equal(saved.has(ACCOUNT_LOGIN_PENDING_KEY), false);
    assert.equal(saved.get('account-settings').accountId, A);
});
