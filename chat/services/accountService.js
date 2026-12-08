/**
 * Account service: passkey-backed master key management.
 *
 * SECURITY ARCHITECTURE
 * ---------------------
 * Master Key: 256-bit random key generated client-side via crypto.getRandomValues().
 * Never leaves the browser in plaintext; only wrapped forms are sent to the server.
 *
 * SSO accounts follow a Confer-style split:
 *   1. OAuth authenticates the account and authorizes access to ciphertext.
 *   2. A local WebAuthn PRF result derives an AES-GCM wrapping key.
 *   3. That wrapping key decrypts the random account master key.
 *
 * Username accounts use one authentication credential for both the server
 * assertion and local PRF unlock. Legacy passkey-only accounts retain their
 * account-number/recovery flow for compatibility and migration.
 *
 * Server stores: credential public keys, wrapped keys (ciphertext only).
 * Server never sees: master key, PRF output, recovery code.
 *
 * Threat model:
 *   - Compromised server cannot decrypt data (no plaintext keys).
 *   - A fresh device or a logged-out browser requires the encryption passkey.
 *   - An unlocked browser keeps non-extractable CryptoKeys in IndexedDB so a
 *     page reload does not repeatedly prompt for the passkey.
 *   - Legacy recovery-code brute force is mitigated by Argon2id.
 */

import { appleWebSignInAvailable } from '../domain/appleWebSignIn.js';
import { ORG_API_BASE, ORG_AUTH_ORIGIN } from './orgEndpoints.js';
import { normalizeUsername } from '../domain/username.js';
import { chatDB } from '../db.js';
import { generateRecoveryCode, isValidRecoveryCode, normalizeRecoveryCode } from './recoveryCode.js';
import sessionService from './sessionService.js';
import { isAmbiguousAccountFailure, toFriendlyAccountError } from '../domain/accountErrors.js';
import { reportDiagnostic, unlockFailureOutcome } from './diagnostics.js';
import storageEvents from './storageEvents.js';
import syncService, { SYNC_ACCOUNT_SCOPE_KEY as SYNC_ACCOUNT_SCOPE_SETTING } from './encryptedSyncService.js';
import {
    createEncryptionKeyWrapper,
    createEncryptionKeyWrapperFromPrf,
    unlockEncryptionKeyring,
    unlockEncryptionKeyringFromPrf,
    getPrelaunchPasskeyRpId
} from './encryptionPasskey.js';
import { withAccountDataLock, ACCOUNT_LOGIN_PENDING_KEY } from './accountDataLock.js';

const ACCOUNT_SETTINGS_KEY = 'account-settings';
// Cross-tab storage event: one tab logged out; the session is gone for all.
export const ACCOUNT_SIGNED_OUT_EVENT = 'account-signed-out';
export const ACCOUNT_LOGIN_EVENT = 'account-login-started';
export const ACCOUNT_LOGIN_COMPLETE_EVENT = 'account-login-complete';
const ACCOUNT_KEY_BUNDLE = 'account-key-bundle-v1';
const ACCOUNT_MASTER_CRYPTO_KEY = 'account-master-crypto-key';
const ACCOUNT_MASTER_KEY_BYTES = 'account-master-key-bytes';  // Legacy; removed after migration
const ACCOUNT_SYNC_DERIVATION_KEY = 'account-sync-derivation-key';
const ACCOUNT_SYNC_ID_KEY = 'account-sync-id-key';
const ACCOUNT_REQUEST_TIMEOUT_MS = 10000;
const OAUTH_COMPLETION_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const USERNAME_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9_-]{1,30}[A-Za-z0-9])$/;
const RESERVED_USERNAMES = new Set([
    'account',
    'accounts',
    'admin',
    'api',
    'billing',
    'help',
    'openanonymity',
    'root',
    'security',
    'support',
    'system'
]);
const OAUTH_PROVIDERS = Object.freeze({
    google: Object.freeze({ label: 'Google' }),
    apple: Object.freeze({ label: 'Apple' })
});

export function inferPersistedEncryptionMode(settings) {
    if (settings?.encryptionMode) return settings.encryptionMode;
    if (settings?.credentialId) return 'LEGACY_PASSKEY';
    if (
        settings?.encryptionCredentialId &&
        (settings?.googleLinked || settings?.appleLinked)
    ) {
        return 'PRF';
    }
    return null;
}

export function oauthSessionNeedsEmailRefresh(session) {
    if (session?.appleLinked === true) return false;
    const mode = session?.encryptionMode;
    const email = typeof session?.email === 'string'
        ? session.email.trim()
        : '';
    return !email && (mode === 'PRF_PENDING' || mode === 'LEGACY_SSO');
}

// Argon2id parameters for recovery code KDF.
// These values balance security vs. UX on mobile devices.
// 64 MB memory makes GPU/ASIC attacks expensive; 4 iterations adds ~0.7s on modern devices.
const ARGON2_MEMORY = 65536;      // 64 MB
const ARGON2_ITERATIONS = 4;      // Time cost (bumped from 3 for extra margin)
const ARGON2_PARALLELISM = 1;     // Single thread for cross-device consistency
const ARGON2_HASH_LENGTH = 32;    // 256 bits for AES-256-GCM

// Rate limiting for failed unlock attempts (client-side defense in depth)
const RATE_LIMIT_MAX_ATTEMPTS = 5;          // Max failures before lockout
const RATE_LIMIT_WINDOW_MS = 60000;         // 1 minute window
const RATE_LIMIT_LOCKOUT_MS = 30000;        // 30 second lockout after max failures
const RATE_LIMIT_BACKOFF_BASE_MS = 1000;    // Base delay, doubles each failure

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function normalizeAccountId(accountId) {
    if (!accountId) return '';
    return accountId.toString().replace(/[\s-]+/g, '').toUpperCase();
}

export { normalizeUsername };

// Older org versions can omit the echoed username for a lowercase account.
function matchesChallengeUsername(requested, echoed) {
    return echoed == null ? requested === requested.toLowerCase() : echoed === requested;
}

export function validateUsername(username) {
    const normalized = normalizeUsername(username);
    if (!normalized) throw new Error('Enter a username to continue.');
    if (!USERNAME_PATTERN.test(normalized)) {
        throw new Error(
            'Username must be 3–32 characters using letters, numbers, hyphens, or underscores'
        );
    }
    if (RESERVED_USERNAMES.has(normalized.toLowerCase())) {
        throw new Error('That username is reserved');
    }
    return normalized;
}

function formatAccountId(accountId) {
    const normalized = normalizeAccountId(accountId);
    if (!normalized) return '';
    return normalized.match(/.{1,4}/g)?.join(' ') || normalized;
}

function bytesToBase64(bytes) {
    let binary = '';
    for (let i = 0; i < bytes.length; i++) {
        binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary);
}

function base64ToBytes(base64) {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
}

function bytesToBase64Url(bytes) {
    return bytesToBase64(bytes)
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/g, '');
}

function base64UrlToBytes(input) {
    if (!input) return new Uint8Array();
    let base64 = input.replace(/-/g, '+').replace(/_/g, '/');
    const padding = base64.length % 4;
    if (padding) base64 += '='.repeat(4 - padding);
    return base64ToBytes(base64);
}

function decodeBase64String(input) {
    if (!input) return new Uint8Array();
    const hasUrlChars = input.includes('-') || input.includes('_');
    return hasUrlChars ? base64UrlToBytes(input) : base64ToBytes(input);
}

function encodeWrappedKey(payload) {
    const json = JSON.stringify(payload);
    return bytesToBase64(textEncoder.encode(json));
}

function decodeWrappedKey(payload) {
    if (!payload) return null;
    if (typeof payload === 'object') return payload;
    const bytes = base64ToBytes(payload);
    return JSON.parse(textDecoder.decode(bytes));
}

function normalizeWrappedKeyPayload(payload) {
    if (!payload) return null;
    return typeof payload === 'string' ? payload : encodeWrappedKey(payload);
}

async function digestAccountId(accountId) {
    const normalized = normalizeAccountId(accountId);
    const hash = await crypto.subtle.digest('SHA-256', textEncoder.encode(normalized));
    return new Uint8Array(hash);
}

async function importAesKey(bytes) {
    return crypto.subtle.importKey(
        'raw',
        bytes,
        { name: 'AES-GCM' },
        false,
        ['encrypt', 'decrypt']
    );
}

/**
 * Encrypt bytes with AES-256-GCM.
 * Uses a fresh 96-bit IV per encryption (NIST recommended for GCM).
 * GCM provides authenticated encryption: ciphertext tampering will cause decryption to fail.
 */
async function encryptBytes(key, plaintextBytes) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv },
        key,
        plaintextBytes
    );
    return {
        iv: bytesToBase64(new Uint8Array(iv)),
        ciphertext: bytesToBase64(new Uint8Array(ciphertext))
    };
}

async function decryptBytes(key, payload) {
    const ivBytes = base64ToBytes(payload.iv);
    const ciphertextBytes = base64ToBytes(payload.ciphertext);
    const plaintext = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: ivBytes },
        key,
        ciphertextBytes
    );
    return new Uint8Array(plaintext);
}

/**
 * Derive an AES key from the recovery code using Argon2id.
 * Argon2id is memory-hard, making brute-force attacks expensive even with GPUs/ASICs.
 * The salt is stored alongside the wrapped key (not secret, but ensures unique derivation).
 */
async function deriveRecoveryKey(code, saltBytes) {
    if (!window.argon2id) {
        if (typeof window.initHashWasm !== 'function') {
            throw new Error('Hash library not loaded, please refresh the page');
        }
        await window.initHashWasm();
    }
    if (typeof window.argon2id !== 'function') {
        throw new Error('Argon2 not available, please refresh the page');
    }
    const derivedBytes = await window.argon2id({
        password: code,
        salt: saltBytes,
        parallelism: ARGON2_PARALLELISM,
        iterations: ARGON2_ITERATIONS,
        memorySize: ARGON2_MEMORY,
        hashLength: ARGON2_HASH_LENGTH,
        outputType: 'binary'
    });
    return importAesKey(derivedBytes);
}

/**
 * Compute a hash of the recovery code for server-side verification.
 * Uses Argon2id with accountId as salt (same params as deriveRecoveryKey).
 * This proves knowledge of the recovery code without revealing it.
 * Server stores this hash and verifies it before returning wrapped key.
 */
async function computeRecoveryCodeHash(recoveryCode, accountId) {
    if (!window.argon2id) {
        if (typeof window.initHashWasm !== 'function') {
            throw new Error('Hash library not loaded, please refresh the page');
        }
        await window.initHashWasm();
    }
    if (typeof window.argon2id !== 'function') {
        throw new Error('Argon2 not available, please refresh the page');
    }
    const saltBytes = textEncoder.encode(accountId);
    const hash = await window.argon2id({
        password: recoveryCode,
        salt: saltBytes,
        parallelism: ARGON2_PARALLELISM,
        iterations: ARGON2_ITERATIONS,
        memorySize: ARGON2_MEMORY,
        hashLength: ARGON2_HASH_LENGTH,
        outputType: 'hex'
    });
    return hash;
}

/**
 * Extract PRF (Pseudo-Random Function) output from a WebAuthn credential.
 * PRF extension (WebAuthn Level 3) derives key material from the authenticator's
 * internal secret, bound to the credential. Output is deterministic for the same
 * input but unpredictable without the authenticator.
 *
 * Security: PRF output never leaves the authenticator; we only see the derived bytes.
 */
function getPrfOutput(credential) {
    if (!credential?.getClientExtensionResults) return null;
    const results = credential.getClientExtensionResults();
    const prf = results?.prf;
    const output = prf?.results?.first || prf?.first;
    if (!output) return null;
    return new Uint8Array(output);
}

function mapCredentials(credentials = []) {
    return credentials.map(cred => ({
        ...cred,
        id: cred.id instanceof ArrayBuffer || ArrayBuffer.isView(cred.id)
            ? cred.id
            : decodeBase64String(cred.id)
    }));
}

function buildCreationOptions(data, accountId, prfInput, username = null) {
    const source = data?.publicKey || data?.options?.publicKey || data?.publicKeyOptions || {};
    let publicKey = { ...source };

    if (typeof publicKey.challenge === 'string') {
        publicKey.challenge = decodeBase64String(publicKey.challenge);
    } else if (!publicKey.challenge && typeof data?.challenge === 'string') {
        publicKey.challenge = decodeBase64String(data.challenge);
    }

    if (!publicKey.rp && (data?.rpId || data?.rp_id)) {
        publicKey.rp = { id: data.rpId || data.rp_id, name: 'Open Anonymity' };
    } else if (publicKey.rp && !publicKey.rp.id && (data?.rpId || data?.rp_id)) {
        publicKey.rp = { ...publicKey.rp, id: data.rpId || data.rp_id };
    }
    if (!publicKey.user) {
        const usernameLabel = normalizeUsername(username);
        const display = usernameLabel || formatAccountId(accountId) || accountId;
        publicKey.user = {
            id: textEncoder.encode(accountId),
            name: usernameLabel || accountId,
            displayName: usernameLabel || `OA ${display}`
        };
    } else if (publicKey.user.id && typeof publicKey.user.id === 'string') {
        publicKey.user.id = decodeBase64String(publicKey.user.id);
    }

    if (!publicKey.pubKeyCredParams) {
        publicKey.pubKeyCredParams = [{ type: 'public-key', alg: -7 }];
    }

    publicKey.authenticatorSelection = {
        residentKey: 'required',
        userVerification: 'required',
        ...publicKey.authenticatorSelection
    };
    // Prefer the device in use without excluding phones or security keys.
    publicKey.hints ??= ['client-device'];
    publicKey.attestation = publicKey.attestation || 'none';
    publicKey.timeout = publicKey.timeout || 60000;

    if (publicKey.excludeCredentials) {
        publicKey.excludeCredentials = mapCredentials(publicKey.excludeCredentials);
    }

    publicKey.extensions = {
        ...(publicKey.extensions || {}),
        prf: { eval: { first: prfInput } }
    };

    return publicKey;
}

function buildRequestOptions(data, prfInput) {
    const source = data?.publicKey || data?.options?.publicKey || data?.publicKeyOptions || {};
    let publicKey = { ...source };

    if (typeof publicKey.challenge === 'string') {
        publicKey.challenge = decodeBase64String(publicKey.challenge);
    } else if (!publicKey.challenge && typeof data?.challenge === 'string') {
        publicKey.challenge = decodeBase64String(data.challenge);
    }

    if (publicKey.allowCredentials) {
        publicKey.allowCredentials = mapCredentials(publicKey.allowCredentials);
    } else if (data?.allowCredentials) {
        publicKey.allowCredentials = mapCredentials(data.allowCredentials);
    }

    if (!publicKey.rpId && (data?.rpId || data?.rp_id)) {
        publicKey.rpId = data.rpId || data.rp_id;
    }

    publicKey.userVerification = publicKey.userVerification || 'required';
    publicKey.hints ??= ['client-device'];
    publicKey.timeout = publicKey.timeout || 60000;

    publicKey.extensions = {
        ...(publicKey.extensions || {}),
        prf: { eval: { first: prfInput } }
    };

    return publicKey;
}

function credentialToJSON(credential) {
    return {
        id: credential.id,
        rawId: bytesToBase64Url(new Uint8Array(credential.rawId)),
        type: credential.type,
        response: {
            clientDataJSON: bytesToBase64Url(new Uint8Array(credential.response.clientDataJSON)),
            attestationObject: bytesToBase64Url(new Uint8Array(credential.response.attestationObject))
        }
    };
}

function assertionToJSON(assertion) {
    return {
        id: assertion.id,
        rawId: bytesToBase64Url(new Uint8Array(assertion.rawId)),
        type: assertion.type,
        response: {
            clientDataJSON: bytesToBase64Url(new Uint8Array(assertion.response.clientDataJSON)),
            authenticatorData: bytesToBase64Url(new Uint8Array(assertion.response.authenticatorData)),
            signature: bytesToBase64Url(new Uint8Array(assertion.response.signature)),
            userHandle: assertion.response.userHandle
                ? bytesToBase64Url(new Uint8Array(assertion.response.userHandle))
                : null
        }
    };
}

/**
 * Custom error for token invalidation (e.g., after recovery on another device).
 * Callers should catch this and trigger re-authentication.
 */
class TokenInvalidatedError extends Error {
    constructor(message = 'Session invalidated, please sign in again') {
        super(message);
        this.name = 'TokenInvalidatedError';
        this.code = 'INVALID_TOKEN';
    }
}

/**
 * Fetch JSON from the auth API.
 * SuperTokens adds cookie/header session state and performs one refresh/retry
 * automatically when a protected request has an expired access token.
 */
async function fetchJson(
    path,
    body,
    {
        timeoutMs = ACCOUNT_REQUEST_TIMEOUT_MS,
        method = 'POST',
        signal
    } = {}
) {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) controller.abort();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    let response;
    let data = null;
    try {
        response = await sessionService.fetch(`${ORG_API_BASE}${path}`, {
            method,
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: method === 'GET' || method === 'HEAD'
                ? undefined
                : JSON.stringify(body || {}),
            signal: controller.signal
        });
        // The deadline covers the body as well: a stalled body must fail,
        // never read as an empty success.
        try {
            data = await response.json();
        } catch (error) {
            if (signal?.aborted) throw new DOMException('Request cancelled', 'AbortError');
            if (controller.signal.aborted) {
                const timeout = new Error(`Account request timed out after ${timeoutMs}ms`);
                timeout.name = 'TimeoutError';
                timeout.isBodyTimeout = true;
                throw timeout;
            }
            data = null;
        }
    } finally {
        clearTimeout(timeoutId);
        signal?.removeEventListener('abort', cancel);
    }
    if (!response.ok) {
        // Detect token invalidation (e.g., after recovery on another device)
        if (response.status === 401 && data?.code === 'INVALID_TOKEN') {
            throw new TokenInvalidatedError(data?.error || data?.message);
        }
        const detail = data?.detail;
        const message = data?.error ||
            data?.message ||
            (typeof detail === 'object' ? detail?.error || detail?.message : detail) ||
            response.statusText ||
            'Request failed';
        const requestError = new Error(message);
        requestError.status = response.status;
        requestError.code = data?.code || (typeof detail === 'object' ? detail?.code : undefined);
        throw requestError;
    }
    return data || {};
}

function getOAuthProvider(provider) {
    const config = OAUTH_PROVIDERS[provider];
    if (!config) throw new Error('Unsupported sign-in provider');
    return config;
}

export function waitForOAuthPopup(popup, provider, {
    authorizationUrl,
    windowImpl = globalThis.window,
    timeoutMs = 5 * 60 * 1000
} = {}) {
    const providerConfig = getOAuthProvider(provider);
    const orgOrigin = ORG_AUTH_ORIGIN;

    return new Promise((resolve, reject) => {
        let settled = false;
        let closeGrace = null;
        const finish = (callback) => {
            if (settled) return;
            settled = true;
            windowImpl.removeEventListener('message', handleMessage);
            clearInterval(closePoll);
            clearTimeout(closeGrace);
            clearTimeout(timeout);
            callback();
        };
        const handleMessage = (event) => {
            if (
                event.origin !== orgOrigin ||
                event.source !== popup ||
                event.data?.type !== `oa-${provider}-auth`
            ) {
                return;
            }
            if (event.data.ok) {
                const completionToken = event.data.completionToken;
                if (typeof completionToken !== 'string' || !OAUTH_COMPLETION_TOKEN_PATTERN.test(completionToken)) {
                    finish(() => reject(new Error(
                        `${providerConfig.label} sign in completion was invalid`
                    )));
                    return;
                }
                finish(() => resolve(completionToken));
            } else {
                finish(() => reject(new Error(
                    event.data.error || `${providerConfig.label} sign in failed`
                )));
            }
        };
        const closePoll = setInterval(() => {
            let closed;
            try { closed = popup.closed; } catch { return; }
            if (!closed) {
                clearTimeout(closeGrace);
                closeGrace = null;
                return;
            }
            if (closeGrace !== null) return;
            // The OAuth callback posts its result and closes. The close poll
            // may run first; allow the queued, origin-checked message to arrive.
            closeGrace = setTimeout(() => {
                closeGrace = null;
                try { if (!popup.closed) return; } catch { return; }
                finish(() => reject(new Error(
                    `${providerConfig.label} sign-in window closed before sign-in finished. Please try again.`
                )));
            }, 1500);
        }, 500);
        const timeout = setTimeout(() => {
            try {
                popup.close();
            } catch (error) {
                // The popup may already have navigated or closed.
            }
            finish(() => reject(new Error(
                `${providerConfig.label} sign in timed out`
            )));
        }, timeoutMs);

        windowImpl.addEventListener('message', handleMessage);
        // Listen before navigation, including an immediate returning-user callback.
        if (authorizationUrl) {
            try { popup.location.replace(authorizationUrl); }
            catch (error) { finish(() => reject(error)); }
        }
    });
}

