import { showSurface, hideSurface } from '../ui/uiMotion.js';
/**
 * Account Modal Component
 * Modern, clean design matching ShareModals aesthetic
 */

import { SLOT_NAMES } from '../extensions/extensionHost.js';
import { isAmbiguousAccountFailure, toFriendlyAccountError } from '../domain/accountErrors.js';

const MODAL_CLASSES = 'w-full max-w-md rounded-2xl border border-border/80 bg-background shadow-xl p-5 mx-4 flex flex-col';
const MODAL_FOCUSABLE_SELECTOR = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';

// How long the first-time explanation is held before the passkey sheet opens.
// Deliberate: the sheet is unexpected without a word first, and reading one
// line takes about this long. Kept well inside the browser's user-activation
// window (~5 s from the Enter press) so the ceremony can still open on its own.
// 1.5 s: long enough to read the one line, short enough not to feel held.
const PASSKEY_INTRO_MS = 1500;
// A username reservation (and its registration challenge) lives about a
// minute on the server. Back keeps ours for that long so re-entering the
// same name continues with it instead of asking for a new one the server
// would refuse as "unavailable".
const HELD_REGISTRATION_MS = 55000;
// A sheet the user dismissed took them at least this long; one the browser
// refused to open (no user activation left) comes back at once.
const SHEET_REFUSED_MS = 600;
// A server-side passkey challenge is short-lived (about a minute for login).
// A sheet left open longer than this and then confirmed comes back rejected
// with a generic message; the time tells us what really happened.
// The one line every passkey wait carries before the OS sheet opens.
export const PASSKEY_INTRO_LINE = 'The Open Anonymity Project uses a passkey to secure your account.';
const CHALLENGE_STALE_MS = 45000;
const PASSKEY_EXPIRED_MESSAGE = 'That took a little too long, so the passkey request expired.';
// Shown when the browser refuses the passkey sheet even after a click: it
// never opened, so repeating the same card would look like a dead button.
const PASSKEY_BLOCKED_MESSAGE = 'This browser didn\u2019t open the passkey prompt. Passkeys may be turned off here. Try again, or use another browser.';
// The finish failed without saying whether the account was made; Try again
// looks the name up first and signs in if it now exists.
const REGISTRATION_UNCONFIRMED_MESSAGE = 'We couldn\u2019t confirm your new account. Check your connection, then try again.';
const SAVED_ACCOUNT_MISMATCH = 'SAVED_ACCOUNT_MISMATCH';

function looksLikeExpiredChallenge(error, sheetMs) {
    const message = String(error?.message || error || '');
    return error?.code === 'INVALID_CHALLENGE' ||
        /expired|invalid/i.test(message) ||
        (sheetMs > CHALLENGE_STALE_MS && !/cancel/i.test(message));
}

class AccountModal {
    constructor(app) {
        this.app = app;
        this.accountService = this.app.services.account;
        this.syncService = this.app.services.sync;
        this.isOpen = false;
        this.overlay = document.getElementById('account-modal');
        this.accountState = this.accountService.getState();

        // Login flow state
        this.accountInputValue = '';
        this.usernameInputValue = '';
        this.identifierMode = null;
        this.usernameContinuePending = false;
        this.usernameHandoffPending = false;
        this.usernameUnlockReady = false;
        this.usernamePasskeyBusy = false;
        this.passkeyAutoPromptAttempted = false;
        this.passkeySetupAfterSignIn = false;
        this.loginViewVersion = 0;
        this.recoveryInputValue = '';
        this.showRecoveryInput = false;

        // Recovery flow state (for multi-step recovery UI)
        this.recoveryStep = 'idle'; // 'idle' | 'verifying' | 'adding_passkey' | 'complete'

        // Creation flow state
        this.creationStep = 'idle';
        this.heldRegistration = null;
        this.generatedAccountId = null;
        this.generatedUsername = null;
        this.generatedRecoveryCode = null;
        this.accountIdCopied = false;
        this.recoveryCodeCopied = false;
        this.creationError = null;
        this.isLoadingAccountId = false;
        this.oauthProvider = null;
        this.authenticationExitPending = false;

        // Animation state
        this.revealedDigits = 0;
        this.animationTimeouts = [];

        // Sync state
        this.syncStatus = this.syncService.getStatus();

        // UI state
        this.returnFocusEl = null;
        this.escapeHandler = null;
        this.menuOpen = false;
        this.passkeyDetailsOpen = false;
        this.accountMenuTrigger = null;
        this.onDocumentPointerDown = event => {
            const nav = document.getElementById('account-nav');
            if (this.menuOpen && !nav?.contains(event.target)) this.closeAccountMenu();
        };
        // A press on the dimmed page outside the card is a close, the same
        // as the X or Escape (and refused in the same cases).
        this.onOverlayPointerDown = event => {
            if (this.isOpen && event.target === this.overlay) this.handleCloseAttempt();
        };
        this.overlay?.addEventListener?.('pointerdown', this.onOverlayPointerDown);

        this.accountUnsubscribe = this.accountService.subscribe(state => {
            const previous = this.accountState || {};
            this.accountState = state;
            this.updateTabIndicator();
            if (this.isOpen && previous.sessionVerified !== true &&
                state.accountHandoffPending && !previous.accountHandoffPending &&
                !previous.busy && !this.usernameContinuePending && !this.authenticationExitPending &&
                this.creationStep === 'idle') {
                this.sharedAccountHandoffOpen = true;
            }
            if (this.sharedAccountHandoffOpen && !state.accountHandoffPending &&
                state.sessionVerified === true && state.status === 'unlocked' && state.accountScopeReady === true) {
                this.sharedAccountHandoffOpen = false;
                this.close({ afterAuthentication: true });
                return;
            }
            // Restoration can finish outside this dialog (for example in a
            // different tab). Close the sign-in surface instead of turning it
            // into Account settings. In-dialog flows own their completion and
            // first-account routing; do not interrupt their async handlers.
            const wasAuthenticated = previous.sessionVerified === true &&
                previous.status === 'unlocked' && previous.accountScopeReady === true &&
                !previous.busy && !previous.accountHandoffPending;
            if (this.isOpen && !wasAuthenticated && !state.busy &&
                !state.accountHandoffPending && state.sessionVerified === true &&
                state.status === 'unlocked' && state.accountScopeReady === true &&
                !this.oauthHandoffPending && !this.usernameContinuePending &&
                !this.authenticationExitPending && !this.loggingOut &&
                this.creationStep === 'idle') {
                this.close({ afterAuthentication: true });
                return;
            }
            // The session ended under this tab (Log out or deletion in
            // another tab, an expired session). On the Tickets side that is
            // a signed-out page: show Log in rather than leave a dead chat.
            if (
                previous.sessionVerified === true && state?.sessionVerified !== true &&
                !this.isOpen && !this.loggingOut &&
                this.app?.signInRequiredNow?.() === true
            ) {
                this.sharedAccountHandoffOpen = state.accountHandoffPending === true;
                this.open();
                return;
            }
            if (
                this.isOpen &&
                !this.shouldSuppressAuthenticationExitRender(state) &&
                (this.creationStep === 'idle' || this.creationStep === 'complete')
            ) {
                this.render();
                // Session restoration can finish after the dialog opened.
                this.maybeAutoPromptPasskey();
            }
        });

        this.syncUnsubscribe = this.syncService.subscribe(() => {
            this.syncStatus = this.syncService.getStatus();
            if (
                this.isOpen &&
                this.accountState?.accountId &&
                !this.shouldSuppressAuthenticationExitRender()
            ) {
                this.render();
            }
        });

        // Components reach extension slots only through the app facade
        // (appInterface.js), which does not expose the slot registry itself.
        this.accountMenuSlotUnsubscribe = this.app.subscribeExtensionSlot?.(
            SLOT_NAMES.ACCOUNT_MENU_ACTIONS,
            () => this.syncCoreAccountMenuItem()
        ) || null;

        this.attachAccountNavListeners();
        this.syncCoreAccountMenuItem();
        this.updateTabIndicator();
    }

    shouldSuppressAuthenticationExitRender(state = this.accountState) {
        return this.authenticationExitPending &&
            state?.sessionVerified === true &&
            state?.status === 'unlocked';
    }

    attachAccountNavListeners() {
        const tabBtn = document.getElementById('account-tab-btn');
        if (tabBtn) {
            tabBtn.onclick = event => {
                if (this.isAccountMenuAvailable()) {
                    this.menuOpen ? this.closeAccountMenu(true) : this.openAccountMenu(tabBtn);
                    return;
                }
                this.isOpen ? this.close() : this.open(tabBtn);
            };
            tabBtn.onkeydown = event => {
                if (!this.isAccountMenuAvailable()) return;
                if (['ArrowDown', 'Enter', ' '].includes(event.key)) {
                    event.preventDefault();
                    this.openAccountMenu(tabBtn);
                }
            };
        }
        const menu = document.getElementById('account-settings-menu');
        const accountItem = document.getElementById('account-security-menu-item');
        const logoutItem = document.getElementById('account-logout-menu-item');
        if (menu) {
            menu.onkeydown = event => this.handleAccountMenuKeydown(event);
            menu.onclick = event => {
                if (event.target.closest?.('[role="menuitem"]')) this.closeAccountMenu();
            };
        }
        if (accountItem) accountItem.onclick = () => {
            this.closeAccountMenu();
            this.open(tabBtn);
        };
        if (logoutItem) logoutItem.onclick = () => {
            this.closeAccountMenu();
            void this.handleAccountClear();
        };
        document.addEventListener?.('pointerdown', this.onDocumentPointerDown);
    }

    getAccountMenuItems() {
        const menu = document.getElementById('account-settings-menu');
        return menu ? [...menu.querySelectorAll('[role="menuitem"]:not([disabled]):not([hidden])')] : [];
    }

    syncCoreAccountMenuItem() {
        const accountItem = document.getElementById('account-security-menu-item');
        if (!accountItem) return;
        // The composed commercial Account action replaces this core fallback;
        // standalone oa-chat must always retain a route to account security.
        accountItem.hidden = this.app.hasExtensionSlotNode?.(
            SLOT_NAMES.ACCOUNT_MENU_ACTIONS,
            '[role="menuitem"]:not([disabled]):not([hidden])'
        ) === true;
    }

    isAccountMenuAvailable() {
        return Boolean(
            this.accountState?.authBootstrapComplete !== false &&
            this.accountState?.accountId &&
            this.accountState?.sessionVerified &&
            this.accountState?.status === 'unlocked'
        );
    }

    /** Display name for the signed-in account: username, else the Google email. */
    getAccountIdentityLabel() {
        if (!this.isAccountMenuAvailable()) return '';
        const label = this.accountState?.username ||
            this.accountState?.oauthEmail ||
            this.accountState?.email;
        return typeof label === 'string' ? label.trim() : '';
    }

    getAccountMenuReturnTarget() {
        const trigger = this.accountMenuTrigger;
        if (trigger && !trigger.hidden) return trigger;
        return document.getElementById('account-tab-btn');
    }

    restoreAccountMenuFocus(target = this.getAccountMenuReturnTarget()) {
        // Commercial dialogs can outlive the narrow sidebar that opened them.
        // Focus a visible navigation control when the original trigger is inert
        // or has disappeared during an account/menu refresh.
        if (target?.isConnected !== false && !target?.closest?.('[inert], [hidden]')) {
            target?.focus?.({ preventScroll: true });
            if (target && document.activeElement === target) return;
        }
        document.getElementById('show-sidebar-btn')?.focus?.({ preventScroll: true });
    }

    openAccountMenu(trigger = null) {
        const tabBtn = document.getElementById('account-tab-btn');
        const menu = document.getElementById('account-settings-menu');
        if (!tabBtn || !menu || !this.isAccountMenuAvailable()) return;
        this.close();
        this.menuOpen = true;
        this.accountMenuTrigger = trigger || tabBtn;
        this.app.refreshExtensionSlot?.(SLOT_NAMES.ACCOUNT_MENU_ACTIONS);
        this.syncCoreAccountMenuItem();
        // Focus the first item for Escape/arrow navigation. Focus rings are
        // gated on html[data-keyboard-nav], so a pointer-opened menu stays quiet.
        menu.hidden = false;
        tabBtn?.setAttribute('aria-expanded', 'true');
        this.getAccountMenuItems()[0]?.focus();
    }

    closeAccountMenu(restoreFocus = false) {
        const tabBtn = document.getElementById('account-tab-btn');
        const menu = document.getElementById('account-settings-menu');
        const returnTarget = this.accountMenuTrigger || tabBtn;
        this.menuOpen = false;
        if (menu) menu.hidden = true;
        tabBtn?.setAttribute('aria-expanded', 'false');
        this.accountMenuTrigger = null;
        if (restoreFocus) returnTarget?.focus?.();
    }