/** The word the person types to delete their account; the org checks the same literal. */
export const DELETE_ACCOUNT_CONFIRMATION = 'DELETE';

export { isAmbiguousAccountFailure, toFriendlyAccountError };

const toFriendlyError = toFriendlyAccountError;

export function toFriendlyOAuthError(error, provider = 'google') {
    if (Number(error?.status) >= 500) {
        return `${getOAuthProvider(provider).label} sign-in is temporarily unavailable. Please retry.`;
    }
    return toFriendlyError(error);
}

/**
 * Complete a popup OAuth handoff through an intercepted account API request.
 *
 * The callback is a top-level navigation, so the browser SDK cannot observe a
 * SuperTokens front-token response header there. The callback instead sends a
 * short-lived, single-use completion token to its exact opener. Posting that
 * token through the SDK creates the HttpOnly session in an intercepted
 * response, after which normal session verification and reads are reliable.
 */
export async function bootstrapOAuthSession(
    provider,
    completionToken,
    {
        completeSession = () => fetchJson(`/auth/${provider}/complete`, {
            completionToken
        }),
        fetchSession = () => fetchJson(`/auth/${provider}/session`, null, {
            method: 'GET'
        }),
        verifySession = () => sessionService.verifySession()
    } = {}
) {
    const providerConfig = getOAuthProvider(provider);
    if (!OAUTH_COMPLETION_TOKEN_PATTERN.test(completionToken)) {
        throw new Error(`${providerConfig.label} sign in completion was invalid`);
    }

    await completeSession();
    const verified = await verifySession().catch(() => false);
    if (!verified) {
        throw new Error(
            `${providerConfig.label} session could not be established`
        );
    }
    return fetchSession();
}

export async function bootstrapDesktopOAuthSession(
    provider,
    expectedAccountId,
    {
        bridge = window.electronAPI,
        initializeSession = () => sessionService.init(),
        verifySession = () => sessionService.verifySession(),
        fetchSession = () => fetchJson(`/auth/${provider}/session`, null, {
            method: 'GET'
        })
    } = {}
) {
    const providerConfig = getOAuthProvider(provider);
    if (
        bridge?.isElectron !== true ||
        typeof bridge.authStartBrowserSignIn !== 'function'
    ) {
        throw new Error('Secure desktop sign-in bridge is unavailable');
    }
    await initializeSession();
    const desktopResult = await bridge.authStartBrowserSignIn(
        provider,
        expectedAccountId || null
    );
    const verified = await verifySession().catch(() => false);
    if (!verified) {
        throw new Error(`${providerConfig.label} session could not be established`);
    }
    const session = await fetchSession();
    const passkey = desktopResult?.passkey;
    if (
        passkey
        && (passkey.operation === 'create' || passkey.operation === 'get')
        && typeof passkey.credentialId === 'string'
        && passkey.credentialId
        && typeof passkey.prf === 'string'
        && passkey.prf
    ) {
        return { ...session, desktopPasskey: { ...passkey } };
    }
    return session;
}

// Fields every account record written by this client carries (some may be
// null). The previous production client (oa-chat origin/prod 420e4cb) wrote
// only { accountId, credentialId, recoveryConfirmed, updatedAt }.
const CURRENT_ACCOUNT_RECORD_FIELDS = Object.freeze([
    'username',
    'encryptionCredentialId',
    'encryptionMode',
    'googleLinked',
    'appleLinked',
    'lastOAuthProvider',
    'oauthEmail'
]);

/** True for an account record that only the previous client could have written. */
export function isPreviousVersionAccountRecord(settings) {
    if (!settings || typeof settings !== 'object' || !settings.accountId) return false;
    return !CURRENT_ACCOUNT_RECORD_FIELDS.some(field => Object.prototype.hasOwnProperty.call(settings, field));
}

export const SAVED_ACCOUNT_MISMATCH = 'SAVED_ACCOUNT_MISMATCH';

function savedAccountMismatchError(state = {}) {
    const saved = state.username
        ? `\u201c${state.username}\u201d`
        : state.oauthEmail || state.email || 'another account';
    const error = new Error(`This browser remembers ${saved}. Forget it to create a new account.`);
    error.code = SAVED_ACCOUNT_MISMATCH;
    return error;
}

// A username reservation lives on the server for about a minute. The dialog
// holds it in memory for a retry with the same name; this copy carries it
// across a reload or a trip Back to the landing page, so that retry is not
// refused as "unavailable". It holds only what /auth/init returned (account
// number, name, challenge), plus the public credential and encrypted wrapper
// after credential creation. Never stores plaintext keys or PRF output.
const HELD_REGISTRATION_STORAGE_KEY = 'oa-held-username-registration-v1';
export const HELD_REGISTRATION_MS = 55000;

// Only the random ownership token survives a same-tab reload. The database
// remains authoritative when another window has started or finished sign-in.
const OAUTH_ATTEMPT_STORAGE_KEY = 'oa-provisional-oauth';
// The browser releases a document's Web Locks when that tab closes. Acquire
// before publishing the marker so another tab can never see a false vacancy.
async function claimOAuthAttempt(id) {
    const locks = globalThis.navigator?.locks;
    if (!locks?.request) return null;
    return new Promise(resolve => {
        locks.request(`oa-oauth-attempt:${id}`, { ifAvailable: true }, lock => {
            if (!lock) {
                resolve(null);
                return;
            }
            return new Promise(release => resolve(release));
        }).catch(() => resolve(null));
    }).catch(() => null);
}

function readOAuthAttemptId() {
    try { return globalThis.sessionStorage?.getItem(OAUTH_ATTEMPT_STORAGE_KEY); }
    catch { return null; }
}
function storeOAuthAttemptId(id) {
    try {
        if (id) globalThis.sessionStorage?.setItem(OAUTH_ATTEMPT_STORAGE_KEY, id);
        else globalThis.sessionStorage?.removeItem(OAUTH_ATTEMPT_STORAGE_KEY);
    } catch { /* an in-page cancellation still owns its in-memory token */ }
}

function readHeldRegistration() {
    try {
        const saved = JSON.parse(globalThis.sessionStorage?.getItem(HELD_REGISTRATION_STORAGE_KEY) || 'null');
        return saved && typeof saved === 'object' ? saved : null;
    } catch {
        return null;
    }
}

function writeHeldRegistration(value) {
    try {
        if (value) globalThis.sessionStorage?.setItem(HELD_REGISTRATION_STORAGE_KEY, JSON.stringify(value));
        else globalThis.sessionStorage?.removeItem(HELD_REGISTRATION_STORAGE_KEY);
    } catch {
        // Storage may be blocked; the in-memory hold still covers this page.
    }
}

class AccountService {
    constructor() {
        this.state = {
            isReady: false,
            authBootstrapComplete: false,
            accountId: null,
            username: null,
            credentialId: null,
            encryptionCredentialId: null,
            encryptionMode: null,
            recoveryConfirmed: false,
            recoveryCode: null,
            recoveryRequired: false,
            busy: false,
            action: null,
            error: null,
            status: 'none',
            sessionVerified: false,  // True after SuperTokens confirms a current session
            // Becomes true only after the account-bound local wallet scope is active.
            accountScopeReady: false,
            accountHandoffPending: false,
            // Becomes true after this account's first encrypted sync has settled successfully.
            ticketSyncReady: false,
            // True when that first sync of this initialization failed: a send
            // short of tickets stops waiting for it and reports the shortage.
            ticketSyncFailed: false,
            googleLinked: false,
            appleLinked: false,
            oauthProvider: null,
            oauthEmail: null,
            oauthSetupRequired: false,
            oauthRecoveryRequired: false,
            oauthKeyringRequired: false,
            oauthLegacyPasskeyRequired: false,
            passkeySupported: typeof window !== 'undefined' && !!window.PublicKeyCredential,
            prfSupported: null,
            rateLimited: false,
            rateLimitResetAt: null
        };
        this.masterKey = null;
        this.recoveryPayload = null;
        this.keyringWrappers = [];
        this.subscribers = new Set();

        // Rate limiting state (not persisted - resets on page reload)
        this.failedAttempts = [];
        this.lockedUntil = 0;

        // Pending account for multi-step creation. Username accounts omit the
        // legacy recoveryCode field.
        this.pendingAccount = null;
        this.pendingAccountGeneration = 0;
        // The encryption key is persisted locally. Session tokens are owned by
        // SuperTokens (HttpOnly cookies in web, isolated preload/main in Electron).
        this.cryptoKey = null;  // Non-extractable CryptoKey for encryption
        this.syncDerivationKey = null;
        this.syncIdKey = null;
        this.localAccountContinuity = false;
        // Host policy (configure): forget accounts saved by the previous client.
        this.releasePreviousVersionAccounts = false;
        this.releasedPreviousVersionAccount = false;
        this.previousVersionRelease = null;
        // Invalidates async scope activation/sync work across lock, logout,
        // account switching, and a newer initialization attempt.
        this.syncInitializationGeneration = 0;
        // The scope activation (initializeSync) now in flight, if any: a send
        // during start-up waits for it instead of restarting the account.
        this.syncInitializationInFlight = null;

        sessionService.onSessionExpired(() => this.handleTokenInvalidation());

        syncService.subscribe(({ event }) => {
            if (!['sync_complete', 'status_checked'].includes(event)) return;
            if (
                !this.state.accountId ||
                syncService.accountId !== this.state.accountId ||
                this.state.sessionVerified !== true ||
                this.state.accountScopeReady !== true ||
                this.state.ticketSyncReady === true
            ) return;
            this.state.ticketSyncReady = true;
            this.notify();
        });
    }

    getState() {
        return {
            ...this.state,
            // The Account UI only needs to know whether an explicit local reset
            // is available. Do not make rendering the recovery action depend on
            // exposing or formatting the persisted account identifier itself.
            hasSavedAccountBinding: Boolean(
                this.state.accountId || this.localAccountContinuity
            )
        };
    }

    // =========================================================================
    // Rate Limiting (client-side defense in depth)
    // =========================================================================

    /**
     * Check if currently rate limited. Returns remaining wait time in ms, or 0 if ok.
     */
    getRateLimitDelay() {
        const now = Date.now();

        // Check hard lockout
        if (this.lockedUntil > now) {
            return this.lockedUntil - now;
        }

        // Prune old attempts outside the window
        this.failedAttempts = this.failedAttempts.filter(
            t => now - t < RATE_LIMIT_WINDOW_MS
        );

        // If at max attempts, enforce lockout
        if (this.failedAttempts.length >= RATE_LIMIT_MAX_ATTEMPTS) {
            this.lockedUntil = now + RATE_LIMIT_LOCKOUT_MS;
            return RATE_LIMIT_LOCKOUT_MS;
        }

        // Exponential backoff based on recent failures
        if (this.failedAttempts.length > 0) {
            const backoff = RATE_LIMIT_BACKOFF_BASE_MS * Math.pow(2, this.failedAttempts.length - 1);
            const lastAttempt = this.failedAttempts[this.failedAttempts.length - 1];
            const elapsed = now - lastAttempt;
            if (elapsed < backoff) {
                return backoff - elapsed;
            }
        }

        return 0;
    }

    /**
     * Record a failed unlock attempt.
     */
    recordFailedAttempt() {
        this.failedAttempts.push(Date.now());

        // Update state for UI
        const delay = this.getRateLimitDelay();
        if (delay > 0) {
            this.state.rateLimited = true;
            this.state.rateLimitResetAt = Date.now() + delay;
        }
    }

    /**
     * Clear rate limiting state (call on successful unlock).
     */
    clearRateLimit() {
        this.failedAttempts = [];
        this.lockedUntil = 0;
        this.state.rateLimited = false;
        this.state.rateLimitResetAt = null;
    }

    /**
     * Check rate limit and return error message if limited, or null if ok.
     */
    checkRateLimit() {
        const delay = this.getRateLimitDelay();
        if (delay > 0) {
            const seconds = Math.ceil(delay / 1000);
            return `Too many attempts. Please wait ${seconds} second${seconds === 1 ? '' : 's'}.`;
        }
        return null;
    }

    getMasterKey() {
        return this.masterKey ? new Uint8Array(this.masterKey) : null;
    }

    // --- Phone pairing (docs/PHONE_PAIRING.md) ------------------------------
    // The raw master key is zeroed after every unlock; only non-extractable
    // CryptoKeys stay. So "Approve with Touch ID" is a real re-unlock: the
    // same passkey prompt this account uses, with the result handed to the
    // pairing session for one message and then zeroed by the caller.

    /** 'google' (PRF keyring) or 'username' (passkey login), or null. */
    pairingAccountKind() {
        if (!this.state.accountId || !this.state.sessionVerified || this.state.busy) return null;
        if (this.state.encryptionMode === 'PRF' && this.state.googleLinked) return 'google';
        if (this.state.encryptionMode === 'LEGACY_PASSKEY' && this.state.username) return 'username';
        return null;
    }

    /**
     * Unwraps and returns the raw 32-byte master key after a fresh passkey
     * prompt. The caller zeroes it. Never changes account state; a different
     * account answering the prompt is refused.
     */
    async revealMasterKeyForPairing({ signal } = {}) {
        const kind = this.pairingAccountKind();
        if (!kind) throw new Error('Sign in and unlock before adding a phone');
        const expectedAccountId = this.state.accountId;
        const generation = this.loginGeneration;
        const isCurrent = () => this.state.accountId === expectedAccountId && this.loginGeneration === generation && !signal?.aborted;

        if (kind === 'google') {
            const keyring = await this.fetchOAuthKeyring();
            if (!isCurrent()) throw new Error('The account changed');
            const unlocked = await unlockEncryptionKeyring((keyring.wrappers || []).map(wrapper => ({ ...wrapper })), { signal });
            if (!isCurrent()) {
                unlocked.masterKey.fill(0);
                throw new Error('The account changed');
            }
            return unlocked.masterKey;
        }

        throw new Error('Username pairing requires server-verified approval');
    }

    /**
     * The pairing session's org requests, with the session cookie. Paths are
     * restricted to the tunnel so this cannot become a general org client.
     */
    pairingRequest(path, { method = 'POST', body = null, signal } = {}) {
        if (!/^\/auth\/pairing(\/[A-Za-z0-9_-]{22}(\/computer)?)?$/.test(String(path))) {
            throw new TypeError('Pairing requests are restricted to /auth/pairing');
        }
        return fetchJson(path, body, { method, signal });
    }

    /** A fresh, tunnel-bound server assertion approves enrollment and unwraps locally. */
    async approveUsernamePairing({ tunnelId, signal } = {}) {
        if (this.pairingAccountKind() !== 'username') throw new Error('Username account required');
        const expectedAccountId = this.state.accountId;
        const generation = this.loginGeneration;
        const check = () => {
            if (signal?.aborted || this.loginGeneration !== generation
                || this.state.accountId !== expectedAccountId || this.pairingAccountKind() !== 'username') {
                throw new DOMException('Pairing cancelled or account changed', 'AbortError');
            }
        };
        check();
        const challenge = await fetchJson('/auth/credentials/grant/challenge', { tunnelId }, { signal });
        check();
        const prfInput = await digestAccountId(expectedAccountId);
        check();
        const assertion = await navigator.credentials.get({ publicKey: buildRequestOptions(challenge, prfInput), signal });
        check();
        if (!assertion) throw new DOMException('Passkey request cancelled', 'AbortError');
        const prfBytes = getPrfOutput(assertion);
        if (!prfBytes) throw new Error('This passkey cannot unlock the encrypted data');
        let masterKey = null;
        try {
            const approved = await fetchJson('/auth/credentials/grant', {
                tunnelId, challengeId: challenge.challengeId, assertion: assertionToJSON(assertion)
            }, { signal });
            check();
            if (normalizeAccountId(approved.accountId) !== expectedAccountId || !/^[A-Za-z0-9_-]{43}$/.test(approved.grant)) {
                throw new Error('Pairing approval does not match this account');
            }
            const wrappingKey = await importAesKey(prfBytes);
            check();
            masterKey = await decryptBytes(wrappingKey, decodeWrappedKey(approved.wrappedKeyPasskey));
            check();
            return { masterKey, grant: approved.grant };
        } catch (error) {
            masterKey?.fill(0);
            throw error;
        } finally {
            prfBytes.fill(0);
        }
    }

    // --- Daemon authorization (docs/DAEMON_AUTHORIZATION.md) -------------------
    // The raw master key is zeroed after every unlock; only non-extractable
    // CryptoKeys stay. So approving a daemon is a real re-unlock with this
    // account's passkey, and the result goes to one sealed envelope.

    /** The org requests the dialog makes, restricted so this stays narrow. */
    daemonAuthRequest(path, body = null, { method = 'POST' } = {}) {
        if (!/^\/auth\/daemon\/(lookup|check-code|approve|deny|devices\/list|devices\/[A-Za-z0-9_-]{1,128})$/.test(String(path))) {
            throw new TypeError('Daemon requests are restricted to the authorization routes');
        }
        return fetchJson(path, body, { method });
    }

    /**
     * Returns the raw 32-byte master key after a fresh passkey prompt. The caller
     * zeroes it. Never changes account state; another account answering the
     * prompt is refused. Google accounts use the keyring; username and legacy
     * passkey accounts need a server-verified assertion to read their wrapper,
     * through a route that creates no session.
     */
    async revealMasterKeyForDaemon({ transaction, userCode }) {
        const expectedAccountId = this.state.accountId;
        const generation = this.loginGeneration;
        const check = () => {
            if (this.state.accountId !== expectedAccountId || this.loginGeneration !== generation) {
                throw new Error('The account changed');
            }
        };
        if (!expectedAccountId || !this.state.sessionVerified) throw new Error('Sign in first');
        if (this.state.encryptionMode === 'PRF') {
            const keyring = await this.fetchOAuthKeyring();
            check();
            const unlocked = await unlockEncryptionKeyring((keyring.wrappers || []).map(wrapper => ({ ...wrapper })));
            try {
                check();
            } catch (error) {
                unlocked.masterKey.fill(0);
                throw error;
            }
            return unlocked.masterKey;
        }
        if (this.state.encryptionMode !== 'LEGACY_PASSKEY') {
            throw Object.assign(new Error('This account cannot authorize a computer yet'), { code: 'DAEMON_AUTH_UNSUPPORTED' });
        }
        const challenge = await fetchJson('/auth/daemon/reveal/challenge', { transaction });
        check();
        const assertion = await navigator.credentials.get({
            publicKey: buildRequestOptions(challenge, await digestAccountId(expectedAccountId))
        });
        check();
        if (!assertion) throw new DOMException('Passkey request cancelled', 'AbortError');
        const prfBytes = getPrfOutput(assertion);
        if (!prfBytes) throw new Error('This passkey cannot unlock the encrypted data');
        try {
            const revealed = await fetchJson('/auth/daemon/reveal', {
                transaction,
                userCode,
                credentialId: assertion.id,
                assertion: assertionToJSON(assertion)
            });
            check();
            const wrappingKey = await importAesKey(prfBytes);
            return await decryptBytes(wrappingKey, decodeWrappedKey(revealed.wrappedKeyPasskey));
        } finally {
            prfBytes.fill(0);
        }
    }

    /**
     * Get the non-extractable CryptoKey for encryption operations.
     * Returns the CryptoKey if available, null otherwise.
     */
    getCryptoKey() {
        return this.cryptoKey;
    }

    getSyncKeyMaterial() {
        if (!this.syncDerivationKey || !this.syncIdKey) return null;
        return {
            derivationKey: this.syncDerivationKey,
            idKey: this.syncIdKey
        };
    }
    // =========================================================================
    // Master Key Persistence (Non-Extractable CryptoKey in IndexedDB)
    // =========================================================================

    /**
     * Persist the master key in IndexedDB.
     * Stores only non-extractable CryptoKeys. Raw master-key bytes are never
     * persisted. Separate imports give each primitive the minimum key usages it
     * needs while preserving the existing encrypted-sync format.
     */
    async persistMasterKey(
        masterKeyBytes,
        accountId = this.state.accountId,
        { isCurrent = null, authenticated = false } = {}
    ) {
        if (!chatDB) return;
        const normalizedAccountId = normalizeAccountId(accountId);
        if (!normalizedAccountId) {
            throw new Error('Cannot persist an encryption key without an account');
        }
        
        const [cryptoKey, syncDerivationKey, syncIdKey] = await Promise.all([
            crypto.subtle.importKey(
                'raw',
                masterKeyBytes,
                { name: 'AES-GCM' },
                false,
                ['encrypt', 'decrypt']
            ),
            crypto.subtle.importKey(
                'raw',
                masterKeyBytes,
                { name: 'HKDF' },
                false,
                ['deriveKey']
            ),
            crypto.subtle.importKey(
                'raw',
                masterKeyBytes,
                { name: 'HMAC', hash: 'SHA-256' },
                false,
                ['sign']
            )
        ]);

        const persisted = await this.persistCryptoKeyBundle(
            normalizedAccountId,
            cryptoKey,
            syncDerivationKey,
            syncIdKey,
            isCurrent,
            authenticated
        );
        if (persisted === false || (isCurrent && !isCurrent())) return false;
        this.cryptoKey = cryptoKey;
        this.syncDerivationKey = syncDerivationKey;
        this.syncIdKey = syncIdKey;
        return true;
    }

    async persistCryptoKeyBundle(
        accountId,
        cryptoKey,
        syncDerivationKey,
        syncIdKey,
        isCurrent = null,
        authenticated = false
    ) {
        return withAccountDataLock(async () => {
            const pending = await chatDB.getSetting(ACCOUNT_LOGIN_PENDING_KEY);
            if (!authenticated && pending) return false;
            const attempt = this.pendingBrowserOAuth;
            const completingOAuth = authenticated && attempt?.accountId === accountId &&
                pending?.attemptId === attempt.id;
            if ((attempt || pending?.attemptId) && !completingOAuth) return false;
            const settings = await chatDB.getSetting(ACCOUNT_SETTINGS_KEY);
            if (
                !completingOAuth && normalizeAccountId(settings?.accountId) !==
                normalizeAccountId(accountId)
            ) {
                throw new Error(
                    'Account changed before the encryption key could be saved'
                );
            }
            if (isCurrent && !isCurrent()) return false;
            await chatDB.updateSettings(
                [...(completingOAuth ? [{ key: ACCOUNT_SETTINGS_KEY, value: this.accountSettingsPayload() }] : []), {
                    key: ACCOUNT_KEY_BUNDLE,
                    value: {
                        accountId: normalizeAccountId(accountId),
                        cryptoKey,
                        derivationKey: syncDerivationKey,
                        idKey: syncIdKey,
                        version: 1
                    }
                }],
                [
                    ACCOUNT_MASTER_CRYPTO_KEY,
                    ACCOUNT_MASTER_KEY_BYTES,
                    ACCOUNT_SYNC_DERIVATION_KEY,
                    ACCOUNT_SYNC_ID_KEY,
                    ACCOUNT_LOGIN_PENDING_KEY
                ]
            );
            if (completingOAuth) {
                attempt.release?.();
                this.pendingBrowserOAuth = null;
                storeOAuthAttemptId(null);
            }
            return true;
        });
    }

    /**
     * Load the persisted master key from IndexedDB.
     * Called during init() to restore session on page refresh.
     * @returns {Promise<boolean>} True if key was loaded, false otherwise
     */
    async loadMasterKey() {
        if (!chatDB) return false;
        const generation = this.syncInitializationGeneration;
        try {
            if (await chatDB.getSetting(ACCOUNT_LOGIN_PENDING_KEY)) return false;
            const [
                bundle,
                cryptoKey,
                syncDerivationKey,
                syncIdKey,
                legacyKeyBytes
            ] = await Promise.all([
                chatDB.getSetting(ACCOUNT_KEY_BUNDLE),
                chatDB.getSetting(ACCOUNT_MASTER_CRYPTO_KEY),
                chatDB.getSetting(ACCOUNT_SYNC_DERIVATION_KEY),
                chatDB.getSetting(ACCOUNT_SYNC_ID_KEY),
                chatDB.getSetting(ACCOUNT_MASTER_KEY_BYTES)
            ]);

            if (generation !== this.syncInitializationGeneration ||
                await chatDB.getSetting(ACCOUNT_LOGIN_PENDING_KEY)) return false;
            const expectedAccountId = normalizeAccountId(this.state.accountId);
            if (
                bundle?.accountId === expectedAccountId &&
                bundle.cryptoKey instanceof CryptoKey &&
                bundle.derivationKey instanceof CryptoKey &&
                bundle.idKey instanceof CryptoKey
            ) {
                this.cryptoKey = bundle.cryptoKey;
                this.syncDerivationKey = bundle.derivationKey;
                this.syncIdKey = bundle.idKey;
                return true;
            }

            // Once a bundle exists, never fall back to the old unbound key
            // records. A mismatched or malformed bundle is safer to reject than
            // to guess which account the legacy records belong to.
            if (bundle !== undefined && bundle !== null) {
                return false;
            }

            if (
                expectedAccountId &&
                this.localAccountContinuity &&
                cryptoKey instanceof CryptoKey &&
                syncDerivationKey instanceof CryptoKey &&
                syncIdKey instanceof CryptoKey
            ) {
                const persisted = await this.persistCryptoKeyBundle(
                    expectedAccountId,
                    cryptoKey,
                    syncDerivationKey,
                    syncIdKey,
                    () => generation === this.syncInitializationGeneration
                );
                if (persisted === false) return false;
                this.cryptoKey = cryptoKey;
                this.syncDerivationKey = syncDerivationKey;
                this.syncIdKey = syncIdKey;
                return true;
            }

            // One-time migration from builds that persisted raw key bytes.
            if (
                expectedAccountId &&
                this.localAccountContinuity &&
                legacyKeyBytes instanceof Uint8Array
            ) {
                const migrated = new Uint8Array(legacyKeyBytes);
                try {
                    return await this.persistMasterKey(migrated, expectedAccountId, {
                        authenticated: false,
                        isCurrent: () => generation === this.syncInitializationGeneration
                    }) !== false;
                } finally {
                    migrated.fill(0);
                }
            }
        } catch (error) {
            console.warn('Failed to load master key from IndexedDB:', error);
        }
        return false;
    }

    /**
     * Clear the persisted master key from IndexedDB.
     * Called during logout to fully clear the session.
     */
    async clearPersistedMasterKey(accountId = this.state.accountId, { isCurrent = null } = {}) {
        if (!chatDB) return;
        
        try {
            await withAccountDataLock(async () => {
                if (isCurrent && !isCurrent()) return;
                const expectedAccountId = normalizeAccountId(accountId);
                const bundle = await chatDB.getSetting(ACCOUNT_KEY_BUNDLE);
                if (
                    bundle?.accountId &&
                    normalizeAccountId(bundle.accountId) !== expectedAccountId
                ) {
                    // Another tab/account owns the persisted bundle. Leave it
                    // untouched, but still clear this instance's memory below.
                    return;
                }
                await chatDB.updateSettings(
                    [],
                    [
                        ACCOUNT_KEY_BUNDLE,
                        ACCOUNT_MASTER_CRYPTO_KEY,
                        ACCOUNT_MASTER_KEY_BYTES,
                        ACCOUNT_SYNC_DERIVATION_KEY,
                        ACCOUNT_SYNC_ID_KEY
                    ]
                );
            });
        } catch (error) {
            console.warn('Failed to delete master key from IndexedDB:', error);
        }
        if (this.state.accountId === accountId && (!isCurrent || isCurrent())) {
            this.cryptoKey = null;
            this.syncDerivationKey = null;
            this.syncIdKey = null;
        }
    }

    getFormattedAccountId() {
        return formatAccountId(this.state.accountId);
    }

    subscribe(handler) {
        this.subscribers.add(handler);
        return () => this.subscribers.delete(handler);
    }

    notify() {
        const snapshot = this.getState();
        this.subscribers.forEach(handler => handler(snapshot));
    }

    updateStatus() {
        if (this.state.busy) {
            this.state.status = 'busy';
        } else if (this.cryptoKey && this.getSyncKeyMaterial()) {
            this.state.status = 'unlocked';
        } else if (this.state.accountId) {
            this.state.status = 'locked';
        } else {
            this.state.status = 'none';
        }
    }

    setState(patch) {
        Object.assign(this.state, patch);
        this.updateStatus();
        this.notify();
    }

    completeAuthBootstrap() {
        if (this.state.authBootstrapComplete === true) return;
        this.state.authBootstrapComplete = true;
        this.notify();
    }

    async waitForAuthBootstrap() {
        await this.init();
        if (this.state.authBootstrapComplete === true) return this.getState();
        return new Promise(resolve => {
            const unsubscribe = this.subscribe(snapshot => {
                if (snapshot.authBootstrapComplete !== true) return;
                unsubscribe();
                resolve(snapshot);
            });
        });
    }

    /**
     * Host policy, set once before init(). With releasePreviousVersionAccounts
     * an account saved by the previous production client is forgotten on first
     * load: its accounts were not carried over to this org, so the saved record
     * could only turn every sign-up into a failing login.
     */
    configure({ releasePreviousVersionAccounts } = {}) {
        if (releasePreviousVersionAccounts !== undefined) {
            this.releasePreviousVersionAccounts = releasePreviousVersionAccounts === true;
            // The wallet and preferences pick their data scope from the saved
            // account; they wait for the release so they never open under the
            // account being forgotten.
            syncService.setLocalScopeGate(this.releasePreviousVersionAccounts
                ? () => this.releasePreviousVersionAccountIfNeeded()
                : null);
        }
    }

    /** The release check, once per page; shared by init() and the scope gate. */
    releasePreviousVersionAccountIfNeeded() {
        if (!this.releasePreviousVersionAccounts || !chatDB) return Promise.resolve(false);
        if (!this.previousVersionRelease) {
            this.previousVersionRelease = (async () => {
                if (!chatDB.db && typeof chatDB.init === 'function') await chatDB.init();
                const settings = await chatDB.getSetting(ACCOUNT_SETTINGS_KEY).catch(() => null);
                if (!settings?.accountId || !(await this.shouldReleasePreviousVersionAccount(settings))) return false;
                const released = await this.releasePreviousVersionAccount(settings);
                if (!released) {
                    // A sibling tab may have completed the same atomic release.
                    // Recheck durable ownership before resetting this tab's scope.
                    const current = await chatDB.getSetting(ACCOUNT_SETTINGS_KEY);
                    if (current?.accountId || await chatDB.getSetting(SYNC_ACCOUNT_SCOPE_SETTING) ||
                        await chatDB.getSetting(ACCOUNT_LOGIN_PENDING_KEY)) return false;
                }
                // Something may have read the saved account for its data scope
                // before the host configured this (a preference read at
                // startup). Drop that scope, and let stores that opened under
                // it reopen under the anonymous one. Not awaited: listeners may
                // bootstrap the scope, which waits on this promise.
                if (syncService.getLocalAccountScope() === settings.accountId) {
                    syncService.setLocalAccountScope(null);
                    void syncService.notifyAccountScopeChanged(null);
                }
                return true;
            })().catch(error => {
                console.warn('[AccountService] Could not forget an account saved by the previous version:', error);
                return false;
            });
        }
        return this.previousVersionRelease;
    }

    async shouldReleasePreviousVersionAccount(settings) {
        if (!this.releasePreviousVersionAccounts || !isPreviousVersionAccountRecord(settings)) {
            return false;
        }
        // Anything this client writes for an account means it has been here:
        // an unlocked key bundle, an account data scope, or a login in flight.
        // A read that fails keeps the account: releasing is never a guess.
        try {
            const [bundle, scope, loginPending] = await Promise.all([
                chatDB.getSetting(ACCOUNT_KEY_BUNDLE),
                chatDB.getSetting(SYNC_ACCOUNT_SCOPE_SETTING),
                chatDB.getSetting(ACCOUNT_LOGIN_PENDING_KEY)
            ]);
            return !bundle && !scope && !loginPending;
        } catch {
            return false;
        }
    }

    /**
     * Forget a previous-version account the way Forget saved account does,
     * locally only: its session belonged to the previous org, so there is no
     * server sign-out. The wallet, chats and settings stay; a new account on
     * this browser adopts the wallet and the ticket move runs after sign-up.
     */
    async releasePreviousVersionAccount(settings) {
        return withAccountDataLock(async () => {
            const current = await chatDB.getSetting(ACCOUNT_SETTINGS_KEY);
            if (current?.accountId !== settings.accountId ||
                !await this.shouldReleasePreviousVersionAccount(current)) return false;
            const removed = await chatDB.deleteSettingsIfUnchanged([
                { key: ACCOUNT_SETTINGS_KEY, value: current },
                { key: ACCOUNT_KEY_BUNDLE, value: null },
                { key: SYNC_ACCOUNT_SCOPE_SETTING, value: null },
                { key: ACCOUNT_LOGIN_PENDING_KEY, value: null }
            ], [ACCOUNT_SETTINGS_KEY, ACCOUNT_KEY_BUNDLE, ACCOUNT_MASTER_CRYPTO_KEY,
                ACCOUNT_MASTER_KEY_BYTES, ACCOUNT_SYNC_DERIVATION_KEY, ACCOUNT_SYNC_ID_KEY]);
            if (!removed) return false;
            this.resetSavedAccountState();
            this.releasedPreviousVersionAccount = true;
            console.info('[AccountService] Forgot an account saved by the previous version; tickets and chats stay.');
            return true;
        });
    }

    restoreSavedIdentity(settings) {
        this.localAccountContinuity = true;
        this.state.accountId = settings.accountId;
        this.state.username = settings.username || null;
        this.state.credentialId = settings.credentialId || null;
        this.state.encryptionCredentialId =
            settings.encryptionCredentialId || null;
        this.state.encryptionMode = inferPersistedEncryptionMode(settings);
        this.state.recoveryConfirmed = !!settings.recoveryConfirmed;
        this.state.googleLinked = !!settings.googleLinked;
        this.state.appleLinked = !!settings.appleLinked;
        this.state.oauthProvider = settings.lastOAuthProvider || null;
        this.state.oauthEmail = typeof settings.oauthEmail === 'string'
            ? settings.oauthEmail.trim() || null
            : null;
    }

    async init() {
        if (this.state.isReady) return;
        this.listenForSignOutElsewhere();
        try {
            await sessionService.init();
            if (!chatDB) {
                this.setState({ isReady: true });
                this.completeAuthBootstrap();
                return;
            }
            if (!chatDB.db && typeof chatDB.init === 'function') {
                await chatDB.init();
            }
            // Normal startup needn't queue behind another tab's encrypted sync.
            // Recovery re-reads the marker under the lock before touching the session.
            if ((await chatDB.getSetting(ACCOUNT_LOGIN_PENDING_KEY))?.attemptId) {
                await withAccountDataLock(() => this.recoverAbandonedOAuthLocked());
            }
            await this.releasePreviousVersionAccountIfNeeded();
            // Load account settings (accountId, credentialId, etc.)
            const settings = await chatDB.getSetting(ACCOUNT_SETTINGS_KEY).catch(() => null);
            if (settings?.accountId) {
                this.restoreSavedIdentity(settings);
                syncService.setLocalAccountScope(settings.accountId);

                // Try to restore session from persisted CryptoKey.
                const loginPending = await chatDB.getSetting(ACCOUNT_LOGIN_PENDING_KEY);
                const hasKey = !loginPending && await this.loadMasterKey();
                if (hasKey) {
                    // Expose the cached identity immediately, but keep the
                    // account control non-interactive until verification ends.
                    this.state.isReady = true;
                    this.updateStatus();
                    this.notify();

                    void this.verifySessionInBackground();
                    return;
                }
                // No persisted key - the verified OAuth session may need a passkey.
            } else {
                // A previous account can leave its active data scope behind if the
                // browser closes between clearing account settings and completing
                // logout. Preserve that account-bound wallet in its scoped snapshot
                // and restore the anonymous wallet before extensions can observe a
                // billing-ready zero balance.
                await syncService.deactivateAccountScope(null);
                syncService.setLocalAccountScope(null);
            }

            this.state.isReady = true;
            this.updateStatus();
            this.notify();

            if (await chatDB.getSetting(ACCOUNT_LOGIN_PENDING_KEY)) {
                this.completeAuthBootstrap();
                return;
            }
            if (this.state.accountId && (this.state.googleLinked || this.state.appleLinked)) {
                void this.restoreOAuthLockedSession()
                    .catch(() => false)
                    .finally(() => this.completeAuthBootstrap());
                return;
            }
            this.completeAuthBootstrap();
        } catch (error) {
            this.completeAuthBootstrap();
            throw error;
        }
    }

    /** Verify the persisted SuperTokens session without blocking app startup. */
    async verifySessionInBackground() {
        try {
            const expectedAccountId = normalizeAccountId(this.state.accountId);
            const generation = this.syncInitializationGeneration;
            const sessionVerified = await sessionService.verifySession().catch(() => false);
            if (
                !sessionVerified ||
                generation !== this.syncInitializationGeneration ||
                !expectedAccountId ||
                normalizeAccountId(this.state.accountId) !== expectedAccountId
            ) return;

            // Restore the account footer as soon as the existing session is
            // confirmed. The account-bound cached email avoids holding the
            // visible identity behind a second profile request.
            this.state.sessionVerified = true;
            this.updateStatus();
            this.notify();
            this.completeAuthBootstrap();
            // The wallet scope and encrypted sync gate the first send. Start
            // them now; the identity refresh below is cosmetic and must not
            // hold them behind its burst-protection delay.
            this.initializeSync(false).catch(() => {});

            // Existing cached identities can refresh quietly after the prior
            // burst-protection delay. Older settings without an email migrate
            // immediately so their first upgraded load is also responsive.
            if (this.state.oauthEmail) {
                await new Promise(resolve => setTimeout(resolve, 1000));
            }
            if (
                this.state.sessionVerified !== true ||
                normalizeAccountId(this.state.accountId) !== expectedAccountId
            ) return;

            await this.refreshOAuthLinkStatuses();
            if (
                this.state.sessionVerified !== true ||
                normalizeAccountId(this.state.accountId) !== expectedAccountId
            ) return;
            await this.persistSettings({ onlyIfCurrent: true });
            this.notify();
            // If verification failed, local data remains usable until re-authentication.
        } catch (error) {
            console.warn('[AccountService] Background session verification failed:', error);
        } finally {
            this.completeAuthBootstrap();
        }
    }

    getLinkedOAuthProviders() {
        return Object.keys(OAUTH_PROVIDERS).filter(
            provider => this.state[`${provider}Linked`]
        );
    }

    async fetchOAuthKeyring() {
        if (!this.state.sessionVerified) {
            throw new Error('Sign in before unlocking encrypted data');
        }
        const expectedAccountId = this.state.accountId;
        const generation = this.loginGeneration;
        const keyring = await fetchJson('/auth/keyring', null, {
            method: 'GET'
        });
        if (!this.state.sessionVerified || this.state.accountId !== expectedAccountId ||
            this.loginGeneration !== generation) {
            throw new Error('The account changed while loading its encrypted keys.');
        }
        if (
            this.state.accountId &&
            normalizeAccountId(keyring.accountId) !== this.state.accountId
        ) {
            throw new Error('The encrypted keyring belongs to a different account');
        }
        this.keyringWrappers = Array.isArray(keyring.wrappers)
            ? keyring.wrappers
            : [];
        this.state.encryptionMode = keyring.encryptionMode || null;
        this.recoveryPayload = keyring.legacyWrappedKeyRecovery
            ? normalizeWrappedKeyPayload(keyring.legacyWrappedKeyRecovery)
            : null;
        return keyring;
    }