    handleAccountMenuKeydown(event) {
        const items = this.getAccountMenuItems();
        if (event.key === 'Escape') {
            event.preventDefault();
            this.closeAccountMenu(true);
            return;
        }
        if (event.key === 'Tab') {
            this.closeAccountMenu();
            return;
        }
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) || items.length === 0) return;
        event.preventDefault();
        const current = Math.max(0, items.indexOf(event.target));
        const next = event.key === 'Home' ? 0
            : event.key === 'End' ? items.length - 1
                : event.key === 'ArrowDown' ? (current + 1) % items.length
                    : (current - 1 + items.length) % items.length;
        items[next].focus();
    }

    updateTabIndicator() {
        const tabBtn = document.getElementById('account-tab-btn');
        const identityLabel = document.getElementById('account-identity-label');
        const bootstrapStatus = document.getElementById('account-bootstrap-status');
        if (!tabBtn) return;
        const isAuthResolving = this.accountState?.authBootstrapComplete === false;
        // Only show logged-in (green) after session is verified with server
        const isLoggedIn = this.accountState?.accountId &&
            this.accountState?.sessionVerified &&
            this.accountState?.status === 'unlocked';
        const needsEncryptionUnlock = Boolean(
            this.accountState?.accountId &&
            this.accountState?.sessionVerified &&
            !isLoggedIn && (
                this.accountState?.oauthKeyringRequired ||
                this.accountState?.oauthRecoveryRequired ||
                this.accountState?.oauthLegacyPasskeyRequired ||
                this.accountState?.status === 'locked'
            )
        );
        const needsEncryptionSetup = Boolean(
            this.accountState?.accountId &&
            this.accountState?.sessionVerified &&
            this.accountState?.oauthSetupRequired
        );
        tabBtn.dataset.status = isAuthResolving
            ? 'loading'
            : isLoggedIn
            ? 'logged-in'
            : needsEncryptionUnlock || needsEncryptionSetup
                ? 'locked'
                : 'none';
        // Account restoration can include a network round trip. Keep the visible
        // control operable during that wait so it never behaves like a dead
        // button; opening it renders a neutral progress view without exposing
        // account actions before the session is verified.
        tabBtn.disabled = false;
        if (isAuthResolving) tabBtn.setAttribute('aria-busy', 'true');
        else tabBtn.removeAttribute?.('aria-busy');
        tabBtn.title = isAuthResolving
            ? 'Restoring account'
            : isLoggedIn
            ? 'Account (logged in)'
            : needsEncryptionSetup
                ? 'Finish account setup'
                : needsEncryptionUnlock
                    ? `${this.getOAuthProviderLabel()} is signed in; encrypted data is locked`
                    : 'Account';
        const accountLabel = this.accountState?.username ||
            this.accountState?.oauthEmail ||
            this.accountState?.email;
        const identity = typeof accountLabel === 'string'
            ? accountLabel.trim()
            : '';
        const identityText = isAuthResolving
            ? ''
            : isLoggedIn && identity
                ? identity
            : needsEncryptionSetup
                ? 'Finish account setup'
                : needsEncryptionUnlock
                    ? 'Unlock encrypted data'
                    : this.app?.getSignInPolicy?.()?.required === true
                        ? 'Log in'
                        : 'Account';
        if (identityLabel) identityLabel.textContent = identityText;
        if (bootstrapStatus) {
            bootstrapStatus.textContent = isAuthResolving ? 'Restoring account' : '';
        }
        tabBtn.setAttribute(
            'aria-label',
            isAuthResolving
                ? 'Restoring account'
                : isLoggedIn && identity
                    ? `Account for ${identity}`
                : needsEncryptionSetup
                    ? 'Finish account setup'
                    : needsEncryptionUnlock
                        ? `Unlock encrypted data; ${this.getOAuthProviderLabel()} is signed in`
                        : 'Account'
        );
        tabBtn.setAttribute('aria-controls', isLoggedIn ? 'account-settings-menu' : 'account-modal');
        if (isLoggedIn && !isAuthResolving) tabBtn.setAttribute('aria-haspopup', 'menu');
        else tabBtn.removeAttribute?.('aria-haspopup');
        if (!isLoggedIn || isAuthResolving) this.closeAccountMenu();
    }

    // At narrow widths the sidebar is an overlay with its own scrim. Opening a
    // dialog on top of it would stack two scrims, so close it first; the
    // preference is not persisted because the user did not choose to hide it.
    dismissOverlaySidebar() {
        const sidebar = this.app?.elements?.sidebar;
        if (!sidebar?.classList?.contains('mobile-visible')) return;
        this.app?.hideSidebar?.({ persist: false });
        this.restoreOverlaySidebar = true;
    }

    // Bring the overlay sidebar back when the dialog it made way for closes,
    // so focus returns to a visible Account button and the user lands where
    // they started. After a completed sign-in the app routes elsewhere, so
    // the sidebar stays closed.
    reopenOverlaySidebar({ afterAuthentication = false } = {}) {
        if (!this.restoreOverlaySidebar) return;
        this.restoreOverlaySidebar = false;
        if (afterAuthentication) return;
        this.app?.showSidebar?.({ persist: false });
    }

    /**
     * `afterSignIn`: the person has just signed in with Google (the landing's
     * hand-off), so a new account may open its passkey setup by itself.
     * Every other open waits for a tap.
     */
    open(returnFocusEl = null, { afterSignIn = false } = {}) {
        if (this.isOpen && afterSignIn) {
            this.passkeySetupAfterSignIn = true;
            this.maybeAutoPromptPasskey();
            return;
        }
        if (this.isOpen || !this.overlay) return;
        this.closeAccountMenu();
        this.dismissOverlaySidebar();
        this.isOpen = true;
        this.passkeyDetailsOpen = false;
        this.returnFocusEl = returnFocusEl || document.activeElement;

        this.resetCreationFlow();
        this.recoveryStep = 'idle';
        // clearErrors notifies subscribers synchronously and can schedule the
        // automatic prompt. Reset the one-attempt guard before that notification.
        this.passkeyAutoPromptAttempted = false;
        this.passkeySetupAfterSignIn = afterSignIn === true;
        this.accountService.clearErrors();
        // The arrival layer from index.html has been showing the same caption
        // since before any script ran: the dialog's copy is already on
        // screen, so it must not enter again, and the hold before an
        // automatic passkey sheet counts from navigation, not from now.
        if (document.documentElement?.hasAttribute?.('data-auth-caption')) {
            this.waitingCaptionShown = true;
            this.captionShownAt = 0;
        }
        this.render();
        showSurface(this.overlay);
        // The dialog's own backdrop is now painted; the early arrival layer from
        // index.html (same dim, same spinner, same caption) can go without a
        // visible change.
        document.documentElement?.removeAttribute?.('data-auth-arriving');
        document.documentElement?.removeAttribute?.('data-auth-caption');
        this.focusModal();

        const tabBtn = document.getElementById('account-tab-btn');
        if (tabBtn) tabBtn.setAttribute('aria-expanded', 'true');

        this.escapeHandler = (e) => this.handleModalKeydown(e);
        document.addEventListener('keydown', this.escapeHandler);
        this.maybeAutoPromptPasskey();
    }

    /**
     * A new Google account gets one setup prompt, right after signing in.
     * Opening the site later never raises the passkey sheet by itself: the
     * card waits for Create passkey (people who backed out once were asked
     * again on every visit). Returning users choose their passkey.
     */
    maybeAutoPromptPasskey() {
        const state = this.accountState || {};
        if (!this.isOpen || this.passkeySetupAfterSignIn !== true) return;
        if (this.passkeyAutoPromptAttempted || this.oauthHandoffPending || this.usernameLoginIntent) return;
        if (state.busy || state.error || state.passkeySupported === false) return;
        if (state.oauthRecoveryRequired || state.oauthLegacyPasskeyRequired) return;
        const setup = state.oauthSetupRequired === true;
        // An existing keyring does not tell us which domain holds its passkey.
        // Let returning users choose current-site unlock or preview recovery
        // before a native prompt hides those choices behind a phone QR code.
        if (!setup || !state.sessionVerified) return;
        this.passkeyAutoPromptAttempted = true;
        // Match username setup: hold the shared explanation, then open the
        // OS prompt. Never postpone the account/key operation once it starts.
        const viewVersion = this.loginViewVersion;
        const accountId = state.accountId;
        this.oauthIntroPending = true;
        this.render();
        this.focusModal();
        this.animationTimeouts.push(setTimeout(() => {
            if (!this.isOpen || viewVersion !== this.loginViewVersion) return;
            this.oauthIntroPending = false;
            const current = this.accountService.getState();
            if (current.accountId !== accountId || !current.sessionVerified ||
                !current.oauthSetupRequired || current.busy || current.error ||
                current.passkeySupported === false || current.oauthRecoveryRequired ||
                current.oauthLegacyPasskeyRequired) {
                this.render();
                return;
            }
            void this.handleOAuthKeyringUnlock({ restoreRetryFocus: true });
        }, this.remainingPasskeyIntroMs()));
    }

    async openForUsername(username, returnFocusEl = null, { autoContinue = false, onBlocked = null } = {}) {
        const blocked = () => {
            if (!onBlocked) return;
            onBlocked();
            this.app?.showToast?.('Finish the current sign-in, then reload to switch accounts.', 'info');
        };
        if (!this.overlay || this.usernameHandoffPending ||
            this.usernameContinuePending || this.usernamePasskeyBusy || this.oauthHandoffPending) return blocked();
        if (this.authenticationExitPending || this.accountState?.busy ||
            (this.recoveryStep !== 'idle' && this.recoveryStep !== undefined)) return blocked();
        // A bootstrap subscription may already have opened the idle form.
        // Reuse that surface for an explicit account switch, never an active ceremony.
        if (this.isOpen && this.creationStep !== 'idle') return blocked();
        if (this.isOpen) {
            // An explanatory timer has not started a ceremony yet. Retire it
            // before reusing the surface so it cannot prompt for the old owner.
            this.loginViewVersion += 1;
            this.clearAnimationTimeouts();
            this.oauthIntroPending = false;
        }
        this.dismissOverlaySidebar();
        this.usernameLoginIntent = true;
        this.identifierMode = 'username';
        this.usernameInputValue = String(username || '')
            .normalize('NFKC')
            .trim()
            .toLowerCase();
        const state = this.accountState || {};
        // An explicit username owns this ceremony; remembered Google/legacy
        // unlock flags belong to the old account, not the requested username.
        this.usernameHandoffPending = autoContinue && Boolean(this.usernameInputValue) &&
            this.getIdentifierMode() === 'username' && !state.busy &&
            state.passkeySupported !== false;
        if (!this.isOpen) this.open(returnFocusEl);
        else this.render();
        if (!this.usernameHandoffPending) {
            this.focusModal('account-username-input');
            return;
        }
        const viewVersion = this.loginViewVersion;
        try {
            await this.handleAccountContinue();
        } finally {
            if (viewVersion === this.loginViewVersion) {
                this.usernameHandoffPending = false;
                // The held first-time explanation is already drawn and
                // focused; redrawing would cut its entrance short.
                if (this.isOpen && !this.usernameIntroPending) {
                    this.render();
                    this.focusModal(this.usernameUnlockReady || this.creationStep === 'username_ready'
                        ? 'account-username-unlock-btn' : 'account-username-input');
                }
            }
        }
    }

    getModalFocusable() {
        // A card drawn as a passkey wait is not visible: its controls are not
        // stops for Tab (Enter on its hidden Close would end the sign-up).
        return this.overlay
            ? [...this.overlay.querySelectorAll(MODAL_FOCUSABLE_SELECTOR)]
                .filter(element => !element.closest?.('[data-waiting="true"]'))
            : [];
    }

    focusModal(preferredId = '') {
        if (!this.isOpen || !this.overlay) return;
        const preferred = preferredId ? document.getElementById(preferredId) : null;
        if (preferred && this.overlay.contains(preferred) && preferred.focus &&
            !preferred.closest?.('[data-waiting="true"]')) {
            preferred.focus();
            return;
        }
        // During a passkey wait only the caption is on screen: hold focus on
        // the dialog itself, so a second Enter (people press it twice) or a
        // Space does nothing rather than pressing the invisible Close.
        const waiting = this.overlay.querySelector('[role="dialog"][data-waiting="true"]');
        const target = waiting ||
            this.getModalFocusable()[0] ||
            this.overlay.querySelector('[role="dialog"]');
        target?.focus?.({ preventScroll: true });
    }

    handleModalKeydown(event) {
        if (!this.isOpen) return;
        if (event.key === 'Escape') {
            event.preventDefault();
            this.handleCloseAttempt();
            return;
        }
        if (event.key !== 'Tab') return;
        const focusable = this.getModalFocusable();
        if (focusable.length === 0) {
            event.preventDefault();
            this.overlay.querySelector('[role="dialog"]')?.focus?.();
            return;
        }
        const first = focusable[0];
        const last = focusable.at(-1);
        const active = document.activeElement;
        const outside = !this.overlay.contains(active);
        if ((event.shiftKey && (active === first || outside)) ||
            (!event.shiftKey && (active === last || outside))) {
            event.preventDefault();
            (event.shiftKey ? last : first).focus();
        }
    }

    /**
     * On a host that requires sign-in, the dialog is the page until an
     * account is unlocked: no close control, Escape does nothing.
     */
    mustStaySignedIn() {
        if (this.app?.getSignInPolicy?.()?.required !== true) return false;
        // With zkAPI in the build there is always a way to chat without an
        // account, so the dialog is an offer with a close button, not a wall.
        if (this.app?.hasPaymentModes?.() === true) return false;
        const state = this.accountState || {};
        return !(state.accountId && state.status === 'unlocked');
    }

    handleCloseAttempt() {
        // Log out owns the page until the account is cleared.
        if (this.loggingOut) return;
        if (this.mustStaySignedIn()) {
            // Cancelling a half-done sign-up is still allowed; it returns to
            // the form rather than to the page behind.
            if (this.creationStep !== 'idle' && this.creationStep !== 'complete' &&
                this.creationStep !== 'recovery' && this.creationStep !== 'oauth_authorizing' &&
                !(this.generatedUsername && this.creationStep === 'confirming')) {
                this.handleCancelCreation();
                this.render();
            }
            return;
        }
        // Don't allow closing during recovery step - user must save their codes
        // Username finalization is also non-cancellable once its key is being
        // registered; cancelling would zero the key during that commit.
        if (
            this.creationStep === 'recovery' ||
            this.creationStep === 'oauth_authorizing' ||
            (this.generatedUsername && this.creationStep === 'confirming')
        ) {
            return;
        }
        if (this.creationStep !== 'idle' && this.creationStep !== 'complete') {
            this.handleCancelCreation();
        }
        this.close();
    }

    close({ afterAuthentication = false } = {}) {
        if (!this.isOpen || !this.overlay) return;
        this.isOpen = false;
        this.sharedAccountHandoffOpen = false;
        this.usernameLoginIntent = false;
        this.loginViewVersion += 1;
        this.usernameHandoffPending = false;
        this.usernameUnlockReady = false;
        this.waitingCaptionShown = false;
        this.usernameIntroPending = false;
        this.oauthIntroPending = false;
        if (!afterAuthentication) {
            this.accountService.abortPasskeyCeremony?.();
            void this.accountService.cancelBrowserOAuthAttempt?.().catch(() => {
                this.accountService.setError('Could not cancel sign-in. Please try again.');
            });
        }
        this.dropHeldRegistration();
        hideSurface(this.overlay, { clear: true });
        this.clearAnimationTimeouts();

        const tabBtn = document.getElementById('account-tab-btn');
        if (tabBtn) tabBtn.setAttribute('aria-expanded', 'false');
        if (this.escapeHandler) {
            document.removeEventListener('keydown', this.escapeHandler);
            this.escapeHandler = null;
        }
        this.reopenOverlaySidebar({ afterAuthentication });
        // Restoring focus is programmatic; rings are gated on
        // html[data-keyboard-nav], so nothing lights up after login/unlock.
        if (this.returnFocusEl?.focus) this.returnFocusEl.focus();
        this.returnFocusEl = null;
    }

    resetCreationFlow() {
        this.registrationUnconfirmed = false;
        this.usernameUnlockReady = false;
        this.creationStep = 'idle';
        this.generatedAccountId = null;
        this.generatedUsername = null;
        this.generatedRecoveryCode = null;
        this.accountIdCopied = false;
        this.recoveryCodeCopied = false;
        this.creationError = null;
        this.isLoadingAccountId = false;
        this.oauthProvider = null;
        this.revealedDigits = 0;
        this.waitingCaptionShown = false;
        this.usernameIntroPending = false;
        this.oauthIntroPending = false;
        this.clearAnimationTimeouts();
    }

    clearAnimationTimeouts() {
        this.animationTimeouts.forEach(id => clearTimeout(id));
        this.animationTimeouts = [];
    }

    escapeHtml(text) {
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }

    formatAccountId(accountId) {
        if (!accountId) return '';
        const normalized = accountId.replace(/\s+/g, '');
        return normalized.match(/.{1,4}/g)?.join(' ') || normalized;
    }

    formatTimeAgo(timestamp) {
        if (!timestamp) return '';
        const seconds = Math.floor((Date.now() - timestamp) / 1000);
        if (seconds < 10) return 'just now';
        if (seconds < 60) return `${seconds}s ago`;
        const minutes = Math.floor(seconds / 60);
        if (minutes < 60) return `${minutes}m ago`;
        const hours = Math.floor(minutes / 60);
        if (hours < 24) return `${hours}h ago`;
        const days = Math.floor(hours / 24);
        return `${days}d ago`;
    }

    // =========================================================================
    // Creation Flow Handlers
    // =========================================================================

    getOAuthProviderLabel(provider = this.accountState?.oauthProvider || this.oauthProvider) {
        return provider === 'apple' ? 'Apple' : 'Google';
    }

    /**
     * The landing page ran the Google popup and handed over its completion
     * token; only the spinner is drawn while the session is finished here.
     */
    async openForOAuthCompletion(provider, completionToken, returnFocusEl = null, { beforeComplete = null } = {}) {
        // Clearing a previous account can open the signed-out dialog through
        // the account subscription before this handoff arrives. Reuse it;
        // only an in-flight completion should suppress a duplicate handoff.
        if (!this.overlay || this.oauthHandoffPending) return;
        this.oauthHandoffPending = true;
        this.oauthProvider = provider;
        if (!this.isOpen) this.open(returnFocusEl);
        else this.render();
        // open() resets creation state. Guard dismissal while old-account
        // cleanup is still running, before the service itself becomes busy.
        this.creationStep = 'oauth_authorizing';
        try {
            if (beforeComplete) await beforeComplete();
            await this.handleOAuthAuthentication(provider, { completionToken });
        } catch {
            this.oauthHandoffPending = false;
            this.creationStep = 'idle';
            this.accountService.setError('Could not finish signing in. Please try again.');
            this.render();
        }
    }

    async handleOAuthAuthentication(provider, { completionToken = null } = {}) {
        this.usernameLoginIntent = false;
        this.oauthProvider = provider;
        this.passkeyAutoPromptAttempted = false;
        this.passkeySetupAfterSignIn = true;
        this.creationStep = 'oauth_authorizing';
        this.creationError = null;
        this.oauthHandoffPending = Boolean(completionToken);
        this.render();

        const result = await this.accountService.authenticateWithOAuth(provider, { completionToken });
        this.oauthHandoffPending = false;
        if (!result) {
            this.creationStep = 'idle';
            this.oauthProvider = null;
            if (!this.accountService.getState?.()?.error) {
                this.accountService.setError?.('Could not finish signing in. Please try again.');
            }
            this.render();
            return;
        }

        const providerLabel = this.getOAuthProviderLabel(provider);
        this.creationStep = 'idle';
        if (result.status === 'unlocked') {
            this.app?.showToast?.(`Signed in with ${providerLabel}`, 'success');
            if (result.newAccount === true) {
                this.completeFirstAccountRouting();
            } else {
                this.close({ afterAuthentication: true });
            }
            return;
        }
        this.render();
        // OAuth completes inside an already-open dialog. If it resolved to a
        // new keyring setup, schedule its creation prompt. Existing keyrings
        // stay on the explicit unlock/recovery choices.
        this.maybeAutoPromptPasskey();
    }

    completeFirstAccountRouting() {
        this.close({ afterAuthentication: true });
        this.app?.notifyFirstAccountReady?.();
    }

    async handleConnectOAuth(provider) {
        const providerLabel = this.getOAuthProviderLabel(provider);
        const result = await this.accountService.authenticateWithOAuth(
            provider,
            { link: true }
        );
        if (result?.status === 'linked') {
            this.app?.showToast?.(`${providerLabel} connected`, 'success');
        }
    }

    startDigitRevealAnimation() {
        const totalDigits = 16;
        const revealDelay = 60;

        for (let i = 0; i <= totalDigits; i++) {
            const timeoutId = setTimeout(() => {
                this.revealedDigits = i;
                this.updateDigitDisplay();

                if (i === totalDigits) {
                    const triggerTimeout = setTimeout(() => this.handlePasskeyRegistration(), 400);
                    this.animationTimeouts.push(triggerTimeout);
                }
            }, i * revealDelay);
            this.animationTimeouts.push(timeoutId);
        }
    }

    updateDigitDisplay() {
        const display = this.overlay.querySelector('.account-number-text');
        if (!display || !this.generatedAccountId) return;
        const revealed = this.generatedAccountId.substring(0, this.revealedDigits);
        const placeholder = '\u2007'.repeat(16 - this.revealedDigits);
        const full = revealed + placeholder;
        display.textContent = full.match(/.{1,4}/g)?.join(' ') || full;
    }

    async handlePasskeyRegistration() {
        const viewVersion = this.loginViewVersion;
        const isCurrent = () => this.isOpen && viewVersion === this.loginViewVersion;
        const startedAt = Date.now();
        const success = await this.accountService.registerPasskeyForPreparedAccount();
        if (!isCurrent()) return;
        const sheetMs = Date.now() - startedAt;

        if (success) {
            if (this.generatedUsername) {
                this.creationStep = 'confirming';
                this.creationError = null;
                this.render();
                try {
                    await this.accountService.completeAccountRegistration();
                    if (!isCurrent()) return;
                    this.creationStep = 'complete';
                    this.app?.showToast?.('Account created successfully', 'success', 3000, { position: 'top-center' });
                    this.completeFirstAccountRouting();
                } catch (error) {
                    if (!isCurrent()) return;
                    // The server would not finish the account — almost
                    // always because the sheet sat open past the challenge's
                    // life. The name stays: one plain line says why, and Try
                    // again reserves it afresh and opens the sheet.
                    this.accountService.cancelPendingAccount();
                    this.generatedAccountId = null;
                    this.creationStep = 'username_ready';
                    // A lost reply (timeout, dropped connection, 5xx) may have
                    // come after the account was made: Try again then checks
                    // the name first and signs in to it rather than hitting
                    // "unavailable" for the person's own new account.
                    this.registrationUnconfirmed = Boolean(error?.accountCreated) || isAmbiguousAccountFailure(error);
                    const serverError = Number(error?.status) >= 500;
                    this.creationError = error?.accountCreated
                        ? String(error.message)
                        : this.registrationUnconfirmed
                            ? (serverError ? toFriendlyAccountError(error) : REGISTRATION_UNCONFIRMED_MESSAGE)
                            : looksLikeExpiredChallenge(error, Date.now() - startedAt)
                                ? PASSKEY_EXPIRED_MESSAGE
                                : toFriendlyAccountError(error) || 'Your account couldn\u2019t be finished.';
                    this.waitingCaptionShown = false;
                    this.render();
                    this.focusModal('account-username-unlock-btn');
                }
                return;
            }
            this.generatedRecoveryCode = this.accountService.generateRecoveryForPreparedAccount();
            this.creationStep = 'recovery';
            this.recoveryCodeCopied = false;
            this.creationError = null;
        } else if (this.generatedUsername) {
            const cancelled = /cancel/i.test(this.accountState?.error || '');
            if (cancelled && sheetMs < SHEET_REFUSED_MS) {
                // The browser refused to open the sheet without a fresh
                // click (the activation from Enter had lapsed): keep the
                // name and offer the click. Refused right after a click, the
                // click is not what is missing: say so, or the card would
                // simply come back as if the button did nothing.
                this.accountService.clearErrors?.();
                this.creationStep = 'username_ready';
                this.creationError = this.sheetFromClick ? PASSKEY_BLOCKED_MESSAGE : null;
                this.waitingCaptionShown = false;
            } else {
                // Cancel is "not now": back to the start, name forgotten,
                // nothing created or reserved. Any other failure goes back
                // the same way with the reason under the form.
                this.returnToUsernameForm(
                    cancelled ? '' : toFriendlyAccountError({ message: this.accountState?.error }) || 'Passkey registration failed.',
                    { hold: true }
                );
                return;
            }
        } else {
            this.creationStep = 'passkey_retry';
            this.creationError = this.accountState?.error || 'Passkey registration failed.';
        }
        this.render();
    }

    /**
     * First-time setup is over: back to an empty username field. A
     * reservation the server still honours (the sheet was cancelled or the
     * authenticator failed) is held, so typing the same name again within
     * its minute continues with it instead of being refused as unavailable;
     * one the server rejected is dropped.
     */
    returnToUsernameForm(message = '', { hold = false } = {}) {
        // The hold counts from the reservation, not from now: the challenge
        // behind it expires a minute after /auth/init however long the sheet
        // was open.
        const held = hold && this.generatedUsername && this.generatedAccountId
            ? { username: this.generatedUsername, accountId: this.generatedAccountId, at: this.accountService.getPendingReservedAt?.() || Date.now() }
            : null;
        if (!held) {
            this.accountService.cancelPendingAccount();
            if (this.generatedUsername) this.accountService.forgetHeldRegistration?.();
        }
        this.resetCreationFlow();
        this.heldRegistration = held;
        this.usernameInputValue = '';
        this.accountService.clearErrors();
        if (message) this.accountService.setError(message);
        this.render();
        this.focusModal('account-username-input');
    }

    handleRetryPasskey() {
        this.creationStep = 'passkey';
        this.creationError = null;
        this.revealedDigits = 16;
        this.render();

        const timeoutId = setTimeout(() => this.handlePasskeyRegistration(), 200);
        this.animationTimeouts.push(timeoutId);
    }

    async handleCopyAccountId() {
        if (!this.generatedAccountId) return;
        try {
            await navigator.clipboard.writeText(this.generatedAccountId);
            this.accountIdCopied = true;
            this.render();
            this.app?.showToast?.('Account ID copied', 'success');
        } catch (error) {
            console.error('Failed to copy account ID:', error);
            this.app?.showToast?.('Failed to copy, please copy manually', 'error');
        }
    }

    async handleCopyRecoveryCode() {
        if (!this.generatedRecoveryCode) return;
        try {
            await navigator.clipboard.writeText(this.generatedRecoveryCode);
            this.recoveryCodeCopied = true;
            this.render();
            this.app?.showToast?.('Recovery code copied', 'success');
        } catch (error) {
            console.error('Failed to copy recovery code:', error);
            this.app?.showToast?.('Failed to copy, please copy manually', 'error');
        }
    }

    async handleCopyBoth() {
        if (!this.generatedAccountId || !this.generatedRecoveryCode) return;
        try {
            const text = `Account ID: ${this.generatedAccountId}\nRecovery code: ${this.generatedRecoveryCode}`;
            await navigator.clipboard.writeText(text);
            this.accountIdCopied = true;
            this.recoveryCodeCopied = true;
            this.render();
            this.app?.showToast?.('Both copied', 'success');
        } catch (error) {
            console.error('Failed to copy:', error);
            this.app?.showToast?.('Failed to copy, please copy manually', 'error');
        }
    }

    async handleConfirmRecoverySaved() {
        this.creationStep = 'confirming';
        this.creationError = null;
        this.render();

        try {
            await this.accountService.completeAccountRegistration();
            this.creationStep = 'complete';
            this.app?.showToast?.('Account created successfully', 'success', 3000, { position: 'top-center' });
            this.completeFirstAccountRouting();
        } catch (error) {
            this.creationStep = 'error';
            this.creationError = error.message || 'Registration failed.';
            this.render();
        }
    }

    async handleCancelCreation() {
        if (this.creationStep.startsWith('oauth_') || this.accountState?.oauthSetupRequired) {
            await this.accountService.cancelBrowserOAuthAttempt?.();
        }
        this.accountService.cancelPendingAccount();
        this.resetCreationFlow();
        this.render();
    }

    async handleStartOver() {
        if (this.accountState?.oauthSetupRequired) {
            await this.accountService.cancelBrowserOAuthAttempt?.();
        }
        this.accountService.cancelPendingAccount();
        this.resetCreationFlow();
        this.render();
    }

    // =========================================================================
    // Existing Account Handlers
    // =========================================================================

    getIdentifierMode() {
        if (this.usernameLoginIntent) return 'username';
        const state = this.accountState || {};
        // Preserve a remembered legacy account's unlock/recovery path for
        // callers that have not already cleared a mismatched account binding.
        if (state.accountId && !state.username &&
            (!(state.googleLinked || state.appleLinked) || state.encryptionMode === 'LEGACY_PASSKEY')) return 'accountId';
        return this.identifierMode || 'username';
    }

    handleUsernameInput(event) {
        this.usernameInputValue = event.target.value;
        if (event.isComposing || !/^(?:Enter a username|Username|Usernames|That username)/i.test(this.accountState?.error || '')) return;
        const { selectionStart, selectionEnd, selectionDirection } = event.target;
        // clearErrors publishes synchronously and replaces the form. Keep typing
        // in the new field without losing the caret or clearing unrelated errors.
        this.accountService.clearErrors();
        const input = document.getElementById('account-username-input');
        input?.focus();
        if (selectionStart != null && selectionEnd != null) {
            input?.setSelectionRange?.(selectionStart, selectionEnd, selectionDirection);
        }
    }

    async handleAccountContinue() {
        if (this.usernameContinuePending || this.usernamePasskeyBusy || this.usernameUnlockReady ||
            this.creationStep !== 'idle' || this.accountState?.busy ||
            this.accountState?.passkeySupported === false) return;
        if (this.getIdentifierMode() === 'accountId') {
            return this.handleAccountPasskeyUnlock();
        }
        const username = this.usernameInputValue || this.accountState?.username || '';
        const viewVersion = this.loginViewVersion;
        const held = this.takeHeldRegistration(String(username).normalize('NFKC').trim().toLowerCase());
        if (held) {
            // Same name as the setup they backed out of a moment ago: its
            // reservation and challenge are still good, so continue with
            // them rather than asking the server for a name it holds for us.
            this.accountService.clearErrors();
            this.registrationUnconfirmed = true;
            this.generatedUsername = held.username;
            this.generatedAccountId = held.accountId;
            this.creationStep = 'username_ready';
            this.creationError = null;
            this.startPasskeyIntro(viewVersion);
            return;
        }
        this.usernameContinuePending = true;
        this.savedAccountMismatch = false;
        this.accountService.clearErrors();
        this.render();
        try {
            const next = await this.accountService.prepareUsernameContinuation(username, { lookupOnly: true });
            if (!this.isOpen || viewVersion !== this.loginViewVersion) {
                return;
            }
            if (next.kind === 'login') {
                // The explanation can stay open longer than a login challenge's TTL.
                // Unlock requests a fresh challenge, never reserves a new username.
                this.usernameUnlockReady = true;
            } else {
                // No /auth/init reservation or expiring registration challenge
                // exists until the user clicks Create passkey on the explanation.
                this.generatedAccountId = null;
                this.generatedUsername = String(username).normalize('NFKC').trim().toLowerCase();
                this.creationStep = 'username_ready';
                this.creationError = null;
                this.isLoadingAccountId = false;
                // Drawn as the held explanation from this very frame, never
                // as the Create passkey card first.
                this.usernameIntroPending = true;
                this.render();
            }
        } catch (error) {
            if (this.isOpen && viewVersion === this.loginViewVersion) {
                // A new name on a browser that remembers another account:
                // the form offers Forget saved account next to this line.
                this.savedAccountMismatch = error?.code === SAVED_ACCOUNT_MISMATCH;
                this.accountService.setError(toFriendlyAccountError(error) || 'Unable to continue. Please try again.');
            }
        } finally {
            this.usernameContinuePending = false;
            if (this.isOpen && viewVersion === this.loginViewVersion) {
                // A returning username account goes straight to its passkey.
                // A new one first fills the silence: the dimmed page says a
                // passkey comes next and why, is held for PASSKEY_INTRO_MS,
                // and then the sheet opens on its own — still inside the
                // activation window of the Enter press. If the browser
                // refuses, or the sheet is cancelled, the Create passkey
                // card takes over and a click opens the sheet instead.
                if (this.creationStep === 'username_ready' && this.usernameIntroPending) {
                    // Already drawn on the frame the lookup resolved;
                    // redrawing here would cut the caption's entrance short.
                    this.focusModal();
                    this.animationTimeouts.push(setTimeout(() => {
                        if (!this.isOpen || viewVersion !== this.loginViewVersion) return;
                        this.usernameIntroPending = false;
                        void this.handleUsernamePasskeyContinue();
                    }, this.remainingPasskeyIntroMs()));
                    return;
                }
                this.render();
                this.focusModal(this.usernameUnlockReady ? 'account-username-unlock-btn' : 'account-username-input');
                if (this.usernameUnlockReady) void this.handleUsernamePasskeyContinue();
            }
        }
    }

    async handleUsernamePasskeyContinue() {
        if (!this.isOpen || this.usernamePasskeyBusy || this.usernameContinuePending ||
            this.accountState?.busy || this.accountState?.passkeySupported === false) return;
        const isSetup = Boolean(this.generatedUsername) &&
            ['username_ready', 'passkey_retry'].includes(this.creationStep);
        if (!isSetup && !this.usernameUnlockReady) return;
        const viewVersion = this.loginViewVersion;
        const isCurrent = () => this.isOpen && viewVersion === this.loginViewVersion;
        this.usernamePasskeyBusy = true;
        this.accountService.clearErrors();
        if (isSetup) {
            this.creationStep = 'passkey';
            this.creationError = null;
        }
        this.render();
        const startedAt = Date.now();
        try {
            if (isSetup && this.registrationUnconfirmed) {
                // The last finish may have made the account. If the name
                // exists now, it is theirs (just registered with this
                // passkey): sign in to it instead of reserving it again.
                const name = this.generatedUsername;
                const next = await this.accountService.prepareUsernameContinuation(name, { lookupOnly: true });
                if (!isCurrent()) return;
                this.registrationUnconfirmed = false;
                if (next.kind === 'login') {
                    this.resetCreationFlow();
                    this.usernameInputValue = name;
                    this.usernameLoginIntent = true;
                    this.identifierMode = 'username';
                    this.usernameUnlockReady = true;
                    this.render();
                    await this.handleAccountPasskeyUnlock();
                    return;
                }
            }
            if (isSetup) {
                if (!this.generatedAccountId) {
                    await this.accountService.prepareAccount(this.generatedUsername);
                    if (!isCurrent()) return;
                    this.generatedAccountId = this.accountService.getPendingAccountId();
                }
                await this.handlePasskeyRegistration();
            } else {
                await this.handleAccountPasskeyUnlock();
                // A sheet confirmed after the login challenge lapsed comes
                // back as a bare "Authentication failed"; say what happened.
                const error = isCurrent() ? this.accountState?.error : '';
                if (error && looksLikeExpiredChallenge(error, Date.now() - startedAt)) {
                    this.accountService.setError(PASSKEY_EXPIRED_MESSAGE);
                }
            }
        } catch (error) {
            if (!isCurrent()) return;
            if (isSetup && isAmbiguousAccountFailure(error) && this.generatedUsername) {
                // Offline or the server stumbled: keep the name on the card
                // with Try again, rather than emptying the form.
                this.accountService.cancelPendingAccount();
                this.generatedAccountId = null;
                this.creationStep = 'username_ready';
                this.creationError = toFriendlyAccountError(error);
                this.waitingCaptionShown = false;
            } else if (isSetup) {
                // The name could not be reserved (taken meanwhile): back to
                // the start with the reason under the form.
                this.accountService.forgetHeldRegistration?.();
                this.returnToUsernameForm(toFriendlyAccountError(error) || 'Unable to create your passkey. Please try again.');
            } else {
                this.accountService.setError(toFriendlyAccountError(error) || 'Unable to unlock. Please try again.');
            }
        } finally {
            this.sheetFromClick = false;
            this.usernamePasskeyBusy = false;
            if (isCurrent()) {
                this.render();
                // Script-triggered WebAuthn can move focus outside the dialog.
                // A cancelled/failed automatic prompt must return keyboard
                // users to the enabled retry action.
                if (!isSetup && this.usernameUnlockReady) {
                    this.focusModal('account-username-unlock-btn');
                } else if (isSetup && this.creationStep === 'username_ready') {
                    // The browser refused the automatic sheet: the click is here.
                    this.focusModal('account-username-unlock-btn');
                } else if (isSetup && this.creationStep === 'idle') {
                    this.focusModal('account-username-input');
                }
            }
        }
    }

    handleUsernamePasskeyBack() {
        if (this.usernamePasskeyBusy || this.accountState?.busy) return;
        // A live reservation is kept for the same name; one the server has
        // already rejected is useless and goes.
        const hold = this.generatedUsername && this.generatedAccountId && this.creationStep !== 'error'
            ? { username: this.generatedUsername, accountId: this.generatedAccountId, at: this.accountService.getPendingReservedAt?.() || Date.now() }
            : null;
        if (this.generatedUsername && !hold) this.accountService.cancelPendingAccount();
        this.resetCreationFlow();
        this.heldRegistration = hold;
        this.accountService.clearErrors();
        this.render();
        this.focusModal('account-username-input');
    }

    dropHeldRegistration() {
        if (!this.heldRegistration) return;
        this.heldRegistration = null;
        this.accountService.cancelPendingAccount();
    }

    /** The held reservation for this username, if it is still usable. */
    takeHeldRegistration(username) {
        const held = this.heldRegistration;
        // After a reload or a trip Back to the landing page the dialog has
        // forgotten, but the server still holds the name for this browser.
        if (!held) return this.accountService.resumeHeldRegistration?.(username) || null;
        const usable = held.username === username &&
            Date.now() - held.at < HELD_REGISTRATION_MS &&
            this.accountService.hasPendingAccount?.() !== false;
        if (!usable) {
            this.dropHeldRegistration();
            return null;
        }
        this.heldRegistration = null;
        return held;
    }

    /**
     * Fill the silence before the first-time passkey sheet: the dimmed page
     * says a passkey comes next and why, held for PASSKEY_INTRO_MS, then the
     * sheet opens on its own inside the activation window of the user's
     * Enter press or click.
     */
    startPasskeyIntro(viewVersion) {
        this.usernameIntroPending = true;
        this.render();
        this.focusModal();
        this.animationTimeouts.push(setTimeout(() => {
            if (!this.isOpen || viewVersion !== this.loginViewVersion) return;
            this.usernameIntroPending = false;
            void this.handleUsernamePasskeyContinue();
        }, this.remainingPasskeyIntroMs()));
    }

    async handleAccountPasskeyUnlock(preparedChallenge = null) {
        const usesAccountId = this.getIdentifierMode() === 'accountId';
        const viewVersion = this.loginViewVersion;
        const wasOpen = this.isOpen;
        this.authenticationExitPending = true;
        try {
            const success = usesAccountId
                ? await this.accountService.unlockWithPasskey(
                    this.accountState?.accountId || this.accountInputValue?.trim()
                )
                : await this.accountService.unlockWithUsername(
                    this.usernameInputValue || this.accountState?.username,
                    { action: 'username_login', ...(preparedChallenge ? { preparedChallenge } : {}) }
                );
            if (viewVersion !== this.loginViewVersion || (wasOpen && !this.isOpen)) return;
            if (success) {
                this.close({ afterAuthentication: true });
                this.app?.showToast?.('Account unlocked', 'success', 1500);
            } else if (usesAccountId && this.accountService.getState().recoveryRequired) {
                this.showRecoveryInput = true;
                this.render();
            }
        } finally {
            this.authenticationExitPending = false;
        }
    }

    async handleAccountRecoveryUnlock() {
        const usesAccountId = this.getIdentifierMode() === 'accountId';
        const recoveryCode = this.recoveryInputValue;

        // Clear any previous errors before starting
        this.accountService.clearErrors();

        // Show "adding passkey" state before prompting
        this.recoveryStep = 'adding_passkey';
        this.render();

        // Brief delay for user to see the message before passkey prompt
        await new Promise(resolve => setTimeout(resolve, 0));

        this.authenticationExitPending = true;
        try {
            // Step 3: Call recovery (this triggers the passkey prompt)
            if (!usesAccountId) {
                throw new Error('Username accounts do not support recovery codes');
            }
            const success = await this.accountService.unlockWithRecoveryCode(
                this.accountState?.accountId || this.accountInputValue?.trim(),
                recoveryCode
            );

            if (success) {
                this.recoveryStep = 'idle';
                this.showRecoveryInput = false;
                this.recoveryInputValue = '';
                this.close({ afterAuthentication: true });
                this.app?.showToast?.('Account recovered successfully', 'success');
            } else {
                this.recoveryStep = 'idle';
                this.render();
            }
        } catch (error) {
            this.recoveryStep = 'idle';
            this.render();
        } finally {
            this.authenticationExitPending = false;
        }
    }

    async handleOAuthRecoveryUnlock() {
        const providerLabel = this.getOAuthProviderLabel(
            this.accountState?.oauthProvider
        );
        this.authenticationExitPending = true;
        try {
            const success = await this.accountService.unlockOAuthWithRecoveryCode(
                this.recoveryInputValue
            );
            if (success) {
                this.recoveryInputValue = '';
                this.close({ afterAuthentication: true });
                this.app?.showToast?.(`Signed in with ${providerLabel}`, 'success');
            }
        } finally {
            this.authenticationExitPending = false;
        }
    }

    async handleOAuthKeyringUnlock({ restoreRetryFocus = false, usePrelaunchPasskey = false } = {}) {
        const state = this.accountService.getState();
        if (usePrelaunchPasskey && !this.accountService.canUsePrelaunchPasskey?.()) return;
        const isFirstAccountSetup = state.oauthSetupRequired === true;
        const viewVersion = this.loginViewVersion;
        const wasOpen = this.isOpen;
        let success = false;
        this.authenticationExitPending = true;
        try {
            success = state.oauthLegacyPasskeyRequired
                ? await this.accountService.unlockWithPasskey(
                    state.accountId,
                    { action: 'oauth_legacy_passkey' }
                )
                : state.oauthSetupRequired
                    ? await this.accountService.setupOAuthKeyring()
                    : await this.accountService.unlockOAuthKeyring(null, { usePrelaunchPasskey });
            if (viewVersion !== this.loginViewVersion || (wasOpen && !this.isOpen)) return;
            if (success) {
                if (isFirstAccountSetup) this.completeFirstAccountRouting();
                else this.close({ afterAuthentication: true });
                this.app?.showToast?.('Encrypted data unlocked', 'success', 3000, { position: 'composer' });
            }
        } finally {
            this.authenticationExitPending = false;
            if (restoreRetryFocus && !success && wasOpen && this.isOpen &&
                viewVersion === this.loginViewVersion) {
                this.render();
                this.focusModal('oauth-keyring-submit-btn');
            }
        }
    }

    async handleAccountCopyId() {
        if (!this.accountState?.accountId) return;
        try {
            await navigator.clipboard.writeText(this.accountState.accountId);
            this.app?.showToast?.('Account ID copied', 'success');
        } catch (error) {
            console.error('Failed to copy account ID:', error);
        }
    }

    handleAccountToggleRecovery() {
        this.showRecoveryInput = !this.showRecoveryInput;
        this.render();
    }

    async handleAccountClear() {
        this.closeAccountMenu();
        // Clearing the account notifies every subscriber, and this dialog
        // would redraw itself as the signed-out Log in form for the frame
        // before a host navigates away. Hold the dimmed page instead until
        // we know whether anyone is taking over.
        this.loggingOut = true;
        if (!this.isOpen) this.open();
        this.render();
        try {
            await this.accountService.clearLocalAccount();
        } catch (error) {
            this.loggingOut = false;
            throw error;
        }
        this.accountInputValue = '';
        this.usernameInputValue = '';
        this.identifierMode = null;
        this.recoveryInputValue = '';
        this.showRecoveryInput = false;
        this.resetCreationFlow();
        // A commercial host may route away (to its landing page) from here;
        // if it does, the dimmed page stays until the new page paints.
        if (this.app?.notifyLoggedOut?.() === true) return;
        this.loggingOut = false;
        if (this.app?.getPaymentMode?.() === 'zkapi') {
            // Logged out of the mode that needs no account: nothing to ask.
            this.close();
            return;
        }
        this.render();
    }

    togglePasskeyDetails() {
        this.passkeyDetailsOpen = !this.passkeyDetailsOpen;
        const button = this.overlay?.querySelector?.('#account-passkey-details-btn');
        const detail = this.overlay?.querySelector?.('#account-passkey-details');
        if (!button || !detail) {
            this.render();
            return;
        }
        button.setAttribute('aria-expanded', String(this.passkeyDetailsOpen));
        detail.setAttribute('data-open', String(this.passkeyDetailsOpen));
        detail.setAttribute('aria-hidden', String(!this.passkeyDetailsOpen));
        detail.toggleAttribute('inert', !this.passkeyDetailsOpen);
    }

    async handleForgetSavedAccount() {
        // Forgetting to make room for a new name keeps that name in the
        // field: the next Continue creates it.
        const keepName = this.savedAccountMismatch ? this.usernameInputValue : '';
        this.savedAccountMismatch = false;
        await this.accountService.clearLocalAccount();
        this.accountInputValue = '';
        this.usernameInputValue = keepName;
        this.identifierMode = null;
        this.recoveryInputValue = '';
        this.showRecoveryInput = false;
        this.resetCreationFlow();
        this.render();
        this.app?.showToast?.('Saved account removed from this device', 'success');
    }

    // =========================================================================
    // Render
    // =========================================================================

    render() {
        if (!this.overlay) return;

        if (!this.loggingOut) this.overlay.removeAttribute?.('data-logging-out');
        const activeElement = document.activeElement;
        const hadModalFocus = this.isOpen && this.overlay.contains(activeElement);
        const activeElementId = hadModalFocus ? activeElement?.id || '' : '';

        const state = this.accountState || {};
        const accountId = state.accountId;

        const oauthCreationInProgress = this.creationStep.startsWith('oauth_');
        // Registration owns this surface until it closes into Membership.
        // Sync may publish the new account ID before registration returns.
        const isCreationFlow = this.creationStep !== 'idle' &&
            (oauthCreationInProgress || Boolean(this.generatedUsername) || !accountId);
        if (this.loggingOut) {
            // Keep the usual dimmed backdrop while clearing the account,
            // then return to the login form without a white interstitial.
            this.overlay.setAttribute?.('data-logging-out', 'true');
            this.overlay.innerHTML = `
                <div role="dialog" aria-modal="true" aria-label="Logging out" tabindex="-1" class="account-unlock-card account-unlock-card-untitled" data-waiting="true">
                    <p class="account-unlock-body">Logging out…</p>
                </div>
                <div class="account-unlock-waiting" role="status"><span class="account-unlock-spinner account-unlock-waiting-spinner" aria-hidden="true"></span>
                <p class="account-unlock-waiting-title">Logging out…</p></div>
            `;
            return;
        }
        if (this.oauthHandoffPending) {
            // Same wait as a returning username: the sign-in already
            // happened on the landing page, so only the spinner is drawn.
            this.overlay.innerHTML = `
                <div role="dialog" aria-modal="true" aria-label="Signing in" tabindex="-1" class="account-unlock-card account-unlock-card-untitled" data-waiting="true">
                    <p class="account-unlock-body">Signing in with ${this.escapeHtml(this.getOAuthProviderLabel(this.oauthProvider))}…</p>
                </div>
                ${this.renderWaitingLayer()}
            `;
        } else if (isCreationFlow) {
            this.overlay.innerHTML = this.renderCreationFlow();
        } else if (this.usernameUnlockReady) {
            this.overlay.innerHTML = this.renderUsernameUnlockUI();
        } else if (this.usernameHandoffPending) {
            // The lookup is part of the same wait as the passkey prompt that
            // follows it: only the spinner is drawn, the status text is for
            // assistive technology.
            this.overlay.innerHTML = `
                <div role="dialog" aria-modal="true" aria-label="Checking username" tabindex="-1" class="account-unlock-card account-unlock-card-untitled" data-waiting="true">
                    <p class="account-unlock-body">Checking username…</p>
                </div>
                ${this.renderWaitingLayer({ username: this.usernameInputValue })}
            `;
        } else {
            this.overlay.innerHTML = this.renderAccountUI();
        }

        const dialog = this.overlay.querySelector('[role="dialog"]');
        if (
            dialog &&
            !isCreationFlow &&
            !this.usernameUnlockReady &&
            !this.usernameHandoffPending &&
            !this.oauthHandoffPending &&
            this.recoveryStep === 'idle' &&
            state.authBootstrapComplete !== false
        ) {
            const commercialSlot = document.createElement('div');
            commercialSlot.dataset.oaExtensionSlot = SLOT_NAMES.ACCOUNT_COMMERCIAL;
            commercialSlot.hidden = true;
            const actionRow = dialog.querySelector('[data-account-actions]');
            const actionParent = actionRow?.parentNode;
            if (actionParent?.insertBefore) actionParent.insertBefore(commercialSlot, actionRow);
            else dialog.appendChild(commercialSlot);
            this.app.refreshExtensionSlot?.(SLOT_NAMES.ACCOUNT_COMMERCIAL);
        }

        this.attachEventListeners();
        if (hadModalFocus) this.focusModal(activeElementId);
    }

    renderHeader(title, showClose = true, className = '') {
        return `
            <div class="flex items-center justify-between mb-4 ${className}">
                <h2 id="account-modal-title" class="account-dialog-title">${title}</h2>
                ${showClose ? `
                    <button id="close-account-modal" class="text-muted-foreground hover:text-foreground transition-colors p-1 -mr-1 rounded-lg hover:bg-accent" aria-label="Close">
                        <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="1.5">
                            <path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12"></path>
                        </svg>
                    </button>
                ` : ''}
            </div>
        `;
    }

    renderCreationFlow() {
        const step = this.creationStep;
        if (this.generatedUsername) return this.renderUsernameUnlockUI();
        const providerLabel = this.getOAuthProviderLabel();
        const title = this.generatedUsername && step !== 'error'
            ? 'Log in'
            : step === 'complete' ? 'Account Created'
                : step === 'error' ? 'Error'
                    : step.startsWith('oauth_') ? `Continue with ${providerLabel}`
                        : 'Create a passkey account';

        return `
            <div role="dialog" aria-modal="true" aria-labelledby="account-modal-title" tabindex="-1" class="${MODAL_CLASSES}">
                ${this.renderHeader(title)}
                <div class="flex-1 flex items-center justify-center">
                    ${this.renderCreationBody(step)}
                </div>
                <div class="mt-4">
                    ${this.renderCreationActions(step)}
                </div>
            </div>
        `;
    }

    renderCreationBody(step) {
        const providerLabel = this.getOAuthProviderLabel();
        if (this.generatedUsername && ['passkey', 'passkey_retry', 'confirming', 'complete'].includes(step)) {
            const retry = step === 'passkey_retry';
            return `
                <div class="w-full text-center py-6" role="${retry ? 'alert' : 'status'}">
                    ${retry ? '' : '<div class="w-10 h-10 border-2 border-blue-600 border-t-transparent rounded-full animate-spin mx-auto mb-3" aria-hidden="true"></div>'}
                    <p class="text-sm ${retry ? 'text-destructive' : 'text-muted-foreground'}">${retry
                        ? this.escapeHtml(this.creationError || 'Passkey cancelled. Try again.')
                        : 'Setting up your account…'}</p>
                </div>
            `;
        }
        switch (step) {
            case 'oauth_authorizing':
                {
                    const handoffLocation = window.electronAPI?.isElectron === true
                        ? 'your browser'
                        : 'the popup window';
                return `
                    <div class="w-full text-center py-6">
                        <div class="w-10 h-10 border-2 border-foreground border-t-transparent rounded-full animate-spin mx-auto mb-3"></div>
                        <p class="text-sm font-medium text-foreground mb-1">Waiting for ${providerLabel}...</p>
                        <p class="text-xs text-muted-foreground">Complete sign in in ${handoffLocation}.</p>
                    </div>
                `;
                }

            case 'passkey':
            case 'passkey_retry': {
                const isWaiting = this.isLoadingAccountId || this.revealedDigits < 16;
                const accountIdDisplay = (() => {
                    if (!this.generatedAccountId || this.revealedDigits === 0) {
                        return '\u2007\u2007\u2007\u2007 \u2007\u2007\u2007\u2007 \u2007\u2007\u2007\u2007 \u2007\u2007\u2007\u2007';
                    }
                    const revealed = this.generatedAccountId.substring(0, this.revealedDigits);
                    const placeholder = '\u2007'.repeat(16 - this.revealedDigits);
                    const full = revealed + placeholder;
                    return full.match(/.{1,4}/g)?.join(' ') || full;
                })();

                const errorMsg = step === 'passkey_retry' ? `
                    <div class="flex items-center gap-2 px-3 py-2 rounded-lg bg-amber-500/10 border border-amber-500/20 text-xs text-amber-600 dark:text-amber-400 mb-4">
                        <svg class="w-4 h-4 text-amber-500 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="1.5">
                            <path stroke-linecap="round" stroke-linejoin="round" d="M12 9v3.75m9-.75a9 9 0 11-18 0 9 9 0 0118 0zm-9 3.75h.008v.008H12v-.008z"></path>
                        </svg>
                        <span>${this.escapeHtml(this.creationError || 'Passkey cancelled. Try again.')}</span>
                    </div>
                ` : '';

                return `
                    <div class="w-full text-center">
                        ${errorMsg}
                        <p class="text-xs text-muted-foreground mb-3">Your account number</p>
                        <div class="account-number-text tracking-widest whitespace-nowrap font-mono text-xl text-foreground mb-4 ${isWaiting ? 'animate-pulse' : ''}">
                            ${accountIdDisplay}
                        </div>
                        <p class="text-sm text-muted-foreground">
                            ${isWaiting ? 'Generating...' : 'Complete passkey registration...'}
                        </p>
                    </div>
                `;
            }

            case 'recovery':
                return `
                    <div class="w-full">
                        <div class="flex items-center justify-between mb-2">
                            <span class="text-xs text-muted-foreground">Your account number</span>
                            <button id="copy-account-btn" class="text-xs text-blue-600 dark:text-blue-400 hover:underline" type="button">
                                ${this.accountIdCopied ? 'Copied!' : 'Copy'}
                            </button>
                        </div>
                        <div class="account-number-text font-mono text-xl tracking-widest text-foreground mb-4 whitespace-nowrap text-center">
                            ${this.escapeHtml(this.formatAccountId(this.generatedAccountId))}
                        </div>
                        <div class="flex items-center justify-between mb-2">
                            <span class="text-xs text-muted-foreground">Recovery code</span>
                            <button id="copy-recovery-btn" class="text-xs text-blue-600 dark:text-blue-400 hover:underline" type="button">
                                ${this.recoveryCodeCopied ? 'Copied!' : 'Copy'}
                            </button>
                        </div>
                        <code class="block font-mono text-sm text-foreground select-all text-center mb-4">
                            ${this.escapeHtml(this.generatedRecoveryCode || '')}
                        </code>
                        <p class="text-[11px] text-muted-foreground mt-4 text-center">
                            <button id="copy-both-btn" class="text-blue-600 dark:text-blue-400 hover:underline" type="button">${this.accountIdCopied && this.recoveryCodeCopied ? 'Both copied' : 'Copy both'}</button> to continue
                        </p>
                        <p class="text-[11px] leading-relaxed text-muted-foreground mt-3 text-center">Keep the recovery code private. It can replace a lost passkey.</p>
                    </div>
                `;

            case 'confirming':
                return `
                    <div class="w-full text-center py-6">
                        <div class="w-10 h-10 border-2 border-blue-600 border-t-transparent rounded-full animate-spin mx-auto mb-3"></div>
                        <p class="text-sm text-muted-foreground">Securing your account...</p>
                    </div>
                `;

            case 'complete':
                return `
                    <div class="w-full text-center py-4">
                        <div class="w-14 h-14 bg-emerald-100 dark:bg-emerald-500/20 rounded-full flex items-center justify-center mx-auto mb-3">
                            <svg class="w-7 h-7 text-emerald-600 dark:text-emerald-400" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2.5">
                                <path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7"></path>
                            </svg>
                        </div>
                        <p class="text-base font-medium text-foreground mb-1">You're all set!</p>
                        <p class="font-mono text-sm text-muted-foreground">${this.escapeHtml(this.generatedUsername || '')}</p>
                    </div>
                `;

            case 'error':
                return `
                    <div class="w-full text-center py-4">
                        <div class="w-14 h-14 bg-destructive/10 rounded-full flex items-center justify-center mx-auto mb-3">
                            <svg class="w-7 h-7 text-destructive" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2">
                                <path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12"></path>
                            </svg>
                        </div>
                        <p class="text-base text-destructive font-medium mb-1">Something went wrong</p>
                        <p class="text-sm text-muted-foreground">${this.escapeHtml(this.creationError || 'Please try again.')}</p>
                    </div>
                `;

            default:
                return '';
        }
    }

    renderCreationActions(step) {
        switch (step) {
            case 'oauth_authorizing':
                {
                    const handoffLocation = window.electronAPI?.isElectron === true
                        ? 'your browser'
                        : 'the popup';
                return `
                    <button class="w-full h-9 rounded-lg text-sm bg-muted text-muted-foreground cursor-not-allowed" type="button" disabled>
                        Complete sign in in ${handoffLocation}
                    </button>
                `;
                }

            case 'passkey':
                return `
                    <button id="cancel-creation-btn" class="btn-ghost-hover w-full h-9 rounded-lg text-sm border border-border bg-background text-foreground transition-colors" type="button">
                        Cancel
                    </button>
                `;

            case 'passkey_retry':
                return `
                    <div class="flex gap-3">
                        <button id="cancel-creation-btn" class="btn-ghost-hover flex-1 h-9 rounded-lg text-sm border border-border bg-background text-foreground transition-colors" type="button">
                            Cancel
                        </button>
                        <button id="retry-passkey-btn" class="flex-1 h-9 rounded-lg text-sm font-medium bg-blue-600 text-white hover:bg-blue-700 transition-colors" type="button">
                            Try Again
                        </button>
                    </div>
                `;

            case 'recovery': {
                const bothCopied = this.accountIdCopied && this.recoveryCodeCopied;
                return `
                    <button id="confirm-saved-btn" class="w-full h-9 rounded-lg text-sm font-medium bg-blue-600 text-white hover:bg-blue-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed" type="button" ${bothCopied ? '' : 'disabled'}>
                        I've saved both
                    </button>
                `;
            }

            case 'confirming':
                return `
                    <button class="w-full h-9 rounded-lg text-sm bg-muted text-muted-foreground cursor-not-allowed" type="button" disabled>
                        Creating account...
                    </button>
                `;

            case 'complete':
                return `
                    <button id="close-complete-btn" class="btn-ghost-hover w-full h-9 rounded-lg text-sm border border-border bg-background text-foreground transition-colors" type="button">
                        Done
                    </button>
                `;

            case 'error':
                return `
                    <button id="start-over-btn" class="btn-ghost-hover w-full h-9 rounded-lg text-sm border border-border bg-background text-foreground transition-colors" type="button">
                        Start Over
                    </button>
                `;

            default:
                return '';
        }
    }

    renderOAuthProviderIcon(provider, className = 'w-4 h-4') {
        return `
            <svg class="${className}" viewBox="0 0 24 24" aria-hidden="true">
                <path fill="#4285F4" d="M21.6 12.23c0-.71-.06-1.4-.19-2.07H12v3.91h5.38a4.6 4.6 0 01-2 3.02v2.54h3.24c1.9-1.75 2.98-4.33 2.98-7.4z"></path>
                <path fill="#34A853" d="M12 22c2.7 0 4.98-.9 6.63-2.37l-3.24-2.54c-.9.6-2.05.96-3.39.96-2.61 0-4.82-1.76-5.61-4.13H3.04v2.62A10 10 0 0012 22z"></path>
                <path fill="#FBBC05" d="M6.39 13.92A6.02 6.02 0 016.08 12c0-.67.11-1.32.31-1.92V7.46H3.04A10 10 0 002 12c0 1.61.39 3.14 1.04 4.54l3.35-2.62z"></path>
                <path fill="#EA4335" d="M12 5.95c1.47 0 2.79.51 3.83 1.5l2.87-2.88A9.63 9.63 0 0012 2a10 10 0 00-8.96 5.46l3.35 2.62C7.18 7.71 9.39 5.95 12 5.95z"></path>
            </svg>
        `;
    }

    renderOAuthConnection(provider, state, isBusy, action) {
        const providerLabel = this.getOAuthProviderLabel(provider);
        if (state[`${provider}Linked`]) {
            return `
                <div class="flex items-center justify-center gap-1.5 text-xs text-muted-foreground">
                    ${this.renderOAuthProviderIcon(provider, 'w-3.5 h-3.5')}
                    ${providerLabel} connected
                </div>
            `;
        }
        return `
            <button id="account-connect-${provider}-btn" class="btn-ghost-hover w-full h-9 rounded-lg text-sm border border-border bg-background text-foreground transition-colors flex items-center justify-center gap-2" type="button" ${isBusy ? 'disabled' : ''}>
                ${this.renderOAuthProviderIcon(provider)}
                ${action === `${provider}_link` ? `Connecting ${providerLabel}...` : `Connect ${providerLabel}`}
            </button>
        `;
    }

    renderAccountUI() {
        const state = this.accountState || {};
        const accountId = state.accountId;
        const formattedAccountId = accountId ? this.formatAccountId(accountId) : '';
        const passkeySupported = state.passkeySupported;
        const isBusy = state.busy || this.usernameContinuePending;
        const action = state.action;
        // Signing out and signing back in is the common case and needs no
        // notice about the saved account. "Forget" appears only when it is
        // the way out: a sign-in that does not match the account saved here.
        const hasSignedOutSavedAccount = Boolean(
            (this.savedAccountMismatch && state.error) || (
                !state.sessionVerified &&
                String(state.error || '').includes('does not match the OA account saved on this device')
            )
        );
        const usesIdentityLogin =
            (state.googleLinked || state.appleLinked) &&
            state.encryptionMode !== 'LEGACY_PASSKEY';
        const usesNamedLogin = usesIdentityLogin || Boolean(state.username);

        if (state.authBootstrapComplete === false || state.accountHandoffPending) {
            const accountEmail = state.accountHandoffPending ? null : state.oauthEmail || state.email;
            const email = typeof accountEmail === 'string'
                ? accountEmail.trim()
                : '';
            return `
                <div role="dialog" aria-modal="true" aria-labelledby="account-modal-title" aria-describedby="account-restoring-description" aria-busy="true" tabindex="-1" class="${MODAL_CLASSES}">
                    ${this.renderHeader('Account')}
                    <div class="flex items-center gap-3 rounded-xl border border-border/70 bg-muted/15 p-3">
                        <span class="account-restoring-spinner h-4 w-4 flex-shrink-0 animate-spin rounded-full border-2 border-muted border-t-foreground" aria-hidden="true"></span>
                        <div class="min-w-0">
                            <p class="text-sm font-medium text-foreground">Restoring your account…</p>
                            <p id="account-restoring-description" class="mt-1 truncate text-xs text-muted-foreground"${email ? ` title="${this.escapeHtml(email)}"` : ''}>
                                ${email ? this.escapeHtml(email) : 'Checking your saved sign-in.'}
                            </p>
                        </div>
                    </div>
                </div>
            `;
        }

        // Recovery flow UI (verifying/adding passkey)
        if (this.recoveryStep === 'verifying' || this.recoveryStep === 'adding_passkey') {
            return this.renderRecoveryFlowUI();
        }

        // Recovery complete UI
        if (this.recoveryStep === 'complete') {
            return this.renderRecoveryCompleteUI();
        }

        if (!this.usernameLoginIntent && (
            state.oauthRecoveryRequired ||
            state.oauthKeyringRequired ||
            state.oauthSetupRequired ||
            state.oauthLegacyPasskeyRequired
        )) {
            return this.renderOAuthUnlockUI();
        }

        // Logged in state - don't show errors here since login was successful
        if (
            !this.usernameLoginIntent && accountId &&
            state.sessionVerified &&
            (
                state.status === 'unlocked' ||
                action === 'google_link'
            )
        ) {
            // Always get fresh status
            const syncStatus = this.syncService.getStatus();
            const isSyncing = syncStatus.syncing;
            const lastSync = syncStatus.lastSyncTime;
            const lastResult = syncStatus.lastSyncResult;

            // Determine sync freshness for indicator color
            const syncAgeMs = lastSync ? Date.now() - lastSync : Infinity;
            const isStale = syncAgeMs > 5 * 60 * 1000;  // > 5 minutes = stale

            const syncIndicatorColor = (() => {
                if (isSyncing) return 'is-syncing';
                if (!lastSync) return 'is-neutral';
                if (lastResult?.success === false) return 'is-attention';
                if (isStale) return 'is-attention';
                return 'is-success';
            })();

            const syncStatusText = (() => {
                if (isSyncing) return 'Syncing...';
                if (lastSync) {
                    const ago = this.formatTimeAgo(lastSync);
                    if (lastResult?.success === false) return `Sync failed ${ago}`;
                    return `Synced ${ago}`;
                }
                return 'Not synced yet';
            })();

            const syncStatusColor = (() => {
                if (isSyncing) return 'is-syncing';
                if (!lastSync) return 'is-neutral';
                if (lastResult?.success === false) return 'is-attention';
                if (isStale) return 'is-attention';
                return 'is-success';
            })();
            const accountIdentity = state.username || state.oauthEmail || state.email || formattedAccountId;
            const accountInitial = String(accountIdentity || 'A').trim().charAt(0).toUpperCase() || 'A';
            const syncActionText = isSyncing
                ? 'Syncing…'
                : lastResult?.success === false
                    ? 'Retry sync'
                    : 'Sync now';
            return `
                <div role="dialog" aria-modal="true" aria-labelledby="account-modal-title" tabindex="-1" class="${MODAL_CLASSES} account-compact-dialog">
                    ${this.renderHeader('Account', true, 'account-compact-header')}
                    <section class="account-compact-identity" aria-labelledby="account-identity-heading">
                        <span class="account-compact-avatar" aria-hidden="true">${this.escapeHtml(accountInitial)}</span>
                        <div class="account-compact-identity-copy">
                            <p id="account-identity-heading" title="${this.escapeHtml(accountIdentity)}">${this.escapeHtml(accountIdentity)}</p>
                            <span><span class="account-compact-dot is-success"></span>Logged in</span>
                        </div>
                    </section>
                    <div class="account-compact-divider" aria-hidden="true"></div>
                    <div class="account-compact-list">
                        <button id="account-sync-btn" class="account-compact-row" type="button" ${isSyncing || isBusy ? 'disabled' : ''}>
                            <span class="account-compact-row-label">
                                <svg class="${isSyncing ? 'animate-spin' : ''}" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="1.5" aria-hidden="true">
                                    <path stroke-linecap="round" stroke-linejoin="round" d="M16.023 9.348h4.992v-.001M2.985 19.644v-4.992m0 0h4.992m-4.993 0l3.181 3.183a8.25 8.25 0 0013.803-3.7M4.031 9.865a8.25 8.25 0 0113.803-3.7l3.181 3.182m0-4.991v4.99"></path>
                                </svg>
                                ${syncActionText}
                            </span>
                            <span class="account-compact-meta ${syncStatusColor}">
                                <span class="account-compact-dot ${syncIndicatorColor} ${isSyncing ? 'animate-pulse' : ''}"></span>${syncStatusText}
                            </span>
                        </button>
                        <button id="account-passkey-details-btn" class="account-compact-row" type="button" aria-expanded="${this.passkeyDetailsOpen}" aria-controls="account-passkey-details">
                            <span class="account-compact-row-label">Passkey &amp; encryption</span>
                            <svg class="account-compact-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
                        </button>
                        <div id="account-passkey-details" class="account-compact-detail" data-open="${this.passkeyDetailsOpen}" aria-hidden="${!this.passkeyDetailsOpen}"${this.passkeyDetailsOpen ? '' : ' inert'}>
                            <div class="account-compact-detail-clip"><div class="account-compact-detail-content">
                                <p class="account-compact-detail-status"><span class="account-compact-dot is-success"></span>${usesNamedLogin ? 'End-to-end encrypted' : 'Passkey unlocked'}</p>
                                <p>Tickets and preferences sync encrypted with your passkey.</p>
                                ${state.googleLinked ? `<p class="account-compact-provider">${this.renderOAuthProviderIcon('google', 'w-3.5 h-3.5')} Google connected</p>` : ''}
                                ${state.appleLinked ? '<p class="account-compact-provider">Apple connected</p>' : ''}
                                ${!usesNamedLogin ? `<button id="account-copy-id-btn" class="account-compact-copy-id account-number-text" type="button" title="Copy account ID">Copy account ID · ${this.escapeHtml(formattedAccountId)}</button>` : ''}
                            </div></div>
                        </div>
                        <div data-account-actions>
                            <button id="account-clear-btn" class="account-compact-row" type="button" ${isBusy ? 'disabled' : ''}>Log out</button>
                        </div>
                    </div>
                </div>
            `;
        }

        const identifierMode = this.getIdentifierMode();
        const usesAccountId = identifierMode === 'accountId';
        const renderEntry = this.app?.getSignInPolicy?.()?.renderEntry;
        if (!usesAccountId && typeof renderEntry === 'function') {
            return renderEntry(Object.freeze({
                username: this.usernameInputValue || state.username || '',
                busy: Boolean(isBusy),
                passkeySupported: Boolean(passkeySupported),
                error: state.error || '',
                canClose: !this.mustStaySignedIn(),
                canUseWallet: this.app?.hasPaymentModes?.() === true,
                hasSavedAccount: hasSignedOutSavedAccount
            }));
        }
        const usernameValue = this.escapeHtml(this.usernameInputValue || state.username || '');
        const accountIdValue = this.escapeHtml(
            this.accountInputValue || formattedAccountId
        );
        const recoveryVisible = this.showRecoveryInput;
        return `
            <div role="dialog" aria-modal="true" aria-labelledby="account-modal-title" tabindex="-1" class="${MODAL_CLASSES}${usesAccountId ? '' : ' account-login-dialog'}"${usesAccountId ? ' style="padding:24px 24px 18px"' : ''}>
                <div class="${usesAccountId ? 'flex items-center justify-between mb-4' : 'account-login-heading'}">
                    <h2 id="account-modal-title" class="account-dialog-title">Log in or sign up</h2>
                    ${this.mustStaySignedIn() ? '' : `<button id="close-account-modal" class="text-muted-foreground hover:text-foreground transition-colors p-1 -mr-1 rounded-lg hover:bg-accent" aria-label="Close">
                        <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="1.5">
                            <path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12"></path>
                        </svg>
                    </button>`}
                </div>

                ${!passkeySupported ? `
                    <div class="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive mb-4">
                        Passkeys are not supported in this browser.
                    </div>
                ` : ''}

                <button id="account-google-btn" class="w-full h-10 rounded-lg text-sm font-medium border border-border bg-background text-foreground${usesAccountId ? ' hover:bg-accent' : ''} transition-colors disabled:opacity-50 flex items-center justify-center gap-2" type="button" ${isBusy || !passkeySupported ? 'disabled' : ''}>
                    ${this.renderOAuthProviderIcon('google')}
                    Continue with Google
                </button>

                ${usesAccountId ? `<div class="flex items-center gap-3 my-4" aria-hidden="true">
                    <span class="h-px flex-1 bg-border"></span>
                    <span class="text-[11px] uppercase tracking-wider text-muted-foreground">or</span>
                    <span class="h-px flex-1 bg-border"></span>
                </div>` : '<div class="account-login-divider" aria-hidden="true">or</div>'}

                <div class="${usesAccountId ? 'account-input-wrap flex items-center w-full h-10 rounded-lg border border-border bg-muted/25' : 'account-login-control'}">
                    ${usesAccountId ? `
                        <input
                            id="account-id-input"
                            aria-label="Account number"
                            type="text"
                            inputmode="numeric"
                            autocomplete="off"
                            maxlength="19"
                            placeholder="1234 5678 9012 3456"
                            class="account-number-text flex-1 h-full px-3 text-sm bg-transparent text-foreground placeholder:text-muted-foreground/40 focus:outline-none"
                            value="${accountIdValue}"
                            ${isBusy ? 'disabled' : ''}
                        />
                    ` : `
                        <input
                            id="account-username-input"
                            aria-label="Username"
                            type="text"
                            autocomplete="off"
                            autocapitalize="none"
                            spellcheck="false"
                            maxlength="32"
                            placeholder="Enter a username"
                            class="account-login-input"
                            value="${usernameValue}"
                            ${isBusy ? 'disabled' : ''}
                        />
                    `}
                </div>
                ${usesAccountId ? '' : `
                <button id="account-passkey-btn" class="account-login-submit" type="button" aria-busy="${Boolean(isBusy)}" ${isBusy || !passkeySupported ? 'disabled' : ''}>
                    <span aria-hidden="true"></span>
                    <span class="account-login-submit-label">Continue with username</span>
                    <span class="account-login-submit-indicator" aria-hidden="true">${isBusy ? '<span class="account-login-spinner"></span>' : `
                        <svg class="account-login-arrow" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
                            <path d="M2 8h12M9 3l5 5-5 5"></path>
                        </svg>`}</span>
                </button>`}
                ${usesAccountId ? `<button id="account-passkey-btn" class="mt-3 w-full h-10 rounded-lg text-sm font-medium bg-blue-600 text-white hover:bg-blue-700 transition-colors disabled:opacity-50" type="button" ${isBusy || !passkeySupported ? 'disabled' : ''}>
                    ${isBusy ? 'Continuing…' : 'Continue'}
                </button>` : ''}

                ${usesAccountId ? `
                    <button id="account-recovery-toggle-btn" class="mt-2 w-full text-xs text-muted-foreground hover:text-foreground" type="button" ${isBusy ? 'disabled' : ''}>
                        ${recoveryVisible ? 'Hide recovery' : 'Lost your passkey?'}
                    </button>

                    ${recoveryVisible ? `
                        <div class="mt-3 border-t border-border pt-3">
                            <label for="account-recovery-code-input" class="block text-xs font-medium text-foreground mb-1.5">Five-word recovery code</label>
                            <input
                                id="account-recovery-code-input"
                                type="text"
                                autocomplete="off"
                                placeholder="word word word word word"
                                class="w-full h-10 rounded-lg border border-border bg-muted/25 px-3 text-sm text-foreground placeholder:text-muted-foreground/40 focus:outline-none"
                                value="${this.escapeHtml(this.recoveryInputValue || '')}"
                                ${isBusy ? 'disabled' : ''}
                            />
                            <button id="account-recovery-submit-btn" class="mt-2 w-full h-9 rounded-lg text-sm font-medium border border-border bg-background text-foreground hover:bg-accent transition-colors disabled:opacity-50" type="button" ${isBusy || !passkeySupported ? 'disabled' : ''}>
                                Replace passkey
                            </button>
                        </div>
                    ` : ''}
                ` : ''}

                ${state.error ? `<p class="text-xs text-destructive mt-3 text-center" role="alert">${this.escapeHtml(state.error)}</p>` : ''}
                ${this.renderLegalLine()}

                ${hasSignedOutSavedAccount ? `
                    <div class="mt-3 text-center">
                        <button id="account-forget-saved-btn" class="text-xs text-muted-foreground hover:text-foreground underline underline-offset-2 transition-colors disabled:opacity-50" type="button" ${isBusy ? 'disabled' : ''}>
                            Forget saved account
                        </button>
                    </div>
                ` : ''}
            </div>
        `;
    }

    renderOAuthUnlockUI() {
        const state = this.accountState || {};
        const upgradeReady = state.action === 'google_key_migration_ready';
        const returningGoogle = Boolean(state.oauthKeyringRequired && !state.oauthSetupRequired &&
            !state.oauthRecoveryRequired && !state.oauthLegacyPasskeyRequired);
        const provisional = Boolean(this.accountService?.pendingBrowserOAuth);
        const showLogout = Boolean(state.oauthRecoveryRequired || state.oauthSetupRequired);
        // Paint the caption from the first setup frame, without flashing the
        // Create button before maybeAutoPromptPasskey schedules the ceremony.
        const automaticSetup = state.oauthSetupRequired && state.sessionVerified &&
            this.passkeySetupAfterSignIn === true && !this.passkeyAutoPromptAttempted &&
            !state.error && state.passkeySupported !== false &&
            !state.oauthRecoveryRequired && !state.oauthLegacyPasskeyRequired;
        return this.renderPasskeyUnlockCard({
            isLegacyMigration: state.oauthRecoveryRequired,
            isSetup: state.oauthSetupRequired,
            isLegacyPasskey: state.oauthLegacyPasskeyRequired,
            busy: !upgradeReady && Boolean(state.busy || this.oauthIntroPending || automaticSetup),
            upgradeReady,
            returningGoogle,
            actionId: upgradeReady ? 'oauth-passkey-upgrade-btn' : 'oauth-keyring-submit-btn',
            primaryLabel: upgradeReady ? 'Save passkey for this site' :
                returningGoogle && !state.error ? 'Use saved passkey' : '',
            error: state.error ? String(state.error) : '',
            showPrelaunchRecovery: Boolean(returningGoogle && !state.busy && !upgradeReady &&
                this.accountService?.canUsePrelaunchPasskey?.()),
            secondaryId: provisional ? 'account-cancel-oauth-btn' : showLogout ? 'account-clear-btn' : '',
            secondaryLabel: provisional ? 'Cancel' : showLogout ? 'Log out' : ''
        });
    }

    renderUsernameUnlockUI() {
        const isSetup = Boolean(this.generatedUsername);
        const rawError = String((isSetup ? this.creationError : this.accountState?.error) || '');
        // Someone who typed a name that already belongs to another person is
        // sent to that account's passkey and can only fail. When nothing is
        // saved on this device, the failure says what may have happened.
        const name = String(this.usernameInputValue || '').trim();
        const mayBeSomeoneElses = !isSetup && name && !this.accountState?.accountId &&
            (/cancel/i.test(rawError) || /^authentication failed$/i.test(rawError.trim()));
        const error = mayBeSomeoneElses
            ? `Passkey wasn\u2019t confirmed. If \u201c${name}\u201d isn\u2019t your account, go back and choose another username.`
            : rawError;
        return this.renderPasskeyUnlockCard({
            isSetup,
            username: this.generatedUsername,
            finishing: isSetup && ['confirming', 'complete'].includes(this.creationStep),
            closeDisabled: isSetup && this.creationStep === 'confirming',
            busy: Boolean(this.usernamePasskeyBusy || this.accountState?.busy || this.usernameIntroPending ||
                (isSetup && ['passkey', 'confirming', 'complete'].includes(this.creationStep))),
            error,
            actionId: 'account-username-unlock-btn',
            secondaryId: 'account-username-back-btn',
            secondaryLabel: 'Back'
        });
    }

    /**
     * The dimmed page behind every passkey wait: spinner and one line saying
     * a passkey comes next (naming the account when it has a name). No
     * second line: the reason lives on the Create passkey card, not in the
     * sign-in wait. The same layer for a returning unlock, a first-time setup, the
     * username lookup and the Google hand-off, so the wait reads the same
     * whichever way someone arrived — and the same as the arrival layer
     * index.html paints before scripts load. It enters once per dialog; if
     * the arrival layer already showed it, it does not enter at all.
     */
    /** "By continuing, you agree to our Terms and Privacy Policy" — only when the host names the pages. */
    renderLegalLine() {
        const policy = this.app?.getSignInPolicy?.() || {};
        if (!policy.termsUrl || !policy.privacyUrl) return '';
        return `<p class="account-login-legal">By continuing, you agree to our <a href="${this.escapeHtml(policy.termsUrl)}">Terms</a> and <a href="${this.escapeHtml(policy.privacyUrl)}">Privacy Policy</a>.</p>`;
    }

    renderWaitingLayer({ username = '', finishing = false, unlocking = false } = {}) {
        const enters = !this.waitingCaptionShown;
        if (enters) {
            this.waitingCaptionShown = true;
            this.captionShownAt = typeof performance !== 'undefined' ? performance.now() : 0;
        }
        const name = String(username || '').trim();
        // Once the sheet has been confirmed the next line is what we are
        // doing, not what they are about to do.
        // Before the OS sheet: one line, why a passkey. Once the sheet has
        // been confirmed the line is what we are doing instead. The username
        // is read out for assistive technology only; sighted people have
        // just typed it.
        const title = finishing
            ? 'Creating your account'
            : unlocking
                ? 'Unlocking\u2026'
                : PASSKEY_INTRO_LINE;
        const enterClass = enters ? ' account-unlock-waiting-enter' : '';
        const forName = !finishing && !unlocking && name
            ? `<span class="account-unlock-waiting-name">Continuing with your passkey for ${this.escapeHtml(name)}.</span>`
            : '';
        return `<div class="account-unlock-waiting" role="status"><span class="account-unlock-spinner account-unlock-waiting-spinner" aria-hidden="true"></span>
                <p class="account-unlock-waiting-title${enterClass}">${title}</p>${forName}</div>`;
    }

    /** How much of PASSKEY_INTRO_MS the caption has not yet been on screen for. */
    remainingPasskeyIntroMs() {
        if (!this.waitingCaptionShown) return PASSKEY_INTRO_MS;
        const now = typeof performance !== 'undefined' ? performance.now() : 0;
        return Math.max(0, PASSKEY_INTRO_MS - (now - (this.captionShownAt || 0)));
    }

    renderPasskeyUnlockCard({
        isLegacyMigration = false, isSetup = false, isLegacyPasskey = false, username = '',
        finishing = false, busy = false, error = '', closeDisabled = false,
        actionId = 'oauth-keyring-submit-btn', primaryLabel = '', secondaryId = '', secondaryLabel = '',
        showPrelaunchRecovery = false, upgradeReady = false, returningGoogle = false
    } = {}) {
        const state = this.accountState || {};
        const recoveryValue = this.escapeHtml(this.recoveryInputValue || '');

        // Keep the compact shared card for setup and explicit returning unlock.
        // Legacy paths keep their heading to explain the additional step.
        const title = isLegacyMigration
            ? 'Upgrade encrypted data'
            : isLegacyPasskey
                ? 'Welcome back'
                : '';
        const alertText = /cancel/i.test(error) ? 'Passkey wasn\u2019t confirmed.' : error;
        // On the untitled card the explanation was already read before the
        // sheet, so a failure is the whole story: it replaces the body in the
        // same voice — one sentence, one action — rather than stacking a
        // second line under the button. Titled cards keep their explanation
        // and add the line below.
        const bodyIsAlert = !busy && !title && Boolean(alertText);
        const body = upgradeReady
            ? 'Your existing passkey worked. Save a passkey for chat.openanonymity.ai to use here from now on. Your tickets stay with your account.'
            : bodyIsAlert
            ? alertText
            : busy
            ? state.action === 'google_key_migration'
                ? 'Save a passkey for chat.openanonymity.ai to finish.'
                : isLegacyMigration
                ? 'Confirm with your passkey to finish the upgrade.'
                : isSetup
                    ? 'Confirm with your passkey to finish.'
                    : 'Confirm with your passkey to continue.'
            : isLegacyMigration
                ? 'Enter the recovery code from the previous account system once. It will be replaced with an encryption passkey.'
                : isLegacyPasskey
                    ? 'This account predates encryption-only passkeys. Use its existing passkey to unlock it.'
                    : isSetup
                        ? 'Create a passkey. It encrypts your tickets and preferences so only you can access them.'
                        : returningGoogle
                        ? `${this.getOAuthProviderLabel()} sign-in succeeded. Use your saved passkey to unlock your encrypted tickets and preferences.`
                        : 'The Open Anonymity Project encrypts your tickets and preferences so only you can access them.';
        const idleCta = isLegacyMigration
            ? 'Upgrade with passkey'
            : isSetup
                ? 'Create passkey'
                : isLegacyPasskey
                    ? 'Use legacy passkey'
                    : 'Unlock';
        const cta = busy ? 'Waiting…' : primaryLabel || (error ? 'Try again' : idleCta);
        // Every untitled wait shows the same caption behind the sheet; the
        // account's name when it has one (a Google account has none yet).
        const waitingName = username || this.usernameInputValue || state.username || '';
        const unlocking = !isSetup && (state.action === 'unlocking' || /_key_restoring$/.test(String(state.action || '')));
        const waitingLayer = !title && busy
            ? this.renderWaitingLayer({ username: waitingName, finishing, unlocking })
            : '';

        return `
            <div role="dialog" aria-modal="true" ${title ? 'aria-labelledby="account-modal-title"' : `aria-label="${isSetup ? 'Create your passkey' : 'Unlock your encrypted data'}"`} tabindex="-1" class="account-unlock-card${title ? '' : ' account-unlock-card-untitled'}"${!title && busy ? ' data-waiting="true"' : ''}>
                <button id="close-account-modal" class="account-unlock-close" type="button" aria-label="Close"${closeDisabled ? ' disabled' : ''}>
                    <svg width="16" height="16" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="1.5" aria-hidden="true">
                        <path stroke-linecap="round" d="M6 18L18 6M6 6l12 12"></path>
                    </svg>
                </button>
                <div class="account-unlock-copy">
                    ${title ? `<h2 id="account-modal-title" class="account-unlock-title">${title}</h2>` : ''}
                    <p class="account-unlock-body"${bodyIsAlert ? ' role="alert"' : ''}>${this.escapeHtml(body)}</p>
                    ${isLegacyPasskey ? `
                        <p class="account-unlock-account-id account-number-text">${this.escapeHtml(this.formatAccountId(state.accountId))}</p>
                    ` : ''}
                </div>
                <div class="account-unlock-actions">
                    ${isLegacyMigration ? `
                        <input
                            id="oauth-recovery-code-input"
                            type="text"
                            class="account-unlock-input"
                            placeholder="Legacy 5-word recovery code"
                            autocomplete="off"
                            value="${recoveryValue}"
                            ${busy ? 'disabled' : ''}
                        />
                        <button id="oauth-recovery-submit-btn" class="account-unlock-btn" type="button" ${busy ? 'disabled' : ''} aria-busy="${busy}">
                            ${busy ? '<span class="account-unlock-spinner" aria-hidden="true"></span>' : ''}<span>${cta}</span>
                        </button>
                    ` : `
                        <button id="${actionId}" class="account-unlock-btn" type="button" ${busy ? 'disabled' : ''} aria-busy="${busy}">
                            ${busy ? '<span class="account-unlock-spinner" aria-hidden="true"></span>' : ''}<span>${cta}</span>
                        </button>
                    `}
                    ${alertText && !busy && !bodyIsAlert ? `<p role="alert" class="account-unlock-alert">${this.escapeHtml(alertText)}</p>` : ''}
                    ${showPrelaunchRecovery && !busy ? `<p class="account-unlock-body">Created this account on the preview site? Use its passkey once, then save a new one for chat.openanonymity.ai. Your tickets stay with your account.</p>
                        <button id="oauth-prelaunch-passkey-btn" class="account-unlock-signout" type="button">Move passkey to this site</button>` : ''}
                    ${secondaryId && secondaryLabel ? `<button id="${secondaryId}" class="account-unlock-signout" type="button" ${busy ? 'disabled' : ''}>${secondaryLabel}</button>` : ''}
                </div>
            </div>
            ${waitingLayer}
        `;
    }

    renderRecoveryFlowUI() {
        const state = this.accountState || {};
        const isVerifying = this.recoveryStep === 'verifying';
        const isAddingPasskey = this.recoveryStep === 'adding_passkey';

        if (isVerifying) {
            return `
                <div role="dialog" aria-modal="true" aria-labelledby="account-modal-title" tabindex="-1" class="${MODAL_CLASSES}">
                    ${this.renderHeader('Recovering Account', false)}
                    <div class="flex-1 flex flex-col items-center justify-center py-8">
                        <div class="w-10 h-10 border-2 border-blue-600 border-t-transparent rounded-full animate-spin mb-4"></div>
                        <p class="text-sm font-medium text-foreground mb-1">Verifying recovery code...</p>
                        <p class="text-xs text-muted-foreground text-center">Please wait while we verify your code.</p>
                    </div>
                    ${state.error ? `<p class="text-xs text-destructive mt-3 text-center">${this.escapeHtml(state.error)}</p>` : ''}
                </div>
            `;
        }

        // Adding passkey step - show explanation before passkey prompt
        return `
            <div role="dialog" aria-modal="true" aria-labelledby="account-modal-title" tabindex="-1" class="${MODAL_CLASSES}">
                ${this.renderHeader('Replace Passkey', false)}
                <div class="flex-1 flex flex-col items-center justify-center py-6">
                    <div class="w-12 h-12 bg-blue-100 dark:bg-blue-500/20 rounded-full flex items-center justify-center mb-4">
                        <svg class="w-6 h-6 text-blue-600 dark:text-blue-400" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="1.5">
                            <path stroke-linecap="round" stroke-linejoin="round" d="M15.75 5.25a3 3 0 013 3m3 0a6 6 0 01-7.029 5.912c-.563-.097-1.159.026-1.563.43L10.5 17.25H8.25v2.25H6v2.25H2.25v-2.818c0-.597.237-1.17.659-1.591l6.499-6.499c.404-.404.527-1 .43-1.563A6 6 0 1121.75 8.25z"></path>
                        </svg>
                    </div>
                    <p class="text-sm font-medium text-foreground mb-2">Add a new passkey</p>
                    <p class="text-xs text-muted-foreground text-center max-w-[260px]">
                        Your recovery code was verified. You'll now be prompted to add a new passkey to secure your account.
                    </p>
                </div>
                ${state.error ? `<p class="text-xs text-destructive mt-3 text-center">${this.escapeHtml(state.error)}</p>` : ''}
            </div>
        `;
    }

    renderRecoveryCompleteUI() {
        const accountId = this.accountState?.accountId;
        const formattedAccountId = accountId ? this.formatAccountId(accountId) : '';

        return `
            <div role="dialog" aria-modal="true" aria-labelledby="account-modal-title" tabindex="-1" class="${MODAL_CLASSES}">
                ${this.renderHeader('Account Recovered', false)}
                <div class="flex-1 flex flex-col items-center justify-center py-6">
                    <div class="w-14 h-14 bg-emerald-100 dark:bg-emerald-500/20 rounded-full flex items-center justify-center mb-3">
                        <svg class="w-7 h-7 text-emerald-600 dark:text-emerald-400" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2.5">
                            <path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7"></path>
                        </svg>
                    </div>
                    <p class="text-base font-medium text-foreground mb-1">Account recovered!</p>
                    <p class="account-number-text font-mono text-sm text-muted-foreground mb-2 whitespace-nowrap">${this.escapeHtml(formattedAccountId)}</p>
                    <p class="text-xs text-muted-foreground">New passkey has been added.</p>
                </div>
            </div>
        `;
    }

    // =========================================================================
    // Event Listeners
    // =========================================================================

    async handleWalletEntry() {
        if (!this.isOpen || this.walletEntryPending || this.loggingOut ||
            this.accountState?.busy || this.usernameContinuePending ||
            this.creationStep !== 'idle' || this.recoveryStep !== 'idle' ||
            this.app?.hasPaymentModes?.() !== true) return;

        this.walletEntryPending = true;
        const returnFocusEl = this.returnFocusEl;
        const restoreOverlaySidebar = this.restoreOverlaySidebar;
        // Release the sign-in focus trap before the payment runtime opens its
        // funding dialog. Reuse its mode-switch and active-response guards.
        this.close({ afterAuthentication: true });
        try {
            await this.app.changePaymentMode('zkapi', { userAction: true });
        } catch (error) {
            this.restoreOverlaySidebar = restoreOverlaySidebar;
            this.open(returnFocusEl);
            this.accountService.setError(error?.message || 'Could not open your private balance. Please try again.');
        } finally {
            this.walletEntryPending = false;
        }
    }

    attachEventListeners() {
        const closeBtn = document.getElementById('close-account-modal');
        if (closeBtn) closeBtn.onclick = () => this.handleCloseAttempt();

        const closeCompleteBtn = document.getElementById('close-complete-btn');
        if (closeCompleteBtn) closeCompleteBtn.onclick = () => this.close();

        const appleBtn = document.getElementById('account-apple-btn');
        if (appleBtn) appleBtn.onclick = () => this.handleOAuthAuthentication('apple');
        const googleBtn = document.getElementById('account-google-btn');
        if (googleBtn) {
            googleBtn.onclick = () => this.handleOAuthAuthentication('google');
        }

        const walletBtn = document.getElementById('account-wallet-entry-btn');
        if (walletBtn) walletBtn.onclick = event => {
            event.preventDefault();
            return this.handleWalletEntry();
        };

        const entryForm = this.overlay?.querySelector?.('[data-auth-username-form]');
        if (entryForm) entryForm.onsubmit = (event) => {
            event.preventDefault();
            this.handleAccountContinue();
        };

        // Terms and Privacy remember this page, so their Back returns here
        // (a new tab opened off the link inherits the saved value).
        for (const anchor of this.overlay?.querySelectorAll?.('.account-login-legal a') || []) {
            anchor.addEventListener('click', () => {
                try { sessionStorage.setItem('oa-legal-return', window.location.pathname + window.location.search); } catch { /* storage may be blocked */ }
            });
        }

        const forgetSavedBtn = document.getElementById('account-forget-saved-btn');
        if (forgetSavedBtn) {
            forgetSavedBtn.onclick = () => this.handleForgetSavedAccount();
        }

        const connectGoogleBtn = document.getElementById('account-connect-google-btn');
        if (connectGoogleBtn) {
            connectGoogleBtn.onclick = () => this.handleConnectOAuth('google');
        }

        const cancelOAuthBtn = document.getElementById('account-cancel-oauth-btn');
        if (cancelOAuthBtn) cancelOAuthBtn.onclick = () => this.accountService.cancelBrowserOAuthAttempt();

        const cancelCreationBtn = document.getElementById('cancel-creation-btn');
        if (cancelCreationBtn) cancelCreationBtn.onclick = () => this.handleCancelCreation();

        const retryPasskeyBtn = document.getElementById('retry-passkey-btn');
        if (retryPasskeyBtn) retryPasskeyBtn.onclick = () => this.handleRetryPasskey();

        const copyAccountBtn = document.getElementById('copy-account-btn');
        if (copyAccountBtn) copyAccountBtn.onclick = () => this.handleCopyAccountId();

        const copyRecoveryBtn = document.getElementById('copy-recovery-btn');
        if (copyRecoveryBtn) copyRecoveryBtn.onclick = () => this.handleCopyRecoveryCode();

        const copyBothBtn = document.getElementById('copy-both-btn');
        if (copyBothBtn) copyBothBtn.onclick = () => this.handleCopyBoth();

        const confirmSavedBtn = document.getElementById('confirm-saved-btn');
        if (confirmSavedBtn) confirmSavedBtn.onclick = () => this.handleConfirmRecoverySaved();

        const startOverBtn = document.getElementById('start-over-btn');
        if (startOverBtn) startOverBtn.onclick = () => this.handleStartOver();

        const accountInput = document.getElementById('account-id-input');
        if (accountInput) {
            accountInput.oninput = (e) => {
                const raw = e.target.value.replace(/\s+/g, '').replace(/\D/g, '').slice(0, 16);
                const formatted = raw.match(/.{1,4}/g)?.join(' ') || raw;
                e.target.value = formatted;
                this.accountInputValue = formatted;
            };
            accountInput.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); this.handleAccountContinue(); } };
        }

        const usernameInput = document.getElementById('account-username-input');
        if (usernameInput) {
            usernameInput.oninput = event => this.handleUsernameInput(event);
            usernameInput.onkeydown = (event) => {
                if (event.key === 'Enter' && !event.isComposing && event.keyCode !== 229) {
                    event.preventDefault();
                    this.handleAccountContinue();
                }
            };
        }

        const recoveryInput = document.getElementById('account-recovery-code-input');
        if (recoveryInput) {
            recoveryInput.oninput = (e) => { this.recoveryInputValue = e.target.value; };
            recoveryInput.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); this.handleAccountRecoveryUnlock(); } };
        }

        const passkeyBtn = document.getElementById('account-passkey-btn');
        if (passkeyBtn) passkeyBtn.onclick = () => this.handleAccountContinue();

        const usernameUnlockBtn = document.getElementById('account-username-unlock-btn');
        if (usernameUnlockBtn) {
            usernameUnlockBtn.onclick = () => {
                this.sheetFromClick = true;
                void this.handleUsernamePasskeyContinue();
            };
        }

        const usernameBackBtn = document.getElementById('account-username-back-btn');
        if (usernameBackBtn) usernameBackBtn.onclick = () => this.handleUsernamePasskeyBack();

        const recoveryToggleBtn = document.getElementById('account-recovery-toggle-btn');
        if (recoveryToggleBtn) recoveryToggleBtn.onclick = () => this.handleAccountToggleRecovery();

        const recoverySubmitBtn = document.getElementById('account-recovery-submit-btn');
        if (recoverySubmitBtn) recoverySubmitBtn.onclick = () => this.handleAccountRecoveryUnlock();

        const oauthRecoveryInput = document.getElementById('oauth-recovery-code-input');
        if (oauthRecoveryInput) {
            oauthRecoveryInput.oninput = (e) => { this.recoveryInputValue = e.target.value; };
            oauthRecoveryInput.onkeydown = (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    this.handleOAuthRecoveryUnlock();
                }
            };
        }

        const oauthRecoverySubmitBtn = document.getElementById('oauth-recovery-submit-btn');
        if (oauthRecoverySubmitBtn) {
            oauthRecoverySubmitBtn.onclick = () => this.handleOAuthRecoveryUnlock();
        }

        const oauthKeyringSubmitBtn = document.getElementById('oauth-keyring-submit-btn');
        if (oauthKeyringSubmitBtn) {
            oauthKeyringSubmitBtn.onclick = () => this.handleOAuthKeyringUnlock();
        }
        const prelaunchPasskeyBtn = document.getElementById('oauth-prelaunch-passkey-btn');
        if (prelaunchPasskeyBtn) {
            prelaunchPasskeyBtn.onclick = () => this.handleOAuthKeyringUnlock({ usePrelaunchPasskey: true });
        }
        const passkeyUpgradeBtn = document.getElementById('oauth-passkey-upgrade-btn');
        if (passkeyUpgradeBtn) {
            passkeyUpgradeBtn.onclick = () => this.accountService.continuePasskeyUpgrade();
        }

        const copyIdBtn = document.getElementById('account-copy-id-btn');
        if (copyIdBtn) copyIdBtn.onclick = () => this.handleAccountCopyId();

        const clearBtn = document.getElementById('account-clear-btn');
        if (clearBtn) clearBtn.onclick = () => this.handleAccountClear();

        const passkeyDetailsBtn = document.getElementById('account-passkey-details-btn');
        if (passkeyDetailsBtn) passkeyDetailsBtn.onclick = () => this.togglePasskeyDetails();

        const syncBtn = document.getElementById('account-sync-btn');
        if (syncBtn) syncBtn.onclick = () => this.handleSyncNow();

    }

    async handleSyncNow() {
        // this.syncService.sync() will set syncInProgress and notify immediately
        try {
            const result = await this.syncService.sync();
            if (result.success) {
                this.app?.showToast?.('Synced successfully', 'success');
            } else if (result.error !== 'Sync already in progress') {
                this.app?.showToast?.(result.error || 'Sync failed', 'error');
            }
        } catch (error) {
            this.app?.showToast?.('Sync failed', 'error');
        }
    }

    destroy() {
        this.clearAnimationTimeouts();
        this.closeAccountMenu();
        document.removeEventListener?.('pointerdown', this.onDocumentPointerDown);
        this.overlay?.removeEventListener?.('pointerdown', this.onOverlayPointerDown);
        if (this.accountUnsubscribe) {
            this.accountUnsubscribe();
            this.accountUnsubscribe = null;
        }
        if (this.syncUnsubscribe) {
            this.syncUnsubscribe();
            this.syncUnsubscribe = null;
        }
        if (this.accountMenuSlotUnsubscribe) {
            this.accountMenuSlotUnsubscribe();
            this.accountMenuSlotUnsubscribe = null;
        }
    }
}

export default AccountModal;