    async restoreOAuthLockedSession() {
        const linkedProviders = this.getLinkedOAuthProviders();
        if (
            !this.state.accountId ||
            linkedProviders.length === 0 ||
            this.getSyncKeyMaterial()
        ) {
            return false;
        }
        if (!await sessionService.verifySession().catch(() => false)) {
            return false;
        }

        const preferredProvider = linkedProviders.includes(this.state.oauthProvider)
            ? this.state.oauthProvider
            : linkedProviders[0];
        const providers = [
            preferredProvider,
            ...linkedProviders.filter(provider => provider !== preferredProvider)
        ];

        for (const provider of providers) {
            try {
                const session = await fetchJson(`/auth/${provider}/session`, null, {
                    method: 'GET'
                });
                if (normalizeAccountId(session.accountId) !== this.state.accountId) {
                    continue;
                }
                const keyring = await this.fetchOAuthKeyring();
                const mode = keyring.encryptionMode;
                if (oauthSessionNeedsEmailRefresh({
                    ...session,
                    encryptionMode: mode
                })) {
                    this.setState({
                        sessionVerified: false,
                        oauthProvider: provider,
                        oauthEmail: null,
                        encryptionMode: mode,
                        oauthSetupRequired: false,
                        oauthRecoveryRequired: false,
                        oauthKeyringRequired: false,
                        oauthLegacyPasskeyRequired: false,
                        error: `Continue with ${OAUTH_PROVIDERS[provider].label} again so OA can label your encryption passkey`
                    });
                    return true;
                }
                this.setState({
                    sessionVerified: true,
                    oauthProvider: provider,
                    oauthEmail: session.email || null,
                    encryptionMode: mode,
                    oauthSetupRequired: mode === 'PRF_PENDING',
                    oauthRecoveryRequired: mode === 'LEGACY_SSO',
                    oauthKeyringRequired: mode === 'PRF',
                    oauthLegacyPasskeyRequired:
                        mode === 'LEGACY_PASSKEY',
                    error: null
                });
                return true;
            } catch (error) {
                // Try the next locally known linked provider.
            }
        }
        return false;
    }

    async refreshOAuthLinkStatuses() {
        const expectedAccountId = normalizeAccountId(this.state.accountId);
        const expectedGeneration = this.syncInitializationGeneration;
        const isCurrentAccount = () =>
            this.state.sessionVerified === true &&
            normalizeAccountId(this.state.accountId) === expectedAccountId &&
            this.syncInitializationGeneration === expectedGeneration;
        if (!expectedAccountId || !isCurrentAccount()) return false;
        let anyLinked = false;
        for (const provider of Object.keys(OAUTH_PROVIDERS)) {
            if (provider === 'apple' && !appleWebSignInAvailable()) continue;
            try {
                const session = await fetchJson(`/auth/${provider}/session`, null, {
                    method: 'GET'
                });
                if (!isCurrentAccount()) return false;
                if (normalizeAccountId(session.accountId) !== expectedAccountId) continue;
                this.state[`${provider}Linked`] = true;
                if (session.email) {
                    this.state.oauthEmail = session.email;
                }
                anyLinked = true;
            } catch (error) {
                if (!isCurrentAccount()) return false;
                if (error?.status === 404) {
                    this.state[`${provider}Linked`] = false;
                }
            }
        }
        return anyLinked;
    }

    async persistSettings({ onlyIfCurrent = false } = {}) {
        if (!chatDB) return;
        if (this.pendingBrowserOAuth) return;
        const payload = this.accountSettingsPayload();
        await withAccountDataLock(async () => {
            if (onlyIfCurrent) {
                await syncService.assertAccountBinding(payload.accountId);
            } else if ((await chatDB.getSetting(ACCOUNT_LOGIN_PENDING_KEY))?.attemptId) {
                throw new Error('Account changed in another window. Sign in to continue.');
            }
            await chatDB.saveSetting(ACCOUNT_SETTINGS_KEY, payload);
        });
    }

    accountSettingsPayload() {
        return {
            accountId: this.state.accountId,
            username: this.state.username,
            credentialId: this.state.credentialId,
            encryptionCredentialId: this.state.encryptionCredentialId,
            encryptionMode: this.state.encryptionMode,
            recoveryConfirmed: this.state.recoveryConfirmed,
            googleLinked: this.state.googleLinked,
            appleLinked: this.state.appleLinked,
            lastOAuthProvider: this.state.oauthProvider,
            oauthEmail: this.state.oauthEmail,
            updatedAt: Date.now()
        };
    }

    /**
     * The browser closed chat storage under this tab and it was reopened.
     * A plain close leaves every record in place; the wallet scope and sync
     * restart so they read the reopened database. Only when the reopen had to
     * create the database again (the browser removed it) and the account's
     * record is therefore missing, the record and key bundle this tab holds
     * in memory are written back, so the next focus or reload does not ask
     * for a new sign-in. A record missing after a plain close was removed by
     * someone (a sign-out elsewhere) and is left alone, as are a sign-in in
     * progress elsewhere, a different saved account and a session that no
     * longer exists in this browser.
     */
    recoverAfterStorageReconnect() {
        if (this.storageRecoveryInFlight) return this.storageRecoveryInFlight;
        this.handledStorageReconnect = chatDB?.reconnectCount || 0;
        const run = this.runStorageReconnectRecovery()
            .catch(error => {
                console.warn('[AccountService] Account recovery after storage reconnect failed:', error);
                return false;
            })
            .then(async result => {
                if (this.storageRecoveryInFlight === run) this.storageRecoveryInFlight = null;
                // Another reconnect while this ran gets its own pass.
                if ((chatDB?.reconnectCount || 0) !== this.handledStorageReconnect) {
                    return this.recoverAfterStorageReconnect();
                }
                return result;
            });
        this.storageRecoveryInFlight = run;
        return run;
    }

    async runStorageReconnectRecovery() {
        const accountId = normalizeAccountId(this.state.accountId);
        if (!chatDB || !accountId || this.state.sessionVerified !== true ||
            !this.cryptoKey || !this.syncDerivationKey || !this.syncIdKey) return false;
        // Work on the reopened database; this pass covers that reconnect.
        await chatDB.connection?.();
        const reconnect = chatDB.reconnectCount || 0;
        this.handledStorageReconnect = reconnect;
        const databaseWasRecreated = reconnect > 0 && chatDB.resetReconnectCount === reconnect;
        const generation = this.loginGeneration;
        const isCurrent = () => generation === this.loginGeneration &&
            normalizeAccountId(this.state.accountId) === accountId &&
            this.state.sessionVerified === true;
        const readRecord = async () => {
            const saved = await chatDB.getSettingsSnapshot([
                ACCOUNT_SETTINGS_KEY, ACCOUNT_LOGIN_PENDING_KEY
            ]);
            return {
                pending: !!saved[ACCOUNT_LOGIN_PENDING_KEY],
                savedAccountId: normalizeAccountId(saved[ACCOUNT_SETTINGS_KEY]?.accountId)
            };
        };
        const first = await readRecord();
        if (first.pending || (first.savedAccountId && first.savedAccountId !== accountId)) return false;
        if (!first.savedAccountId) {
            if (!databaseWasRecreated) return false;
            const wrote = await withAccountDataLock(async () => {
                const again = await readRecord();
                if (again.pending || again.savedAccountId || !isCurrent()) return false;
                // A surviving cookie can belong to another account if this
                // tab missed its sign-in broadcast before storage was reset.
                // Session existence alone cannot authorize restoring old keys.
                if (!await sessionService.verifySession().catch(() => false)) return false;
                const identity = await fetchJson('/auth/keyring', null, { method: 'GET' }).catch(() => null);
                if (!isCurrent() || normalizeAccountId(identity?.accountId) !== accountId) return false;
                const latest = await readRecord();
                if (latest.pending || latest.savedAccountId || !isCurrent()) return false;
                // One write: never a record without its key bundle.
                await chatDB.updateSettings([
                    { key: ACCOUNT_SETTINGS_KEY, value: this.accountSettingsPayload() },
                    {
                        key: ACCOUNT_KEY_BUNDLE,
                        value: {
                            accountId,
                            cryptoKey: this.cryptoKey,
                            derivationKey: this.syncDerivationKey,
                            idKey: this.syncIdKey,
                            version: 1
                        }
                    }
                ]);
                return true;
            });
            if (!wrote || !isCurrent()) return false;
        }
        if (!isCurrent()) return false;
        // Never cancel a sync start already under way (its caller would treat
        // the cancellation as an account change); start one only if it fails.
        // A start that began before this reconnect activated the scope in
        // the old database; it is awaited, then a fresh one runs.
        const inFlight = this.syncInitializationInFlight;
        const startedAfterReconnect = this.syncInitializationReconnect === (chatDB?.reconnectCount || 0);
        if (inFlight) {
            const ok = await inFlight.catch(() => false) === true;
            if (ok && startedAfterReconnect) return true;
        }
        if (!isCurrent()) return false;
        return await this.initializeSync(false).catch(() => false) === true;
    }

    clearErrors() {
        this.setState({ error: null });
    }

    setError(error) {
        this.setState({ error: error });
    }

    // =========================================================================
    // Multi-Step Account Creation (New Flow)
    // =========================================================================

    /**
     * Resolve the single username Continue action before any passkey ceremony.
     * Existing users bypass registration quotas. Immediate callers may reuse a
     * challenge; explanation UIs use lookupOnly and fetch fresh proof on click.
     */
    async prepareUsernameContinuation(usernameInput, { lookupOnly = false } = {}) {
        const username = validateUsername(usernameInput);
        if (this.pendingBrowserOAuth && !await this.cancelBrowserOAuthAttempt()) {
            throw new Error(this.state.error || 'Account changed. Reopen sign-in and try again.');
        }
        const savedAccount = Boolean(this.state.accountId || this.localAccountContinuity);
        if (savedAccount && this.state.username === username) return { kind: 'login' };
        try {
            const data = await fetchJson('/auth/challenge', { username });
            if (readHeldRegistration()?.username === username) writeHeldRegistration(null);
            return { kind: 'login', challenge: { username, data } };
        } catch (error) {
            // This is the pre-ceremony lookup only, never a failed assertion.
            if (error.status !== 401 || error.code !== 'AUTHENTICATION_FAILED') throw error;
        }
        const held = readHeldRegistration();
        if (held?.username === username && held.registerRequest &&
            (held.previousAccountId || null) === (this.state.accountId || null)) {
            // Retry the exact credential/wrapper after an ambiguous finish.
            // Never create a second credential for this user handle.
            try {
                await this.submitUsernameRegistration(held.registerRequest, { previousAccountId: held.previousAccountId });
            } catch (error) {
                if (isAmbiguousAccountFailure(error)) throw error;
                // A concurrent/lost successful finish can reject its replay.
                // Check for the active account before abandoning the hold.
                try {
                    const data = await fetchJson('/auth/challenge', { username });
                    writeHeldRegistration(null);
                    return { kind: 'login', challenge: { username, data } };
                } catch (lookupError) {
                    if (lookupError.status !== 401 || lookupError.code !== 'AUTHENTICATION_FAILED') throw lookupError;
                }
                writeHeldRegistration(null);
                throw new Error('Your account setup expired. Please try again to create your passkey.');
            }
            writeHeldRegistration(null);
            return { kind: 'login' };
        }
        if (savedAccount) await this.discardUnfinishedLegacyOAuth();
        if (lookupOnly) return { kind: 'register' };
        try {
            await this.prepareAccount(username);
            return { kind: 'register' };
        } catch (error) {
            // Only the initializer's explicit conflict selects login. Network,
            // rate-limit, server, and passkey failures must not change flows.
            if (error.status === 409 && error.code === 'USERNAME_UNAVAILABLE') {
                return { kind: 'login' };
            }
            throw error;
        }
    }

    async submitUsernameRegistration(request, { assertCurrent = () => {}, previousAccountId, masterKey } = {}) {
        if (previousAccountId) {
            const accountId = request.accountId;
            const checkBinding = async () => {
                await this.recoverAbandonedOAuthLocked({ registering: true });
                const saved = await chatDB.getSetting(ACCOUNT_SETTINGS_KEY);
                const marker = await chatDB.getSetting(ACCOUNT_LOGIN_PENDING_KEY);
                if (this.state.accountId !== previousAccountId || saved?.accountId !== previousAccountId ||
                    (marker && (marker.accountId !== accountId || marker.registerFrom !== previousAccountId))) {
                    throw new Error('Account changed in another window. Sign in to continue.');
                }
                assertCurrent();
            };
            let registered = false;
            try {
                await this.switchUsernameBinding({
                    accountId, username: request.username, credentialId: request.credential.id, assertCurrent,
                    checkBinding, pendingMarker: { accountId, registerFrom: previousAccountId },
                    authenticate: async () => {
                        await fetchJson('/auth/register', request);
                        registered = true;
                        // A replay only retains the encrypted wrapper. Leave the pending
                        // marker until sign-in proves the new credential and unwraps it.
                        return masterKey;
                    }
                });
            } catch (error) {
                if (registered) error.accountCreated = true;
                throw error;
            }
            return;
        }
        return withAccountDataLock(async () => {
            assertCurrent();
            await this.recoverAbandonedOAuthLocked({ registering: true });
            await syncService.assertAccountBinding(request.accountId);
            assertCurrent();
            return fetchJson('/auth/register', request);
        });
    }

    /** Prepare a new account ID, challenge, and locally generated master key. */
    async prepareAccount(usernameInput = null) {
        // Clean up any previous pending account
        this.cancelPendingAccount();
        const generation = this.pendingAccountGeneration;

        const username = usernameInput === null
            ? null
            : validateUsername(usernameInput);
        const previousAccountId = this.state.accountId || null;
        const loginGeneration = this.loginGeneration || 0;
        if (username && !previousAccountId && this.localAccountContinuity) {
            throw savedAccountMismatchError(this.state);
        }

        // Request account ID and challenge from server
        const initData = await fetchJson('/auth/init', username ? { username } : {});
        if (generation !== this.pendingAccountGeneration) {
            throw new Error('Account setup was cancelled. Please start again.');
        }

        const accountId = normalizeAccountId(initData.accountId || initData.account_id);
        if (!accountId) {
            throw new Error('Server did not return an account ID.');
        }
        const confirmedUsername = initData.username
            ? validateUsername(initData.username)
            : null;
        if (username && confirmedUsername !== username) {
            throw new Error('Username accounts are not supported by this server yet');
        }

        // Generate master key client-side (never sent to server)
        const masterKey = crypto.getRandomValues(new Uint8Array(32));

        this.pendingAccount = {
            accountId,
            username: confirmedUsername,
            previousAccountId,
            loginGeneration,
            masterKey,
            initData,       // Store server response for passkey registration
            reservedAt: Date.now(),
            credential: null,
            prfBytes: null,
            recoveryCode: null
        };
        if (confirmedUsername) {
            writeHeldRegistration({
                username: confirmedUsername,
                previousAccountId,
                accountId,
                initData,
                at: this.pendingAccount.reservedAt
            });
        }

        return accountId;
    }

    /**
     * Step 2: Register a passkey for the pending account.
     * Uses the challenge from prepareAccount(), creates credential.
     * @returns {Promise<boolean>} True on success
     */
    async registerPasskeyForPreparedAccount() {
        if (!this.pendingAccount) {
            throw new Error('No pending account. Call prepareAccount() first.');
        }
        if (!this.state.passkeySupported) {
            throw new Error('Passkeys are not supported in this browser');
        }

        const pending = this.pendingAccount;
        const { accountId, username, initData } = pending;

        // Build passkey creation options with PRF extension
        // Uses the challenge from the stored initData (from prepareAccount)
        const prfInput = await digestAccountId(accountId);
        if (this.pendingAccount !== pending) return false;
        const publicKey = buildCreationOptions(
            initData,
            accountId,
            prfInput,
            username
        );

        // Trigger passkey creation (user interaction required). Closing the
        // dialog ends the ceremony too (abortPasskeyCeremony), so a sheet the
        // page no longer waits for cannot keep the next attempt busy.
        let credential;
        const ceremony = typeof AbortController === 'function' ? new AbortController() : null;
        this.passkeyCeremony = ceremony;
        try {
            try {
                credential = await navigator.credentials.create(ceremony ? { publicKey, signal: ceremony.signal } : { publicKey });
            } catch (error) {
                if (this.pendingAccount !== pending || ceremony?.signal.aborted) return false;
                // User cancelled or other WebAuthn error - don't clear pending account
                // so they can retry with the same account number
                if (error.name === 'NotAllowedError') {
                    this.state.error = 'Passkey creation was cancelled';
                    this.notify();
                    return false;
                }
                this.state.error = toFriendlyError(error) || 'Passkey creation failed';
                this.notify();
                return false;
            }

            if (this.pendingAccount !== pending || ceremony?.signal.aborted) return false;
            if (!credential) {
                this.state.error = 'Passkey creation failed';
                this.notify();
                return false;
            }

            // Extract PRF output. Some authenticators (security keys, some
            // password managers) only report that PRF is enabled when the passkey
            // is created and give the value on the first use: ask once, locally.
            let prfBytes = getPrfOutput(credential);
            if (!prfBytes && credential.getClientExtensionResults?.()?.prf?.enabled === true) {
                try {
                    const assertion = await navigator.credentials.get({
                        ...(ceremony ? { signal: ceremony.signal } : {}),
                        publicKey: {
                            challenge: crypto.getRandomValues(new Uint8Array(32)),
                            rpId: publicKey.rp?.id || undefined,
                            allowCredentials: [{ id: credential.rawId, type: 'public-key' }],
                            userVerification: 'required',
                            hints: publicKey.hints,
                            timeout: 60000,
                            extensions: { prf: { eval: { first: prfInput } } }
                        }
                    });
                    prfBytes = getPrfOutput(assertion);
                } catch (error) {
                    if (this.pendingAccount !== pending || ceremony?.signal.aborted) return false;
                    this.state.error = error?.name === 'NotAllowedError'
                        ? 'Passkey creation was cancelled'
                        : toFriendlyError(error);
                    this.notify();
                    return false;
                }
                if (this.pendingAccount !== pending || ceremony?.signal.aborted) return false;
            }
            if (!prfBytes) {
                this.state.prfSupported = false;
                this.state.error = 'This passkey storage option doesn’t support account encryption. Choose another option to save your passkey.';
                this.notify();
                return false;
            }
            this.state.prfSupported = true;

            // Store credential for later registration
            pending.credential = credential;
            pending.prfBytes = prfBytes;

            return true;
        } finally {
            if (this.passkeyCeremony === ceremony) this.passkeyCeremony = null;
        }
    }

    /** Generate the retained recovery code for a legacy account-number account. */
    generateRecoveryForPreparedAccount() {
        if (!this.pendingAccount?.masterKey) {
            throw new Error('No pending account with master key.');
        }
        if (this.pendingAccount.username) {
            throw new Error('Username accounts do not use recovery codes.');
        }

        const recoveryCode = generateRecoveryCode();
        this.pendingAccount.recoveryCode = recoveryCode;
        return recoveryCode;
    }

    /**
     * Step 4: Complete account registration with the server.
     * Wraps master key, calls /auth/register, updates state.
     * @returns {Promise<boolean>} True on success
     */
    async completeAccountRegistration() {
        if (!this.pendingAccount) {
            throw new Error('No pending account.');
        }

        const pending = this.pendingAccount;
        const assertCurrent = () => {
            if (this.pendingAccount !== pending || (pending.previousAccountId &&
                pending.loginGeneration !== (this.loginGeneration || 0))) {
                throw new Error('Account setup was cancelled. Please start again.');
            }
        };
        const {
            accountId,
            username,
            masterKey,
            credential,
            prfBytes,
            recoveryCode
        } = pending;

        if (!credential || !prfBytes) {
            throw new Error('Passkey not registered. Call registerPasskeyForPreparedAccount() first.');
        }
        if (!username && !recoveryCode) {
            throw new Error('Recovery code not generated. Call generateRecoveryForPreparedAccount() first.');
        }

        // Wrap master key with passkey PRF
        const prfKey = await importAesKey(prfBytes);
        const wrappedPasskey = encodeWrappedKey(
            await encryptBytes(prfKey, masterKey)
        );

        let wrappedRecovery = null;
        let recoveryCodeHash = null;
        if (!username) {
            // Recovery remains available only to legacy account-number users.
            const recoverySalt = crypto.getRandomValues(new Uint8Array(16));
            const recoveryKey = await deriveRecoveryKey(recoveryCode, recoverySalt);
            const recoveryPayload = await encryptBytes(recoveryKey, masterKey);
            wrappedRecovery = encodeWrappedKey({
                ...recoveryPayload,
                salt: bytesToBase64(recoverySalt)
            });
            recoveryCodeHash = await computeRecoveryCodeHash(recoveryCode, accountId);
        }

        // Register with server
        assertCurrent();
        const registerRequest = {
            accountId,
            username: username || undefined,
            credential: credentialToJSON(credential),
            wrappedKeyPasskey: wrappedPasskey,
            wrappedKeyRecovery: wrappedRecovery || undefined,
            recoveryCodeHash: recoveryCodeHash || undefined
        };
        if (username) {
            // Only the encrypted wrapper and public WebAuthn response persist;
            // never the master key or PRF bytes. Persist before the request.
            const held = { username, accountId, previousAccountId: pending.previousAccountId, initData: pending.initData,
                at: pending.reservedAt, registerRequest };
            writeHeldRegistration(held);
            const persisted = readHeldRegistration();
            if (persisted?.accountId !== accountId || JSON.stringify(persisted.registerRequest) !== JSON.stringify(registerRequest)) {
                throw new Error('Allow this site to save account setup, then try again.');
            }
        }
        if (username) {
            await this.submitUsernameRegistration(registerRequest, {
                previousAccountId: pending.previousAccountId, masterKey, assertCurrent
            });
            if (pending.previousAccountId) {
                writeHeldRegistration(null);
                this.pendingAccount = null;
                this.updateStatus();
                this.notify();
                return true;
            }
        } else {
            await fetchJson('/auth/register', registerRequest);
        }
        if (username) writeHeldRegistration(null);
        assertCurrent();
        const sessionVerified = await sessionService.doesSessionExist();
        assertCurrent();
        if (username && !sessionVerified) {
            // The account exists, but this browser kept no session (cookies
            // blocked for the site). Saying "created" here would leave a
            // signed-out page that looks signed in.
            const error = new Error('Your account was created, but this browser didn\u2019t keep you signed in. Allow cookies for this site, then sign in with your passkey.');
            error.code = 'SESSION_NOT_ESTABLISHED';
            error.accountCreated = true;
            throw error;
        }

        // Success - update state
        this.masterKey = masterKey;
        this.recoveryPayload = wrappedRecovery;
        this.state.accountId = accountId;
        this.state.username = username || null;
        this.state.credentialId = credential.id;
        this.state.encryptionMode = 'LEGACY_PASSKEY';
        this.state.recoveryConfirmed = !username;
        this.state.recoveryCode = null;

        this.state.sessionVerified = sessionVerified;
        
        // Clear pending account (don't zero masterKey since we're using it)
        this.pendingAccount = null;

        await this.persistSettings();
        // Persist only after account settings bind the bundle to this account.
        if (await this.persistMasterKey(masterKey, this.state.accountId, { authenticated: true }) === false) {
            throw new Error('Account changed in another window. Sign in to continue.');
        }
        this.updateStatus();
        this.notify();

        // Initialize and enable sync for new account
        await this.initializeSync(true);
        this.broadcastAccountReady(accountId);

        return true;
    }

    /**
     * Initialize sync service after login/unlock.
     * @param {boolean} enableForNewAccount - If true, enables sync (for new accounts)
     * @param {{awaitInitialSync?: boolean, throwOnFailure?: boolean}} options
     *   Recovery callers can await the first sync and observe failures so they can
     *   retry. Startup callers keep the historical fire-and-forget behavior.
     */
    initializeSync(enableForNewAccount = false, options = {}) {
        this.syncInitializationReconnect = chatDB?.reconnectCount || 0;
        const run = this.runSyncInitialization(enableForNewAccount, options);
        this.syncInitializationInFlight = run;
        run.catch(() => {}).finally(() => {
            if (this.syncInitializationInFlight === run) this.syncInitializationInFlight = null;
        });
        return run;
    }

    async runSyncInitialization(
        enableForNewAccount = false,
        { awaitInitialSync = false, throwOnFailure = false } = {}
    ) {
        const initializationGeneration = ++this.syncInitializationGeneration;
        const expectedAccountId = this.state.accountId;
        const assertInitializationCurrent = () => {
            if (
                this.syncInitializationGeneration !== initializationGeneration ||
                this.state.accountId !== expectedAccountId ||
                this.state.sessionVerified !== true
            ) {
                const error = new Error('Account changed while encrypted sync was starting');
                error.code = 'ACCOUNT_SYNC_CONTEXT_CHANGED';
                throw error;
            }
        };
        let accountScopeActivated = false;
        if (this.state.ticketSyncReady || this.state.ticketSyncFailed) {
            this.state.ticketSyncReady = false;
            this.state.ticketSyncFailed = false;
            this.notify();
        }
        try {
            // Set credentials on sync service (avoids circular dependency)
            const keyMaterial = this.getSyncKeyMaterial();
            
            if (!keyMaterial || !this.state.sessionVerified) {
                const error = new Error('Cannot initialize sync without credentials');
                error.code = 'ACCOUNT_SYNC_CREDENTIALS_UNAVAILABLE';
                throw error;
            }
            assertInitializationCurrent();

            await syncService.activateAccountScope(this.state.accountId, {
                // Match the legacy account flow: creating an account from a
                // device with an existing wallet adopts that wallet. Returning
                // accounts adopt only when local continuity proves ownership.
                adoptUnscoped: enableForNewAccount ||
                    this.localAccountContinuity,
                checkBinding: true
            });
            assertInitializationCurrent();
            accountScopeActivated = true;
            if (this.state.accountScopeReady !== true) {
                this.state.accountScopeReady = true;
                this.notify();
            }
            this.localAccountContinuity = true;
            syncService.setCredentials(
                keyMaterial,
                this.state.accountId,
                {
                    identityBacked: !!(
                        this.state.googleLinked || this.state.appleLinked ||
                        this.state.username ||
                        ['PRF', 'PRF_PENDING', 'LEGACY_SSO'].includes(
                            this.state.encryptionMode
                        )
                    )
                }
            );
            await syncService.init();
            assertInitializationCurrent();
            
            // Sync is automatically enabled when credentials are set
            // Start sync immediately
            const syncAccountId = this.state.accountId;
            const initialSync = syncService.sync().then(result => {
                assertInitializationCurrent();
                if (result?.success !== true) {
                    const error = new Error('Initial encrypted sync did not complete');
                    error.code = 'ACCOUNT_INITIAL_SYNC_FAILED';
                    error.cause = result?.error || null;
                    throw error;
                }
                if (
                    this.state.accountId === syncAccountId &&
                    this.state.sessionVerified === true &&
                    this.state.accountScopeReady === true &&
                    this.state.ticketSyncReady !== true
                ) {
                    this.state.ticketSyncReady = true;
                    this.notify();
                }
            });
            syncService.startPeriodicSync();
            if (awaitInitialSync) {
                await initialSync;
            } else {
                void initialSync.catch(err => {
                    console.warn('[AccountService] Initial sync failed:', err);
                    if (this.syncInitializationGeneration !== initializationGeneration
                        || this.state.accountId !== expectedAccountId || this.state.ticketSyncReady) return;
                    this.state.ticketSyncFailed = true;
                    this.notify();
                });
            }
            return true;
        } catch (error) {
            console.warn('[AccountService] Failed to initialize sync:', error);
            if (throwOnFailure) throw error;
            return false;
        } finally {
            if (
                this.syncInitializationGeneration === initializationGeneration &&
                this.state.accountId === expectedAccountId &&
                this.state.sessionVerified === true &&
                this.state.accountScopeReady !== accountScopeActivated
            ) {
                this.state.accountScopeReady = accountScopeActivated;
                this.notify();
            }
        }
    }

    /**
     * Cancel pending account creation and cleanup.
     * Zeros out the master key for security.
     */
    /** End a passkey sheet the page no longer waits for (the dialog closed). */
    abortPasskeyCeremony() {
        const ceremony = this.passkeyCeremony;
        this.passkeyCeremony = null;
        try { ceremony?.abort(); } catch { /* already settled */ }
    }

    /** When the pending username reservation was made (ms), for holds. */
    getPendingReservedAt() {
        return this.pendingAccount?.reservedAt || null;
    }

    /**
     * Pick up this browser's own reservation of `usernameInput` after the page
     * was reloaded or left: the server still holds the name (and its
     * challenge) for about a minute and would refuse a new reservation.
     * Returns { username, accountId, at } and makes it the pending account,
     * or null when there is nothing usable to resume.
     */
    resumeHeldRegistration(usernameInput) {
        const saved = readHeldRegistration();
        if (!saved || saved.registerRequest) return null;
        let username;
        try {
            username = validateUsername(usernameInput);
        } catch {
            return null;
        }
        const accountId = normalizeAccountId(saved.accountId);
        const fresh = Number.isFinite(saved.at) && Date.now() - saved.at < HELD_REGISTRATION_MS;
        if (!fresh || !accountId || !saved.initData) {
            writeHeldRegistration(null);
            return null;
        }
        if (saved.username !== username || (this.state.accountId || null) !== (saved.previousAccountId || null) ||
            (!this.state.accountId && this.localAccountContinuity)) return null;
        this.cancelPendingAccount();
        this.pendingAccount = {
            accountId,
            username,
            masterKey: crypto.getRandomValues(new Uint8Array(32)),
            previousAccountId: saved.previousAccountId || null,
            loginGeneration: this.loginGeneration || 0,
            initData: saved.initData,
            reservedAt: saved.at,
            credential: null,
            prfBytes: null,
            recoveryCode: null
        };
        return { username, accountId, at: saved.at };
    }

    /** The server refused this reservation: nothing to resume. */
    forgetHeldRegistration() {
        writeHeldRegistration(null);
    }

    cancelPendingAccount() {
        this.pendingAccountGeneration += 1;
        if (this.pendingAccount?.masterKey) {
            this.pendingAccount.masterKey.fill(0);
        }
        this.pendingAccount = null;
    }

    /**
     * Check if there's a pending account in progress.
     * @returns {boolean}
     */
    hasPendingAccount() {
        return this.pendingAccount !== null;
    }

    /**
     * Get the pending account ID (for display during creation flow).
     * @returns {string|null}
     */
    getPendingAccountId() {
        return this.pendingAccount?.accountId || null;
    }

    getPendingUsername() {
        return this.pendingAccount?.username || null;
    }

    // =========================================================================
    // Google OAuth Authentication
    // =========================================================================

    /** Serialize the cookie exchange with account data writers. Until the new
     * identity is saved atomically, a durable marker blocks the previous keys. */
    async completeBrowserOAuthSession(provider, token, { isCurrent, onStarted }) {
        return withAccountDataLock(async () => {
            if (!isCurrent()) throw new Error('Account changed while signing in. Please try again.');
            await chatDB.saveSetting(ACCOUNT_LOGIN_PENDING_KEY, { provider });
            if (!isCurrent()) throw new Error('Account changed while signing in. Please try again.');
            onStarted();
            ++this.syncInitializationGeneration;
            syncService.clearCredentials();
            this.setState({ sessionVerified: false, accountScopeReady: false, ticketSyncReady: false });
            storageEvents.init();
            storageEvents.broadcast(ACCOUNT_LOGIN_EVENT, { provider });
            const session = await bootstrapOAuthSession(provider, token);
            if (!isCurrent()) throw new Error('Account changed while signing in. Please try again.');
            const accountId = normalizeAccountId(session.accountId);
            if (!accountId || oauthSessionNeedsEmailRefresh(session)) {
                throw new Error(`${getOAuthProvider(provider).label} sign-in could not be confirmed. Please try again.`);
            }
            const saved = await chatDB.getSetting(ACCOUNT_SETTINGS_KEY);
            if (!isCurrent()) throw new Error('Account changed while signing in. Please try again.');
            const sameAccount = saved?.accountId === accountId;
            const settings = {
                ...(sameAccount ? saved : {}), accountId, username: null,
                credentialId: sameAccount ? saved.credentialId || null : null,
                encryptionCredentialId: sameAccount ? saved.encryptionCredentialId || null : null,
                encryptionMode: session.encryptionMode || (sameAccount ? inferPersistedEncryptionMode(saved) : null),
                recoveryConfirmed: sameAccount && Boolean(saved.recoveryConfirmed),
                googleLinked: provider === 'google', appleLinked: provider === 'apple', lastOAuthProvider: provider, oauthEmail: session.email || null,
                updatedAt: Date.now()
            };
            // Keep a new browser identity provisional until its passkey unlocks.
            // The durable marker fences shared-cookie users, including after reload.
            const attempt = sameAccount ? null : { id: crypto.randomUUID(), accountId };
            storeOAuthAttemptId(attempt?.id);
            if (attempt) {
                attempt.release = await claimOAuthAttempt(attempt.id);
                try {
                    await chatDB.updateSettings([{
                        key: ACCOUNT_LOGIN_PENDING_KEY,
                        value: { provider, attemptId: attempt.id, ownerLock: Boolean(attempt.release) }
                    }], [ACCOUNT_KEY_BUNDLE, ACCOUNT_MASTER_CRYPTO_KEY,
                        ACCOUNT_MASTER_KEY_BYTES, ACCOUNT_SYNC_DERIVATION_KEY, ACCOUNT_SYNC_ID_KEY]);
                } catch (error) {
                    attempt.release?.();
                    throw error;
                }
            } else {
                await chatDB.updateSettings([{ key: ACCOUNT_SETTINGS_KEY, value: settings }], [ACCOUNT_LOGIN_PENDING_KEY]);
            }
            this.pendingBrowserOAuth?.release?.();
            this.pendingBrowserOAuth = attempt;
            if (!isCurrent()) throw new Error('Account changed while signing in. Please try again.');
            if (this.state.accountId !== accountId) {
                this.masterKey?.fill(0);
                this.masterKey = this.cryptoKey = this.syncDerivationKey = this.syncIdKey = null;
                this.keyringWrappers = [];
                this.recoveryPayload = null;
            }
            this.localAccountContinuity = sameAccount;
            this.state.recoveryConfirmed = settings.recoveryConfirmed;
            this.state.recoveryCode = null;
            this.state.recoveryRequired = false;
            this.state.encryptionMode = settings.encryptionMode;
            this.state.username = null;
            this.state.credentialId = settings.credentialId;
            this.state.encryptionCredentialId = settings.encryptionCredentialId;
            return session;
        });
    }

    /** Older builds saved a PRF_PENDING identity before its first passkey.
     * Release it only on explicit registration and with no evidence of use. */
    async discardUnfinishedLegacyOAuth() {
        const accountId = this.state.accountId;
        if (!accountId || this.state.encryptionMode !== 'PRF_PENDING' || this.cryptoKey) return false;
        const attempt = await withAccountDataLock(async () => {
            const saved = await chatDB.getSetting(ACCOUNT_SETTINGS_KEY);
            if (this.state.accountId !== accountId || saved?.accountId !== accountId ||
                saved.encryptionMode !== 'PRF_PENDING' || !(saved.googleLinked || saved.appleLinked) ||
                saved.username || saved.credentialId || saved.encryptionCredentialId ||
                saved.recoveryConfirmed) return null;
            const evidence = await Promise.all([ACCOUNT_LOGIN_PENDING_KEY, ACCOUNT_KEY_BUNDLE,
                ACCOUNT_MASTER_CRYPTO_KEY, ACCOUNT_MASTER_KEY_BYTES, ACCOUNT_SYNC_DERIVATION_KEY,
                ACCOUNT_SYNC_ID_KEY, SYNC_ACCOUNT_SCOPE_SETTING].map(key => chatDB.getSetting(key)));
            if (evidence.some(Boolean)) return null;
            const attempt = { id: crypto.randomUUID(), accountId };
            storeOAuthAttemptId(attempt.id);
            await chatDB.updateSettings([{ key: ACCOUNT_LOGIN_PENDING_KEY,
                value: { attemptId: attempt.id } }], [ACCOUNT_SETTINGS_KEY]);
            this.pendingBrowserOAuth = attempt;
            return attempt;
        });
        return attempt ? this.cancelBrowserOAuthAttempt(attempt) : false;
    }

    async assertOAuthAttemptBinding(accountId, attempt) {
        if (attempt) {
            const pending = await chatDB.getSetting(ACCOUNT_LOGIN_PENDING_KEY);
            if (this.pendingBrowserOAuth !== attempt || attempt.accountId !== accountId ||
                pending?.attemptId !== attempt.id) throw new Error('Account changed while signing in. Please try again.');
        } else {
            await syncService.assertAccountBinding(accountId);
        }
    }

    // Caller holds the account data lock across ownership, revocation and cleanup.
    async recoverAbandonedOAuthLocked({ registering = false } = {}) {
        if (this.pendingBrowserOAuth) return;
        const marker = await chatDB.getSetting(ACCOUNT_LOGIN_PENDING_KEY);
        if (!marker?.attemptId) return;
        const attempt = { id: marker.attemptId };
        if (marker.ownerLock) {
            attempt.release = await claimOAuthAttempt(attempt.id);
            if (!attempt.release) return; // another document still owns the prompt
        } else if (readOAuthAttemptId() !== attempt.id) {
            // Older clients have no liveness signal. Only an explicit, signed
            // registration in a browser with no remembered account may switch.
            if (!registering || (await chatDB.getSetting(ACCOUNT_SETTINGS_KEY))?.accountId) return;
        }
        this.pendingBrowserOAuth = attempt;
        storeOAuthAttemptId(attempt.id);
        await this.cancelBrowserOAuthAttemptLocked(attempt);
    }

    async cancelBrowserOAuthAttempt(attempt = this.pendingBrowserOAuth) {
        if (!attempt) return false;
        return withAccountDataLock(() => this.cancelBrowserOAuthAttemptLocked(attempt));
    }

    async cancelBrowserOAuthAttemptLocked(attempt) {
        if (this.pendingBrowserOAuth !== attempt) return false;
        const pending = await chatDB.getSetting(ACCOUNT_LOGIN_PENDING_KEY);
        if (pending?.attemptId !== attempt.id) {
            attempt.release?.();
            this.pendingBrowserOAuth = null;
            storeOAuthAttemptId(null);
            return false;
        }
        const saved = await chatDB.getSetting(ACCOUNT_SETTINGS_KEY);
        this.abortPasskeyCeremony();
        // If revocation fails, keep the marker. No cached keys may be
        // restored against a cookie whose identity is uncertain.
        try {
            await sessionService.signOut();
        } catch {
            this.setState({ busy: false, action: null,
                error: 'Could not end the previous sign-in. Check your connection and try again.' });
            return false;
        }
        await chatDB.updateSettings([], [ACCOUNT_LOGIN_PENDING_KEY]);
        attempt.release?.();
        this.pendingBrowserOAuth = null;
        storeOAuthAttemptId(null);
        this.lock({ accountChanged: true });
        this.resetSavedAccountState();
        if (saved?.accountId) this.restoreSavedIdentity(saved);
        syncService.setLocalAccountScope(saved?.accountId || null);
        this.setState({ busy: false, action: null, error: null, accountHandoffPending: false });
        return true;
    }

    /** Complete a landing-page token without a second popup, or start a new
     * popup from the click. Ordinary Google login may switch accounts. */
    async authenticateWithOAuth(provider, { link = false, completionToken = null } = {}) {
        const providerConfig = getOAuthProvider(provider);
        if (provider === 'apple' && !appleWebSignInAvailable()) {
            this.setError('Apple sign-in is unavailable here.');
            return null;
        }
        const isDesktopOAuth = window.electronAPI?.isElectron === true;
        const handoffToken = !isDesktopOAuth && !link && completionToken
            ? String(completionToken)
            : null;
        if (this.state.busy) {
            this.setError('Could not finish signing in. Another sign-in is in progress. Please try again.');
            return null;
        }
        if (link) {
            this.setError(
                `${providerConfig.label} uses a separate privacy partition and cannot be connected to an existing OA account`
            );
            return null;
        }
        if (link && !this.state.accountId) {
            this.setError(
                `Sign in to your OA account before connecting ${providerConfig.label}`
            );
            return null;
        }

        // Open synchronously from the click handler so popup blockers allow it,
        // before the optional asynchronous passkey step-up.
        let popup = null;
        if (!isDesktopOAuth && !handoffToken) {
            popup = window.open(
                '',
                `oa-${provider}-auth`,
                'popup,width=600,height=720'
            );
            if (!popup) {
                this.setError(`Allow popups to continue with ${providerConfig.label}`);
                return null;
            }
            popup.document.title = `Connecting to ${providerConfig.label}...`;
            popup.document.body.textContent = `Connecting to ${providerConfig.label}...`;
        }

        if (link) {
            if (this.state.status !== 'unlocked') {
                popup?.close();
                this.setError('Unlock your encrypted data before connecting another sign-in method');
                return null;
            }
        }

        const oauthOperation = {};
        this.oauthLoginOperation = oauthOperation;
        const authGeneration = this.loginGeneration || 0;
        const isCurrent = () => (this.loginGeneration || 0) === authGeneration;
        let exchangeStarted = false;
        const exchange = token => this.completeBrowserOAuthSession(provider, token, {
            isCurrent, onStarted: () => { exchangeStarted = true; }
        });
        const previousAccountId = this.state.accountId;
        const previousCredentialId = this.state.credentialId;
        const previousEncryptionCredentialId =
            this.state.encryptionCredentialId;
        const previousProviderLinked = this.state[`${provider}Linked`];
        const previousOAuthProvider = this.state.oauthProvider;
        const previousOAuthEmail = this.state.oauthEmail;
        const syncSuspended = !link && !!previousAccountId;

        this.setState({
            busy: true,
            action: link ? `${provider}_link` : `${provider}_login`,
            accountScopeReady: link ? this.state.accountScopeReady : false,
            error: null,
            oauthProvider: provider,
            oauthSetupRequired: false,
            oauthRecoveryRequired: false,
            oauthKeyringRequired: false,
            oauthLegacyPasskeyRequired: false
        });

        try {
            if (syncSuspended) {
                syncService.clearCredentials();
                await syncService.deactivateAccountScope(previousAccountId);
                await syncService.clearAll();
                if (!isCurrent()) return null;
            }
            let session;
            if (isDesktopOAuth) {
                session = await bootstrapDesktopOAuthSession(
                    provider,
                    previousAccountId
                );
            } else if (handoffToken) {
                session = await exchange(handoffToken);
            } else {
                popup.document.title = `Connecting to ${providerConfig.label}...`;
                popup.document.body.textContent = `Connecting to ${providerConfig.label}...`;

                const startData = await fetchJson(`/auth/${provider}/start`, {
                    mode: link ? 'link' : 'login',
                    returnOrigin: window.location.origin
                });
                if (!startData.authorizationUrl) {
                    throw new Error(
                        `${providerConfig.label} authorization URL was missing`
                    );
                }

                const completionToken = await waitForOAuthPopup(popup, provider, {
                    authorizationUrl: startData.authorizationUrl
                });
                session = await exchange(completionToken);
            }
            if (!isCurrent()) return null;
            const accountId = normalizeAccountId(session.accountId);
            if (!accountId) {
                throw new Error(
                    `${providerConfig.label} session did not include an OA account`
                );
            }
            if (oauthSessionNeedsEmailRefresh(session)) {
                throw new Error(
                    `Continue with ${providerConfig.label} again so OA can label your encryption passkey`
                );
            }
            if (isDesktopOAuth && !link && previousAccountId && accountId !== previousAccountId) {
                throw new Error(
                    `This ${providerConfig.label} login belongs to a different OA account. ` +
                    'Log out locally before switching accounts.'
                );
            }

            if (link) {
                if (accountId !== this.state.accountId) {
                    throw new Error(
                        `${providerConfig.label} was connected to a different OA account`
                    );
                }
                this.state[`${provider}Linked`] = true;
                this.state.oauthProvider = provider;
                this.state.busy = false;
                this.state.action = null;
                this.state.sessionVerified = true;
                await this.persistSettings({ onlyIfCurrent: !isDesktopOAuth });
                if (!isCurrent()) return null;
                this.state.busy = false;
                this.state.action = null;
                this.updateStatus();
                this.notify();
                return { status: 'linked', accountId };
            }

            this.state.accountId = accountId;
            this.state.googleLinked = provider === 'google';
            this.state.appleLinked = provider === 'apple';
            this.state.oauthProvider = provider;
            this.state.oauthEmail = session.email || null;
            this.state.encryptionMode = session.encryptionMode ||
                this.state.encryptionMode;
            this.state.sessionVerified = true;
            this.state.error = null;

            const localSettings = await chatDB.getSetting(ACCOUNT_SETTINGS_KEY);
            if (!isCurrent()) return null;
            if (isDesktopOAuth) this.localAccountContinuity =
                localSettings?.accountId === accountId;
            const hasLocalKey =
                this.state.encryptionMode !== 'LEGACY_SSO' &&
                localSettings?.accountId === accountId
                ? await this.loadMasterKey()
                : false;
            if (!isCurrent()) return null;
            if (hasLocalKey) {
                this.state.credentialId = localSettings?.credentialId || null;
                this.state.encryptionCredentialId =
                    localSettings?.encryptionCredentialId || null;
                this.state.encryptionMode =
                    session.encryptionMode ||
                    inferPersistedEncryptionMode(localSettings);
                this.state.recoveryConfirmed = !!localSettings?.recoveryConfirmed;
                this.state.oauthSetupRequired = false;
                this.state.oauthRecoveryRequired = false;
                this.state.oauthKeyringRequired = false;
                this.state.oauthLegacyPasskeyRequired = false;
                await this.persistSettings({ onlyIfCurrent: !isDesktopOAuth });
                if (!isCurrent()) return null;
                this.updateStatus();
                this.notify();
                await this.initializeSync(false);
                if (!isCurrent()) return null;
                this.setState({ busy: false, action: null });
                this.broadcastAccountReady(accountId);
                return { status: 'unlocked', accountId };
            }

            await this.clearPersistedMasterKey(accountId, { isCurrent });
            if (!isCurrent()) return null;
            this.state.credentialId = null;
            this.state.encryptionCredentialId = null;
            const keyring = await this.fetchOAuthKeyring();
            if (!isCurrent()) return null;
            const mode = keyring.encryptionMode;
            const desktopPasskey = isDesktopOAuth
                ? session.desktopPasskey
                : null;

            if (mode === 'PRF') {
                if (desktopPasskey?.operation === 'get') {
                    try {
                        const { credentialId, masterKey } =
                            await unlockEncryptionKeyringFromPrf(
                                this.keyringWrappers,
                                desktopPasskey.credentialId,
                                desktopPasskey.prf
                            );
                        if (!await this.finishOAuthKeyUnlock(masterKey, credentialId)) {
                            return null;
                        }
                        return { status: 'unlocked', accountId };
                    } catch {
                        // Fall back to the existing explicit passkey control.
                    }
                }
                this.state.oauthKeyringRequired = true;
                await this.persistSettings({ onlyIfCurrent: !isDesktopOAuth });
                if (!isCurrent()) return null;
                this.state.busy = false;
                this.state.action = null;
                this.updateStatus();
                this.notify();
                return { status: 'keyring_unlock', accountId };
            }

            if (mode === 'LEGACY_PASSKEY') {
                this.state.oauthLegacyPasskeyRequired = true;
                await this.persistSettings({ onlyIfCurrent: !isDesktopOAuth });
                if (!isCurrent()) return null;
                this.state.busy = false;
                this.state.action = null;
                this.updateStatus();
                this.notify();
                return { status: 'legacy_passkey', accountId };
            }

            if (mode === 'LEGACY_SSO') {
                // One-time compatibility path for SSO accounts created before
                // encryption passkeys. Recovery is not used by new accounts.
                this.state.oauthSetupRequired = false;
                this.state.oauthRecoveryRequired = true;
                this.state.oauthKeyringRequired = false;
                await this.persistSettings({ onlyIfCurrent: !isDesktopOAuth });
                if (!isCurrent()) return null;
                this.state.busy = false;
                this.state.action = null;
                this.updateStatus();
                this.notify();
                return { status: 'migration', accountId };
            }

            if (desktopPasskey?.operation === 'create') {
                const masterKey = crypto.getRandomValues(new Uint8Array(32));
                let wrapper = null;
                try {
                    wrapper = await createEncryptionKeyWrapperFromPrf(
                        masterKey,
                        desktopPasskey.credentialId,
                        desktopPasskey.prf
                    );
                    await fetchJson('/auth/keyring', wrapper);
                } catch {
                    // A stale/raced context falls back to the ordinary setup UI.
                    masterKey.fill(0);
                    wrapper = null;
                }
                if (wrapper) {
                    this.keyringWrappers = [wrapper];
                    // The server now owns this wrapper. If local persistence or
                    // sync fails, surface that failure instead of incorrectly
                    // offering to create a second keyring.
                    const unlocked = await this.finishOAuthKeyUnlock(
                        masterKey,
                        wrapper.credentialId,
                        { newAccount: true }
                    );
                    if (!unlocked) return null;
                    return { status: 'unlocked', accountId, newAccount: true };
                }
            }

            this.state.oauthSetupRequired = true;
            await this.persistSettings({ onlyIfCurrent: !isDesktopOAuth });
            if (!isCurrent()) return null;
            this.state.busy = false;
            this.state.action = null;
            this.updateStatus();
            this.notify();
            return { status: 'keyring_setup', accountId };
        } catch (error) {
            try {
                popup?.close();
            } catch (closeError) {
                // Ignore popup cleanup failures.
            }
            if (!isCurrent()) return null;
            if (exchangeStarted) {
                // An uncertain exchange must never restore old keys against new
                // cookies. Its marker remains until a later successful sign-in.
                this.lock({ accountChanged: true });
                this.setState({ busy: false, action: null,
                    oauthSetupRequired: false, oauthRecoveryRequired: false,
                    oauthKeyringRequired: false, oauthLegacyPasskeyRequired: false,
                    error: toFriendlyOAuthError(error, provider) });
                return null;
            }
            const restorePreviousAccount = !link &&
                this.state.accountId &&
                this.state.accountId !== previousAccountId &&
                !this.getSyncKeyMaterial();
            let previousSessionRestored = false;
            if (syncSuspended && this.getSyncKeyMaterial()) {
                previousSessionRestored = await sessionService.verifySession()
                    .catch(() => false);
                if (!isCurrent()) return null;
            }
            this.setState({
                accountId: restorePreviousAccount ? previousAccountId : this.state.accountId,
                credentialId: restorePreviousAccount
                    ? previousCredentialId
                    : this.state.credentialId,
                encryptionCredentialId: restorePreviousAccount
                    ? previousEncryptionCredentialId
                    : this.state.encryptionCredentialId,
                [`${provider}Linked`]: restorePreviousAccount
                    ? previousProviderLinked
                    : this.state[`${provider}Linked`],
                oauthProvider: restorePreviousAccount
                    ? previousOAuthProvider
                    : this.state.oauthProvider,
                oauthEmail: restorePreviousAccount
                    ? previousOAuthEmail
                    : this.state.oauthEmail,
                sessionVerified: syncSuspended
                    ? previousSessionRestored
                    : restorePreviousAccount
                        ? false
                        : this.state.sessionVerified,
                busy: false,
                action: null,
                oauthSetupRequired: false,
                oauthRecoveryRequired: false,
                oauthKeyringRequired: false,
                oauthLegacyPasskeyRequired: false,
                error: toFriendlyOAuthError(error, provider)
            });
            if (
                syncSuspended &&
                this.getSyncKeyMaterial() &&
                previousSessionRestored
            ) {
                await this.initializeSync(false);
            }
            return null;
        } finally {
            // A cross-tab handoff cancels this operation without running its
            // normal success/error UI. Relinquish only this operation's busy
            // state, never a newer sign-in's state.
            if (this.oauthLoginOperation === oauthOperation) {
                this.oauthLoginOperation = null;
                if (!isCurrent() && this.state.action === `${provider}_login`) {
                    this.setState({ busy: false, action: null });
                }
            }
        }
    }

    authenticateWithGoogle(options = {}) {
        return this.authenticateWithOAuth('google', options);
    }

    async finishOAuthKeyUnlock(masterKey, credentialId, {
        newAccount = false,
        expectedAccountId = this.state.accountId,
        unlockGeneration = this.syncInitializationGeneration
    } = {}) {
        const unlockIsCurrent = () => (
            this.syncInitializationGeneration === unlockGeneration &&
            this.state.accountId === expectedAccountId &&
            this.state.sessionVerified === true
        );
        try {
            if (!unlockIsCurrent()) return false;
            try {
                const persisted = await this.persistMasterKey(
                    masterKey,
                    expectedAccountId,
                    { isCurrent: unlockIsCurrent, authenticated: true }
                );
                if (persisted === false) return false;
            } catch (cause) {
                const error = new Error(
                    'The passkey worked, but this browser could not save the encrypted data key. Try again.'
                );
                error.name = 'AccountKeyPersistError';
                error.code = 'ACCOUNT_KEY_PERSIST_FAILED';
                error.cause = cause;
                throw error;
            }
        } finally {
            masterKey.fill(0);
        }
        if (!unlockIsCurrent()) return false;
        this.masterKey = null;
        this.state.encryptionCredentialId = credentialId;
        this.state.encryptionMode = 'PRF';
        this.state.recoveryConfirmed = false;
        this.state.oauthSetupRequired = false;
        this.state.oauthRecoveryRequired = false;
        this.state.oauthKeyringRequired = false;
        this.state.oauthLegacyPasskeyRequired = false;
        this.state.sessionVerified = true;
        this.state.busy = false;
        this.state.action = null;
        this.state.error = null;
        await this.persistSettings();
        if (!unlockIsCurrent()) return false;
        this.updateStatus();
        this.notify();
        const expectedInitializationGeneration =
            this.syncInitializationGeneration + 1;
        try {
            await this.initializeSync(newAccount, {
                awaitInitialSync: true,
                throwOnFailure: true
            });
        } catch (error) {
            console.warn(
                '[Account] Encrypted data unlocked; initial restoration deferred:',
                String(error?.code || error?.name || 'UNKNOWN')
            );
            // The durable key is already saved. Keep the account unlocked and
            // retry restoration instead of presenting this as a passkey error.
            // A lock, logout, account switch, or newer initialization cancels
            // this retry before it can touch the replacement account scope.
            if (
                this.syncInitializationGeneration !== expectedInitializationGeneration ||
                this.state.accountId !== expectedAccountId ||
                this.state.sessionVerified !== true
            ) return false;
            setTimeout(() => {
                if (
                    this.syncInitializationGeneration !== expectedInitializationGeneration ||
                    this.state.accountId !== expectedAccountId ||
                    this.state.sessionVerified !== true
                ) return;
                void this.initializeSync(newAccount, {
                    awaitInitialSync: true,
                    throwOnFailure: true
                }).then(() => this.broadcastAccountReady(expectedAccountId)).catch(retryError => {
                    console.warn(
                        '[Account] Encrypted data restoration retry paused:',
                        String(retryError?.code || retryError?.name || 'UNKNOWN')
                    );
                });
            }, 1000);
        }
        if (
            this.syncInitializationGeneration !== expectedInitializationGeneration ||
            this.state.accountId !== expectedAccountId ||
            this.state.sessionVerified !== true
        ) return false;
        this.broadcastAccountReady(expectedAccountId);
        return true;
    }

    encryptionPasskeyLabel() {
        return this.state.oauthEmail || (this.state.oauthProvider === 'apple' ? `OA account ${this.state.accountId}` : null);
    }

    async setupOAuthKeyring() {
        if (!this.state.accountId || !this.state.sessionVerified) {
            this.setError('Sign in before creating an encryption passkey');
            return false;
        }
        this.setState({
            busy: true,
            action: `${this.state.oauthProvider || 'oauth'}_key_setup`,
            error: null
        });
        const attempt = this.pendingBrowserOAuth;
        const accountId = this.state.accountId;
        const ceremony = new AbortController();
        this.passkeyCeremony = ceremony;
        const operation = {};
        this.oauthSetupOperation = operation;
        const masterKey = crypto.getRandomValues(new Uint8Array(32));
        try {
            const wrapper = await createEncryptionKeyWrapper(
                masterKey,
                this.encryptionPasskeyLabel(),
                this.keyringWrappers.map(item => item.credentialId), { signal: ceremony.signal }
            );
            if (ceremony.signal.aborted) return false;
            await withAccountDataLock(async () => {
                await this.assertOAuthAttemptBinding(accountId, attempt);
                if (ceremony.signal.aborted) return;
                await fetchJson('/auth/keyring', wrapper);
            });
            if (ceremony.signal.aborted) return false;
            this.keyringWrappers = [...this.keyringWrappers, wrapper];
            const unlocked = await this.finishOAuthKeyUnlock(masterKey, wrapper.credentialId, {
                newAccount: true
            });
            if (!unlocked) return false;
            return true;
        } catch (error) {
            if (ceremony.signal.aborted) return false;
            if (attempt && ['NotAllowedError', 'AbortError'].includes(error?.name)) {
                await this.cancelBrowserOAuthAttempt(attempt);
                return false;
            }
            if (error?.status === 409) {
                try {
                    const keyring = await this.fetchOAuthKeyring();
                    if (this.keyringWrappers.length > 0) {
                        this.setState({
                            busy: false,
                            action: null,
                            oauthSetupRequired: false,
                            oauthKeyringRequired: true,
                            error: null
                        });
                        return this.unlockOAuthKeyring(keyring);
                    }
                } catch (refreshError) {
                    error = refreshError;
                }
            }
            this.setState({
                busy: false,
                action: null,
                error: toFriendlyError(error)
            });
            return false;
        } finally {
            masterKey.fill(0);
            if (this.passkeyCeremony === ceremony) this.passkeyCeremony = null;
            if (this.oauthSetupOperation === operation) {
                this.oauthSetupOperation = null;
                if (ceremony.signal.aborted && this.state.action?.endsWith('_key_setup')) {
                    this.setState({ busy: false, action: null });
                }
            }
        }
    }

    completeOAuthAccountSetup() {
        return this.setupOAuthKeyring();
    }

    canUsePrelaunchPasskey() {
        return Boolean(getPrelaunchPasskeyRpId() && this.state.sessionVerified &&
            this.state.oauthKeyringRequired && this.state.oauthProvider === 'google' &&
            this.state.encryptionMode === 'PRF' && !this.state.oauthSetupRequired &&
            !this.state.oauthRecoveryRequired && !this.state.oauthLegacyPasskeyRequired &&
            this.keyringWrappers.length);
    }

    // Invoke the native prompt directly from a fresh click, after any storage
    // awaits. The recovered key stays only in the waiting call's closure.
    confirmPasskeyUpgrade(prompt, { signal, isCurrent }) {
        return new Promise((resolve, reject) => {
            const cleanup = () => {
                signal.removeEventListener('abort', abort);
                if (this.passkeyUpgradeContinuation === proceed) this.passkeyUpgradeContinuation = null;
            };
            const abort = () => {
                cleanup();
                reject(new DOMException('Passkey update cancelled', 'AbortError'));
            };
            const proceed = () => {
                cleanup();
                if (signal.aborted || !isCurrent()) return abort();
                this.setState({ action: 'google_key_migration', error: null });
                try { resolve(prompt()); } catch (error) { reject(error); }
            };
            if (signal.aborted || !isCurrent()) return abort();
            signal.addEventListener('abort', abort, { once: true });
            this.passkeyUpgradeContinuation = proceed;
            this.setState({ action: 'google_key_migration_ready', error: null });
        });
    }

    continuePasskeyUpgrade() {
        this.passkeyUpgradeContinuation?.();
    }

    /** Add, never replace, a current-domain wrapper for the recovered master key.
     * The encrypted pending wrapper survives reload/lost replies; no raw key does. */
    async addCurrentDomainPasskey(keyring, masterKey, { expectedAccountId, isCurrent, signal }) {
        if (!getPrelaunchPasskeyRpId() || keyring.accountBinding !== true) {
            throw new Error('Passkey migration is not available here.');
        }
        const journalKey = `account-passkey-upgrade:${expectedAccountId}`;
        const assertCurrent = () => {
            if (!isCurrent()) throw new Error('Account changed while saving the passkey. Please sign in again.');
        };
        const attempt = this.pendingBrowserOAuth;
        const locked = handler => withAccountDataLock(async () => {
            assertCurrent();
            await this.assertOAuthAttemptBinding(expectedAccountId, attempt);
            assertCurrent();
            return handler();
        });
        const pending = await locked(() => chatDB.getSetting(journalKey));
        assertCurrent();
        let wrapper;
        if (pending) {
            if (pending.accountId !== expectedAccountId || pending.wrapper?.type !== 'PASSKEY' ||
                pending.wrapper?.version !== 1 || typeof pending.wrapper?.credentialId !== 'string' ||
                typeof pending.wrapper?.wrappedKey !== 'string') {
                throw new Error('The saved passkey update could not be read. Your earlier passkey still works.');
            }
            wrapper = pending.wrapper;
            // Confirm the durable retry wraps this exact account key before
            // it is uploaded, even after switching accounts or reloading.
            const retry = await this.confirmPasskeyUpgrade(
                () => unlockEncryptionKeyring([wrapper], { signal }), { signal, isCurrent });
            try {
                if (retry.masterKey.length !== masterKey.length ||
                    !retry.masterKey.every((value, index) => value === masterKey[index])) {
                    throw new Error('The saved passkey update belongs to different encrypted data.');
                }
            } finally { retry.masterKey.fill(0); }
        } else {
            wrapper = await this.confirmPasskeyUpgrade(
                () => createEncryptionKeyWrapper(masterKey, this.state.oauthEmail,
                    keyring.wrappers.map(item => item.credentialId), { signal }), { signal, isCurrent });
            assertCurrent();
            const saved = await locked(() => chatDB.compareAndSetSetting(journalKey, null,
                { accountId: expectedAccountId, wrapper }));
            if (!saved) {
                throw new Error('Another window is updating this account’s passkey. Finish there, then try again here.');
            }
        }
        assertCurrent();
        return locked(async () => {
            await fetchJson('/auth/keyring', { ...wrapper, operation: 'ADD', expectedAccountId });
            assertCurrent();
            const confirmed = await this.fetchOAuthKeyring();
            assertCurrent();
            if (!confirmed.wrappers?.some(item => item.credentialId === wrapper.credentialId &&
                item.wrappedKey === wrapper.wrappedKey)) {
                throw new Error('The new passkey could not be confirmed. Please try again.');
            }
            await chatDB.deleteSettingsIfUnchanged([
                { key: journalKey, value: { accountId: expectedAccountId, wrapper } }
            ], [journalKey]);
            return wrapper.credentialId;
        });
    }

    async unlockOAuthKeyring(keyring = null, { usePrelaunchPasskey = false } = {}) {
        if (this.state.busy || !this.state.accountId || !this.state.sessionVerified) return false;
        if (usePrelaunchPasskey && !this.canUsePrelaunchPasskey()) return false;
        const operation = {};
        this.oauthUnlockOperation = operation;
        const attempt = this.pendingBrowserOAuth;
        const ceremony = new AbortController();
        this.passkeyCeremony = ceremony;
        let masterKey;
        const expectedAccountId = this.state.accountId;
        const unlockGeneration = this.syncInitializationGeneration;
        const loginGeneration = this.loginGeneration;
        const isCurrent = () => this.state.accountId === expectedAccountId &&
            this.syncInitializationGeneration === unlockGeneration &&
            this.loginGeneration === loginGeneration && this.state.sessionVerified && !ceremony.signal.aborted;
        this.setState({
            busy: true,
            action: `${this.state.oauthProvider || 'oauth'}_key_unlock`,
            error: null
        });
        try {
            if (!keyring) {
                keyring = await this.fetchOAuthKeyring();
            }
            if (!isCurrent()) return false;
            if (normalizeAccountId(keyring.accountId) !== expectedAccountId) {
                throw new Error('The encrypted keyring belongs to a different account');
            }
            if (usePrelaunchPasskey && keyring.accountBinding !== true) {
                throw new Error('Passkey migration is still being enabled. Please try again shortly.');
            }
            const unlocked = await unlockEncryptionKeyring(
                (keyring.wrappers || []).map(wrapper => ({ ...wrapper })),
                { usePrelaunchPasskey, signal: ceremony.signal }
            );
            masterKey = unlocked.masterKey;
            let credentialId = unlocked.credentialId;
            if (!isCurrent()) {
                masterKey.fill(0);
                return false;
            }
            if (usePrelaunchPasskey) {
                credentialId = await this.addCurrentDomainPasskey(keyring, masterKey, {
                    expectedAccountId, isCurrent, signal: ceremony.signal
                });
                if (!isCurrent()) return false;
            }
            this.setState({
                action: `${this.state.oauthProvider || 'oauth'}_key_restoring`,
                error: null
            });
            if (!await this.finishOAuthKeyUnlock(masterKey, credentialId, {
                expectedAccountId, unlockGeneration
            })) return false;
            return true;
        } catch (error) {
            if (!isCurrent()) return false;
            if (attempt && ['NotAllowedError', 'AbortError'].includes(error?.name)) {
                await this.cancelBrowserOAuthAttempt(attempt);
                return false;
            }
            reportDiagnostic('unlock.failed', {
                outcome: unlockFailureOutcome(error), account: this.state.oauthProvider || 'google', prelaunch: usePrelaunchPasskey === true
            });
            this.setState({
                busy: false,
                action: null,
                oauthKeyringRequired: true,
                error: toFriendlyError(error)
            });
            return false;
        } finally {
            masterKey?.fill(0);
            if (this.passkeyCeremony === ceremony) this.passkeyCeremony = null;
            if (this.oauthUnlockOperation === operation) {
                this.oauthUnlockOperation = null;
                if ((ceremony.signal.aborted || !isCurrent()) &&
                    /_key_(?:unlock|migration(?:_ready)?|restoring)$/.test(this.state.action || '')) {
                    this.setState({ busy: false, action: null });
                }
            }
        }
    }

    /**
     * One-time migration for SSO accounts created by the recovery-code build.
     * The recovered master key is immediately re-wrapped with a PRF passkey.
     */
    async unlockOAuthWithRecoveryCode(recoveryCodeInput) {
        if (this.state.busy || !this.state.oauthRecoveryRequired) return false;
        const recoveryCode = normalizeRecoveryCode(recoveryCodeInput);
        if (!isValidRecoveryCode(recoveryCode)) {
            this.setError('Enter the legacy 5-word recovery code for this account');
            return false;
        }
        if (!this.recoveryPayload || !this.state.sessionVerified) {
            this.setError('Sign in before migrating encrypted data');
            return false;
        }

        this.setState({
            busy: true,
            action: `${this.state.oauthProvider || 'oauth'}_migration`,
            error: null
        });
        let masterKey = null;
        try {
            const decoded = decodeWrappedKey(this.recoveryPayload);
            const recoveryKey = await deriveRecoveryKey(
                recoveryCode,
                base64ToBytes(decoded.salt)
            );
            masterKey = await decryptBytes(recoveryKey, decoded);
            const wrapper = await createEncryptionKeyWrapper(
                masterKey,
                this.state.oauthEmail
            );
            wrapper.legacyRecoveryCodeHash = await computeRecoveryCodeHash(
                recoveryCode,
                this.state.accountId
            );
            await fetchJson('/auth/keyring', wrapper);
            this.keyringWrappers = [wrapper];
            if (!await this.finishOAuthKeyUnlock(masterKey, wrapper.credentialId)) {
                return false;
            }
            masterKey = null;
            this.recoveryPayload = null;
            return true;
        } catch (error) {
            this.setState({
                busy: false,
                action: null,
                error: toFriendlyError(error)
            });
            return false;
        } finally {
            masterKey?.fill(0);
        }
    }

    cancelPendingOAuthAccount() {
        this.state.oauthSetupRequired = false;
        this.state.oauthKeyringRequired = false;
        this.state.oauthLegacyPasskeyRequired = false;
    }

    // =========================================================================
    // Legacy Account Creation (single-step, kept for compatibility)
    // =========================================================================

    async createAccount() {
        if (!this.state.passkeySupported) {
            this.setError('Passkeys are not supported in this browser');
            return false;
        }
        if (this.state.busy) return false;
        this.setState({
            busy: true,
            action: 'create',
            error: null,
            recoveryCode: null,
            recoveryRequired: false
        });

        try {
            const masterKey = crypto.getRandomValues(new Uint8Array(32));
            const initData = await fetchJson('/auth/init', {});
            const accountId = normalizeAccountId(initData.accountId || initData.account_id);
            if (!accountId) {
                throw new Error('Account ID missing from server.');
            }

            const prfInput = await digestAccountId(accountId);
            const publicKey = buildCreationOptions(initData, accountId, prfInput);
            const credential = await navigator.credentials.create({ publicKey });
            if (!credential) {
                throw new Error('Passkey creation failed');
            }

            const prfBytes = getPrfOutput(credential);
            if (!prfBytes) {
                this.state.prfSupported = false;
                throw new Error('Passkey did not return PRF output');
            }
            this.state.prfSupported = true;

            const prfKey = await importAesKey(prfBytes);
            const wrappedPasskey = encodeWrappedKey(
                await encryptBytes(prfKey, masterKey)
            );

            const recoveryCode = generateRecoveryCode();
            const recoverySalt = crypto.getRandomValues(new Uint8Array(16));
            const recoveryKey = await deriveRecoveryKey(recoveryCode, recoverySalt);
            const recoveryPayload = await encryptBytes(recoveryKey, masterKey);
            const wrappedRecovery = encodeWrappedKey({
                ...recoveryPayload,
                salt: bytesToBase64(recoverySalt)
            });

            // Compute recovery code hash for server verification
            const recoveryCodeHash = await computeRecoveryCodeHash(recoveryCode, accountId);

            await fetchJson('/auth/register', {
                accountId,
                credential: credentialToJSON(credential),
                wrappedKeyPasskey: wrappedPasskey,
                wrappedKeyRecovery: wrappedRecovery,
                recoveryCodeHash
            });

            this.masterKey = masterKey;
            this.recoveryPayload = wrappedRecovery;
            this.state.accountId = accountId;
            this.state.credentialId = credential.id;
            this.state.recoveryConfirmed = false;
            this.state.recoveryCode = recoveryCode;
            this.state.busy = false;
            this.state.action = null;
            this.state.error = null;
            
            this.state.sessionVerified = await sessionService.doesSessionExist();
            
            await this.persistSettings();
            // Persist only after account settings bind the bundle to this account.
            await this.persistMasterKey(masterKey, this.state.accountId, { authenticated: true });
            this.updateStatus();
            this.notify();
            
            // Initialize and enable sync for new account
            await this.initializeSync(true);
            this.broadcastAccountReady(accountId);
            
            return true;
        } catch (error) {
            this.setState({ busy: false, action: null });
            this.setError(toFriendlyError(error));
            return false;
        }
    }

    async unlockWithUsername(usernameInput, options = {}) {
        let username;
        try {
            username = validateUsername(usernameInput);
        } catch (error) {
            this.setError(error.message);
            return false;
        }
        return this.unlockWithPasskey(null, { ...options, username });
    }

    async unlockWithPasskey(
        accountIdInput,
        { mediation, silent = false, action = 'unlock', username = null, preparedChallenge = null } = {}
    ) {
        if (this.state.busy) return false;
        if (!this.state.passkeySupported) {
            if (!silent) this.setError('Passkeys are not supported in this browser');
            return false;
        }

        // Check rate limit (skip for silent/auto-unlock attempts)
        if (!silent) {
            const rateLimitError = this.checkRateLimit();
            if (rateLimitError) {
                this.setError(rateLimitError);
                return false;
            }
        }

        let prompting = false;
        const normalizedUsername = username ? validateUsername(username) : null;
        let accountId = normalizeAccountId(accountIdInput || this.state.accountId);
        if (!accountId && !normalizedUsername) {
            if (!silent) this.setError('Enter your account ID to continue');
            return false;
        }

        const loginGeneration = this.loginGeneration || 0;
        this.setState({ busy: true, action, error: null, recoveryRequired: false });
        try {
            const credentialMatchesIdentifier = normalizedUsername
                ? this.state.username === normalizedUsername
                : true;
            if (preparedChallenge && preparedChallenge.username !== normalizedUsername) {
                throw new Error('Authentication failed');
            }
            const challengeData = preparedChallenge?.data || await fetchJson('/auth/challenge', {
                accountId: normalizedUsername ? undefined : accountId,
                username: normalizedUsername || undefined,
                credentialId: credentialMatchesIdentifier
                    ? this.state.credentialId || undefined
                    : undefined
            });
            accountId = normalizeAccountId(challengeData.accountId || accountId);
            if (!accountId) throw new Error('Authentication failed');
            const challengeId = normalizedUsername ? challengeData.challengeId : null;
            if (normalizedUsername && (!challengeId ||
                !matchesChallengeUsername(normalizedUsername, challengeData.username))) {
                throw new Error('Authentication failed');
            }
            if (!normalizedUsername && challengeData?.wrappedKeyRecovery) {
                this.recoveryPayload = normalizeWrappedKeyPayload(challengeData.wrappedKeyRecovery);
            }

            const prfInput = await digestAccountId(accountId);
            const publicKey = buildRequestOptions(challengeData, prfInput);
            prompting = true;
            const assertion = await navigator.credentials.get({
                publicKey,
                mediation
            });

            if (!assertion) {
                throw new DOMException('Passkey request was cancelled', 'NotAllowedError');
            }
            prompting = false;
            // The sheet is done; what remains is ours (login, decrypt).
            this.setState({ action: 'unlocking' });

            const prfBytes = getPrfOutput(assertion);
            if (!prfBytes) {
                this.state.prfSupported = false;
                const recoveryAvailable = !normalizedUsername;
                this.setState({
                    busy: false,
                    action: null,
                    recoveryRequired: recoveryAvailable,
                    error: recoveryAvailable
                        ? 'This passkey does not provide PRF output, use your recovery code'
                        : 'This passkey cannot unlock the encrypted data for this username'
                });
                return false;
            }
            this.state.prfSupported = true;

            if (normalizedUsername) {
                await this.completeUsernameLogin({ accountId, username: normalizedUsername, challengeId, assertion, prfBytes, loginGeneration });
                this.clearRateLimit();
                this.setState({ busy: false, action: null, error: null });
                return true;
            }

            const loginData = await fetchJson('/auth/login', {
                accountId,
                username: normalizedUsername || undefined,
                challengeId: challengeId || undefined,
                credentialId: assertion.id,
                assertion: assertionToJSON(assertion)
            });

            if (loginData?.wrappedKeyRecovery) {
                this.recoveryPayload = normalizeWrappedKeyPayload(loginData.wrappedKeyRecovery);
            }

            const wrappedPasskey = decodeWrappedKey(loginData?.wrappedKeyPasskey);
            if (!wrappedPasskey?.ciphertext || !wrappedPasskey?.iv) {
                throw new Error('Passkey unwrap data missing.');
            }

            const prfKey = await importAesKey(prfBytes);
            const masterKey = await decryptBytes(prfKey, wrappedPasskey);

            // Success - clear rate limit and update state
            this.clearRateLimit();
            this.masterKey = masterKey;
            this.state.accountId = accountId;
            this.state.username = normalizedUsername || null;
            this.state.credentialId = assertion.id;
            this.state.encryptionMode = 'LEGACY_PASSKEY';
            this.state.busy = false;
            this.state.action = null;
            this.state.error = null;
            this.state.recoveryRequired = false;
            this.state.oauthLegacyPasskeyRequired = false;
            
            this.state.sessionVerified = await sessionService.doesSessionExist();
            
            await this.refreshOAuthLinkStatuses();
            await this.persistSettings();
            // Persist only after account settings bind the bundle to this account.
            await this.persistMasterKey(masterKey, this.state.accountId, { authenticated: true });
            this.updateStatus();
            this.notify();
            
            // Initialize sync for existing account
            await this.initializeSync(false);
            
            return true;
        } catch (error) {
            // Dismissing the native sheet must allow an immediate edit and retry.
            const dismissed = prompting && ['NotAllowedError', 'AbortError'].includes(error?.name);
            if (!silent && !dismissed) {
                this.recordFailedAttempt();
            }
            if (!silent) {
                reportDiagnostic('unlock.failed', { outcome: unlockFailureOutcome(error), account: 'username', prelaunch: false });
            }

            const message = dismissed ? 'Passkey prompt was cancelled' : toFriendlyError(error);
            const shouldOfferRecovery = !normalizedUsername && (
                !!this.recoveryPayload ||
                message.includes('No passkey') ||
                message.toLowerCase().includes('prf') ||
                message.toLowerCase().includes('unwrap') ||
                message.toLowerCase().includes('decrypt')
            );
            if (!silent && shouldOfferRecovery) {
                this.setState({
                    busy: false,
                    action: null,
                    recoveryRequired: true,
                    error: message
                });
            } else if (!silent) {
                this.setState({ busy: false, action: null, error: message });
            } else {
                this.setState({ busy: false, action: null });
            }
            return false;
        }
    }

    /** Authenticate before replacing the browser's saved account. Native cancellation
     * never enters this method. The same lock used by ticket/sync writers keeps
     * old-account requests out of the shared-cookie transition. */
    async completeUsernameLogin({ accountId, username, challengeId, assertion, prfBytes, loginGeneration }) {
        const assertCurrent = () => {
            if ((this.loginGeneration || 0) !== loginGeneration) {
                throw new Error('Account changed in another window. Please try again.');
            }
        };
        try {
            assertCurrent();
            await this.switchUsernameBinding({
                accountId, username, credentialId: assertion.id, assertCurrent,
                authenticate: async () => {
                    const loginData = await fetchJson('/auth/login', {
                        accountId, username, challengeId, credentialId: assertion.id,
                        assertion: assertionToJSON(assertion)
                    });
                    const wrapped = decodeWrappedKey(loginData?.wrappedKeyPasskey);
                    if (!wrapped?.ciphertext || !wrapped?.iv) throw new Error('Passkey unwrap data missing.');
                    return decryptBytes(await importAesKey(prfBytes), wrapped);
                }
            });
        } finally {
            prfBytes.fill(0);
        }
    }

    async switchUsernameBinding({ accountId, username, credentialId, assertCurrent, authenticate,
        checkBinding, pendingMarker = { accountId } }) {
        let masterKey;
        let started = false;
        try {
            await withAccountDataLock(async () => {
                assertCurrent();
                if (checkBinding) await checkBinding();
                started = true;
                ++this.syncInitializationGeneration;
                syncService.clearCredentials();
                this.setState({ sessionVerified: false, accountScopeReady: false, ticketSyncReady: false });
                // Leave this marker on uncertain failure (including a lost login
                // response). Reload must not restore X's keys with Y's cookies.
                await chatDB.saveSetting(ACCOUNT_LOGIN_PENDING_KEY, pendingMarker);
                storageEvents.init();
                storageEvents.broadcast(ACCOUNT_LOGIN_EVENT, { accountId });
                masterKey = await authenticate();
                if (!masterKey) return;
                if (!await sessionService.doesSessionExist()) throw new Error('Sign-in could not be confirmed. Please try again.');
                const identity = await fetchJson('/auth/keyring', null, { method: 'GET' });
                if (normalizeAccountId(identity?.accountId) !== accountId) {
                    throw new Error('The session could not be verified for this account. Please sign in again.');
                }
                const [cryptoKey, derivationKey, idKey] = await Promise.all([
                    crypto.subtle.importKey('raw', masterKey, 'AES-GCM', false, ['encrypt', 'decrypt']),
                    crypto.subtle.importKey('raw', masterKey, 'HKDF', false, ['deriveKey']),
                    crypto.subtle.importKey('raw', masterKey, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
                ]);
                assertCurrent();
                // One transaction binds the identity and non-extractable keys.
                // Old account tickets remain in their scope until activation below.
                await chatDB.updateSettings([
                    { key: ACCOUNT_SETTINGS_KEY, value: {
                        accountId, username, credentialId,
                        encryptionMode: 'LEGACY_PASSKEY', updatedAt: Date.now()
                    } },
                    { key: ACCOUNT_KEY_BUNDLE, value: { accountId, cryptoKey, derivationKey, idKey, version: 1 } }
                ], [ACCOUNT_LOGIN_PENDING_KEY, ACCOUNT_MASTER_CRYPTO_KEY, ACCOUNT_MASTER_KEY_BYTES,
                    ACCOUNT_SYNC_DERIVATION_KEY, ACCOUNT_SYNC_ID_KEY]);
                this.masterKey?.fill(0);
                this.masterKey = masterKey;
                this.cryptoKey = cryptoKey;
                this.syncDerivationKey = derivationKey;
                this.syncIdKey = idKey;
                this.localAccountContinuity = false;
                this.recoveryPayload = null;
                this.keyringWrappers = [];
                Object.assign(this.state, {
                    accountId, username, credentialId, encryptionCredentialId: null,
                    encryptionMode: 'LEGACY_PASSKEY', sessionVerified: true,
                    googleLinked: false, appleLinked: false, oauthProvider: null, oauthEmail: null,
                    oauthSetupRequired: false, oauthRecoveryRequired: false,
                    oauthKeyringRequired: false, oauthLegacyPasskeyRequired: false,
                    recoveryConfirmed: false, recoveryCode: null, recoveryRequired: false
                });
            });
            if (!masterKey) return;
            assertCurrent();
            if (!await this.initializeSync(false)) {
                throw new Error('Account changed while signing in. Please try again.');
            }
            assertCurrent();
            storageEvents.broadcast(ACCOUNT_LOGIN_COMPLETE_EVENT, { accountId });
        } catch (error) {
            masterKey?.fill(0);
            if (started) this.lock();
            throw error;
        }
    }

    async unlockWithRecoveryCode(accountIdInput, recoveryCodeInput) {
        if (this.state.busy) return false;

        // Check rate limit
        const rateLimitError = this.checkRateLimit();
        if (rateLimitError) {
            this.setError(rateLimitError);
            return false;
        }

        const accountId = normalizeAccountId(accountIdInput || this.state.accountId);
        if (!accountId) {
            this.setError('Enter your account ID to continue');
            return false;
        }
        const normalizedCode = normalizeRecoveryCode(recoveryCodeInput);
        if (!isValidRecoveryCode(normalizedCode)) {
            this.setError('Recovery code should be five words');
            return false;
        }

        // Passkey is required for recovery (single passkey per account)
        if (!this.state.passkeySupported) {
            this.setError('Passkeys are required for account recovery but not supported in this browser');
            return false;
        }

        this.setState({ busy: true, action: 'recover', error: null });
        try {
            // 1. Compute recovery code hash to prove knowledge
            const recoveryCodeHash = await computeRecoveryCodeHash(normalizedCode, accountId);

            // 2. Call /auth/recovery with hash - server verifies before returning data
            const recoveryData = await fetchJson('/auth/recovery', {
                accountId,
                recoveryCodeHash
            });
            
            const wrappedRecovery = normalizeWrappedKeyPayload(recoveryData?.wrappedKeyRecovery);
            const decoded = decodeWrappedKey(wrappedRecovery);
            if (!decoded?.ciphertext || !decoded?.iv || !decoded?.salt) {
                throw new Error('Recovery data missing from server.');
            }

            // 3. Decrypt master key using recovery code
            const saltBytes = base64ToBytes(decoded.salt);
            const recoveryKey = await deriveRecoveryKey(normalizedCode, saltBytes);
            const masterKey = await decryptBytes(recoveryKey, decoded);

            // 4. Create new passkey using challenge from recovery response
            const prfInput = await digestAccountId(accountId);
            const publicKey = buildCreationOptions(recoveryData, accountId, prfInput);
            
            const credential = await navigator.credentials.create({ publicKey });
            if (!credential) {
                throw new Error('Passkey creation was cancelled');
            }

            const prfBytes = getPrfOutput(credential);
            if (!prfBytes) {
                this.state.prfSupported = false;
                throw new Error('Passkey did not return PRF output, recovery requires a passkey with PRF support');
            }
            this.state.prfSupported = true;

            // 5. Wrap master key with new passkey's PRF
            const prfKey = await importAesKey(prfBytes);
            const wrappedPasskey = encodeWrappedKey(
                await encryptBytes(prfKey, masterKey)
            );

            // 6. Complete recovery with new passkey
            await fetchJson('/auth/recovery/complete', {
                accountId,
                credential: credentialToJSON(credential),
                wrappedKeyPasskey: wrappedPasskey
            });

            // 7. Success - clear rate limit and update state
            this.clearRateLimit();
            this.masterKey = masterKey;
            this.recoveryPayload = wrappedRecovery;
            this.state.accountId = accountId;
            this.state.credentialId = credential.id;
            this.state.busy = false;
            this.state.action = null;
            this.state.error = null;
            this.state.recoveryRequired = false;
            
            this.state.sessionVerified = await sessionService.doesSessionExist();
            
            await this.refreshOAuthLinkStatuses();
            await this.persistSettings();
            // Persist only after account settings bind the bundle to this account.
            await this.persistMasterKey(masterKey, this.state.accountId, { authenticated: true });
            this.updateStatus();
            this.notify();

            // Initialize sync for existing account
            await this.initializeSync(false);

            return true;
        } catch (error) {
            console.error('[AccountService] Recovery failed:', error);
            // Record failed attempt for rate limiting
            this.recordFailedAttempt();
            this.setState({ busy: false, action: null });
            this.setError(toFriendlyError(error));
            return false;
        }
    }

    confirmRecoveryCodeSaved() {
        this.state.recoveryConfirmed = true;
        this.state.recoveryCode = null;
        this.persistSettings().catch(() => {});
        this.updateStatus();
        this.notify();
    }

    /**
     * Handle token invalidation (e.g., after recovery on another device).
     * Clears all session data and forces re-authentication.
     * Called by the SuperTokens session event when refresh is expired/revoked.
     */
    async handleTokenInvalidation() {
        this.state.accountHandoffPending = false;
        const accountId = this.state.accountId;
        this.lock({ accountChanged: true });
        // A stale signed-out window has no account data it is entitled to clear.
        if (!accountId) return;
        const generation = this.syncInitializationGeneration;
        try {
            await syncService.deactivateAccountScope(accountId);
            await this.clearPersistedMasterKey(accountId, {
                isCurrent: () => this.syncInitializationGeneration === generation
            });
        } catch (error) {
            console.warn('[AccountService] Failed to clear expired account data:', error);
        }
    }

    /**
     * Lock the account - clears keys from memory but keeps persisted data.
     * User can re-unlock with passkey without needing to re-login to server.
     */
    lock({ accountChanged = false } = {}) {
        this.abortPasskeyCeremony();
        this.loginGeneration = (this.loginGeneration || 0) + 1;
        this.syncInitializationGeneration += 1;
        if (this.masterKey) {
            this.masterKey.fill(0);
        }
        this.masterKey = null;
        this.cryptoKey = null;  // Clear from memory (IndexedDB copy remains for re-unlock)
        this.syncDerivationKey = null;
        this.syncIdKey = null;
        this.state.sessionVerified = false;
        this.state.accountScopeReady = false;
        this.state.ticketSyncReady = false;
        if (accountChanged) {
            this.state.oauthSetupRequired = false;
            this.state.oauthRecoveryRequired = false;
        }
        this.state.oauthKeyringRequired =
            !accountChanged && this.state.encryptionMode === 'PRF' &&
            (this.state.googleLinked || this.state.appleLinked);
        this.state.oauthLegacyPasskeyRequired =
            !accountChanged && this.state.encryptionMode === 'LEGACY_PASSKEY' &&
            (this.state.googleLinked || this.state.appleLinked);
        syncService.clearCredentials();
        syncService.stopPeriodicSync();
        this.updateStatus();
        this.notify();
    }

    /**
     * Full logout - clears all session data and notifies server.
     * This is different from lock() in that it:
     * - Clears the persisted CryptoKey from IndexedDB
     * - Revokes the SuperTokens session on the server
     * - Requires full passkey re-authentication to log back in
     */
    async logout() {
        this.state.accountHandoffPending = false;
        this.loginGeneration = (this.loginGeneration || 0) + 1;
        this.syncInitializationGeneration += 1;
        // Other tabs share this browser's ticket store but not this object:
        // tell them the session is ending before anything shared is cleared,
        // so they show Log in rather than an empty wallet's welcome dialog.
        this.broadcastSignedOut();
        // The wallet is about to be emptied on this device. Say so first:
        // extensions read readyForAutomaticBilling from these flags, and an
        // empty wallet that still looked verified opened the welcome dialog
        // over the Logging out cover for a frame.
        this.state.sessionVerified = false;
        this.state.accountScopeReady = false;
        this.state.ticketSyncReady = false;
        this.notify();
        // Revoke the server session while its refresh token is still available.
        try {
            await sessionService.signOut();
        } catch (error) {
            // Local logout must still complete if the org is unavailable.
            console.warn('Server logout failed:', error);
        }

        // Snapshot and hide account-bound data before removing credentials.
        try {
            syncService.clearCredentials();
            await syncService.deactivateAccountScope(this.state.accountId);
            await syncService.clearAll();
        } catch (error) {
            console.warn('Failed to clear sync data:', error);
        }
        
        // Clear local state
        if (this.masterKey) {
            this.masterKey.fill(0);
        }
        this.masterKey = null;
        this.cryptoKey = null;
        this.syncDerivationKey = null;
        this.syncIdKey = null;
        this.state.sessionVerified = false;
        this.state.accountScopeReady = false;
        this.state.ticketSyncReady = false;
        
        // Clear persisted CryptoKey from IndexedDB
        await this.clearPersistedMasterKey();
        
        this.updateStatus();
        this.notify();
    }

    /**
     * Delete the account at the org. Nothing local is touched here: the
     * caller wipes this device only after the org has answered 204, so a
     * failed request (Stripe down, session gone) leaves everything in place.
     * The org revokes every session and cancels the membership itself.
     */
    async deleteAccount() {
        await fetchJson(
            '/auth/account',
            { confirm: DELETE_ACCOUNT_CONFIRMATION },
            { method: 'DELETE' }
        );
    }

    /** Publish only a completed, locally usable binding; receiving tabs load
     * its saved key themselves. Never broadcast keys or an obsolete account. */
    broadcastAccountReady(expectedAccountId) {
        if (!expectedAccountId || this.state.accountId !== expectedAccountId ||
            this.state.sessionVerified !== true || this.state.accountScopeReady !== true) return;
        try {
            storageEvents.init();
            storageEvents.broadcast(ACCOUNT_LOGIN_COMPLETE_EVENT, { accountId: expectedAccountId });
        } catch (error) {
            // Focus/send reconciliation remains the fallback. A notification
            // failure must not undo an otherwise successful authentication.
            console.warn('[AccountService] Could not announce completed sign-in:', error);
        }
    }

    /** Log out in one tab ends the session for every tab of this browser. */
    broadcastSignedOut() {
        if (!this.state.accountId) return;
        try {
            storageEvents.init();
            storageEvents.broadcast(ACCOUNT_SIGNED_OUT_EVENT, { accountId: this.state.accountId });
        } catch (error) {
            console.warn('[AccountService] Could not announce sign-out to other tabs:', error);
        }
    }

    /** Read the completed sign-in from shared storage without reauthenticating
     * or reloading the page. Also used on focus/send to catch missed messages. */
    reconcileSharedAccount() {
        this.sharedAccountRestoreRequested = true;
        if (this.sharedAccountRestorePromise) return this.sharedAccountRestorePromise;
        this.sharedAccountRestorePromise = (async () => {
            do {
                this.sharedAccountRestoreRequested = false;
                await this.restoreSharedAccount();
            } while (this.sharedAccountRestoreRequested);
        })().finally(() => { this.sharedAccountRestorePromise = null; });
        return this.sharedAccountRestorePromise;
    }

    beginSharedAccountHandoff() {
        this.pendingBrowserOAuth?.release?.();
        this.pendingBrowserOAuth = null;
        this.state.accountHandoffPending = true;
        this.lock({ accountChanged: true });
    }

    async sharedAccountBindingIsCurrent() {
        const accountId = this.state.accountId;
        const generation = this.loginGeneration;
        // Readiness this tab is still producing itself (the session check,
        // the wallet scope activation, the first encrypted sync) is not a
        // change made in another window. A send or a focus during start-up
        // must not lock the account and restore it from the key bundle.
        const startingUp = () => this.state.authBootstrapComplete !== true
            || Boolean(this.syncInitializationInFlight);
        const locallyReady = () => accountId && this.state.accountId === accountId
            && this.loginGeneration === generation && !this.state.accountHandoffPending
            && this.getSyncKeyMaterial() && syncService.getLocalAccountScope() === accountId
            && (this.state.sessionVerified === true || this.state.authBootstrapComplete !== true)
            && (this.state.accountScopeReady === true || startingUp());
        if (!locallyReady()) return false;
        const saved = await chatDB.getSettingsSnapshot([
            ACCOUNT_SETTINGS_KEY, ACCOUNT_LOGIN_PENDING_KEY, SYNC_ACCOUNT_SCOPE_SETTING
        ]);
        return Boolean(locallyReady()
            && !saved[ACCOUNT_LOGIN_PENDING_KEY]
            && normalizeAccountId(saved[ACCOUNT_SETTINGS_KEY]?.accountId) === accountId
            && saved[SYNC_ACCOUNT_SCOPE_SETTING] === accountId);
    }

    async restoreSharedAccount() {
        // Reopen storage first if the browser closed it: reopening starts the
        // account recovery, and this check must wait for it. Reading a
        // recreated database before its account record is back would sign
        // this tab out. Storage that cannot open is not an account change.
        try {
            await chatDB?.connection?.();
        } catch {
            return;
        }
        if ((chatDB?.reconnectCount || 0) !== (this.handledStorageReconnect || 0)) {
            void this.recoverAfterStorageReconnect();
        }
        if (this.storageRecoveryInFlight) await this.storageRecoveryInFlight;
        if (this.state.busy && !this.state.accountHandoffPending) return;
        let generation;
        let restored = false;
        try {
            // A stable account needs only a coherent read of the shared binding,
            // not the exclusive lock held across encrypted network sync. Actual
            // handoffs still use that lock, and ticket selection/commit retain
            // their own locked account-scope checks before anything is spent.
            if (await this.sharedAccountBindingIsCurrent()) return;
            await withAccountDataLock(async () => {
                const settings = await chatDB.getSetting(ACCOUNT_SETTINGS_KEY);
                const pending = await chatDB.getSetting(ACCOUNT_LOGIN_PENDING_KEY);
                if (pending) {
                    if (this.pendingBrowserOAuth && pending.attemptId === this.pendingBrowserOAuth.id) return;
                    // The exchange holds this lock until it commits. Finding
                    // its marker after acquiring the lock means it did not
                    // finish. Keep the marker (and old keys blocked), but let
                    // the user sign in again instead of spinning forever.
                    this.lock({ accountChanged: true });
                    this.setState({ accountHandoffPending: false });
                    return;
                }
                const accountId = normalizeAccountId(settings?.accountId);
                if (!accountId) {
                    if (this.state.sessionVerified) this.lock({ accountChanged: true });
                    this.state.accountHandoffPending = false;
                    this.notify();
                    return;
                }
                if (accountId === this.state.accountId && !this.state.accountHandoffPending &&
                    this.state.sessionVerified === true && this.state.accountScopeReady === true &&
                    this.getSyncKeyMaterial()) return;
                if (!this.state.accountHandoffPending) this.beginSharedAccountHandoff();
                generation = this.loginGeneration;
                const bundle = await chatDB.getSetting(ACCOUNT_KEY_BUNDLE);
                if (bundle?.accountId !== accountId ||
                    !(bundle.cryptoKey instanceof CryptoKey) ||
                    !(bundle.derivationKey instanceof CryptoKey) ||
                    !(bundle.idKey instanceof CryptoKey)) {
                    this.state.accountHandoffPending = false;
                    this.notify();
                    return;
                }
                if (!await sessionService.verifySession()) throw new Error('Sign in to continue.');
                if (generation !== this.loginGeneration) return;
                this.cryptoKey = bundle.cryptoKey;
                this.syncDerivationKey = bundle.derivationKey;
                this.syncIdKey = bundle.idKey;
                this.localAccountContinuity = false;
                this.recoveryPayload = null;
                this.keyringWrappers = [];
                Object.assign(this.state, {
                    accountId, username: settings.username || null,
                    credentialId: settings.credentialId || null,
                    encryptionCredentialId: settings.encryptionCredentialId || null,
                    encryptionMode: inferPersistedEncryptionMode(settings),
                    googleLinked: !!settings.googleLinked,
                    appleLinked: !!settings.appleLinked,
                    oauthProvider: settings.lastOAuthProvider || null,
                    oauthEmail: settings.oauthEmail || null,
                    recoveryConfirmed: !!settings.recoveryConfirmed,
                    recoveryCode: null, recoveryRequired: false,
                    oauthSetupRequired: false, oauthRecoveryRequired: false,
                    oauthKeyringRequired: false, oauthLegacyPasskeyRequired: false,
                    sessionVerified: true, accountScopeReady: false, ticketSyncReady: false,
                    error: null
                });
                restored = true;
            });
            if (!restored || generation !== this.loginGeneration) return;
            const initialized = await this.initializeSync(false);
            if (generation !== this.loginGeneration) return;
            if (!initialized) this.lock({ accountChanged: true });
            this.setState({ accountHandoffPending: false });
        } catch (error) {
            if (generation !== undefined && generation !== this.loginGeneration) return;
            // Storage closing under this check says nothing about the account;
            // the next focus or send checks again on the reopened database.
            if (chatDB?.connectionLost) {
                this.setState({ accountHandoffPending: false });
                return;
            }
            this.lock({ accountChanged: true });
            this.setState({ accountHandoffPending: false });
        }
    }

    listenForSignOutElsewhere() {
        if (this.signOutElsewhereUnsubscribe) return;
        try {
            storageEvents.init();
            const stopLoginListener = storageEvents.on(ACCOUNT_LOGIN_EVENT, () => {
                // This is a different window's sign-in, not a request to unlock
                // our old Google account. Never auto-open its passkey sheet.
                this.beginSharedAccountHandoff();
                void this.reconcileSharedAccount();
            });
            const stopCompleteListener = storageEvents.on(ACCOUNT_LOGIN_COMPLETE_EVENT, () => {
                void this.reconcileSharedAccount();
            });
            const onFocus = () => { void this.reconcileSharedAccount(); };
            const onVisible = () => {
                if (document.visibilityState === 'visible') onFocus();
            };
            globalThis.window?.addEventListener?.('focus', onFocus);
            globalThis.document?.addEventListener?.('visibilitychange', onVisible);
            const onStorageReconnected = () => { void this.recoverAfterStorageReconnect(); };
            globalThis.window?.addEventListener?.('oa-db-reconnected', onStorageReconnected);
            const stopLogoutListener = storageEvents.on(ACCOUNT_SIGNED_OUT_EVENT, payload => {
                const accountId = payload?.accountId;
                if (!accountId || this.state.accountId !== accountId) return;
                if (!this.state.sessionVerified && this.state.status !== 'unlocked') return;
                // The server session is already revoked; treat it exactly as
                // an expired session here (locked, keys cleared, UI notified).
                void this.handleTokenInvalidation();
            });
            this.signOutElsewhereUnsubscribe = () => {
                stopLoginListener(); stopCompleteListener(); stopLogoutListener();
                globalThis.window?.removeEventListener?.('focus', onFocus);
                globalThis.document?.removeEventListener?.('visibilitychange', onVisible);
                globalThis.window?.removeEventListener?.('oa-db-reconnected', onStorageReconnected);
            };
        } catch (error) {
            console.warn('[AccountService] Could not listen for sign-out in other tabs:', error);
        }
    }

    /** Forget the saved account's identity in memory (Forget saved account). */
    resetSavedAccountState() {
        this.cancelPendingOAuthAccount();
        this.state.accountId = null;
        this.state.username = null;
        this.state.credentialId = null;
        this.state.encryptionCredentialId = null;
        this.state.encryptionMode = null;
        this.state.recoveryConfirmed = false;
        this.state.recoveryCode = null;
        this.state.recoveryRequired = false;
        this.state.googleLinked = false;
        this.state.appleLinked = false;
        this.state.oauthProvider = null;
        this.state.oauthEmail = null;
        this.state.oauthSetupRequired = false;
        this.state.oauthRecoveryRequired = false;
        this.state.oauthKeyringRequired = false;
        this.state.oauthLegacyPasskeyRequired = false;
        this.state.accountScopeReady = false;
        this.state.ticketSyncReady = false;
        this.recoveryPayload = null;
        this.keyringWrappers = [];
        this.localAccountContinuity = false;
    }

    async clearLocalAccount() {
        await this.logout();  // Use logout instead of lock for full cleanup
        this.resetSavedAccountState();
        // Delete account settings from IndexedDB (not just set to null)
        if (chatDB) {
            await chatDB.deleteSetting(ACCOUNT_SETTINGS_KEY).catch(() => {});
        }
        this.updateStatus();
        this.notify();
    }

    formatAccountId(accountId) {
        return formatAccountId(accountId);
    }

    normalizeAccountId(accountId) {
        return normalizeAccountId(accountId);
    }
}

export default new AccountService();
