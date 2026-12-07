import { isPdfAttachment, needsOriginalPdf } from './domain/pdfContent.js';
import { extractPdfText, prepareLegacyPdfText } from './services/pdfText.js';
import { ticketTierPolicyEnabled, findTierAccess, mergeTicketAccessHistory } from './services/inference/ticketTierAccess.js';
import { startRequestTiming, requestTiming, finishRequestTiming, timingTextVisible, hasRequestTiming } from './services/stagingRequestTiming.js';
import { STILL_WORKING_DELAY_MS } from './services/streamSegments.js';
import { isPhoneAppLayout } from './ui/phoneAppLayout.js';
import { trackFeatureUsage, trackSettingChange } from './services/featureUsage.js';
import { reportDiagnostic, addBreadcrumb } from './services/diagnostics.js';
import { getFreshKeyReadiness } from './services/inference/keyReadiness.js';
import { getErrorMessage } from './domain/errorMessage.js';
import { isRetryableInferenceError } from './services/inference/reliability.js';
import { runWithResend } from './services/inference/resend.js';
import { transientFailureReply, describeInferenceFailure } from './domain/inferenceFailure.js';
import { isFailureReply, failureReplyText } from './domain/replyFailure.js';
import { accessFailureText } from './domain/abortOrigin.js';
import { validateConversationInput } from './services/inference/inputLimits.js';
import { createImageThumbnail, revivePendingFiles, toStorableFiles } from './services/pendingFiles.js';
import { createComposerImageUrls } from './services/composerImageUrls.js';
import { renderInferenceWarnings } from './ui/inferenceWarning.js';
import { isPhoneComposer, dismissSubmittedPhoneKeyboard, promptReadingOffset } from './ui/composerFocus.js';
import { enterKeyAction } from './domain/composerKeys.js';

import { preserveBottomDuringWidthChange } from './ui/widthScrollAnchor.js';
import { updateToolbarBackdrop, watchToolbarLayout } from './ui/toolbarLayout.js';
import { setScrollButtonVisible, waitForScrollBottom } from './ui/scrollToBottom.js';
import { revealSources, cancelSourceReveal, isSourceRevealActive, isLastSourceResponse } from './ui/sourceReveal.js';
import { installToggleMotion } from './ui/toggleMotion.js';
import { positionAppToast, watchToastPosition, stopToastPositioning } from './ui/toastPosition.js';
import { showSurface, hideSurface, watchDisclosures } from './ui/uiMotion.js';
// Main application logic
import themeManager from './services/themeManager.js';
import { snapshotAccessTrace, upsertAccessStage } from './domain/accessTrace.js';
import preferencesStore, { PREF_KEYS } from './services/preferencesStore.js';
import storageManager from './services/storageManager.js';
import storageEvents from './services/storageEvents.js';
import { holdTurn } from './services/turnOwnership.js';
import { getFileIconSvg } from './services/fileUtils.js';
import { exportChats } from './services/globalExport.js';
import { parseReasoningContent } from './services/reasoningParser.js';
import { DEFAULT_REASONING_EFFORT, normalizeReasoningEffort } from './services/reasoningConfig.js';
import { fetchUrlMetadata } from './services/urlMetadata.js';
import { resolveProvider, resolveProviderFromModelReference } from './services/providerRegistry.js';
import { renderMarkdownWithMath } from './services/mathRendering.js';
import networkProxy from './services/networkProxy.js';
import zeroDataRetention from './services/zeroDataRetention.js';
import inferenceService from './services/inference/inferenceService.js';
import { noteLoadedSession } from './services/inference/accessDiscardLog.js';
import ticketClient from './services/ticketClient.js';
import ticketStore from './services/ticketStore.js';
import scrubberService from './services/scrubberService.js';
import {
    augmentQuery as runMemoryAugmentQuery,
    augmentQueryAdaptive as runMemoryAugmentQueryAdaptive,
    CONFIDENTIAL_KEY_TICKETS,
    ensureMemoryKey,
    hasValidMemoryKey,
    ingestMessages as ingestMemoryMessages,
    invalidateMemoryKey,
    isMemoryAuthError,
    stripMemoryPromptUserData
} from './services/memoryBridge.js';
import shareService from './services/shareService.js';
import { configureAppRouteRoot } from './services/appRoutes.js';
import { saveNavigationSelection, restoreNavigationSelection, isConversationRestorePending, rememberReturnPoint,
    isInstalledWebApp } from './services/navigationState.js';
import { hasConversationParam, readConversationParam, setConversationParam, deleteConversationParam, normalizeConversationAddress } from './services/conversationLink.js';
import { ensureModelTiersReady, ensureModelTiersPreviewReady, getTicketCost, startModelTierRefresh } from './services/modelTiers.js';
import { initPinnedModels, onPinnedModelsUpdate, getDefaultModelConfig, getDisabledModels, getPinnedModels, getStandardizedModelDisplayName } from './services/modelConfig.js';
import accountService from './services/accountService.js';
import { createPhonePairingSession, phonePairingBuildEnabled } from './services/phonePairingSession.js';
import { pairingQrSvg } from './services/phonePairingQr.js';
import sessionService from './services/sessionService.js';
import apiKeyStore from './services/apiKeyStore.js';
import { generateUlid21 } from './services/ulid.js';
import { chatDB } from './db.js';
import { DEFAULT_MEMORY_AGENT_MODEL, isAllowedConfidentialModel } from './services/confidentialModelConfig.js';
import { normalizeMessagesForMemory } from './services/memoryMessageNormalization.js';
import { normalizeMemoryRetrievalAssessment } from './services/memoryRetrievalAssessment.js';
import {
    createMemoryRetrievalFailure,
    isExplicitMemoryRetrievalCancellation
} from './services/memoryRetrievalError.js';
import {
    buildLocalSessionTitle as buildLocalSessionTitleText,
    buildForkSessionTitleFields as buildForkSessionTitleFieldsValue,
    buildSessionTitleSearchText as buildSessionTitleSearchTextValue,
    recordPreviousSessionTitle,
    normalizeSessionSearchText as normalizeSessionSearchTextValue,
    getSearchableMessageText as getSearchableMessageTextValue,
    buildSessionConversationSearchText as buildSessionConversationSearchTextValue,
    buildSessionSearchIndexFields as buildSessionSearchIndexFieldsValue,
    cleanGeneratedSessionTitle as cleanGeneratedSessionTitleText
} from './domain/sessionSearch.js';
import {
    getMessageTextContent as getMessageTextContentValue,
    processMessagesForApi
} from './domain/messageContent.js';
import {
    QUICK_ASK_MODEL_IDS,
    hasLowQuickAskRates,
    buildQuickAskMessages,
    buildQuickAskQuestion,
    buildAnnotatedMessage,
    normalizeQuickAskSelection
} from './domain/quickAsk.js';
import { normalizePendingPhase as normalizeStreamingPendingPhase } from './domain/streamingState.js';
import { buildTurnTicketBudget } from './domain/turnTicketBudget.js';
import {
    applyChartToolResult,
    CHART_TOOL_SYSTEM_INSTRUCTIONS,
    RENDER_CHART_TOOL,
    modelSupportsClientTools
} from './domain/chartArtifacts.js';
import { toExtensionTicketSnapshot } from './extensions/extensionTicketSnapshot.js';
import { toExtensionTicketShortage } from './extensions/extensionTicketShortage.js';
import {
    filterDisabledModels as filterDisabledModelsValue,
    getFallbackModelEntry as getFallbackModelEntryValue,
    normalizeModelName as normalizeModelNameValue,
    resolveResponseModelName,
    resolveDefaultModelPreferenceUpdate as resolveDefaultModelPreferenceUpdateValue,
    upgradeDefaultModelPreference as upgradeDefaultModelPreferenceValue
} from './domain/modelSelection.js';
import {
    resolveMemoryFeatureState as resolveMemoryFeatureStateValue,
    resolveMemoryFeatureToggle as resolveMemoryFeatureToggleValue
} from './domain/memorySettings.js';
import {
    acquireSessionAccess,
    buildSafeAccessErrorMetadata,
    buildVerifierSubmitKeyProof as buildVerifierSubmitKeyProofValue,
    isAccessCreditExhaustedError as isAccessCreditExhaustedErrorValue,
    persistVerifierSubmitKeyProof as persistVerifierSubmitKeyProofValue
} from './application/accessController.js';
import { routeAuthenticationIntent } from './application/authIntent.js';
import { createDaemonAuthorizationFlow } from './application/daemonAuthorizationFlow.js';
import CouncilController from './application/councilController.js';
import {
    getPendingEntitlementClaim,
    prepareEntitlementBatch,
    publishPreparedTicketUpdate,
    releasePreparedTicketPublication
} from './application/entitlementTicketPreparer.js';
import { ExtensionHost } from './extensions/extensionHost.js';
import { toExtensionAccountSnapshot } from './extensions/extensionAccountSnapshot.js';
import { normalizeTicketKeyId, ticketPublicKeyId } from './domain/ticketKeys.js';
import {
    hasUsableVerifierApprovalForAccessInfo,
    isVerifierResultApproved
} from './services/inference/verifiedAccess.js';
import { CLIENT_CHARTS_FEATURE_FLAG, COUNCIL_MODE_FEATURE_FLAG, ORG_API_BASE } from './config.js';
import {
    RESPONSE_MODE_SINGLE,
    RESPONSE_MODE_COUNCIL,
    COUNCIL_OUTPUT_PARALLEL,
    COUNCIL_OUTPUT_SYNTHESIS,
    buildDefaultCouncilConfig,
    normalizeResponseMode,
    normalizeCouncilOutputMode,
    normalizeCouncilConfig,
    areCouncilConfigsEqual
} from './domain/councilConfig.js';
import VanillaChatUi from './ui/vanilla/VanillaChatUi.js';
import { hasOpenModalDialog } from './ui/modalLayer.js';

const SESSION_PAGE_SIZE = 80;
const SESSION_SEARCH_LIMIT = 300;
const SESSION_SCROLL_LOAD_THRESHOLD = 160;
const SESSION_SEARCH_DEBOUNCE = 180;  // ms wait before triggering search
const SESSION_CONTENT_SEARCH_MAX_CHARS = 12000;
const SESSION_CONTENT_SEARCH_MESSAGE_MAX_CHARS = 2000;
const MEMORY_CONTEXT_MAX_ENTRIES = 16;
const MEMORY_CONTEXT_MAX_CHARS = 12000;
const MEMORY_CONTEXT_PROMPT_MAX_CHARS = 9000;
const UPDATE_CHECK_INTERVAL_MS = 5 * 60 * 1000;
const UPDATE_CHECK_INITIAL_DELAY_MS = 45 * 1000;
const SESSION_TITLE_MAX_LENGTH = 60;
const SESSION_TITLE_FALLBACK_LENGTH = 50;

// Panel widths used when preparing the toolbar for layout changes
const SIDEBAR_WIDTH = 220;      // Default sidebar width = minimum width
const RIGHT_PANEL_WIDTH = 288;  // 18rem = 288px
const SIDEBAR_CLOSE_DURATION_MS = 220;
// A send during start-up waits (spinner showing, Stop cancels) for this tab's
// own account work instead of being dropped with a notice: the wallet scope
// activation is local; the first encrypted sync is one or two org round trips.
const ACCOUNT_SCOPE_WAIT_MS = 10000;
const TICKET_SYNC_WAIT_MS = 15000;

// Used to upgrade users who were implicitly on the prior default.
const PREVIOUS_DEFAULT_MODEL_NAMES = [
    'OpenAI: GPT-5.3 Instant',
    'OpenAI: GPT-5.2 Instant',
    'OpenAI: GPT-5.1 Instant'
];

function generateSessionId() {
    return generateUlid21();
}

function emitDesktopEvent(name, detail = {}) {
    if (typeof window === 'undefined') return;
    if (typeof window.dispatchEvent !== 'function') return;
    if (typeof CustomEvent !== 'function') return;
    try {
        window.dispatchEvent(new CustomEvent(name, { detail }));
    } catch (err) {
        // No-op: desktop hooks should never break web behavior.
    }
}
const DELETE_HISTORY_COPY = {
    title: 'Delete all chat history',
    body: 'This deletes all chats stored in this browser.',
    highlightHeading: 'This cannot be undone.',
    highlightBody: 'You can <a href="#download-chats-link" class="text-primary underline-offset-2 hover:underline focus-visible:underline dark:text-blue-300">download a copy</a> of your chat history before proceeding.',
    cancelLabel: 'Cancel',
    confirmLabel: 'Delete all chats'
};

/**
 * ChatApp - Main application controller
 * Manages application state, coordinates UI components, and handles business logic.
 */
class ChatApp {
    constructor(options = {}) {
        zeroDataRetention.configure({ settingsStore: chatDB });
        watchDisclosures(document.body);
        installToggleMotion(document.body);
        // Product integrations supply behavior; the shared controller owns the
        // chat lifecycle. Missing integrations retain the standalone defaults.
        this.runtime = options.runtime || {};
        this.features = Object.freeze({ accounts: true, tickets: true, memory: true, scrubber: true, council: true, ...this.runtime.features });
        this.inferenceService = this.runtime.inferenceService || inferenceService;
        this.uiOptions = options.ui || {};
        this.pendingProgress = new Map();
        // The last security presentation each session showed while preparing
        // access; the streaming message takes it so the steps stay with the
        // response instead of vanishing when the first token arrives.
        this.accessTraces = new Map();
        this.sendSubmissionsInFlight = new Map();
        this.titleGenerationJobs = new Map();
        this.quickAskJobs = new Map();
        this.regenerationJobs = new Map();
        this.deletingSessionIds = new Set();
        this.deletedSessionIds = new Set();
        this.sessionMutationReservations = new Map();
        this.exclusiveSessionMutationOwners = new Map();
        this.sessionNavigationGeneration = 0;
        this.sessionSwitchInFlight = null;
        this.messageFilePreparationInFlight = new Map();
        this.messageFilePreparationSessions = new Map();
        this.modelConfiguration = { initPinnedModels, onPinnedModelsUpdate, getDefaultModelConfig, getDisabledModels, getPinnedModels, ...this.runtime.modelConfiguration };
        this.state = {
            sessions: [],
            sessionsById: new Map(),
            sessionsPageCursor: null,
            hasMoreSessions: true,
            isLoadingSessions: false,
            sessionSearchResults: null,
            sessionSearchResultsQuery: '',
            sessionSearchResultsKey: '',
            sessionSearchPending: false,
            currentSessionId: null,
            models: [],
            modelsLoading: false,
            modelsVersion: 0,
            pendingModelName: null // Model selected before session is created (display name)
        };
        this.cachedModelDisplayMetadata = [];

        this.elements = {
            newChatBtn: document.getElementById('new-chat-btn'),
            sessionsList: document.getElementById('sessions-list'),
            searchRoomsInput: document.getElementById('search-rooms'),
            sidebarFilterBtn: document.getElementById('sidebar-filter-btn'),
            sidebarFilterMenu: document.getElementById('sidebar-filter-menu'),
            sidebarFilterRangeSelect: document.getElementById('sidebar-filter-range'),
            sidebarFilterDateInput: document.getElementById('sidebar-filter-date'),
            clearSidebarFiltersBtn: document.getElementById('clear-sidebar-filters'),
            chatArea: document.getElementById('chat-area'),
            messagesContainer: document.getElementById('messages-container'),
            messageInput: document.getElementById('message-input'),
            inputCard: document.getElementById('input-card'),
            scrubberPreviewDiff: document.getElementById('scrubber-preview-diff'),
            sendBtn: document.getElementById('send-btn'),
            composerMoreMenu: document.getElementById('composer-more-menu'),
            modelPickerBtn: document.getElementById('model-picker-btn'),
            councilInlineModels: document.getElementById('council-inline-models'),
            councilSecondaryInlineSelect: document.getElementById('council-secondary-inline-select'),
            modelPickerModal: document.getElementById('model-picker-modal'),
            closeModalBtn: document.getElementById('close-modal-btn'),
            modelsList: document.getElementById('models-list'),
            modelSearch: document.getElementById('model-search'),
            settingsBtn: document.getElementById('settings-btn'),
            settingsMenu: document.getElementById('settings-menu'),
            searchToggle: document.getElementById('search-toggle'),
            memoryToggle: document.getElementById('chat-mode-toggle'),
            memoryContextToggle: document.getElementById('memory-context-toggle'),
            toggleRightPanelBtn: document.getElementById('toggle-right-panel-btn'), // This might be legacy, but let's keep it for now.
            showRightPanelBtn: document.getElementById('show-right-panel-btn'),
            shareBtn: document.getElementById('share-btn'),
            shareBtnText: document.getElementById('share-btn-text'),
            wideModeBtn: document.getElementById('wide-mode-btn'),
            sidebar: document.getElementById('sidebar'),
            showSidebarBtn: document.getElementById('show-sidebar-btn'),
            mobileSidebarBackdrop: document.getElementById('mobile-sidebar-backdrop'),
            sessionsScrollArea: document.getElementById('sessions-scroll-area'),
            modelListScrollArea: document.getElementById('model-list-scroll-area'),
            themeToggle: document.getElementById('theme-toggle'),
            themeOptionButtons: Array.from(document.querySelectorAll('[data-theme-option]')),
            themeEffectiveLabel: document.getElementById('theme-effective-label'),
            fileUploadBtn: document.getElementById('file-upload-btn'),
            fileUploadInput: document.getElementById('file-upload-input'),
            filePreviewsContainer: document.getElementById('file-previews-container'),
            fileCountBadge: document.getElementById('file-count-badge'),
            deleteHistoryBtn: document.getElementById('delete-history-btn'),
            deleteHistoryModal: document.getElementById('delete-history-modal'),
            deleteHistoryConfirmBtn: null,
            deleteHistoryCancelBtn: null,
            dropZoneOverlay: document.getElementById('drop-zone-overlay'),
        };

        this.searchEnabled = true;
        this.memoryFeatureEnabled = false;
        this.memoryMode = false;
        this.memoryAutoInclude = false;
        this.memoryAgentModel = DEFAULT_MEMORY_AGENT_MODEL;
        this.reasoningEnabled = true;
        this.reasoningEffort = DEFAULT_REASONING_EFFORT;
        this.sessionSearchQuery = '';
        this.sessionSearchDebounce = null;
        this.sessionSearchRequestId = 0;
        this.dbReadyPromise = Promise.resolve(null);
        this.initialModelLoadPromise = null;
        this.eventListenersAttached = false;
        this.sessionFilters = {
            starredOnly: false,
            dateMode: 'all',
            customDate: ''
        };
        this.sidebarFilterControlsAttached = false;
        this.uploadedFiles = [];
        this.fileUndoStack = []; // Track file paste operations for undo
        this.filePreviewRenderVersion = 0; // Guard async preview renders against stale overwrites
        this.rightPanel = null;
        this.floatingPanel = null;
        this.messageNavigation = null;
        this.ui = null;
        this.sidebar = null;
        this.chatArea = null;
        this.chatInput = null;
        this.modelPicker = null;
        this.memoryEditor = null;
        this.settingsDialog = null;
        this.sessionStreamingStates = new Map(); // Track streaming state per session
        this.accessAcquisitionInFlight = new Map(); // backend/session/model -> shared access acquisition
        this.sessionScrollPositions = new Map(); // Track scrollTop per session in-memory
        this.sessionChatbarStates = new Map(); // Track in-tab chatbar drafts per session
        this.chatScrollSaveFrame = null;
        this.isAutoScrollPaused = false; // Track if auto-scroll is paused during streaming
        this.activePromptScroll = null; // Tracks the visible prompt's temporary scroll runway
        this.sessionPromptScrollAnchors = new Map(); // Keeps prompt-slide anchors across session switches
        this.scrollToBottomButton = null; // Reference to the floating scroll-to-bottom button
        this.scrollButtonCheckInterval = null; // Interval for checking button visibility during streaming
        this.scrubberService = scrubberService;
        this.scrubberPending = null;
        this.memoryApprovalRequests = new Map();
        this.memoryExtractionInFlight = new Set();
        this.featureOperations = new Set();
        this.memoryExtractionAbortControllers = new Map();
        this.memoryAugmentAbortControllers = new Set();
        this.memoryWorkGeneration = 0;
        this.memoryApiOverrides = new Map();
        this.memoryApiOverrideRevision = 0;
        this.parallelModeEnabled = false;
        this.parallelSecondaryModel = null;
        this.parallelSynthesisModel = null;
        this.parallelOutputMode = COUNCIL_OUTPUT_PARALLEL;
        this.deleteHistoryReturnFocusEl = null;
        this.isDeletingAllChats = false;
        this.appVersionSignature = null;
        this.updateAvailableSignature = null;
        this.updateToastVisible = false;
        this.updateToastDismissed = false;
        this.updateCheckInterval = null;
        this.updateCheckInFlight = false;
        this.pendingStorageRefresh = false;
        this.storageReloadTimer = null;
        this.pendingModelAvailabilityRefresh = false;
        this.pendingTicketCode = null;
        this.pendingCouncilConfig = null;
        this.appRouteRoot = configureAppRouteRoot(options.routeRoot || '/');
        this.hasInitialLinkContext = this.detectInitialLinkContext();
        this.splitCodeWarningOverlay = null;
        this.councilController = new CouncilController({
            app: this,
            chatDB,
            inferenceService: this.inferenceService,
            ticketClient
        });
        this.extensions = Array.isArray(options.extensions) ? options.extensions : [];
        this.welcomePanelEnabled = options.welcomePanel !== false;
        // A host may make sign-in a condition of using the page (the Log in
        // dialog cannot be closed while signed out) and name the legal pages
        // the dialog links to.
        this.signInPolicy = Object.freeze({
            required: options.signIn?.required === true,
            termsUrl: typeof options.signIn?.termsUrl === 'string' ? options.signIn.termsUrl : '',
            privacyUrl: typeof options.signIn?.privacyUrl === 'string' ? options.signIn.privacyUrl : '',
            // Trusted host presentation only; account operations stay in AccountModal.
            renderEntry: typeof options.signIn?.renderEntry === 'function' ? options.signIn.renderEntry : null
        });
        // A host that replaced an earlier production client may forget the
        // accounts that client saved: they were not carried over (see
        // accountService.releasePreviousVersionAccount).
        if (options.signIn?.releasePreviousVersionAccounts === true) {
            accountService.configure({ releasePreviousVersionAccounts: true });
        }
        this.extensionHost = new ExtensionHost();
        this.extensionSlots = this.extensionHost.slots;
        this.ticketManagementAction = null;
        this.ticketShortageHandler = null;
        this.firstAccountReadyHandlers = new Set();
        this.loggedOutHandlers = new Set();
        // Hosts that key onboarding off the payment method (the ticket
        // Welcome stays on the Tickets side) hear about changes here.
        this.paymentModeListeners = new Set();
        this.announcedPaymentMode = null;

        // Link preview state
        this.linkPreviewCard = document.getElementById('link-preview-card');
        this.linkPreviewTimeout = null;
        this.linkPreviewHideTimeout = null;
        this.currentPreviewLink = null;
        this.isHoveringPreviewCard = false;

        // Edit mode state
        this.editingMessageId = null; // Track which message is being edited
        this.editDrafts = new Map(); // messageId -> { content, files } for side-effect-free prompt edits

        this.ready = this.init();
    }

    async resolveExtensionAuthContext() {
        if (this.features.accounts === false) {
            const error = new Error('Accounts are not enabled in this application.');
            error.code = 'ACCOUNTS_DISABLED';
            throw error;
        }
        await accountService.init();
        const state = accountService.getState();
        if (
            !state?.accountId ||
            state.sessionVerified !== true ||
            state.status !== 'unlocked' ||
            state.accountScopeReady !== true
        ) {
            const error = new Error('A verified and locally unlocked OA account is required.');
            error.code = 'ACCOUNT_AUTH_REQUIRED';
            throw error;
        }
        return Object.freeze({
            scope: `account:${state.accountId}`,
            mode: 'account'
        });
    }

    async requestExtensionAccountApi(path, init = {}) {
        const url = new URL(String(path || ''), ORG_API_BASE);
        const orgUrl = new URL(ORG_API_BASE);
        if (url.origin !== orgUrl.origin ||
            (url.pathname !== '/api/billing' && !url.pathname.startsWith('/api/billing/'))) {
            throw new TypeError('Extension account requests are restricted to the org billing API.');
        }
        return sessionService.fetch(url.toString(), {
            ...init,
            credentials: 'include'
        });
    }

    async requestExtensionPublicApi(path, init = {}) {
        const url = new URL(String(path || ''), ORG_API_BASE);
        const orgUrl = new URL(ORG_API_BASE);
        const allowed = url.pathname === '/api/billing/plan' ||
            url.pathname === '/api/ticket/issue/public-key';
        if (url.origin !== orgUrl.origin || !allowed) {
            throw new TypeError('Extension public requests are restricted to approved org APIs.');
        }
        return fetch(url.toString(), {
            ...init,
            credentials: 'omit'
        });
    }

    async getExtensionTicketIssuer(signal) {
        const response = await this.requestExtensionPublicApi('/api/ticket/issue/public-key', {
            headers: { Accept: 'application/json' },
            cache: 'no-store',
            signal
        });
        let data = {};
        try {
            data = await response.json();
        } catch {
            // The normalized error below intentionally omits the response body.
        }
        if (!response.ok || typeof data.public_key !== 'string' || !data.public_key) {
            const error = new Error('Unable to load the OA ticket issuer public key.');
            error.code = 'TICKET_ISSUER_UNAVAILABLE';
            error.status = response.status;
            error.retryAfter = response.headers?.get?.('Retry-After') || null;
            throw error;
        }
        const computedKeyId = await ticketPublicKeyId(data.public_key);
        const advertisedKeyId = normalizeTicketKeyId(data.key_id);
        // Older oa-org deployments did not advertise key_id. The browser can
        // derive the RFC 9578 identifier from the public key, so an omitted
        // field is compatible. If the server does advertise one, it must
        // still match the browser-derived value exactly.
        if (Object.hasOwn(data, 'key_id') && advertisedKeyId !== computedKeyId) {
            const error = new Error('The OA ticket issuer returned an inconsistent key identifier.');
            error.code = 'TICKET_ISSUER_KEY_MISMATCH';
            throw error;
        }
        return Object.freeze({ publicKey: data.public_key, keyId: computedKeyId });
    }

    registerTicketManagementAction(handler) {
        if (typeof handler !== 'function') return () => {};
        this.ticketManagementAction = handler;
        this.rightPanel?.renderTopSectionOnly?.();
        return () => {
            if (this.ticketManagementAction !== handler) return;
            this.ticketManagementAction = null;
            this.rightPanel?.renderTopSectionOnly?.();
        };
    }

    hasTicketManagementAction() {
        return typeof this.ticketManagementAction === 'function';
    }

    openTicketManagement(trigger = null) {
        if (!this.hasTicketManagementAction()) return false;
        try {
            this.ticketManagementAction(trigger);
            return true;
        } catch (error) {
            console.warn('Ticket management action failed:', error);
            return false;
        }
    }

    registerTicketShortageHandler(handler) {
        if (typeof handler !== 'function') return () => {};
        this.ticketShortageHandler = handler;
        return () => {
            if (this.ticketShortageHandler === handler) this.ticketShortageHandler = null;
        };
    }

    /**
     * Tell the host's shortage handler (if any). It answers `{ retry: true }`
     * when it reloaded the wallet (automatic reloads on) and the send should
     * be tried again; anything else means the request stays unsent.
     */
    async notifyTicketShortage(budget, hooks = {}) {
        if (typeof this.ticketShortageHandler !== 'function') return { retry: false };
        try {
            const result = await this.ticketShortageHandler(toExtensionTicketShortage(budget), hooks);
            return { retry: result?.retry === true };
        } catch (error) {
            console.warn('Ticket shortage handler failed:', error);
            return { retry: false };
        }
    }

    registerFirstAccountReadyHandler(handler) {
        if (typeof handler !== 'function') return () => {};
        this.firstAccountReadyHandlers.add(handler);
        return () => this.firstAccountReadyHandlers.delete(handler);
    }

    notifyFirstAccountReady() {
        for (const handler of [...this.firstAccountReadyHandlers]) {
            try {
                handler();
            } catch (error) {
                console.warn('First-account routing handler failed:', error);
            }
        }
    }

    getSignInPolicy() {
        return this.signInPolicy;
    }

    /** 'tickets' or 'zkapi'; 'tickets' on a build without payment modes. */
    getPaymentMode(session = undefined) {
        if (typeof this.runtime?.getMode !== 'function') return 'tickets';
        try {
            return this.runtime.getMode(session) === 'zkapi' ? 'zkapi' : 'tickets';
        } catch {
            return 'tickets';
        }
    }

    hasPaymentModes() {
        return typeof this.runtime?.changeMode === 'function';
    }

    async changePaymentMode(mode, { userAction = false } = {}) {
        if (!this.hasPaymentModes()) throw new Error('This build has one payment mode.');
        await this.runtime.changeMode(mode, { userAction });
        this.announcePaymentMode();
    }

    subscribePaymentMode(listener) {
        if (typeof listener !== 'function') return () => {};
        (this.paymentModeListeners ||= new Set()).add(listener);
        return () => this.paymentModeListeners.delete(listener);
    }

    /** Tells listeners when the current chat's payment mode differs from the
     *  last one announced — a method switch or a switch to a chat that pays
     *  the other way. Cheap to call on every presentation refresh. */
    announcePaymentMode() {
        const mode = this.getPaymentMode();
        if (mode === this.announcedPaymentMode) return;
        this.announcedPaymentMode = mode;
        this.paymentModeListeners?.forEach(listener => {
            try { listener(mode); } catch (error) { console.warn('Payment mode listener failed:', error); }
        });
    }

    /**
     * Sign-in is a Tickets requirement, not a page requirement: zkAPI pays
     * from a private balance and needs no account. So the policy applies
     * only while the payment mode is Tickets.
     */
    signInRequiredNow() {
        return this.signInPolicy.required === true && this.getPaymentMode() !== 'zkapi';
    }

    /**
     * On a host that requires sign-in, a page that loads without an unlocked
     * account (a refresh after Log out, a new tab, a mode that needs an
     * account) gets the Log in or sign up dialog at once, rather than a
     * landing page: that page is for a first visit only.
     */
    async openSignInIfRequired() {
        if (!this.signInRequiredNow() || !this.accountModal) return false;
        // Conversation links are readable without signing in. This only skips
        // the automatic startup dialog; sending still uses the normal preflight.
        if (readConversationParam(window.location.search)?.trim()) return false;
        const state = await accountService.waitForAuthBootstrap();
        if (state?.accountId && state.status === 'unlocked') return false;
        this.accountModal.open?.();
        return true;
    }

    registerLoggedOutHandler(handler) {
        if (typeof handler !== 'function') return () => {};
        this.loggedOutHandlers.add(handler);
        return () => this.loggedOutHandlers.delete(handler);
    }

    /**
     * The person chose Log out and the account is gone from this device.
     * Returns true when a handler is taking the page away (so the caller
     * can hold its current frame rather than redraw a signed-out one).
     */
    notifyLoggedOut() {
        let leaving = false;
        for (const handler of [...this.loggedOutHandlers]) {
            try {
                if (handler() === true) leaving = true;
            } catch (error) {
                console.warn('Logged-out routing handler failed:', error);
            }
        }
        return leaving;
    }

    createExtensionContext() {
        const getAccountSnapshot = () => toExtensionAccountSnapshot(accountService.getState());
        return Object.freeze({
            slots: Object.freeze({
                mount: (name, element) => this.extensionSlots.mount(name, element)
            }),
            account: Object.freeze({
                getSnapshot: getAccountSnapshot,
                subscribe: listener => typeof listener === 'function'
                    ? accountService.subscribe(() => listener(getAccountSnapshot()))
                    : (() => {}),
                resolveAuthContext: () => this.resolveExtensionAuthContext(),
                request: (path, init) => this.requestExtensionAccountApi(path, init)
            }),
            org: Object.freeze({
                baseUrl: ORG_API_BASE,
                requestPublic: (path, init) => this.requestExtensionPublicApi(path, init)
            }),
            tickets: Object.freeze({
                refreshSnapshot: async ({ signal } = {}) => {
                    const before = getAccountSnapshot();
                    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
                    await ticketStore.refreshForAccount(before.accountId || null, { signal });
                    const after = getAccountSnapshot();
                    if (signal?.aborted || after.accountId !== before.accountId) {
                        throw new DOMException('Account changed', 'AbortError');
                    }
                    return toExtensionTicketSnapshot(this.getExtensionTicketToolsSnapshot(), after);
                },
                getPendingEntitlementClaim,
                prepareEntitlementBatch,
                publishPreparedTicketUpdate,
                releasePreparedTicketPublication,
                getIssuerPublicKey: signal => this.getExtensionTicketIssuer(signal),
                getToolsSnapshot: () => this.getExtensionTicketToolsSnapshot(),
                // Daily counts of tickets spent on inference on this device,
                // oldest first: [{ day: 'YYYY-MM-DD', count }]. Dates and
                // counts only; see services/ticketUsageLog.js.
                getUsageHistory: () => ticketStore.getUsageHistory(),
                subscribe: (listener) => {
                    if (typeof listener !== 'function') return () => {};
                    let active = true;
                    let ready = false;
                    const notify = () => {
                        if (!active || !ready) return;
                        try {
                            listener(toExtensionTicketSnapshot(
                                this.getExtensionTicketToolsSnapshot(),
                                getAccountSnapshot()
                            ));
                        } catch (error) {
                            console.warn('Ticket snapshot listener failed:', error);
                        }
                    };
                    window.addEventListener('tickets-updated', notify);
                    const unsubscribeAccount = accountService.subscribe(notify);
                    void storageManager.init().then(() => {
                        ready = true;
                        notify();
                    }).catch(error => {
                        console.warn('Ticket snapshot subscription could not initialize storage:', error);
                    });
                    return () => {
                        active = false;
                        unsubscribeAccount();
                        window.removeEventListener('tickets-updated', notify);
                    };
                },
                importTickets: (file) => this.rightPanel?.handleImportTickets?.(
                    file,
                    null,
                    { throwOnError: true }
                ),
                shareTickets: (count) => this.rightPanel?.splitTicketsForMembership?.(count),
                redeemAccessCode: (code, onProgress) => this.rightPanel?.handleRegister?.(
                    this.rightPanel.normalizeInvitationCode(code),
                    { throwOnError: true, onProgress }
                ),
                getPendingAccessCodeRedemption: () => this.services.tickets.getPendingCodeRedemption(),
                resumeAccessCodeRedemption: async onProgress => {
                    const result = await this.services.tickets.resumeCodeRedemption((message, percent) => onProgress?.({ message, percent }));
                    return result ? Object.freeze({ ticketCount: this.services.tickets.getTicketCount(), pendingCount: result.pendingCount || 0 }) : null;
                },
                registerShortageHandler: handler => this.registerTicketShortageHandler(handler),
                // Redemptions and the move from the previous version as they
                // run, for the host's ticket status: { phase: 'moving',
                // tickets } | { phase: 'redeeming', source, message, percent }
                // | { phase: 'done', source, ok, issued } | { phase:
                // 'move-settled' }. Returns an unsubscribe.
                subscribeRedemption: listener => {
                    if (typeof listener !== 'function' || typeof window === 'undefined') return () => {};
                    const call = event => {
                        try { listener(event); } catch (error) { console.warn('Ticket redemption listener failed:', error); }
                    };
                    const handlers = {
                        'legacy-tickets-moving': event => call({ phase: 'moving', tickets: Number(event?.detail?.tickets) || 0 }),
                        'tickets-redemption-progress': event => call({ phase: 'redeeming', source: event?.detail?.source || null, message: String(event?.detail?.message || ''), percent: Number(event?.detail?.percent) }),
                        'tickets-redemption-settled': event => call({ phase: 'done', source: event?.detail?.source || null, ok: event?.detail?.ok === true, issued: Number(event?.detail?.issued) || 0 }),
                        'legacy-tickets-move-settled': () => call({ phase: 'move-settled' })
                    };
                    for (const [type, handler] of Object.entries(handlers)) window.addEventListener(type, handler);
                    return () => {
                        for (const [type, handler] of Object.entries(handlers)) window.removeEventListener(type, handler);
                    };
                }
            }),
            // Phone pairing, "Sync from your computer" (docs/PHONE_PAIRING.md).
            // The host renders the QR and the approve step; the cryptography,
            // the passkey prompt and the org requests stay in oa-chat.
            pairing: Object.freeze({
                available: () => phonePairingBuildEnabled()
                    && window.electronAPI?.isElectron !== true
                    && accountService.pairingAccountKind() !== null,
                create: ({ onChange } = {}) => createPhonePairingSession({
                    request: (path, init) => accountService.pairingRequest(path, init),
                    accountKind: () => accountService.pairingAccountKind(),
                    accountId: () => accountService.getState().accountId || null,
                    revealMasterKey: options => accountService.revealMasterKeyForPairing(options),
                    accountGeneration: () => accountService.loginGeneration,
                    approveUsername: options => accountService.approveUsernamePairing(options),
                    env: /staging|localhost|127\.0\.0\.1/.test(ORG_API_BASE) ? 'staging' : 'prod',
                    // Each step is a breadcrumb for the error reporter (state
                    // name only) and three of them count as feature usage;
                    // the QR, the device and the messages never leave here.
                    onChange: state => {
                        addBreadcrumb({ category: 'pairing', code: state.status });
                        if (state.status === 'showing') trackFeatureUsage('pairing_started');
                        if (state.status === 'scanned') trackFeatureUsage('pairing_scanned');
                        if (state.status === 'done') trackFeatureUsage('pairing_completed');
                        onChange?.(state);
                    }
                }),
                qrSvg: text => pairingQrSvg(String(text || ''))
            }),
            payments: Object.freeze({
                // 'tickets' or 'zkapi'. Hosts use it to keep ticket
                // onboarding (the Welcome offers) on the Tickets side.
                getMode: () => this.getPaymentMode(),
                available: () => this.hasPaymentModes(),
                setMode: mode => this.changePaymentMode(mode),
                // Called with the new mode whenever the current chat's
                // payment mode changes; returns an unsubscribe.
                subscribe: listener => this.subscribePaymentMode(listener)
            }),
            ui: Object.freeze({
                persistNavigationForReturn: () => { saveNavigationSelection(this.state.currentSessionId); },
                openAccount: () => this.accountModal?.open?.(),
                openDeleteAccount: () => this.settingsDialog?.openDeleteAccount?.(),
                closeWelcome: () => this.welcomePanel?.close?.(),
                closeAccount: () => this.accountModal?.handleCloseAttempt?.(),
                ensureTicketStatusVisible: () => this.rightPanel?.show?.(),
                getAccountMenuReturnTarget: () => this.accountModal?.getAccountMenuReturnTarget?.() || null,
                restoreAccountMenuFocus: target => this.accountModal?.restoreAccountMenuFocus?.(target),
                getAccountIdentityLabel: () => this.accountModal?.getAccountIdentityLabel?.() || '',
                registerTicketManagement: handler => this.registerTicketManagementAction(handler),
                registerFirstAccountReady: handler => this.registerFirstAccountReadyHandler(handler),
                registerLoggedOut: handler => this.registerLoggedOutHandler(handler),
                showToast: (...args) => this.showToast(...args),
                // Returns a stop function; the next toast also replaces it.
                showLoadingToast: message => this.showLoadingToast(String(message || ''))
            })
        });
    }

    refreshExtensionSlot(name) {
        return this.extensionSlots.refresh(name);
    }

    stopSessionStreaming(sessionId) {
        if (!sessionId) return;
        const state = this.getSessionStreamingState(sessionId);
        if (state.isStreaming && state.abortController) {
            state.abortController.abort();
            // The finally block in sendMessage will handle cleanup
        }
    }

    async stopSessionStreamingAndWait(sessionId, options = {}) {
        const { timeoutMs = 10000 } = options;
        if (!sessionId) return true;
        try {
            // Also drain submissions/acquisition that have not mounted a stream
            // yet. The caller owns a timeline reservation, so do not await that
            // reservation here (Delete does wait for it before removing data).
            await this.cancelSessionWork(sessionId, { timeoutMs });
            return true;
        } catch (error) {
            this.showToast(error?.message || 'Unable to stop the current response', 'error');
            return false;
        }
    }

    beginSessionMutation(sessionId, options = {}) {
        if (!sessionId || this.isSessionDeleted(sessionId) || this.historyDeletionInProgress) return null;
        const reservations = this.sessionMutationReservations.get(sessionId) || new Set();
        const exclusive = options.exclusive === true;
        // Timeline-changing actions (Retry, Resend, Edit, Continue, Fork) must
        // be mutually exclusive. Tracking them for Delete is not sufficient:
        // two overlapping suffix deletions can otherwise corrupt the chat.
        if (exclusive && (reservations.size > 0 || (options.interruptStreaming !== true && options.snapshotWhileStreaming !== true
            && (this.getPendingSend(sessionId)
                || this.regenerationJobs.has(sessionId)
                || this.getSessionStreamingState(sessionId).isStreaming)))) return null;
        if (!exclusive && this.exclusiveSessionMutationOwners.has(sessionId)) return null;
        const token = { id: Symbol(sessionId), exclusive };
        reservations.add(token);
        this.sessionMutationReservations.set(sessionId, reservations);
        if (exclusive) {
            this.exclusiveSessionMutationOwners.set(sessionId, token);
        }
        this.updateInputState();
        return token;
    }

    endSessionMutation(sessionId, token) {
        const reservations = this.sessionMutationReservations.get(sessionId);
        if (!reservations || !token) return;
        reservations.delete(token);
        if (this.exclusiveSessionMutationOwners.get(sessionId) === token) {
            this.exclusiveSessionMutationOwners.delete(sessionId);
        }
        if (reservations.size === 0) this.sessionMutationReservations.delete(sessionId);
        this.updateInputState();
    }

    async acknowledgeSessionMutationBusy(sessionId) {
        if (this.isViewingSession(sessionId)) {
            this.announceChatOperation('Another chat action is finishing.');
        }
        // Keep the initiating control visibly busy long enough to acknowledge
        // the click without adding another toast or paragraph to the chat.
        await new Promise(resolve => setTimeout(resolve, 450));
    }

    isSessionDeleted(sessionId) {
        return Boolean(sessionId && (this.deletedSessionIds.has(sessionId) || this.deletingSessionIds.has(sessionId)));
    }

    announceChatOperation(message) {
        let status = document.getElementById('chat-operation-status');
        if (!status) {
            status = document.createElement('span');
            status.id = 'chat-operation-status';
            status.className = 'sr-only';
            status.setAttribute('role', 'status');
            this.elements.inputCard.append(status);
        }
        status.textContent = message;
    }

    createRuntimeContext() {
        return Object.freeze({
            getCurrentSession: () => this.getCurrentSession(),
            getSession: id => this.state.sessionsById.get(id) || null,
            getMessages: id => chatDB.getSessionMessages(id),
            saveSession: session => chatDB.saveSession(session),
            getModels: (sessionId = this.state.currentSessionId) => this.getModelsForSession(this.state.sessionsById.get(sessionId)),
            getStreamingState: id => this.getSessionStreamingState(id),
            isSessionBusy: (id = this.state.currentSessionId) => this.isSessionBusy(id),
            changeSessionBackend: (backendId, options) => this.changeSessionBackend(backendId, options),
            setProgress: (id, progress) => this.setSessionPendingProgress(id, progress),
            openFunding: () => this.accountModal?.openFunding?.(),
            showToast: (...args) => this.showToast(...args),
            logLocalEvent: (action, message, response = {}) => window.networkLogger?.logRequest({
                type: 'local', method: 'LOCAL', status: 200,
                action, message, response, sessionId: response.sessionId || null
            }),
            refreshPresentation: ({ usageOnly = false } = {}) => {
                this.rightPanel?.updateUsageEstimate?.();
                if (!usageOnly) {
                    this.renderSessions();
                    this.rightPanel?.onRuntimePresentationChange?.();
                    this.updateInputState();
                }
                this.uiOptions.presentation?.renderComposer?.(this.getCurrentSession());
                this.announcePaymentMode();
            },
            cancelSessionWork: id => this.cancelSessionWork(id)
        });
    }

    usesTicketAccess(session) {
        return typeof this.runtime.usesTicketAccess === 'function'
            ? this.runtime.usesTicketAccess(session) === true
            : this.features.tickets;
    }

    supportsFeature(feature, session = this.getCurrentSession()) {
        if (this.features?.[feature] === false) return false;
        return typeof this.runtime?.supportsFeature !== 'function'
            || this.runtime.supportsFeature(feature, session) !== false;
    }

    getFeatureUnavailableReason(feature, session = this.getCurrentSession()) {
        if (this.supportsFeature(feature, session)) return '';
        return this.runtime?.getFeatureUnavailableReason?.(feature, session)
            || 'This feature is unavailable for this chat.';
    }

    beginFeatureOperation(feature, session = this.getCurrentSession(), { allowResponseMutation = false } = {}) {
        if (!this.supportsFeature(feature, session) || this.historyDeletionInProgress || this.isDeletingAllChats
            || this.sessionSwitchInFlight || (session?.id && (this.isSessionDeleted(session.id)
                || this.isSessionBackendChanging(session.id)
                || (!allowResponseMutation && this.exclusiveSessionMutationOwners.has(session.id))))) return null;
        const controller = new AbortController();
        const operation = { feature, session: session || { inferenceBackend: this.inferenceService?.getDefaultBackendId?.() },
            sessionId: session?.id || null, controller, signal: controller.signal };
        operation.setSession = value => this.bindFeatureOperation(operation, value);
        operation.release = () => this.finishFeatureOperation(operation);
        this.featureOperations ||= new Set();
        this.featureOperations.add(operation);
        this.updateInputState();
        return operation;
    }

    bindFeatureOperation(operation, session) {
        if (!this.featureOperations?.has(operation) || operation.signal.aborted || !session?.id
            || !this.supportsFeature(operation.feature, session) || this.isSessionDeleted(session.id)
            || this.exclusiveSessionMutationOwners.has(session.id)) return false;
        operation.sessionId = session.id;
        operation.session = session;
        this.updateInputState();
        return true;
    }

    finishFeatureOperation(operation) {
        this.featureOperations?.delete(operation);
        this.updateInputState();
    }

    async updateMemoryProcessedAt(sessionId, timestamp = Date.now()) {
        if (!sessionId || this.isSessionDeleted(sessionId)) return false;
        const reservation = this.beginSessionMutation(sessionId);
        if (!reservation) return false;
        try {
            // History is paged: backfill can complete a chat outside the sidebar cache.
            // Read its latest record while the reservation excludes backend changes.
            const storedSession = this.state.sessionsById.get(sessionId) || await chatDB.getSession(sessionId);
            const session = this.state.sessionsById.get(sessionId) || storedSession;
            if (!session || this.isSessionDeleted(sessionId)) return false;
            session.memoryProcessedAt = timestamp;
            await chatDB.saveSession(session);
            return true;
        } finally {
            this.endSessionMutation(sessionId, reservation);
        }
    }

    isSessionBusy(sessionId = this.state.currentSessionId) {
        return Boolean(this.sessionSwitchInFlight || this.historyDeletionInProgress
            || this.isDeletingAllChats || this.isSessionDeleted(sessionId)
            || [...(this.featureOperations || [])].some(operation => operation.sessionId === sessionId || !operation.sessionId)
            || this.getPendingSend(sessionId)
            || this.exclusiveSessionMutationOwners.has(sessionId)
            || this.sessionMutationReservations.get(sessionId)?.size
            || this.getSessionStreamingState(sessionId).isStreaming
            || this.titleGenerationJobs.has(sessionId) || this.quickAskJobs.has(sessionId)
            || this.regenerationJobs.has(sessionId)
            || [...this.accessAcquisitionInFlight.values()].some(entry => entry.sessionId === sessionId)
            || [...(this.messageFilePreparationSessions || new Map()).values()].includes(sessionId));
    }

    isSessionBackendChanging(sessionId) {
        return this.exclusiveSessionMutationOwners.get(sessionId)?.backendChange === true;
    }

    async changeSessionBackend(backendId, { sessionId = this.state.currentSessionId } = {}) {
        if (!this.inferenceService.hasBackend(backendId)) throw new Error('This payment mode is unavailable.');
        if (this.sessionSwitchInFlight || this.historyDeletionInProgress || this.isDeletingAllChats) {
            throw new Error('Wait for the current chat action to finish before changing payment mode.');
        }
        if (!sessionId) {
            if (this.getPendingSend(null) || this.featureOperations?.size) throw new Error('Wait for the message to finish sending before changing payment mode.');
            this.inferenceService.setDefaultBackendId(backendId);
            await this.refreshBackendPresentation(null);
            this.askToSignInForBackend(backendId);
            return { sessionId: null, backendId };
        }
        const session = this.state.sessionsById.get(sessionId);
        if (!session || this.isSessionDeleted(sessionId)) throw new Error('This chat is unavailable.');
        const previousBackendId = this.inferenceService.ensureSessionBackend(session);
        if (previousBackendId === backendId) return { sessionId, backendId };
        const reservation = this.beginSessionMutation(sessionId, { exclusive: true });
        if (!reservation) throw new Error('Wait for the current chat action to finish before changing payment mode.');
        reservation.backendChange = true;
        try {
            // The exclusive owner stops new Send, Quick Ask, title and access
            // jobs while previously captured auxiliary work drains. Delete
            // waits for this reservation before removing the transcript.
            await this.cancelSessionWork(sessionId);
            if (this.isSessionDeleted(sessionId)) throw new Error('This chat is unavailable.');
            const stagedSession = structuredClone(session);
            await this.runtime.beforeBackendChange?.({ session: stagedSession, previousBackendId, backendId });
            if (this.isSessionDeleted(sessionId)) throw new Error('This chat is unavailable.');
            this.inferenceService.clearAccessInfo(stagedSession, { reason: 'backend-change' });
            delete stagedSession.lastVerifierSubmitKeyProof;
            stagedSession.currentEphemeralKeyId = null;
            delete stagedSession.councilAccess;
            if (stagedSession.shareInfo?.apiKeyShared) stagedSession.shareInfo.apiKeyShared = false;
            stagedSession.inferenceBackend = backendId;
            // Nothing in the live session changes until its durable write
            // succeeds, including metadata edited by the settlement hook.
            await chatDB.saveSession(stagedSession);
            for (const key of Object.keys(session)) {
                if (!Object.hasOwn(stagedSession, key)) delete session[key];
            }
            Object.assign(session, stagedSession);
            this.clearMemoryApiOverrideContent(sessionId);
            await this.refreshBackendPresentation(session);
            this.askToSignInForBackend(backendId);
            return { sessionId, backendId };
        } finally {
            this.endSessionMutation(sessionId, reservation);
        }
    }

    /**
     * Switching a signed-out chat to Tickets asks for the account Tickets
     * needs. The dialog offers "Use zkAPI instead", which undoes the switch.
     */
    askToSignInForBackend(backendId) {
        if (backendId === 'zkapi' || !this.signInPolicy.required) return;
        if (accountService.getState()?.accountId) return;
        this.accountModal?.open?.();
    }

    async refreshBackendPresentation(session) {
        if (this.state.currentSessionId !== (session?.id || null)) return;
        this.cachedModelDisplayMetadata = this.inferenceService.getCachedModels(session);
        this.renderCurrentModel();
        this.updateShareButtonUI();
        this.rightPanel?.onSessionChange?.(session);
        this.uiOptions.presentation?.renderComposer?.(session);
        this.announcePaymentMode();
        try { await this.initVerifier(session); }
        catch (error) { console.warn('Could not initialize the selected access verifier:', error); }
        await this.refreshModelsForSessionBackend({ force: true });
        if (this.state.currentSessionId !== (session?.id || null)) return;
        this.renderCurrentModel();
        this.modelPicker?.renderModels?.();
        this.rightPanel?.onRuntimePresentationChange?.();
        this.uiOptions.presentation?.renderComposer?.(session);
    }

    getSessionPendingProgress(sessionId) {
        return this.pendingProgress.get(sessionId) || null;
    }

    setSessionPendingProgress(sessionId, progress) {
        if (!sessionId) return;
        if (progress) this.pendingProgress.set(sessionId, progress);
        else this.pendingProgress.delete(sessionId);
        if (progress) {
            const trace = snapshotAccessTrace(
                this.uiOptions?.presentation?.getPendingPresentation?.('preparing-access', progress)
            );
            if (trace) {
                const stages = (this.accessTraces ||= new Map()).get(sessionId) || [];
                // The streaming message holds this same array, so stages that
                // arrive after it exists (access follows settlement) land on it.
                this.accessTraces.set(sessionId, upsertAccessStage(stages, trace));
            }
        }
        if (!this.isViewingSession(sessionId)) return;
        const streamState = this.getSessionStreamingState(sessionId);
        if (progress && streamState.isStreaming) streamState.phase = 'preparing-access';
        const phase = streamState.phase;
        for (const element of this.elements.messagesContainer.querySelectorAll('.typing-indicator, [data-streaming-pending="true"]')) {
            this.ui.updatePendingIndicator(element, phase, progress);
        }
    }

    /** The access trace recorded for this session's current turn, once. */
    /** The stages recorded for this session's current turn — the array
     *  itself, so later stages keep landing on the message that took it.
     *  Rendering completes them once the response has started. */
    takeAccessTrace(sessionId) {
        return this.accessTraces?.get(sessionId) || null;
    }

    async prepareRuntimeTurn(session, signal) {
        this.throwIfAborted(signal);
        this.accessTraces?.delete(session.id);
        try {
            await this.runtime.prepareTurn?.({
                sessionId: session.id,
                signal,
                onProgress: progress => this.setSessionPendingProgress(session.id, progress)
            });
        } catch (error) {
            if (!signal?.aborted && !error?.isCancelled && error?.name !== 'AbortError') {
                await this.addMessage('assistant', `Could not prepare access. ${error?.message || 'Please try again.'}`,
                    { isLocalOnly: true }, session);
            }
            throw error;
        }
        this.throwIfAborted(signal);
    }

    async cancelSessionWork(sessionId, { timeoutMs = 15000, waitForMutations = false } = {}) {
        const abortOwnedWork = () => {
            for (const operation of this.featureOperations || []) {
                if (!sessionId || !operation.sessionId || operation.sessionId === sessionId) operation.controller.abort();
            }
            for (const entry of this.sendSubmissionsInFlight.values()) {
                if (!sessionId || entry.sessionId === sessionId) entry.controller.abort();
            }
            for (const [id, state] of this.sessionStreamingStates) {
                if (!sessionId || id === sessionId) state.abortController?.abort();
            }
            for (const entry of this.accessAcquisitionInFlight.values()) {
                if (!sessionId || entry.sessionId === sessionId) entry.controller.abort();
            }
            for (const [id, job] of this.titleGenerationJobs) {
                if (!sessionId || id === sessionId) job.controller.abort();
            }
            for (const [id, jobs] of this.quickAskJobs) {
                if (!sessionId || id === sessionId) for (const job of jobs) job.controller.abort();
            }
            for (const [id, job] of this.regenerationJobs) {
                if (!sessionId || id === sessionId) job.controller.abort();
            }
        };
        const started = Date.now();
        do {
            abortOwnedWork();
            const active = [...this.sessionStreamingStates].some(([id, state]) => (!sessionId || id === sessionId) && state.isStreaming)
                || [...this.sendSubmissionsInFlight.values()].some(entry => !sessionId || entry.sessionId === sessionId)
                || [...this.titleGenerationJobs.keys()].some(id => !sessionId || id === sessionId)
                || [...this.quickAskJobs.keys()].some(id => !sessionId || id === sessionId)
                || [...this.regenerationJobs.keys()].some(id => !sessionId || id === sessionId)
                || [...this.accessAcquisitionInFlight.values()].some(entry => !sessionId || entry.sessionId === sessionId)
                || (waitForMutations && [...this.sessionMutationReservations].some(([id, entries]) => entries.size && (!sessionId || id === sessionId)))
                || [...(this.messageFilePreparationSessions || new Map()).values()].some(id => !sessionId || id === sessionId);
            const featureWork = [...(this.featureOperations || [])].some(operation => !sessionId || !operation.sessionId || operation.sessionId === sessionId);
            if (!active && !featureWork) return;
            if (Date.now() - started > timeoutMs) throw new Error('The previous response is still stopping. Try again shortly.');
            await new Promise(resolve => setTimeout(resolve, 25));
        } while (true);
    }

    async recordRuntimeUsage(session, message, usage, kind = 'response') {
        if (!this.runtime.recordUsage) return;
        const metadata = await this.tryRecordRuntimeUsage({
            sessionId: session.id,
            requestId: message.id,
            usage: { ...usage, model: usage?.model || message.model },
            kind
        });
        if (metadata) Object.assign(message, metadata);
    }

    async tryRecordRuntimeUsage(data) {
        try { return await this.runtime.recordUsage?.(data); }
        catch (error) {
            // Accounting is an estimate. A storage failure must never replace
            // a successful response or turn cancellation into a stream error.
            console.warn('Could not save the local usage estimate:', error?.message || 'Storage unavailable');
            return null;
        }
    }

    preserveInterruptedResponse(message, content, reasoning, fallback = '') {
        delete message.pendingArtifact;
        const hasPartialOutput = Boolean(content?.trim() || reasoning?.trim() || message.images?.length);
        message.content = hasPartialOutput ? (content || '') : fallback;
        message.reasoning = reasoning ? parseReasoningContent(reasoning) : null;
        message.tokenCount = null;
        message.streamingTokens = null;
        message.streamingReasoning = false;
        message.streamingPending = false;
        message.streamingPhase = null;
        message.isLocalOnly = !hasPartialOutput;
        // Keep the error outside model context and outside the partial answer.
        message.inferenceError = hasPartialOutput && fallback
            ? fallback.replace(/\*\*/g, '').replace(/^⚠️\s*/, '') : null;
        return hasPartialOutput;
    }

    // The pending assistant row for a turn that has not produced a chunk yet.
    // Storage trouble must not stop the send; the row only improves reloads.
    async persistPendingTurn(message) {
        if (!message?.pendingTurn) return;
        try {
            await chatDB.saveMessage(message);
        } catch (error) {
            console.warn('Could not persist the pending turn:', error?.message || error);
            reportDiagnostic('storage.failed', { store: 'pending-turn', op: 'write' });
        }
    }

    markPendingTurnStarted(message) {
        if (!message?.pendingTurn) return;
        delete message.pendingTurn;
        message.isLocalOnly = false;
    }

    /** The pending reply's label while an automatic reload buys this turn's tickets. */
    showTicketReloadPending(sessionId) {
        this.updateSessionStreamingPhase(sessionId, 'reloading-tickets');
        const indicator = document.querySelector(`.typing-indicator[data-pending-session-id="${String(sessionId).replace(/["\\]/g, '\\$&')}"]`);
        if (indicator) this.ui?.updatePendingIndicator?.(indicator, 'reloading-tickets', null);
    }

    /**
     * Tickets the org had already seen (spent from another device, or left
     * by a lost sync) are being set aside one by one. One quiet toast says
     * so for the whole sweep; the reply row keeps its usual label.
     */
    showTicketSweepPending(sessionId, skippedTickets) {
        const sweeps = (this.ticketSweeps ||= new Map());
        if (sweeps.has(sessionId)) return;
        sweeps.set(sessionId, { stop: this.showLoadingToast('Removing already-used tickets…') });
    }

    /**
     * The sweep is over, whichever way. The loading toast becomes one line
     * that says how many left the wallet; when none are left for this
     * message it says that too, instead of a second, red toast.
     */
    settleTicketSweep(sessionId, { skipped = 0, removed = skipped, recovered = false, reason = null, tier = null } = {}) {
        const sweep = this.ticketSweeps?.get(sessionId);
        this.ticketSweeps?.delete(sessionId);
        sweep?.stop?.();
        // `removed` is what the wallet lost (an org that names no ticket
        // index sets a whole selection aside per refusal); `skipped` counts
        // the refusals themselves.
        const count = Number(removed > 0 ? removed : skipped);
        if (!(count > 0)) return;
        reportDiagnostic('access.sweep', { skipped: Number(skipped), recovered: recovered === true, tier });
        const line = `Removed ${count} already-used ticket${count === 1 ? '' : 's'}`;
        this.showToast(reason === 'TICKET_SHORTAGE' ? `${line}. No tickets left for this message.` : line, 'success', 5000);
    }

    async handleAcquisitionTicketShortage(session, { requiredTickets, availableTickets, label }, signal = null) {
        this.throwIfAborted(signal);
        const budget = buildTurnTicketBudget({
            availableTickets, inferenceTickets: requiredTickets, memoryTickets: 0, modelLabel: label
        });
        const { retry } = await this.notifyTicketShortage(budget, {
            signal,
            onReloadStarted: () => {
                if (!signal?.aborted) this.showTicketReloadPending(session.id);
            }
        });
        this.throwIfAborted(signal);
        // A ticket sweep that emptied the wallet says so in its own toast.
        if (!retry && this.isViewingSession(session.id) && !this.ticketSweeps?.has(session.id)) {
            this.showToast(budget.message, 'success', 7000);
        }
        return { retry };
    }

    // A send whose price rose before its key request: the prompt is already
    // in the chat, so its reply becomes an interrupted turn with Retry (the
    // same row a reload shows) rather than an error bubble under it.
    async keepPendingTurnForTicketShortage(message, error, session) {
        if (!message) return;
        delete message.pendingTurn;
        Object.assign(message, {
            streamingPending: false, streamingPhase: null, streamingTokens: null, streamingReasoning: false,
            isLocalOnly: true,
            inferenceError: `${getErrorMessage(error, 'Not enough tickets for this request.')} Get tickets, then retry.`
        });
        try {
            await chatDB.saveMessage(message);
        } catch (storageError) {
            console.warn('Could not keep the interrupted turn:', storageError?.message || storageError);
        }
        if (this.chatArea && this.isViewingSession(session.id)) await this.chatArea.appendMessage(message);
    }

    async discardPendingTurn(message) {
        if (!message?.pendingTurn) return;
        // Leaving the page: keep the row so the reloaded page shows the
        // interrupted turn with Retry (a runtime-ownership test builds the app
        // without a constructor, so the flag is read lazily).
        if (this.pageUnloading === true) return;
        delete message.pendingTurn;
        try {
            await chatDB.deleteMessage(message.id);
        } catch (error) {
            console.warn('Could not discard the pending turn:', error?.message || error);
        }
    }

    getPendingSend(sessionId = this.state.currentSessionId) {
        return [...this.sendSubmissionsInFlight.values()].find(entry => entry.sessionId
            ? entry.sessionId === sessionId
            : !sessionId && entry.generation === this.sessionNavigationGeneration) || null;
    }

    updateResponseModel(message, reportedModel, requestedModelId, requestedModelName, session) {
        const modelName = resolveResponseModelName(reportedModel, {
            models: this.getModelsForSession(session),
            requestedModelId,
            requestedModelName,
            getDisplayName: (id, fallback) => this.inferenceService.getDisplayName(id, fallback, session)
        });
        if (!modelName || modelName === message.model) return;
        message.model = modelName;
        if (this.isViewingSession(session.id)) this.chatArea?.updateMessageModel?.(message);
    }

    setInferenceHealth(sessionId, requestId, health, label = '') {
        this.inferenceHealth ||= new Map();
        if (health) this.inferenceHealth.set(requestId, { sessionId, health, label });
        else this.inferenceHealth.delete(requestId);
        this.renderInferenceWarnings();
    }

    renderInferenceWarnings() {
        renderInferenceWarnings(this.elements?.messagesContainer, this.inferenceHealth, this.state.currentSessionId);
    }

    async streamCompletionWithRuntime(messages, modelId, session, onChunk, onTokenUpdate,
        files, searchEnabled, controller, onStreamOpen, onReasoningChunk,
        reasoningEnabled, reasoningEffort, requestId = null, kind = 'response', clientToolOptions = null) {
        const id = requestId || this.generateId();
        const timing = kind === 'response' ? requestTiming(controller?.signal, 'single', modelId) : null;
        timing?.setVisible(() => !controller?.signal?.aborted && timingTextVisible(this, session.id, requestId));
        if (timing && this.usesTicketAccess(session) && this.inferenceService.getAccessToken(session)) timing.setKey('reused');
        const models = this.getModelsForSession(session);
        let latestUsage = null;
        let responseModel = modelId;
        let responsePricing;
        const withUsagePricing = usage => {
            const modelIdForUsage = usage?.model || responseModel;
            const catalogModel = models.find(model => model.id === modelIdForUsage)
                || models.find(model => model.id === modelIdForUsage.split(':')[0]);
            const previousPricing = responseModel === modelIdForUsage ? responsePricing : undefined;
            responseModel = modelIdForUsage;
            // Keep metadata even before the first counted usage snapshot.
            // Explicit null means the backend has no price for this model.
            responsePricing = usage?.pricing !== undefined ? usage.pricing
                : previousPricing !== undefined ? previousPricing : catalogModel?.pricing || null;
            return {
                ...usage,
                model: responseModel,
                pricing: responsePricing
            };
        };
        let completed = false;
        let receivedOutput = false;
        let receivedProviderUsage = false;
        // Output from the request in flight: a request that showed nothing
        // can be resent (resend.js); one that showed anything cannot.
        let attemptOutput = false;
        try {
            const result = await runWithResend(() => {
                attemptOutput = false;
                return this.inferenceService.streamCompletion(messages, modelId, session,
                async (chunk, imageData) => {
                    // A started tool call is output too: the model is
                    // generating (and billing), so a later failure is shown, not resent.
                    if (chunk || imageData?.images?.length || imageData?.toolCallPending) {
                        receivedOutput = true;
                        attemptOutput = true;
                    }
                    await onChunk?.(chunk, imageData);
                }, async usage => {
                    if (usage?.modelOnly) {
                        const metadata = withUsagePricing(usage);
                        if (latestUsage) latestUsage = {
                            ...latestUsage, model: metadata.model, pricing: metadata.pricing
                        };
                        await onTokenUpdate?.(usage);
                        // Reprice the same preview without treating metadata as
                        // output or replacing the last token counts/provider cost.
                        if (latestUsage) await this.tryRecordRuntimeUsage({ sessionId: session.id,
                            requestId: id, usage: latestUsage, kind, final: false });
                        return;
                    }
                    latestUsage = withUsagePricing(usage);
                    if (usage?.isStreaming === false || usage?.estimated === false) receivedProviderUsage = true;
                    await onTokenUpdate?.(usage);
                    await this.tryRecordRuntimeUsage({ sessionId: session.id, requestId: id,
                        usage: latestUsage, kind, final: false });
                }, files, searchEnabled, controller, onStreamOpen, async (chunk, meta) => {
                    if (chunk) {
                        receivedOutput = true;
                        attemptOutput = true;
                    }
                    // Hidden thinking is output too: the model was working (and
                    // may bill for it), so a later failure is shown, not resent.
                    if (meta?.withheld) attemptOutput = true;
                    await onReasoningChunk?.(chunk, meta);
                },
                reasoningEnabled, reasoningEffort,
                progress => this.setSessionPendingProgress(session.id, progress),
                health => this.setInferenceHealth(session.id, id, health), timing, clientToolOptions);
            }, {
                signal: controller?.signal || null,
                outputSeen: () => attemptOutput
            });
            completed = true;
            latestUsage = result ? withUsagePricing(result) : latestUsage;
            // The later message-accounting write must keep this same snapshot.
            return result ? latestUsage : result;
        } finally {
            this.setInferenceHealth(session.id, id, null);
            // A prompt-only estimate is published before connecting. A rejected
            // HTTP request (or canceled queued request) must not turn it into a
            // durable charge. Partial output and provider usage still count.
            if (latestUsage && (completed || receivedOutput || receivedProviderUsage)) {
                await this.tryRecordRuntimeUsage({ sessionId: session.id,
                    requestId: id, usage: latestUsage, kind });
            } else {
                try { await this.runtime.discardUsagePreview?.({ sessionId: session.id, requestId: id }); }
                catch (error) { console.warn('Could not clear the local usage preview:', error?.message || 'Storage unavailable'); }
            }
        }
    }

    /** Whether an extension has mounted a node matching `selector` into `name`. */
    hasExtensionSlotNode(name, selector) {
        return this.extensionSlots.hasMatchingNode(name, selector);
    }

    /** Notify `listener` whenever the nodes mounted into `name` change. */
    subscribeExtensionSlot(name, listener) {
        return this.extensionSlots.subscribe(name, listener);
    }

    getExtensionTicketToolsSnapshot() {
        const tools = this.rightPanel?.getMembershipTicketToolsSnapshot?.() ||
            Object.freeze({ ticketCount: 0, maxShareCount: 0, busy: false });
        // Previous-version tickets waiting to move, or moving: a count only.
        const movingTickets = ticketClient.getMovingTicketCount?.() || 0;
        // While previous-version tickets are being moved the wallet is not
        // settled: extensions must not read it as empty.
        return ticketClient.isLegacyTransferRunning?.()
            ? Object.freeze({ ...tools, busy: true, movingTickets })
            : Object.freeze({ ...tools, movingTickets });
    }

    detectInitialLinkContext() {
        try {
            const url = new URL(window.location.href);
            if (/^\/tickets\/[^/?#]+/i.test(url.pathname)) {
                return true;
            }

            const params = url.searchParams;
            return params.has('tickets') || params.has('sharing') || hasConversationParam(params);
        } catch (error) {
            return false;
        }
    }

    getDefaultModelId() {
        const session = this.getCurrentSession();
        const fallbackModel = this.getFallbackModelEntry(session);
        return fallbackModel?.id || this.inferenceService.getDefaultModelId(session);
    }

    getDefaultModelName() {
        const session = this.getCurrentSession();
        const fallbackModel = this.getFallbackModelEntry(session);
        return fallbackModel?.name || this.inferenceService.getDefaultModelName(session);
    }

    getDisabledModelSet(session = this.getCurrentSession()) {
        return new Set(this.modelConfiguration.getDisabledModels(session));
    }

    filterDisabledModels(models, session = this.getCurrentSession()) {
        return filterDisabledModelsValue(models, this.getDisabledModelSet(session));
    }

    getModelsForSession(session) {
        const backendId = session?.inferenceBackend || this.inferenceService?.getDefaultBackendId?.();
        if (!this.state.modelsBackendId || this.state.modelsBackendId === backendId) return this.state.models;
        return this.modelCatalogsByBackend?.get(backendId)
            || this.inferenceService.getCachedModels?.(session) || [];
    }

    getFallbackModelEntry(session) {
        const usePinnedDefaults = !session?.inferenceBackend ||
            session.inferenceBackend === this.inferenceService.getDefaultBackendId();
        return getFallbackModelEntryValue(
            this.getModelsForSession(session),
            this.inferenceService.getDefaultModelId(session),
            usePinnedDefaults ? this.modelConfiguration.getPinnedModels(session) : []
        );
    }

    applyDisabledModelFilter() {
        const previousModels = Array.isArray(this.state.models) ? this.state.models : [];
        const previousIds = previousModels.map(model => model.id).join('|');
        const filteredModels = this.filterDisabledModels(previousModels);
        const filteredIds = filteredModels.map(model => model.id).join('|');

        const changed = previousIds !== filteredIds;
        if (!changed) {
            return false;
        }

        this.state.models = filteredModels;
        if (this.state.modelsBackendId) this.modelCatalogsByBackend?.set(this.state.modelsBackendId, filteredModels);
        this.state.modelsVersion += 1;

        if (this.modelPicker) {
            if (!this.elements.modelPickerModal.classList.contains('hidden')) {
                this.modelPicker.renderModels(this.elements.modelSearch?.value || '');
            } else {
                this.modelPicker.warmRender();
            }
        }

        this.renderCurrentModel();
        return true;
    }

    async refreshModelsForAvailabilityUpdate() {
        if (this.state.modelsLoading) {
            this.pendingModelAvailabilityRefresh = true;
            return;
        }

        try {
            await this.loadModels();
            this.applyDisabledModelFilter();
            await this.refreshDefaultModelPreferenceForAvailabilityUpdate();
            this.renderCurrentModel();
            if (this.modelPicker) {
                if (!this.elements.modelPickerModal.classList.contains('hidden')) {
                    this.modelPicker.renderModels(this.elements.modelSearch?.value || '');
                } else {
                    this.modelPicker.warmRender();
                }
            }
        } catch (error) {
            console.warn('Failed to refresh models after availability update:', error);
            this.applyDisabledModelFilter();
        }

        if (this.pendingModelAvailabilityRefresh) {
            this.pendingModelAvailabilityRefresh = false;
            await this.refreshModelsForAvailabilityUpdate();
        }
    }

    attachDownloadLinkHandler(rootEl) {
        if (!rootEl) return;

        const downloadLink = rootEl.querySelector('a[href="#download-chats-link"]');
        if (!downloadLink || downloadLink.dataset.downloadChatsBound === 'true') {
            return;
        }

        downloadLink.dataset.downloadChatsBound = 'true';
        downloadLink.addEventListener('click', async (event) => {
            event.preventDefault();
            try {
                const success = await exportChats();
                if (!success) {
                    console.error('Failed to download chat history from modal link');
                }
            } catch (error) {
                console.error('Error downloading chat history from modal link:', error);
            }
        });
    }

    /**
     * Adds images to an array while deduplicating by data URL.
     * Prevents the same image from being added multiple times when it arrives
     * through different channels (e.g., delta.images and reasoning_details).
     * @param {Array} existingImages - The existing images array (will be modified)
     * @param {Array} newImages - New images to add
     */
    /**
     * Adds images to an array while detecting near-duplicates.
     *
     * Problem: Image generation models (e.g., Gemini via inference backend) sometimes stream
     * the same image multiple times with minor encoding differences (~0.01% size variance).
     * These appear as visually identical images but have slightly different base64 data.
     *
     * Solution: Detect near-duplicates using two combined signals:
     * 1. Header match - First 100 chars of base64 (image format + early metadata)
     * 2. Size similarity - Within 1% of each other (same content, minor compression variance)
     *
     * This approach:
     * - Catches near-duplicates (same visual content, different encoding)
     * - Allows genuinely different images through (different headers or sizes)
     * - No hard cap on image count for multi-image responses
     *
     * @param {Array} existingImages - The existing images array (will be modified)
     * @param {Array} newImages - New images to add
     */
    addImagesWithDedup(existingImages, newImages) {
        if (!newImages || newImages.length === 0) return;

        // Extract header (first 100 chars of base64 data) for format/metadata comparison
        const getHeader = (url) => {
            if (!url) return null;
            const base64Start = url.indexOf('base64,');
            return base64Start === -1 ? url.substring(0, 100) : url.substring(base64Start, base64Start + 107);
        };

        // Two images are near-duplicates if headers match AND sizes are within 1%
        const isNearDuplicate = (newUrl, existingUrl) => {
            if (!newUrl || !existingUrl) return false;
            const newHeader = getHeader(newUrl);
            const existingHeader = getHeader(existingUrl);
            if (newHeader !== existingHeader) return false;
            const sizeDiff = Math.abs(newUrl.length - existingUrl.length);
            const maxSize = Math.max(newUrl.length, existingUrl.length);
            return sizeDiff / maxSize < 0.01;
        };

        for (const img of newImages) {
            const url = img.image_url?.url;
            if (!url) continue;
            const isDupe = existingImages.some(existing => isNearDuplicate(url, existing.image_url?.url));
            if (!isDupe) {
                existingImages.push(img);
            }
        }
    }

    /**
     * Configure marked.js with custom renderer for code blocks
     * Adds language label and copy button to fenced code blocks
     */
    configureMarkedRenderer() {
        const renderer = new marked.Renderer();
        const escapeHtml = this.escapeHtml.bind(this);
        const escapeHtmlAttribute = this.escapeHtmlAttribute.bind(this);
        const sanitizeUrl = this.sanitizeUrl.bind(this);

        // Custom code block renderer with header (language + copy button)
        renderer.code = (code, language) => {
            const infoString = typeof language === 'string' ? language.trim() : '';
            const lang = infoString.match(/^\S+/)?.[0] || '';
            const displayLang = lang ? this.formatLanguageName(lang) : '';

            // Apply syntax highlighting if available
            let highlightedCode = code;
            if (typeof hljs !== 'undefined' && lang && hljs.getLanguage(lang)) {
                try {
                    highlightedCode = hljs.highlight(code, { language: lang, ignoreIllegals: true }).value;
                } catch (e) {
                    highlightedCode = this.escapeHtml(code);
                }
            } else if (typeof hljs !== 'undefined') {
                // Auto-detect language
                try {
                    highlightedCode = hljs.highlightAuto(code).value;
                } catch (e) {
                    highlightedCode = this.escapeHtml(code);
                }
            } else {
                highlightedCode = this.escapeHtml(code);
            }

            // Compact HTML to avoid whitespace text nodes inside flex containers
            // which can create anonymous flex items and cause layout edge cases
            return `<div class="code-block-wrapper"><div class="code-block-header"><span class="code-block-lang">${escapeHtml(displayLang)}</span><button class="code-block-copy-btn" data-code="${escapeHtmlAttribute(code)}"><svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor" class="copy-icon"><path stroke-linecap="round" stroke-linejoin="round" d="M15.666 3.888A2.25 2.25 0 0 0 13.5 2.25h-3c-1.03 0-1.9.693-2.166 1.638m7.332 0c.055.194.084.4.084.612v0a.75.75 0 0 1-.75.75H9a.75.75 0 0 1-.75-.75v0c0-.212.03-.418.084-.612m7.332 0c.646.049 1.288.11 1.927.184 1.1.128 1.907 1.077 1.907 2.185V19.5a2.25 2.25 0 0 1-2.25 2.25H6.75A2.25 2.25 0 0 1 4.5 19.5V6.257c0-1.108.806-2.057 1.907-2.185a48.208 48.208 0 0 1 1.927-.184" /></svg><span class="copy-text">Copy code</span></button></div><pre><code class="hljs${lang ? ` language-${escapeHtmlAttribute(lang)}` : ''}">${highlightedCode}</code></pre></div>`;
        };

        renderer.html = (html) => escapeHtml(html);

        renderer.link = (href, title, text) => {
            const safeHref = sanitizeUrl(href);
            if (!safeHref) return text;
            const safeTitle = title ? ` title="${escapeHtmlAttribute(title)}"` : '';
            // A web link opened in this tab would unload the app and end any
            // reply still streaming. Open it beside the chat instead.
            const opensOutside = /^https?:\/\//i.test(safeHref)
                ? ' target="_blank" rel="noopener noreferrer"'
                : '';
            return `<a href="${escapeHtmlAttribute(safeHref)}"${safeTitle}${opensOutside}>${text}</a>`;
        };

        renderer.image = (href, title, text) => {
            const safeSrc = sanitizeUrl(href, { allowHash: false, allowMailto: false, allowTel: false });
            if (!safeSrc) return escapeHtml(text || '');
            const safeTitle = title ? ` title="${escapeHtmlAttribute(title)}"` : '';
            const safeAlt = escapeHtmlAttribute(text || '');
            return `<img src="${escapeHtmlAttribute(safeSrc)}" alt="${safeAlt}"${safeTitle} />`;
        };

        marked.setOptions({ renderer });
    }

    /**
     * Format language name for display (e.g., 'javascript' -> 'JavaScript')
     */
    formatLanguageName(lang) {
        const langMap = {
            'js': 'JavaScript', 'javascript': 'JavaScript', 'jsx': 'JSX',
            'ts': 'TypeScript', 'typescript': 'TypeScript', 'tsx': 'TSX',
            'py': 'Python', 'python': 'Python',
            'rb': 'Ruby', 'ruby': 'Ruby',
            'go': 'Go', 'golang': 'Go',
            'rs': 'Rust', 'rust': 'Rust',
            'java': 'Java', 'kt': 'Kotlin', 'kotlin': 'Kotlin',
            'c': 'C', 'cpp': 'C++', 'c++': 'C++', 'csharp': 'C#', 'cs': 'C#',
            'swift': 'Swift', 'objc': 'Objective-C',
            'php': 'PHP', 'perl': 'Perl',
            'sh': 'Shell', 'bash': 'Bash', 'zsh': 'Zsh', 'shell': 'Shell',
            'sql': 'SQL', 'mysql': 'MySQL', 'postgres': 'PostgreSQL',
            'html': 'HTML', 'css': 'CSS', 'scss': 'SCSS', 'sass': 'Sass', 'less': 'Less',
            'json': 'JSON', 'yaml': 'YAML', 'yml': 'YAML', 'xml': 'XML', 'toml': 'TOML',
            'md': 'Markdown', 'markdown': 'Markdown',
            'dockerfile': 'Dockerfile', 'docker': 'Docker',
            'graphql': 'GraphQL', 'gql': 'GraphQL',
            'r': 'R', 'matlab': 'MATLAB', 'julia': 'Julia',
            'lua': 'Lua', 'elixir': 'Elixir', 'erlang': 'Erlang',
            'scala': 'Scala', 'clojure': 'Clojure', 'haskell': 'Haskell',
            'vim': 'Vim', 'powershell': 'PowerShell', 'ps1': 'PowerShell',
            'diff': 'Diff', 'plaintext': 'Text', 'text': 'Text'
        };
        return langMap[lang.toLowerCase()] || lang.charAt(0).toUpperCase() + lang.slice(1);
    }

    /**
     * Escape HTML special characters
     */
    escapeHtml(text) {
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }

    /**
     * Escape HTML for use in attributes (handles quotes)
     */
    escapeHtmlAttribute(text) {
        return text
            .replace(/&/g, '&amp;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/\n/g, '&#10;');
    }

    /**
     * Allowlist URL sanitizer for markdown output.
     */
    sanitizeUrl(url, options = {}) {
        if (!url || typeof url !== 'string') return null;
        const trimmed = url.trim();
        if (!trimmed) return null;

        const {
            allowRelative = true,
            allowHash = true,
            allowMailto = true,
            allowTel = true,
            allowData = false,
            allowBlob = false
        } = options;

        const lower = trimmed.toLowerCase();
        const normalized = lower.replace(/[\u0000-\u001f\u007f\s]+/g, '');

        if (allowHash && trimmed.startsWith('#')) return trimmed;
        if (allowRelative && (trimmed.startsWith('/') || trimmed.startsWith('./') || trimmed.startsWith('../'))) {
            return trimmed;
        }
        if (allowMailto && normalized.startsWith('mailto:')) return trimmed;
        if (allowTel && normalized.startsWith('tel:')) return trimmed;
        if (allowData && normalized.startsWith('data:')) return trimmed;
        if (allowBlob && normalized.startsWith('blob:')) return trimmed;
        if (normalized.startsWith('http://') || normalized.startsWith('https://')) return trimmed;

        return null;
    }

    /**
     * Process content with protected LaTeX expressions
     * This prevents marked from breaking LaTeX delimiters
     */
    processContentWithLatex(content) {
        return renderMarkdownWithMath(content, {
            parse: source => marked.parse(source),
            escapeHtml: value => this.escapeHtml(value)
        });
    }

    initScrollAwareScrollbars(element, hideDelayMs = 1500) {
        let scrollTimer = null;
        element.addEventListener('scroll', () => {
            element.classList.add('scrolling');
            if (scrollTimer) {
                clearTimeout(scrollTimer);
            }
            scrollTimer = setTimeout(() => {
                element.classList.remove('scrolling');
            }, hideDelayMs);
        });
    }

    /**
     * Reliably scroll chat area to bottom
     * Uses multiple RAF calls to ensure content is fully rendered
     */
    scrollToBottom(force = false) {
        const chatArea = this.elements.chatArea;
        if (!chatArea) return;

        if (!this.shouldAutoScrollChat(force)) {
            return;
        }

        // Check if user is near bottom (unless forced)
        if (!force) {
            const isNearBottom = chatArea.scrollHeight - chatArea.scrollTop - chatArea.clientHeight < 150;
            if (!isNearBottom) return;
        }

        // Use double requestAnimationFrame for more reliable scrolling
        // First RAF: wait for current render to complete
        requestAnimationFrame(() => {
            // Second RAF: wait for any triggered reflows/repaints
            requestAnimationFrame(() => {
                chatArea.scrollTop = chatArea.scrollHeight;

                // Third RAF: verify we actually reached the bottom, scroll again if needed
                requestAnimationFrame(() => {
                    const isAtBottom = chatArea.scrollHeight - chatArea.scrollTop - chatArea.clientHeight < 5;
                    if (!isAtBottom) {
                        chatArea.scrollTop = chatArea.scrollHeight;
                    }
                });
            });
        });
    }

    shouldAutoScrollChat(force = false) {
        if (force) {
            cancelSourceReveal(this.elements?.chatArea);
            return true;
        }
        if (isSourceRevealActive(this.elements?.chatArea)) return false;
        if (this.isPromptSlideUpEffectActive()) return false;
        return !this.isAutoScrollPaused;
    }

    /**
     * Temporarily disables smooth scrolling to jump the chat area instantly.
     * @param {number} targetTop - Desired scrollTop value
     */
    setChatAreaScrollTopInstant(targetTop) {
        const chatArea = this.elements.chatArea;
        if (!chatArea || typeof targetTop !== 'number' || Number.isNaN(targetTop)) {
            return;
        }

        const previousBehavior = chatArea.style.scrollBehavior;
        chatArea.style.scrollBehavior = 'auto';
        chatArea.scrollTop = targetTop;

        if (previousBehavior) {
            chatArea.style.scrollBehavior = previousBehavior;
        } else {
            chatArea.style.removeProperty('scroll-behavior');
        }
    }

    /**
     * Snaps the chat area to the bottom without animation.
     */
    scrollChatAreaToBottomInstant() {
        const chatArea = this.elements.chatArea;
        if (!chatArea) return;

        const maxScrollTop = Math.max(0, chatArea.scrollHeight - chatArea.clientHeight);
        this.setChatAreaScrollTopInstant(maxScrollTop);
    }

    /**
     * Starts the post-send prompt positioning effect. The sent prompt is placed
     * around 25% from the top of the chat viewport while streaming remains
     * paused so long responses do not pull the viewport downward.
     * @param {string} messageId
     */
    startPromptSlideUpEffect(messageId, { persist = true } = {}) {
        const sessionId = this.state.currentSessionId;
        if (!sessionId || !messageId) return;

        const existingSpacer = this.activePromptScroll?.sessionId === sessionId
            ? this.activePromptScroll.spacerEl
            : null;
        if (this.activePromptScroll && this.activePromptScroll.sessionId !== sessionId) {
            this.clearPromptSlideUpEffect();
        }
        if (persist) this.setPromptSlideUpAnchor(sessionId, messageId);
        this.activePromptScroll = {
            sessionId,
            messageId,
            spacerEl: existingSpacer
        };
        this.elements.chatArea?.classList.add('prompt-slide-active');

        setTimeout(() => {
            requestAnimationFrame(() => {
                requestAnimationFrame(() => {
                    this.updateActivePromptScrollSpacer({ scroll: true, behavior: 'smooth' });
                });
            });
        }, 50);
    }

    detachPromptSlideUpEffect() {
        if (this.activePromptScroll?.spacerEl?.isConnected) {
            this.activePromptScroll.spacerEl.remove();
        }
        this.elements.chatArea?.classList.remove('prompt-slide-active');
        this.activePromptScroll = null;
    }

    setPromptSlideUpAnchor(sessionId, messageId) {
        if (!sessionId || !messageId) return;
        this.sessionPromptScrollAnchors.set(sessionId, { messageId });

        const session = this.state.sessionsById.get(sessionId) || this.state.sessions.find(s => s.id === sessionId);
        if (!session) return;

        session.promptSlideAnchorMessageId = messageId;
        session.promptSlideAnchorUpdatedAt = Date.now();
        chatDB.saveSession(session).catch(error => {
            console.debug('Failed to persist prompt slide anchor:', error);
        });
    }

    clearPromptSlideUpAnchor(sessionId) {
        if (!sessionId) return;
        this.sessionPromptScrollAnchors.delete(sessionId);

        const session = this.state.sessionsById.get(sessionId) || this.state.sessions.find(s => s.id === sessionId);
        if (!session) return;

        if ('promptSlideAnchorMessageId' in session || 'promptSlideAnchorUpdatedAt' in session) {
            delete session.promptSlideAnchorMessageId;
            delete session.promptSlideAnchorUpdatedAt;
            chatDB.saveSession(session).catch(error => {
                console.debug('Failed to clear prompt slide anchor:', error);
            });
        }
    }

    detachStalePromptSlideUpEffect() {
        if (this.activePromptScroll &&
            this.activePromptScroll.sessionId !== this.state.currentSessionId) {
            this.detachPromptSlideUpEffect();
        }
    }

    clearPromptSlideUpEffect() {
        const sessionId = this.activePromptScroll?.sessionId || this.state.currentSessionId;
        this.detachPromptSlideUpEffect();
        this.clearPromptSlideUpAnchor(sessionId);
    }

    isPromptSlideUpEffectActive() {
        return Boolean(
            this.activePromptScroll &&
            this.activePromptScroll.sessionId === this.state.currentSessionId
        );
    }

    ensureActivePromptSpacer() {
        if (!this.isPromptSlideUpEffectActive()) return null;

        const messagesContainer = this.elements.messagesContainer;
        if (!messagesContainer) return null;

        let spacer = this.activePromptScroll.spacerEl;
        if (!spacer || !spacer.isConnected) {
            spacer = document.createElement('div');
            spacer.className = 'prompt-scroll-spacer';
            spacer.setAttribute('aria-hidden', 'true');
            this.activePromptScroll.spacerEl = spacer;
        }

        if (spacer.parentElement !== messagesContainer || messagesContainer.lastElementChild !== spacer) {
            messagesContainer.appendChild(spacer);
        }

        return spacer;
    }

    getPromptSlideUpMessageIdForSession(sessionId, messages = [], { allowStreamingFallback = false } = {}) {
        if (!sessionId || !Array.isArray(messages)) return null;

        const anchor = this.sessionPromptScrollAnchors.get(sessionId);
        if (anchor?.messageId && messages.some(message => message.id === anchor.messageId)) {
            return anchor.messageId;
        }
        if (anchor?.messageId) {
            this.clearPromptSlideUpAnchor(sessionId);
        }

        const session = this.state.sessionsById.get(sessionId) || this.state.sessions.find(s => s.id === sessionId);
        const persistedMessageId = session?.promptSlideAnchorMessageId;
        if (persistedMessageId && messages.some(message => message.id === persistedMessageId)) {
            this.sessionPromptScrollAnchors.set(sessionId, { messageId: persistedMessageId });
            return persistedMessageId;
        }
        if (persistedMessageId) {
            this.clearPromptSlideUpAnchor(sessionId);
        }

        if (!allowStreamingFallback) return null;

        for (let i = messages.length - 1; i >= 0; i--) {
            const message = messages[i];
            if (message?.role === 'user' && !message.isLocalOnly) {
                this.setPromptSlideUpAnchor(sessionId, message.id);
                return message.id;
            }
        }

        return null;
    }

    restorePromptSlideUpEffectForSession(sessionId, messageId, { primeRunway = false } = {}) {
        if (!sessionId || !messageId || sessionId !== this.state.currentSessionId) return false;

        const alreadyActive = this.activePromptScroll?.sessionId === sessionId &&
            this.activePromptScroll?.messageId === messageId;
        if (!alreadyActive) {
            this.detachPromptSlideUpEffect();
            this.activePromptScroll = {
                sessionId,
                messageId,
                spacerEl: null
            };
        }

        this.setPromptSlideUpAnchor(sessionId, messageId);
        this.elements.chatArea?.classList.add('prompt-slide-active');

        const spacer = this.ensureActivePromptSpacer();
        const chatArea = this.elements.chatArea;
        if (primeRunway && spacer && chatArea) {
            spacer.hidden = false;
            spacer.style.height = `${Math.ceil(chatArea.clientHeight * 0.75)}px`;
        }

        return Boolean(spacer);
    }

    captureActivePromptScrollAnchor({ primeRunway = false } = {}) {
        if (!this.isPromptSlideUpEffectActive()) return null;

        const chatArea = this.elements.chatArea;
        const messageId = this.activePromptScroll.messageId;
        const messageEl = document.querySelector(`[data-message-id="${messageId}"]`);
        if (!chatArea || !messageEl) return null;

        const areaRect = chatArea.getBoundingClientRect();
        const messageRect = messageEl.getBoundingClientRect();
        const anchor = {
            sessionId: this.activePromptScroll.sessionId,
            messageId,
            offsetTop: messageRect.top - areaRect.top
        };

        if (primeRunway) {
            const spacer = this.ensureActivePromptSpacer();
            if (spacer) {
                const currentHeight = spacer.hidden ? 0 : spacer.getBoundingClientRect().height;
                spacer.hidden = false;
                spacer.style.height = `${Math.ceil(Math.max(currentHeight, chatArea.scrollHeight))}px`;
            }
        }

        return anchor;
    }

    restoreActivePromptScrollAnchor(anchor) {
        if (!anchor || !this.isPromptSlideUpEffectActive()) return false;
        if (anchor.sessionId !== this.activePromptScroll.sessionId ||
            anchor.messageId !== this.activePromptScroll.messageId) {
            return false;
        }

        const chatArea = this.elements.chatArea;
        const messageEl = document.querySelector(`[data-message-id="${anchor.messageId}"]`);
        if (!chatArea || !messageEl) return false;

        this.updateActivePromptScrollSpacer();

        const areaRect = chatArea.getBoundingClientRect();
        const messageRect = messageEl.getBoundingClientRect();
        const currentOffset = messageRect.top - areaRect.top;
        const delta = currentOffset - anchor.offsetTop;

        if (Math.abs(delta) > 1) {
            const maxScrollTop = Math.max(0, chatArea.scrollHeight - chatArea.clientHeight);
            this.setChatAreaScrollTopInstant(Math.min(maxScrollTop, Math.max(0, chatArea.scrollTop + delta)));
        }

        this.updateActivePromptScrollSpacer();
        this.saveCurrentSessionScrollPosition();
        return true;
    }

    /**
     * Maintains just enough temporary bottom runway to keep the active prompt
     * at the target viewport position. As assistant output grows, the spacer
     * shrinks to zero without auto-scrolling the chat area.
     */
    updateActivePromptScrollSpacer({ scroll = false, behavior = 'auto' } = {}) {
        if (!this.isPromptSlideUpEffectActive()) return;

        const chatArea = this.elements.chatArea;
        const messageId = this.activePromptScroll.messageId;
        const messageEl = document.querySelector(`[data-message-id="${messageId}"]`);
        const spacer = this.ensureActivePromptSpacer();

        if (!chatArea || !messageEl || !spacer) return;

        const spacerHeight = spacer.getBoundingClientRect().height;
        const areaRect = chatArea.getBoundingClientRect();
        const messageRect = messageEl.getBoundingClientRect();
        const promptTop = chatArea.scrollTop + messageRect.top - areaRect.top;
        const phone = isPhoneComposer(this.elements.messageInput);
        const composerTop = phone ? this.elements.inputCard?.getBoundingClientRect().top : null;
        const visibleHeight = Number.isFinite(composerTop)
            ? Math.max(0, Math.min(areaRect.bottom, composerTop) - areaRect.top - 24)
            : chatArea.clientHeight;
        const targetOffset = promptReadingOffset({ phone, areaHeight: chatArea.clientHeight,
            visibleHeight, promptHeight: messageRect.height });
        const desiredScrollTop = Math.max(0, promptTop - targetOffset);
        const contentEndWithoutSpacer = chatArea.scrollHeight - spacerHeight;
        const requiredScrollHeight = desiredScrollTop + chatArea.clientHeight;
        const nextSpacerHeight = Math.max(0, Math.ceil(requiredScrollHeight - contentEndWithoutSpacer));

        spacer.style.height = `${nextSpacerHeight}px`;
        spacer.hidden = nextSpacerHeight <= 0;

        if (scroll) {
            requestAnimationFrame(() => {
                const maxScrollTop = Math.max(0, chatArea.scrollHeight - chatArea.clientHeight);
                const targetTop = Math.min(desiredScrollTop, maxScrollTop);
                chatArea.scrollTo({
                    top: targetTop,
                    behavior
                });
                setTimeout(() => {
                    this.saveCurrentSessionScrollPosition();
                    this.updateScrollButtonVisibility();
                }, behavior === 'smooth' ? 350 : 0);
            });
        }
    }

    /**
     * Saves the current session's scroll position in-memory for this tab.
     */
    /**
     * iOS may evict a backgrounded home-screen app and relaunch it fresh. Record
     * the open chat and its scroll whenever the page is hidden so the relaunch
     * can return there (navigationState.js reads it for installed apps only).
     */
    installReturnPointRecorder() {
        if (this.returnPointRecorderInstalled || typeof document === 'undefined' || !isInstalledWebApp()) return;
        this.returnPointRecorderInstalled = true;
        const record = () => {
            const sessionId = this.state.currentSessionId;
            if (!sessionId) return;
            this.saveCurrentSessionScrollPosition();
            rememberReturnPoint(sessionId, this.sessionScrollPositions.get(sessionId) || null);
        };
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'hidden') record();
        });
        window.addEventListener('pagehide', record);
    }

    saveCurrentSessionScrollPosition() {
        const chatArea = this.elements.chatArea;
        const sessionId = this.state.currentSessionId;
        if (!chatArea || !sessionId) return;

        const maxScrollTop = Math.max(0, chatArea.scrollHeight - chatArea.clientHeight);
        const atBottom = Math.abs(maxScrollTop - chatArea.scrollTop) <= 2;

        this.sessionScrollPositions.set(sessionId, {
            top: chatArea.scrollTop,
            atBottom
        });
    }

    /**
     * Restores the scroll position for the provided session if available.
     * @param {string} sessionId
     * @returns {boolean} True when a stored scroll position was applied
     */
    restoreSessionScrollPosition(sessionId) {
        const chatArea = this.elements.chatArea;
        if (!chatArea || !sessionId) return false;

        const stored = this.sessionScrollPositions.get(sessionId);
        if (!stored) {
            return false;
        }

        const maxScrollTop = Math.max(0, chatArea.scrollHeight - chatArea.clientHeight);
        const targetTop = stored.atBottom ? maxScrollTop : Math.min(stored.top, maxScrollTop);
        this.setChatAreaScrollTopInstant(Math.max(0, targetTop));
        if (this.state.currentSessionId === sessionId) {
            this.saveCurrentSessionScrollPosition();
        }
        return true;
    }

    /**
     * Internal per-session chatbar snapshot.
     * ChatbarDraftState = { text, uploadedFiles, fileUndoStack, scrubberPending }
     */
    buildCurrentChatbarState() {
        return {
            text: this.elements.messageInput?.value || '',
            uploadedFiles: [...this.uploadedFiles],
            fileUndoStack: [...this.fileUndoStack],
            scrubberPending: this.scrubberPending ? { ...this.scrubberPending } : null
        };
    }

    saveChatbarStateForSession(sessionId) {
        if (!sessionId) return;
        this.sessionChatbarStates.set(sessionId, this.buildCurrentChatbarState());
    }

    applyChatbarState(state) {
        const input = this.elements.messageInput;
        if (!input) return;

        this.chatInput?.clearScrubberPreview?.();

        const normalized = state && typeof state === 'object' ? state : null;
        const text = typeof normalized?.text === 'string' ? normalized.text : '';
        const uploadedFiles = Array.isArray(normalized?.uploadedFiles) ? [...normalized.uploadedFiles] : [];
        const fileUndoStack = Array.isArray(normalized?.fileUndoStack) ? [...normalized.fileUndoStack] : [];
        const scrubberPending = normalized?.scrubberPending ? { ...normalized.scrubberPending } : null;

        this.uploadedFiles = uploadedFiles;
        this.scrubberPending = scrubberPending;

        input.value = text;
        input.dispatchEvent(new Event('input', { bubbles: true }));

        // Input listeners clear file undo state; restore it after the dispatch.
        this.fileUndoStack = fileUndoStack;

        this.renderFilePreviews();
        this.updateFileCountBadge();
        this.updateInputState();
    }

    restoreChatbarStateForSession(sessionId) {
        if (!sessionId) {
            this.applyChatbarState(null);
            return;
        }
        const state = this.sessionChatbarStates.get(sessionId) || null;
        this.applyChatbarState(state);
    }

    clearChatbarStateForSession(sessionId) {
        if (!sessionId) return;
        this.sessionChatbarStates.delete(sessionId);
        this.chatArea?.clearComposerAnnotations?.(undefined, sessionId);
    }

    clearAllChatbarStates() {
        this.sessionChatbarStates.clear();
        this.chatArea?.clearAllComposerAnnotations?.();
    }

    /**
     * Debounces scroll position persistence to avoid excessive writes.
     */
    scheduleScrollPositionSave() {
        if (this.chatScrollSaveFrame) {
            cancelAnimationFrame(this.chatScrollSaveFrame);
        }

        this.chatScrollSaveFrame = requestAnimationFrame(() => {
            this.chatScrollSaveFrame = null;
            this.saveCurrentSessionScrollPosition();
        });
    }

    /**
     * Creates the scroll-to-bottom button element
     */
    createScrollToBottomButton() {
        if (this.scrollToBottomButton) return; // Already created

        const button = document.createElement('button');
        button.type = 'button';
        button.id = 'scroll-to-bottom-btn';
        button.className = 'scroll-to-bottom-btn hidden';
        button.setAttribute('aria-label', 'Scroll to bottom');
        button.innerHTML = `
            <span class="scroll-btn-label">Scroll to bottom</span>
            <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.8" stroke="currentColor">
                <path stroke-linecap="round" stroke-linejoin="round" d="M19.5 12.75 12 20.25 4.5 12.75M12 3.75v16.5" />
            </svg>
        `;

        // Add click handler
        button.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            this.clearPromptSlideUpEffect();
            this.isAutoScrollPaused = false;
            this.cancelScrollButtonWait?.();
            this._scrollButtonClickPending = true;
            this.hideScrollToBottomButton();
            this.scrollToBottom(true);
            const sessionId = this.state.currentSessionId;
            this.cancelScrollButtonWait = waitForScrollBottom(this.elements.chatArea, () => {
                this._scrollButtonClickPending = false;
                this.cancelScrollButtonWait = null;
                this.updateScrollButtonVisibility();
            }, { isCurrent: () => this.state.currentSessionId === sessionId });
        });

        // Insert into input container (not input-card which has isolation: isolate that breaks backdrop-filter)
        const inputContainer = document.querySelector('.absolute.bottom-0.left-0.right-0');
        if (inputContainer) {
            // Ensure container is positioned for absolute child
            if (getComputedStyle(inputContainer).position === 'static') {
                inputContainer.style.position = 'relative';
            }
            inputContainer.appendChild(button);
        }

        this.scrollToBottomButton = button;
    }

    /**
     * Shows the scroll-to-bottom button with fade-in animation
     */
    showScrollToBottomButton() {
        if (!this.scrollToBottomButton) {
            this.createScrollToBottomButton();
        }

        setScrollButtonVisible(this.scrollToBottomButton, true);
    }

    /**
     * Hides the scroll-to-bottom button with fade-out animation
     */
    hideScrollToBottomButton() {
        setScrollButtonVisible(this.scrollToBottomButton, false);
    }

    // Keep the toolbar opaque whenever its controls would cover the transcript.
    updateToolbarDivider(widthDelta = 0) {
        updateToolbarBackdrop({
            toolbar: document.getElementById('chat-toolbar'),
            messagesContainer: this.elements.messagesContainer,
            widthDelta
        });
    }

    /**
     * Checks scroll position and updates button visibility
     */
    updateScrollButtonVisibility() {
        const chatArea = this.elements.chatArea;
        if (!chatArea) return;

        // Avoid covering Sources while its disclosure is moving. Recheck when
        // the motion finishes or a manual gesture cancels it.
        if (isSourceRevealActive(chatArea)) {
            this.hideScrollToBottomButton();
            return;
        }
        // Don't re-show button while scroll-to-bottom click is still processing
        if (this._scrollButtonClickPending) return;

        if (this.isPromptSlideUpEffectActive() && this.isCurrentSessionStreaming()) {
            this.hideScrollToBottomButton();
            return;
        }

        const inputContainer = document.querySelector('.absolute.bottom-0.left-0.right-0');
        const spacer = this.activePromptScroll?.spacerEl?.isConnected
            ? this.activePromptScroll.spacerEl
            : null;
        let lastMessage = this.elements.messagesContainer ? this.elements.messagesContainer.lastElementChild : null;
        if (lastMessage === spacer) {
            lastMessage = spacer.previousElementSibling;
        }

        if (!inputContainer || !lastMessage) {
            this.hideScrollToBottomButton();
            return;
        }

        const spacerHeight = spacer && !spacer.hidden ? spacer.getBoundingClientRect().height : 0;
        const effectiveScrollHeight = chatArea.scrollHeight - spacerHeight;
        const hiddenDistance = Math.max(0, effectiveScrollHeight - chatArea.scrollTop - chatArea.clientHeight);
        const isAtBottom = hiddenDistance <= 4;
        const realBottomDistance = Math.max(0, chatArea.scrollHeight - chatArea.scrollTop - chatArea.clientHeight);
        const isAtRealBottom = realBottomDistance <= 4;

        if (isAtBottom) {
            if (this.isPromptSlideUpEffectActive() &&
                !this.isCurrentSessionStreaming() &&
                isAtRealBottom &&
                spacerHeight <= 4) {
                this.clearPromptSlideUpEffect();
            }
            this.isAutoScrollPaused = false;
            this.hideScrollToBottomButton();
            return;
        }

        const inputTop = inputContainer.getBoundingClientRect().top;
        const lastMessageBottom = lastMessage.getBoundingClientRect().bottom;
        const overlapsInput = lastMessageBottom > inputTop - 8;
        const messageHiddenDistance = Math.max(0, lastMessageBottom - chatArea.getBoundingClientRect().bottom);
        const shouldShow = overlapsInput || (spacer ? messageHiddenDistance > 12 : hiddenDistance > 12);

        if (shouldShow) {
            this.showScrollToBottomButton();
        } else {
            this.hideScrollToBottomButton();
        }
    }

    /**
     * Shows the link preview card with metadata.
     * @param {HTMLElement} linkElement - The link element being hovered
     * @param {Object} metadata - URL metadata object
     */
    showLinkPreview(linkElement, metadata) {
        if (!this.linkPreviewCard) return;
        if (this.currentPreviewLink !== linkElement || !this.elements.messagesContainer?.contains(linkElement)) {
            return;
        }

        const loader = this.linkPreviewCard.querySelector('.link-preview-loader');
        const content = this.linkPreviewCard.querySelector('.link-preview-content');

        if (metadata.loading) {
            // Show loading state
            loader.classList.remove('hidden');
            content.classList.add('hidden');
        } else {
            // Show content
            loader.classList.add('hidden');
            content.classList.remove('hidden');

            // Populate metadata
            const favicon = content.querySelector('.link-preview-favicon');
            const domain = content.querySelector('.link-preview-domain');
            const title = content.querySelector('.link-preview-title');
            const description = content.querySelector('.link-preview-description');

            favicon.removeAttribute('src');
            favicon.alt = '';
            favicon.hidden = true;
            domain.textContent = metadata.domain || '';
            title.textContent = metadata.title || metadata.domain || '';
            description.textContent = metadata.description || '';
        }

        // Position the preview card
        this.positionLinkPreview(linkElement);

        // Show the card
        this.linkPreviewCard.classList.remove('hidden');
        this.linkPreviewCard.classList.add('visible');
    }

    /**
     * Positions the link preview card relative to the link element.
     * @param {HTMLElement} linkElement - The link element
     */
    positionLinkPreview(linkElement) {
        if (!this.linkPreviewCard) return;

        const linkRect = linkElement.getBoundingClientRect();

        // Get actual rendered dimensions of the preview card
        this.linkPreviewCard.style.visibility = 'hidden';
        this.linkPreviewCard.classList.remove('hidden');
        const cardRect = this.linkPreviewCard.getBoundingClientRect();
        const cardWidth = cardRect.width;
        const cardHeight = cardRect.height;
        this.linkPreviewCard.style.visibility = '';

        const gap = 6; // Gap between link and card
        const viewportPadding = 12;

        // Always position below the link for consistency
        let top = linkRect.bottom + gap;

        // Center horizontally relative to the link
        let left = linkRect.left + (linkRect.width / 2) - (cardWidth / 2);

        // Horizontal adjustments for viewport edges
        if (left + cardWidth > window.innerWidth - viewportPadding) {
            // Align to right edge if would overflow
            left = window.innerWidth - cardWidth - viewportPadding;
        } else if (left < viewportPadding) {
            // Align to left edge if would overflow
            left = viewportPadding;
        }

        // Vertical adjustment if card would go below viewport
        const spaceBelow = window.innerHeight - linkRect.bottom;
        if (spaceBelow < cardHeight + gap + viewportPadding) {
            // If not enough space below, position above the link instead
            top = linkRect.top - cardHeight - gap;

            // But if that would go above viewport, keep below and scroll-align
            if (top < viewportPadding) {
                top = linkRect.bottom + gap;
                // Let it extend below viewport if necessary - browser will handle scrolling
            }
        }

        this.linkPreviewCard.style.top = `${top}px`;
        this.linkPreviewCard.style.left = `${left}px`;
    }

    /**
     * Hides the link preview card.
     */
    hideLinkPreview() {
        clearTimeout(this.linkPreviewTimeout);
        this.linkPreviewTimeout = null;
        this.linkPreviewCard?.classList.remove('visible');
        this.linkPreviewCard?.classList.add('hidden');
        this.currentPreviewLink = null;
        this.isHoveringPreviewCard = false;
        this.cancelLinkPreviewHide();
    }

    /**
     * Handles mouse enter on inline link buttons.
     * @param {MouseEvent} event - Mouse event
     */
    async handleLinkMouseEnter(event) {
        const linkButton = event.target.closest('.inline-link-button');
        if (!linkButton) return;

        const url = linkButton.getAttribute('data-url');
        if (!url) return;

        this.currentPreviewLink = linkButton;
        this.cancelLinkPreviewHide();

        // Clear any existing timeout
        if (this.linkPreviewTimeout) {
            clearTimeout(this.linkPreviewTimeout);
        }

        // Show preview after a short delay
        this.linkPreviewTimeout = setTimeout(async () => {
            if (this.currentPreviewLink !== linkButton || !this.elements.messagesContainer?.contains(linkButton)) return;

            // Show loading state
            this.showLinkPreview(linkButton, { loading: true });

            try {
                // Derive display metadata locally. This must not fetch the cited URL
                // or contact a remote preview/favicon service.
                const metadata = await fetchUrlMetadata(url);

                // Check if we're still hovering this link
                if (this.currentPreviewLink === linkButton) {
                    this.showLinkPreview(linkButton, metadata);
                }
            } catch (error) {
                console.debug('Failed to load link preview:', error);
                if (this.currentPreviewLink === linkButton) {
                    this.hideLinkPreview();
                }
            }
        }, 200); // 200ms delay
    }

    /**
     * Handles mouse leave on inline link buttons.
     * @param {MouseEvent} event - Mouse event
     */
    handleLinkMouseLeave(event) {
        const linkButton = event.target.closest('.inline-link-button');
        if (!linkButton) return;

        // Clear timeout
        if (this.linkPreviewTimeout) {
            clearTimeout(this.linkPreviewTimeout);
            this.linkPreviewTimeout = null;
        }

        // Schedule hiding the preview - give time to move to the preview card
        this.scheduleLinkPreviewHide();
    }

    /**
     * Schedules hiding the link preview with a delay.
     * Can be cancelled if mouse enters the preview card.
     */
    scheduleLinkPreviewHide() {
        // Clear any existing hide timeout
        if (this.linkPreviewHideTimeout) {
            clearTimeout(this.linkPreviewHideTimeout);
        }

        this.linkPreviewHideTimeout = setTimeout(() => {
            this.linkPreviewHideTimeout = null;
            // Only hide if not hovering over the preview card
            if (!this.isHoveringPreviewCard) {
                this.hideLinkPreview();
            }
        }, 150);
    }

    /**
     * Cancels the scheduled link preview hide.
     */
    cancelLinkPreviewHide() {
        if (this.linkPreviewHideTimeout) {
            clearTimeout(this.linkPreviewHideTimeout);
            this.linkPreviewHideTimeout = null;
        }
    }

    /**
     * Sets up event delegation for inline link previews.
     */
    setupLinkPreviewListeners() {
        // Use event delegation on messages container
        const messagesContainer = this.elements.messagesContainer;
        if (!messagesContainer) return;

        // Removed/replaced anchors do not reliably receive mouseleave. This
        // also covers streaming rerenders, edits and opening an empty chat.
        this.linkPreviewObserver?.disconnect();
        this.linkPreviewObserver = new MutationObserver(() => {
            if (this.currentPreviewLink && !messagesContainer.contains(this.currentPreviewLink)) {
                this.hideLinkPreview();
            }
        });
        this.linkPreviewObserver.observe(messagesContainer, { childList: true, subtree: true });
        window.addEventListener('blur', () => this.hideLinkPreview());
        messagesContainer.addEventListener('scroll', () => this.hideLinkPreview(), true);
        this.elements.chatArea?.addEventListener('scroll', () => this.hideLinkPreview());

        messagesContainer.addEventListener('mouseenter', (e) => {
            this.handleLinkMouseEnter(e);
        }, true);

        messagesContainer.addEventListener('mouseleave', (e) => {
            this.handleLinkMouseLeave(e);
        }, true);

        // Handle citation clicks
        messagesContainer.addEventListener('click', (e) => {
            // Handle citation toggle button
            const toggleBtn = e.target.closest('.citations-toggle-btn');
            if (toggleBtn) {
                const messageId = toggleBtn.getAttribute('data-message-id');
                this.toggleCitations(messageId);
                return;
            }

            // Handle inline citation clicks
            const citation = e.target.closest('.inline-citation');
            if (citation) {
                const messageId = citation.getAttribute('data-message-id');
                const citationNum = citation.getAttribute('data-citation');
                this.scrollToCitation(messageId, citationNum);
                return;
            }
        });

        // Track hover state on preview card
        if (this.linkPreviewCard) {
            this.linkPreviewCard.addEventListener('mouseenter', () => {
                this.isHoveringPreviewCard = true;
                this.cancelLinkPreviewHide();
            });
            this.linkPreviewCard.addEventListener('mouseleave', () => {
                this.isHoveringPreviewCard = false;
                this.hideLinkPreview();
            });
        }
    }

    /**
     * Initializes the application: loads data, sets up components, and renders initial state.
     */
    async init() {
        // Before anything awaits or rewrites the address. The dialog waits for
        // the initial account route below.
        if (this.features.accounts) {
            this.daemonAuthorizationFlow = createDaemonAuthorizationFlow({
                accountService,
                accountModal: () => this.accountModal,
                openAuthorization: intent => this.ui.openDaemonAuthorization?.(intent),
                openDevices: () => this.ui.openDaemonDevices?.()
            });
        }
        this.restoringInitialConversation = isConversationRestorePending({ search: window.location.search });
        // Configure marked.js renderer for code blocks (with syntax highlighting + copy button)
        this.configureMarkedRenderer();

        // Setup image expand functionality
        window.expandImage = (imageId) => {
            const img = document.querySelector(`img[data-image-id="${imageId}"]`);
            if (!img) return;

            // Create modal overlay
            const modal = document.createElement('div');
            modal.className = 'fixed inset-0 z-50 flex items-center justify-center bg-black/80 animate-fade-in cursor-pointer p-4';
            const releaseImage = this.composerImageUrls?.retainViewer(img.dataset?.fullSrc);
            const closeModal = () => {
                modal.remove();
                releaseImage?.();
                document.removeEventListener('keydown', escHandler);
            };
            modal.onclick = closeModal;

            // Create image container
            const container = document.createElement('div');
            container.className = 'relative max-w-[90vw] max-h-[90vh] flex flex-col items-center';
            container.onclick = (e) => e.stopPropagation();

            // Create full-size image
            const fullImg = document.createElement('img');
            // Composer previews are thumbnails; they carry the full picture.
            fullImg.src = img.dataset?.fullSrc || img.src;
            fullImg.alt = img.alt;
            fullImg.className = 'max-w-full max-h-[85vh] object-contain rounded-lg shadow-2xl';

            // Create close button
            const closeBtn = document.createElement('button');
            closeBtn.className = 'absolute top-2 right-2 p-2 rounded-md bg-white/90 hover:bg-white text-gray-700 shadow-lg border border-gray-200 transition-colors';
            closeBtn.innerHTML = `
                <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor" class="w-5 h-5">
                    <path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
            `;
            closeBtn.onclick = closeModal;

            // Assemble modal
            container.appendChild(fullImg);
            container.appendChild(closeBtn);
            modal.appendChild(container);
            document.body.appendChild(modal);

            // Add escape key handler
            const escHandler = (e) => {
                if (e.key === 'Escape') {
                    closeModal();
                }
            };
            document.addEventListener('keydown', escHandler);
        };

        // Initialize storage events early for multi-tab sync.
        window.storageEvents = storageEvents;
        storageEvents.init();

        // Initialize theme FIRST (sync, fast, prevents flash)
        themeManager.init();

        // Start DB init in background - components can show skeleton state
        const dbReady = chatDB.init();
        this.dbReadyPromise = dbReady;
        // Account restoration shares the same IndexedDB initialization and can
        // begin before the rest of the shell finishes mounting. Keep the
        // promise handled here; its result is awaited after the DB gate below.
        const accountReady = this.features.accounts ? accountService.init() : Promise.resolve();
        accountReady.catch(() => {});
        this.accountReadyPromise = accountReady;

        // Initialize UI components immediately (sync, fast) - shows loading states
        this.ui = new VanillaChatUi(this, this.uiOptions);
        Object.assign(this, this.ui.mountShell());
        this.runtimeCleanup = this.runtime.attach?.(this.createRuntimeContext());
        this.setupSidebarFilterControls();

        // Extensions mount independently. Their failures never prevent the
        // public chat shell, account system, or inference path from starting.
        void this.extensionHost.mountAll(this.extensions, this.createExtensionContext());

        // Render core shell immediately so non-sidebar UI is never blank on startup.
        this.elements.messagesContainer.dataset.chatBootstrapped = 'true';
        if (!this.restoringInitialConversation) this.chatArea.renderEmptyStateImmediate();
        this.renderCurrentModel();
        this.chatInput.updateSearchToggleUI();
        this.chatInput.updateReasoningToggleUI();
        this.renderDeleteHistoryModalContent();
        this.setupEventListeners();

        // Start model loading independently so the picker remains usable even
        // if local storage/session history work is slow.
        this.initialModelLoadPromise = this.loadModels();
        this.initialModelLoadPromise.then(() => {
            this.renderCurrentModel(); // Re-render button with model icons
            if (this.modelPicker) {
                // Re-render model list if modal is open, otherwise warm it in idle time.
                if (!this.elements.modelPickerModal.classList.contains('hidden')) {
                    this.modelPicker.renderModels(this.elements.modelSearch?.value || '');
                } else {
                    this.modelPicker.warmRender();
                }
            }
        }).catch(error => {
            console.warn('Background model loading failed:', error);
        });

        // Wait for DB before loading data
        try {
            await dbReady;
        } catch (error) {
            console.error('Failed to initialize local database:', error);
            this.state.sessions = [];
            this.state.sessionsById = new Map();
            this.state.hasMoreSessions = false;
            this.renderSessions();
            this.showToast('Failed to open local chat storage. Close other tabs and reload.', 'error');
            return;
        }

        if (chatDB.compatMode) {
            this.showToast('Chat storage is running in compatibility mode. Close other tabs and reload to finish the upgrade.', 'error');
        }

        // Establish this tab's account context before any account-scoped stores
        // read the shared live settings keys.
        try {
            await accountReady;
        } catch (error) {
            console.warn('Account init failed:', error);
        }

        try {
            const route = this.features.accounts ? await routeAuthenticationIntent({
                accountService,
                accountModal: this.accountModal,
                changePaymentMode: this.hasPaymentModes() ? mode => this.changePaymentMode(mode) : null,
                getPaymentMode: () => this.getPaymentMode(),
                locationImpl: window.location,
                historyImpl: window.history
            }) : null;
            if (this.features.accounts && !route?.handled) await this.openSignInIfRequired();
        } catch (error) {
            console.warn('Initial account route could not be completed:', error);
        } finally {
            this.daemonAuthorizationFlow?.start();
            // Whatever the route decided, the early arrival spinner from
            // index.html must not outlive it (the dialog clears it itself on open).
            document.documentElement?.removeAttribute?.('data-auth-arriving');
            document.documentElement?.removeAttribute?.('data-auth-caption');
        }

        // Initialize preference-backed layout only after account context exists.
        void this.initWideMode();
        void this.initSidebarVisibility();

        // Tickets from the previous production org move into this wallet
        // automatically once it is open (see application/legacyTicketTransfer.js).
        if (this.features.accounts) {
            // The move shows in the loading toast while it runs, then in the
            // success toast (which replaces it). A move that could not finish
            // just clears the loading toast; it is retried later.
            let stopMoveToast = null;
            window.addEventListener('legacy-tickets-moving', event => {
                const tickets = Number(event?.detail?.tickets) || 0;
                if (tickets <= 0) return;
                stopMoveToast?.();
                stopMoveToast = this.showLoadingToast(
                    `Moving your ${tickets} ${tickets === 1 ? 'ticket' : 'tickets'} from the previous version…`
                );
            });
            window.addEventListener('legacy-tickets-move-settled', () => {
                stopMoveToast?.();
                stopMoveToast = null;
            });
            // Tickets that cannot move (over the allowance, or not valid) are
            // said once in one line, not on every page load.
            const STRANDED_SAID_KEY = 'oa-legacy-stranded-said';
            const strandedLine = count => `${count} ${count === 1 ? 'ticket' : 'tickets'} from the previous version couldn't be moved.`;
            const strandedIsNew = count => {
                try {
                    if (localStorage.getItem(STRANDED_SAID_KEY) === String(count)) return false;
                    localStorage.setItem(STRANDED_SAID_KEY, String(count));
                } catch { /* storage blocked: say it */ }
                return true;
            };
            window.addEventListener('legacy-tickets-moved', event => {
                const moved = Number(event?.detail?.moved) || 0;
                const stranded = Number(event?.detail?.stranded) || 0;
                if (moved > 0) {
                    const line = `Moved ${moved} ${moved === 1 ? 'ticket' : 'tickets'} from your previous wallet`;
                    if (stranded > 0) strandedIsNew(stranded);
                    this.showToast(stranded > 0 ? `${line}. ${strandedLine(stranded)}` : line, 'success', stranded > 0 ? 7000 : undefined);
                }
            });
            window.addEventListener('legacy-tickets-attention', event => {
                if (event?.detail?.message) this.showToast(event.detail.message, 'info', 7000);
            });
            window.addEventListener('legacy-tickets-stranded', event => {
                const stranded = Number(event?.detail?.stranded) || 0;
                if (stranded > 0 && strandedIsNew(stranded)) this.showToast(strandedLine(stranded), 'info', 7000);
            });
            ticketClient.startLegacyTransferWatcher?.();
        }

        window.addEventListener('oa-db-versionchange', () => {
            this.showToast('Chat storage updated in another tab. Reload to continue.', 'error');
        });

        // Reopening after an unexpected close is silent; only a failed reopen
        // needs the person. It says nothing about stored chats being gone.
        window.addEventListener('oa-db-reconnect-failed', () => {
            this.showToast('Chat storage is unavailable right now. Reload to continue.', 'error');
        });

        // Only after the browser recreated chat storage and this tab tried to
        // save into a chat from before: say why, once, and how to keep it.
        window.addEventListener('oa-db-reset-write-refused', () => {
            this.showToast('This browser cleared chat storage while this tab was open. Chats shown here from before are no longer saved; copy anything you need before reloading.', 'error', 9000);
        });

        window.addEventListener('oa-db-compat-mode', () => {
            this.showToast('Chat storage is running in compatibility mode. Close other tabs and reload to finish the upgrade.', 'error');
        });

        window.addEventListener('ticket-key-invalidated', (event) => {
            const removedCount = Number(event.detail?.removedCount || 0);
            // This signal also covers non-monthly rotations. Describe only
            // confirmed removals; zero-removal/replayed checks stay quiet.
            if (!Number.isInteger(removedCount) || removedCount <= 0) return;
            this.showToast('Your unused tickets have expired. Tickets expire at the end of each month. Open Account to get more tickets.', 'info', 12000);
        });

        // Load cached verifier trust before any persisted access is restored or
        // sanitized. This closes the reload window where a newly banned lane
        // could otherwise be treated as reusable.
        await this.initVerifier();

        // Now set up theme controls after chatInput is initialized
        this.updateThemeControls(themeManager.getPreference(), themeManager.getEffectiveTheme());
        this.themeUnsubscribe = themeManager.onChange((preference, effectiveTheme) => {
            this.updateThemeControls(preference, effectiveTheme);
        });

        this.preferencesUnsubscribe = preferencesStore.onChange((key, value) => {
            if (key === PREF_KEYS.wideMode) {
                this.applyWideMode(!!value);
            }
            if (key === PREF_KEYS.leftSidebarVisible && typeof value === 'boolean' && !this.isMobileView()) {
                const isHidden = this.elements.sidebar?.classList.contains('sidebar-hidden');
                if (value) {
                    if (isHidden) {
                        this.showSidebar({ persist: false, predictToolbar: false });
                    }
                } else {
                    if (!isHidden) {
                        this.hideSidebar({ persist: false, predictToolbar: false });
                    }
                }
            }
        });

        this.storageEventsUnsubscribe = [
            storageEvents.on('sessions-updated', (payload) => {
                this.handleStorageEvent('sessions-updated', payload);
            }),
            storageEvents.on('sessions-cleared', (payload) => {
                this.handleStorageEvent('sessions-cleared', payload);
            }),
            storageEvents.on('messages-updated', (payload) => {
                this.handleStorageEvent('messages-updated', payload);
            })
        ];

        // Initialize message navigation
        this.messageNavigation = this.ui.mountMessageNavigation();

        // Initialize model tiers and model availability (loads cache, fetches fresh data in background)
        if (this.features.tickets) startModelTierRefresh();
        this.modelConfiguration.initPinnedModels();
        this.modelConfiguration.onPinnedModelsUpdate(() => {
            void this.refreshModelsForAvailabilityUpdate();
        });

        // Keep slower service startup off the critical render path.
        void (async () => {
            try {
                await storageManager.init();
            } catch (error) {
                console.warn('Storage manager init failed:', error);
            }

            try {
                await apiKeyStore.loadApiKey();
            } catch (error) {
                console.warn('API key load failed:', error);
            }

            if (this.features.scrubber) this.scrubberService.init().catch((error) => {
                console.warn('Scrubber init failed:', error);
            });

            await networkProxy.syncWithPreferences().catch(err => console.warn('Proxy pref sync failed:', err));
            networkProxy.initialize().catch(err => console.warn('Proxy init failed:', err));

            const hadTicketsBefore = !!await preferencesStore.getPreference(PREF_KEYS.hadTicketsBefore);
            if (hadTicketsBefore && this.welcomePanelEnabled) {
                await this.thanksPanel.init().catch((error) => {
                    console.warn('Thanks panel init failed:', error);
                });
            } else if (this.welcomePanelEnabled) {
                await this.welcomePanel.init().catch((error) => {
                    console.warn('Welcome panel init failed:', error);
                });
            } else {
                this.thanksPanel.close();
                this.welcomePanel.close();
                document.documentElement.setAttribute('data-welcome-hidden', 'true');
            }
        })();

        this.initializeZeroDataRetention();

        // Load settings from IndexedDB in parallel; this is independent of sidebar history load.
        const settingsPromise = Promise.all([
            chatDB.getSetting('selectedModel'),
            chatDB.getSetting('searchEnabled'),
            chatDB.getSetting('memoryFeatureEnabled'),
            chatDB.getSetting('memoryMode'),
            chatDB.getSetting('memoryAutoInclude'),
            chatDB.getSetting('memoryAgentModel'),
            chatDB.getSetting('reasoningEffort'),
            chatDB.getSetting('parallelModePreferenceV2'),
            chatDB.getSetting('parallelSecondaryModel'),
            chatDB.getSetting('parallelSynthesisModel'),
            chatDB.getSetting('parallelOutputMode')
        ]);

        // Restore session from sessionStorage as early as possible for chat area hydration.
        const selection = await restoreNavigationSelection({
            search: window.location.search,
            loadSession: async sessionId => {
                await this.ensureSessionLoaded(sessionId);
                return this.state.sessionsById.has(sessionId);
            }
        });
        if (selection) this.state.currentSessionId = selection.kind === 'conversation' ? selection.sessionId : null;
        // An installed app reopened by the system returns to where it was read.
        if (selection?.scroll && selection.kind === 'conversation') {
            this.sessionScrollPositions.set(selection.sessionId, selection.scroll);
        }
        this.installReturnPointRecorder();
        if (!hasConversationParam(window.location.search)) this.restoringInitialConversation = false;

        const [
            storedModelPreference,
            savedSearchEnabled,
            savedMemoryFeatureEnabled,
            savedMemoryMode,
            savedMemoryAutoInclude,
            savedMemoryAgentModel,
            savedReasoningEffort,
            savedParallelModePreferenceV2,
            savedParallelSecondaryModel,
            savedParallelSynthesisModel,
            savedParallelOutputMode
        ] = await settingsPromise;

        // Process model preference
        const normalizedModelName = this.upgradeDefaultModelPreference(
            this.normalizeModelName(storedModelPreference)
        );
        if (normalizedModelName && normalizedModelName !== storedModelPreference) {
            // Save in background, don't block
            chatDB.saveSetting('selectedModel', normalizedModelName).catch(() => {});
        }
        if (normalizedModelName) {
            this.state.pendingModelName = normalizedModelName;
        }

        // Restore search state
        this.searchEnabled = savedSearchEnabled !== undefined ? savedSearchEnabled : true;
        const resolvedMemoryFeatureState = resolveMemoryFeatureStateValue({
            savedMemoryFeatureEnabled,
            savedMemoryMode
        });
        this.memoryFeatureEnabled = this.features.memory && resolvedMemoryFeatureState.memoryFeatureEnabled;
        this.memoryMode = this.features.memory && resolvedMemoryFeatureState.memoryMode;
        if (resolvedMemoryFeatureState.shouldPersistMemoryMode) {
            chatDB.saveSetting('memoryMode', false).catch(() => {});
        }
        this.memoryAutoInclude = savedMemoryAutoInclude === true;
        this.memoryAgentModel = isAllowedConfidentialModel(savedMemoryAgentModel)
            ? String(savedMemoryAgentModel).trim()
            : DEFAULT_MEMORY_AGENT_MODEL;
        if (savedMemoryAgentModel && savedMemoryAgentModel !== this.memoryAgentModel) {
            chatDB.saveSetting('memoryAgentModel', this.memoryAgentModel).catch(() => {});
        }

        // Extended-thinking toggle is intentionally removed from UI for now.
        // Keep the legacy flag always enabled and persist it for import/export compatibility.
        this.reasoningEnabled = true;
        chatDB.saveSetting('reasoningEnabled', true).catch(() => {});
        this.reasoningEffort = normalizeReasoningEffort(savedReasoningEffort);
        // Parallel remains explicit, but the last composer choice carries into
        // a fresh tab/window so a user already working in Parallel does not
        // have to re-enable it for the next conversation.
        this.parallelModeEnabled = savedParallelModePreferenceV2 === true;
        this.parallelSecondaryModel = typeof savedParallelSecondaryModel === 'string' && savedParallelSecondaryModel.trim()
            ? savedParallelSecondaryModel.trim()
            : null;
        this.parallelSynthesisModel = typeof savedParallelSynthesisModel === 'string' && savedParallelSynthesisModel.trim()
            ? savedParallelSynthesisModel.trim()
            : null;
        this.parallelOutputMode = normalizeCouncilOutputMode(savedParallelOutputMode);
        if (!this.state.currentSessionId) {
            this.applyPersistedParallelPendingConfig(this.state.pendingModelName);
        }

        // This cache is display-only: request-time selection continues to use
        // state.models after the active backend's live catalog has loaded.
        this.cachedModelDisplayMetadata = this.inferenceService.getCachedModels(this.getCurrentSession());
        void this.refreshModelsForSessionBackend();

        // Render local data immediately (session from sessionStorage + model/settings from DB).
        this.renderMessages();
        this.renderCurrentModel();
        this.chatInput.updateSearchToggleUI();
        this.chatInput.updateMemoryToggleUI();
        this.chatInput.refreshMemorySettingsUI();
        this.chatInput.updateReasoningToggleUI();
        this.chatInput.updateReasoningEffortUI();
        this.updateShareButtonUI();
        // Force Safari to reset textarea layout after restoring session
        this.resetMessageInputLayout({ resetScroll: true });

        // Notify right panel of current session
        const currentSession = this.getCurrentSession();
        if (this.rightPanel && currentSession) {
            this.rightPanel.onSessionChange(currentSession);
        }
        if (this.floatingPanel && currentSession) {
            this.floatingPanel.render();
        }

        // Load sessions for the sidebar after core UI is already visible.
        try {
            await this.loadInitialSessions();
        } catch (error) {
            console.warn('Failed to load initial sessions:', error);
            this.state.sessions = [];
            this.state.sessionsById = new Map();
            this.state.hasMoreSessions = false;
        }
        if (this.state.currentSessionId) {
            await this.ensureSessionLoaded(this.state.currentSessionId);
        }
        this.renderSessions();

        // Migrate sessions in background (don't block UI)
        this.migrateSessionsInBackground(this.state.sessions);
        const scheduleBackfill = () => chatDB.backfillMissingUpdatedAt()
            .catch(err => console.warn('UpdatedAt backfill failed:', err));
        if (typeof requestIdleCallback === 'function') {
            requestIdleCallback(scheduleBackfill);
        } else {
            setTimeout(scheduleBackfill, 1200);
        }

        this.renderDeleteHistoryModalContent();

        // Set up event listeners
        this.setupEventListeners();

        // Load models from inference backend in background (non-blocking)
        // Updates model picker with icons once loaded
        (this.initialModelLoadPromise || this.loadModels()).then(async () => {
            await this.refreshDefaultModelPreferenceForAvailabilityUpdate();
            if (this.pendingModelAvailabilityRefresh) {
                this.pendingModelAvailabilityRefresh = false;
                await this.refreshModelsForAvailabilityUpdate();
                return;
            }

            this.renderCurrentModel(); // Re-render button with model icons
            if (this.modelPicker) {
                // Re-render model list if modal is open, otherwise warm it in idle time.
                if (!this.elements.modelPickerModal.classList.contains('hidden')) {
                    this.modelPicker.renderModels(this.elements.modelSearch?.value || '');
                } else {
                    this.modelPicker.warmRender();
                }
            }
        }).catch(error => {
            console.warn('Background model loading failed:', error);
        });

        // Chat area scrollbar hide delay: ~1s after scrolling ends (common overlay-scrollbar behavior).
        this.initScrollAwareScrollbars(this.elements.chatArea, 1000);
        this.initScrollAwareScrollbars(this.elements.sessionsScrollArea);
        this.initScrollAwareScrollbars(this.elements.modelListScrollArea);

        // Set up scroll listener for message navigation and scroll button (passive for performance)
        this.elements.chatArea.addEventListener('scroll', () => {
            if (this.messageNavigation) {
                this.messageNavigation.handleScroll();
            }
            this.updateScrollButtonVisibility();
            this.updateToolbarDivider();
            this.scheduleScrollPositionSave();
        }, { passive: true });

        this._stopToolbarLayoutObserver?.();
        this._stopToolbarLayoutObserver = watchToolbarLayout({
            toolbar: document.getElementById('chat-toolbar'),
            messagesContainer: this.elements.messagesContainer,
            chatArea: this.elements.chatArea
        });

        // Backdrop protection updates immediately; secondary button visibility
        // may settle after a resize without leaving controls over the transcript.
        let resizeDebounceTimer;
        let wasCompact = this.isMobileView();
        window.addEventListener('resize', () => {
            this.updateToolbarDivider();
            const compact = this.isMobileView();
            if (compact !== wasCompact) {
                wasCompact = compact;
                void this.initSidebarVisibility();
            }
            clearTimeout(resizeDebounceTimer);
            resizeDebounceTimer = setTimeout(() => {
                this.updateWideModeButtonVisibility();
                this.updateToolbarDivider();
            }, 350);
        }, { passive: true });

        // Set up ResizeObserver to adjust chat area padding when input area expands
        this.setupInputAreaObserver();

        // Set up link preview event listeners
        this.setupLinkPreviewListeners();

        // Scroll to bottom after initial load (for refresh)
        setTimeout(() => {
            this.scrollToBottom(true);
            // Initialize toolbar divider state
            this.updateToolbarDivider();
        }, 100);

        // Auto-focus input field on startup (with retries for reliability)
        this.deferInitialInputFocus();

        // Check for pending send from early interaction
        if (window.oaPendingSend) {
            window.oaPendingSend = false;
            // Small delay to ensure everything is settled
            setTimeout(() => {
                this.sendMessage();
            }, 0);
        }

        // A pre-rename `?s=` conversation link becomes `?c=` before anything
        // reads or reports the address (see services/conversationLink.js).
        normalizeConversationAddress();

        // Capture ticket codes from URL before session handling (cleans URL if needed)
        this.captureTicketCodeFromUrl();

        // Check for session in URL (?c=sessionId)
        const finishInitialNavigation = () => {
            this.restoringInitialConversation = false;
            this.uiOptions.presentation?.renderComposer?.(this.getCurrentSession());
            if (!this.getCurrentSession()) this.renderMessages();
            this.handlePendingTicketCode();
        };
        const sessionCheck = this.checkForUrlSession();
        if (sessionCheck && typeof sessionCheck.then === 'function') {
            sessionCheck.then(finishInitialNavigation, error => {
                console.warn('Initial conversation could not be restored:', error);
                finishInitialNavigation();
            });
        } else {
            finishInitialNavigation();
        }

        // Start update checks for new app versions
        this.initUpdateWatcher();

        // Periodic check for share expiry status (every 30 seconds)
        setInterval(() => this.updateShareButtonUI(), 30000);
    }

    normalizeTicketCode(rawCode) {
        if (!rawCode) return '';
        return rawCode.trim().replace(/[\s-]+/g, '');
    }

    ingestTicketCode(code, options = {}) {
        if (!this.rightPanel) return false;

        const normalizedCode = this.normalizeTicketCode(code);
        if (!normalizedCode) return false;

        const autoRedeem = options.autoRedeem !== false;
        const source = options.source || null;

        this.rightPanel.show();
        this.rightPanel.applyInvitationCodeFromLink(normalizedCode, { autoRedeem, source });
        return true;
    }

    /**
     * Capture ticket code from URL and clean the path/query.
     * Supports /tickets/<code> and ?tickets=<code>.
     */
    captureTicketCodeFromUrl() {
        if (this.pendingTicketCode) return;

        const url = new URL(window.location.href);
        let code = null;
        let source = null;

        const pathMatch = url.pathname.match(/^\/tickets\/([^\/?#]+)/i);
        if (pathMatch && pathMatch[1]) {
            code = pathMatch[1];
            source = 'path';
        } else {
            const ticketParam = url.searchParams.get('tickets');
            if (ticketParam) {
                code = ticketParam;
                source = 'query';
            }
        }

        if (!code) return;

        const normalizedCode = this.normalizeTicketCode(code);
        const isValidLength = normalizedCode.length === 24;

        this.pendingTicketCode = {
            code: normalizedCode,
            autoRedeem: true,
            source,
            isValid: isValidLength
        };

        // Clean URL: remove /tickets path and tickets param, keep other params (e.g., s)
        let needsClean = false;
        if (source === 'path') {
            url.pathname = this.appRouteRoot;
            needsClean = true;
        }
        if (url.searchParams.has('tickets')) {
            url.searchParams.delete('tickets');
            needsClean = true;
        }

        if (needsClean) {
            const nextUrl = url.toString();
            if (nextUrl !== window.location.href) {
                window.history.replaceState({}, '', nextUrl);
            }
        }
    }

    /**
     * Apply any pending ticket code after UI is ready.
     */
    handlePendingTicketCode() {
        if (!this.pendingTicketCode || !this.rightPanel) return;

        const { code, autoRedeem, source } = this.pendingTicketCode;
        this.pendingTicketCode = null;

        if (!code) return;
        this.ingestTicketCode(code, { autoRedeem: !!autoRedeem, source });
    }

    /**
     * Check URL for session parameter (?c=sessionId; legacy ?s= still read)
     * - First checks if it's a local session by ID
     * - Then checks if it's a local session by shareId (owned shares)
     * - Then checks if it's a local session by importedFrom (imported shares)
     * - If not found locally, tries to fetch as shared session from org
     */
    async checkForUrlSession() {
        const sessionId = readConversationParam(window.location.search);

        if (!sessionId) {
            // No URL params - update URL to reflect current session (if any)
            if (this.state.currentSessionId) {
                this.updateUrlWithSession(this.state.currentSessionId);
            }
            return;
        }

        // Normalize input ID for comparison (handles dashes, case variations)
        const normalizedInput = this.normalizeId(sessionId);

        // Check if it's a local session by ID
        let localSessionById = this.state.sessions.find(s => this.normalizeId(s.id) === normalizedInput);
        if (!localSessionById) {
            const directSession = await chatDB.getSession(sessionId);
            if (directSession && this.normalizeId(directSession.id) === normalizedInput) {
                localSessionById = directSession;
                this.insertSessionIntoList(directSession);
            }
        }
        if (localSessionById) {
            // Retain local provenance across reloads, including when switchSession
            // is a no-op because startup already selected this conversation.
            this.updateUrlWithSession(localSessionById.id);
            await this.switchSession(localSessionById.id);
            return;
        }

        // A different tab can delete this chat while this tab retains its URL.
        // Do not turn that stale local address into a remote share lookup.
        const localNavigationId = window.history.state?.oaLocalSessionId;
        if (typeof localNavigationId === 'string' && this.normalizeId(localNavigationId) === normalizedInput) {
            const url = deleteConversationParam(new URL(window.location));
            const navigationState = { ...window.history.state };
            delete navigationState.oaLocalSessionId;
            window.history.replaceState(navigationState, '', url);
            this.showToast('This chat is no longer saved in this browser.', 'info');
            return;
        }

        // Check if it's a local session by shareId (for sessions we shared)
        let localSessionByShareId = this.state.sessions.find(s =>
            s.shareInfo?.shareId && this.normalizeId(s.shareInfo.shareId) === normalizedInput
        );
        if (!localSessionByShareId) {
            localSessionByShareId = await chatDB.findSessionByShareId(sessionId);
            if (localSessionByShareId) {
                this.insertSessionIntoList(localSessionByShareId);
            }
        }
        if (localSessionByShareId) {
            await this.switchSession(localSessionByShareId.id);
            return;
        }

        // Check if it's a session we imported (by importedFrom field) - can receive updates
        let importedSession = this.state.sessions.find(s =>
            s.importedFrom && this.normalizeId(s.importedFrom) === normalizedInput
        );
        if (!importedSession) {
            importedSession = await chatDB.findSessionByImportedFrom(sessionId);
            if (importedSession) {
                this.insertSessionIntoList(importedSession);
            }
        }
        if (importedSession) {
            // User already imported this share - check for updates
            await this.checkForShareUpdates(sessionId, importedSession);
            return;
        }

        // Check if it's a session we forked from this share - user made their own changes
        let forkedSession = this.state.sessions.find(s =>
            s.forkedFrom && this.normalizeId(s.forkedFrom) === normalizedInput
        );
        if (!forkedSession) {
            forkedSession = await chatDB.findSessionByForkedFrom(sessionId);
            if (forkedSession) {
                this.insertSessionIntoList(forkedSession);
            }
        }
        if (forkedSession) {
            // User has a forked copy - ask if they want their copy or a fresh import
            const wantsFresh = await this.showForkedSessionPrompt(forkedSession);
            if (wantsFresh) {
                // User wants fresh copy - import as new session
                await this.importSharedSession(sessionId);
            } else {
                // User wants their forked copy
                await this.switchSession(forkedSession.id);
            }
            return;
        }

        // Not a local session - try to fetch as shared session from org
        await this.importSharedSession(sessionId);
    }

    /**
     * Show a prompt when user opens a share they've previously forked
     * @param {Object} forkedSession - The forked session
     * @returns {Promise<boolean>} True if user wants fresh import, false for their copy
     */
    showForkedSessionPrompt(forkedSession) {
        return this.ui.shareModals.showForkedPrompt(forkedSession);
    }

    /**
     * Check if a previously imported share has been updated
     * @param {string} shareId - The share ID to check
     * @param {Object} existingSession - The existing imported session
     */
    async checkForShareUpdates(shareId, existingSession) {
        const { hasUpdates, shareData } = await shareService.checkForUpdates(
            shareId,
            existingSession.importedCiphertext
        );

        if (!hasUpdates || !shareData) {
            await this.switchSession(existingSession.id);
            return;
        }

        // If local changes exist, never overwrite this session in place.
        // Offer "fresh copy" flow and keep local edits in the existing session.
        const hasLocalChanges = await this.hasLocalChangesSinceImport(existingSession);
        if (hasLocalChanges) {
            const wantsFresh = await this.showForkedSessionPrompt(existingSession);
            if (wantsFresh) {
                await this.markImportedSessionAsForked(existingSession);
                await this.importSharedSession(shareId);
            } else {
                await this.switchSession(existingSession.id);
            }
            return;
        }

        const wantsFresh = await this.showImportUpdatePrompt(existingSession);
        if (wantsFresh) {
            await this.importSharedSessionWithData(shareId, shareData);
        } else {
            await this.switchSession(existingSession.id);
        }
    }

    /**
     * Show a prompt asking user if they want to view their local copy or fetch latest
     * @param {Object} existingSession - The existing imported session
     * @returns {Promise<boolean>} True if user wants to fetch latest, false for local copy
     */
    showImportUpdatePrompt(existingSession) {
        return this.ui.shareModals.showUpdatePrompt(existingSession);
    }

    /**
     * Detect whether an imported session has local changes since the last import.
     * Uses timestamp baseline when available and falls back to message-count drift.
     * @param {Object} session - Imported session
     * @returns {Promise<boolean>} True if local changes are detected
     */
    async hasLocalChangesSinceImport(session) {
        if (!session?.importedFrom) return false;

        const baselineTs = Number(session.lastImportedAt);
        if (Number.isFinite(baselineTs) && Number(session.updatedAt) > baselineTs) {
            return true;
        }

        const importedCount = Number(session.importedMessageCount);
        if (!Number.isFinite(importedCount) || importedCount < 0) {
            return false;
        }

        const currentMessages = await chatDB.getSessionMessages(session.id);
        return currentMessages.length !== importedCount;
    }

    /**
     * Convert an imported session into a local fork so it no longer auto-updates from upstream share.
     * @param {Object} session - Current session
     */
    async markImportedSessionAsForked(session) {
        if (!session?.importedFrom) return;

        session.forkedFrom = session.importedFrom;
        session.importedFrom = null;
        session.importedCiphertext = null;
        await chatDB.saveSession(session);
    }

    /**
     * Simple password prompt for importing (no settings, just password)
     * @returns {Promise<string|null>} Password or null if cancelled
     */
    showImportPasswordPrompt(message) {
        return this.ui.shareModals.showImportPasswordPrompt(message);
    }

    /**
     * Decode share payload (handles both plaintext and encrypted)
     * @returns {Promise<Object|null>} Payload or null if cancelled/failed
     */
    async decodeSharePayload(shareData, promptMessage) {
        if (shareService.isPlaintextShare(shareData)) {
            // Plaintext - decode directly, no prompt needed
            return shareService.decodeShareData(shareData, null);
        }

        // Encrypted - show simple password prompt
        const password = await this.showImportPasswordPrompt(promptMessage);
        if (!password) return null;

        return shareService.decodeShareData(shareData, password);
    }

    /**
     * Normalize shared access payload (supports legacy sharedApiKey).
     * @param {Object|null} payload - Decoded share payload
     * @returns {Object|null} Normalized sharedAccess object
     */
    getSharedAccessFromPayload(payload) {
        if (!payload) return null;
        if (payload.sharedAccess?.token) {
            const backendId = payload.sharedAccess.backendId ||
                payload.session?.inferenceBackend ||
                this.inferenceService.getLegacyBackendId(payload.session);
            return { ...payload.sharedAccess, backendId };
        }
        if (payload.sharedApiKey?.key) {
            return this.inferenceService.legacySharedApiKeyToSharedAccess(
                payload.sharedApiKey,
                payload.session?.inferenceBackend
            );
        }
        return null;
    }

    /**
     * Verify shared access credentials with the backend verifier (if supported).
     * @param {Object|null} sharedAccess - Shared access data from payload
     * @returns {Promise<Object|null|'cancel'>} Access data if valid, null to strip, 'cancel' to abort import
     */
    async verifySharedAccess(sharedAccess) {
        // No access data to verify
        if (!sharedAccess?.token) return null;

        const backendId = sharedAccess.backendId || this.inferenceService.getLegacyBackendId();
        const backend = this.inferenceService.getBackend(backendId);
        const verifier = backend?.verification;

        const validation = this.inferenceService.validateSharedAccess(sharedAccess, backendId);
        if (!validation.ok) {
            console.warn('⚠️ Shared access missing signature fields, cannot verify');
            const choice = await this.ui.shareModals.showSharedKeyVerificationFailedPrompt({
                error: 'Shared key is missing cryptographic signatures (legacy share format)',
                stationId: sharedAccess.stationId,
                isBanned: false,
                banReason: null
            });
            return choice === 'import_without_key' ? null : 'cancel';
        }

        // Check if key is already expired - silently strip without warning
        const nowUnix = Math.floor(Date.now() / 1000);
        if (sharedAccess.expiresAtUnix && sharedAccess.expiresAtUnix <= nowUnix) {
            console.log('⏰ Shared access expired, stripping silently');
            return null;
        }

        if (!verifier?.supports) {
            return sharedAccess;
        }

        const sessionAccess = this.inferenceService.sharedAccessToSessionAccess(backendId, sharedAccess);
        const accessInfo = sessionAccess?.info || sharedAccess;

        // Attempt verification with verifier
        console.log('🔐 Verifying shared access...');
        const verifyResult = await verifier.submitAccess(accessInfo);

        if (isVerifierResultApproved(verifyResult)) {
            console.log('✅ Shared access verified successfully');
            return {
                ...sharedAccess,
                verifierSubmitKeyProof: this.buildVerifierSubmitKeyProof(
                    verifyResult,
                    accessInfo
                )
            };
        }

        console.warn(
            '⚠️ Shared access was not explicitly verified; the key will not be imported'
        );

        const isBanned = !!verifyResult?.bannedStation;
        const banReason = verifyResult?.bannedStation?.reason;
        const detail = verifyResult?.detail || verifyResult?.data?.detail;
        const choice = await this.ui.shareModals.showSharedKeyVerificationFailedPrompt({
            error: verifyResult?.error?.message ||
                detail ||
                'The verifier did not explicitly approve this key',
            stationId: sharedAccess.stationId,
            isBanned,
            banReason
        });

        return choice === 'import_without_key' ? null : 'cancel';
    }

    /**
     * Update an existing imported session with new data from share
     * @param {string} shareId - Share ID
     * @param {Object} encryptedData - Already fetched encrypted data from org
     */
    async importSharedSessionWithData(shareId, encryptedData) {
        // Normalize shareId for consistent comparison and URL display
        const normalizedShareId = shareService.normalizeShareId(shareId);
        let existingSession = this.state.sessions.find(s => s.importedFrom === normalizedShareId);
        if (!existingSession) {
            existingSession = await chatDB.findSessionByImportedFrom(normalizedShareId);
            if (existingSession) {
                this.insertSessionIntoList(existingSession);
            }
        }
        if (!existingSession) {
            await this.importSharedSession(normalizedShareId);
            return;
        }

        try {
            // Decode payload (handles plaintext or encrypted with password prompt)
            const payload = await this.decodeSharePayload(
                encryptedData,
                'Enter the password to decrypt the updated chat:'
            );
            if (!payload) {
                await this.switchSession(existingSession.id);
                return;
            }

            shareService.validatePayload(payload);

            // Resolve any imported credential before changing the existing
            // transcript. Cancel must leave the local session untouched.
            const sharedAccess = this.getSharedAccessFromPayload(payload);
            let verifiedAccess = undefined;
            if (sharedAccess?.token) {
                verifiedAccess = await this.verifySharedAccess(sharedAccess);
                if (verifiedAccess === 'cancel') {
                    await this.switchSession(existingSession.id);
                    return;
                }
            }

            // Delete old messages for this session
            const oldMessages = await chatDB.getSessionMessages(existingSession.id);
            for (const msg of oldMessages) {
                await chatDB.deleteMessage(msg.id);
            }

            // Save new messages with existing session ID
            const messages = shareService.createMessagesFromPayload(
                payload.messages,
                existingSession.id,
                () => this.generateId()
            );
            for (const message of messages) {
                await chatDB.saveMessage(message);
            }

            // Update the existing session
            existingSession.title = payload.session.title || existingSession.title;
            existingSession.model = payload.session.model;
            existingSession.searchEnabled = payload.session.searchEnabled ?? true;
            existingSession.inferenceBackend = payload.session.inferenceBackend || existingSession.inferenceBackend || this.inferenceService.getLegacyBackendId(payload.session);
            existingSession.responseMode = normalizeResponseMode(payload.session.responseMode);
            existingSession.councilConfig = normalizeCouncilConfig(payload.session.councilConfig, existingSession.model);
            existingSession.updatedAt = Date.now();
            existingSession.lastImportedAt = existingSession.updatedAt;
            existingSession.importedMessageCount = payload.messages.length;
            existingSession.importedCiphertext = encryptedData.ciphertext;
            this.applySessionConversationSearchText(existingSession, messages);

            // Apply the already-resolved shared access if present.
            if (sharedAccess?.token) {
                if (verifiedAccess) {
                    const backendId = verifiedAccess.backendId || this.inferenceService.getLegacyBackendId();
                    const sessionAccess = this.inferenceService.sharedAccessToSessionAccess(backendId, verifiedAccess);
                    existingSession.inferenceBackend = backendId;
                    if (sessionAccess) {
                        existingSession.apiKey = sessionAccess.token;
                        existingSession.apiKeyInfo = sessionAccess.info;
                        existingSession.expiresAt = sessionAccess.expiresAt;
                    }
                } else {
                    // Verification failed, user chose to proceed without access
                    this.inferenceService.clearAccessInfo(existingSession, { reason: 'verification-declined' });
                }
            }
            await chatDB.saveSession(existingSession);

            if (this.state.currentSessionId) {
                this.saveChatbarStateForSession(this.state.currentSessionId);
            }
            this.state.currentSessionId = existingSession.id;
            saveNavigationSelection(existingSession.id);
            await chatDB.saveSetting('currentSessionId', existingSession.id);

            this.updateUrlWithSession(normalizedShareId);
            this.renderSessions();
            await this.renderMessages();
            this.renderCurrentModel();
            this.resetMessageInputLayout({ resetScroll: true });
            this.restoreChatbarStateForSession(existingSession.id);
            this.updateShareButtonUI();

            if (this.rightPanel) {
                this.rightPanel.onSessionChange(existingSession);
            }

            console.log(`✅ Updated imported session: ${existingSession.title}`);
            this.showToast('Updated to latest version', 'success');

        } catch (error) {
            console.error('Failed to import shared session:', error);
            this.showToast(error.message || 'Failed to import shared chat', 'error');
            let session = this.state.sessions.find(s => s.importedFrom === normalizedShareId);
            if (!session) {
                session = await chatDB.findSessionByImportedFrom(normalizedShareId);
                if (session) {
                    this.insertSessionIntoList(session);
                }
            }
            if (session) {
                await this.switchSession(session.id);
            }
        }
    }

    /**
     * Update URL to include current session ID
     * @param {string} sessionId - Session ID (local or share)
     */
    updateUrlWithSession(sessionId) {
        const navigationState = { ...window.history.state };
        delete navigationState.oaLocalSessionId;
        if (!sessionId) {
            window.history.replaceState(navigationState, '', window.location.pathname);
            return;
        }
        // This is tab navigation metadata, not a synced/deleted-chat history.
        // Share URLs built for other people do not carry this marker.
        if (this.state.sessions.some(session => session.id === sessionId)) {
            navigationState.oaLocalSessionId = sessionId;
        }
        const url = setConversationParam(new URL(window.location), sessionId);
        window.history.replaceState(navigationState, '', url);
    }

    /**
     * Copy the current session's URL to clipboard
     */
    async copySessionLink() {
        const session = this.getCurrentSession();
        if (!session) {
            this.showToast('No active session', 'error');
            return;
        }

        // Session ID is used for both local and shared URLs
        const url = setConversationParam(new URL(window.location.origin + window.location.pathname), session.id);

        await navigator.clipboard.writeText(url.toString());
        this.showToast('Link copied to clipboard', 'success');
    }

    /**
     * Import a shared session by downloading and decoding it
     * @param {string} shareId - Share ID from URL
     */
    async importSharedSession(shareId) {
        // Normalize shareId for consistent comparison and URL display
        const normalizedShareId = shareService.normalizeShareId(shareId);
        try {
            // Download share data (downloadShare also normalizes, but we need it for local use)
            const shareData = await shareService.downloadShare(normalizedShareId);

            // Decode payload (handles plaintext or encrypted with password prompt)
            const payload = await this.decodeSharePayload(
                shareData,
                'Enter the password to decrypt this shared chat:'
            );
            if (!payload) {
                window.history.replaceState({}, '', window.location.pathname);
                return;
            }

            // Validate payload structure
            shareService.validatePayload(payload);

            // Verify shared access if present with signature data
            const sharedAccess = this.getSharedAccessFromPayload(payload);
            const verifiedAccess = await this.verifySharedAccess(sharedAccess);
            if (verifiedAccess === 'cancel') {
                window.history.replaceState({}, '', window.location.pathname);
                return;
            }
            if (verifiedAccess) {
                payload.sharedAccess = verifiedAccess;
            } else {
                payload.sharedAccess = null;
                payload.sharedApiKey = null;
            }

            const session = shareService.createSessionFromPayload(
                payload,
                normalizedShareId,
                shareData.ciphertext,
                () => this.generateId()
            );

            // Save messages with new session ID
            const messages = shareService.createMessagesFromPayload(
                payload.messages,
                session.id,
                () => this.generateId()
            );
            this.applySessionConversationSearchText(session, messages);

            // Save session to DB
            this.state.sessions.unshift(session);
            this.state.sessionsById.set(session.id, session);
            await chatDB.saveSession(session);

            for (const message of messages) {
                await chatDB.saveMessage(message);
            }

            // Switch to imported session
            if (this.state.currentSessionId) {
                this.saveChatbarStateForSession(this.state.currentSessionId);
            }
            this.state.currentSessionId = session.id;
            saveNavigationSelection(session.id);
            await chatDB.saveSetting('currentSessionId', session.id);

            this.updateUrlWithSession(normalizedShareId);
            this.renderSessions();
            await this.renderMessages();
            this.renderCurrentModel();
            this.resetMessageInputLayout({ resetScroll: true });
            this.restoreChatbarStateForSession(session.id);
            this.updateShareButtonUI();

            if (this.rightPanel) {
                this.rightPanel.onSessionChange(session);
            }

            console.log(`✅ Imported shared session: ${session.title}`);
            this.showToast('Imported shared chat', 'success');

        } catch (error) {
            console.error('Failed to import shared session:', error);
            window.history.replaceState({}, '', window.location.pathname);
            this.showToast(error.message || 'Failed to import shared chat', 'error');
        }
    }


    /**
     * Share the current session with optional encryption
     * Opens the share management modal for settings
     */
    async shareCurrentSession() {
        const session = this.getCurrentSession();
        if (!session) {
            this.showToast('No active session to share', 'error');
            return null;
        }

        const messages = await chatDB.getSessionMessages(session.id);
        if (messages.length === 0) {
            this.showToast('Cannot share empty chat', 'error');
            return null;
        }

        // Use the management modal for all share operations
        return this.showShareManagementModal();
    }

    /**
     * Share current session with provided settings (no prompting)
     * @param {Object} settings - {password: string|null, ttlSeconds: number, shareApiKeyMetadata: boolean}
     */
    async shareCurrentSessionWithSettings(settings) {
        const session = this.getCurrentSession();
        if (!session) {
            this.showToast('No active session to share', 'error');
            return null;
        }

        const messages = await chatDB.getSessionMessages(session.id);
        if (messages.length === 0) {
            this.showToast('Cannot share empty chat', 'error');
            return null;
        }

        const isUpdate = !!session.shareInfo?.shareId;

        try {
            const result = await shareService.createOrUpdateShare(session, messages, settings);
            session.shareInfo = result.shareInfo;
            await chatDB.saveSession(session);

            await navigator.clipboard.writeText(result.shareUrl);
            this.showToast(isUpdate ? 'Share updated and link copied' : 'Share link copied to clipboard', 'success');

            this.renderSessions();
            if (this.rightPanel) this.rightPanel.render();

            return result.shareUrl;
        } catch (error) {
            console.error('Failed to share session:', error);
            this.showToast(error.message || 'Failed to share chat', 'error');
            return null;
        }
    }

    /**
     * Delete the share for the current session
     */
    async deleteCurrentSessionShare() {
        const session = this.getCurrentSession();
        if (!session?.shareInfo?.shareId || !session?.shareInfo?.token) {
            this.showToast('This session is not shared', 'error');
            return;
        }

        try {
            await shareService.deleteShare(session.shareInfo.shareId, session.shareInfo.token);

            // Clear share info from session
            delete session.shareInfo;
            await chatDB.saveSession(session);

            this.showToast('Share deleted', 'success');

            // Re-render sidebar to update button labels
            this.renderSessions();

        } catch (error) {
            console.error('Failed to delete share:', error);
            this.showToast(error.message || 'Failed to delete share', 'error');
        }
    }

    /**
     * Show share management modal with status, actions, and settings
     */
    async showShareManagementModal() {
        const session = this.getCurrentSession();
        if (!session) return;

        const messages = await chatDB.getSessionMessages(session.id);
        this.ui.shareModals.showManagementModal(session, messages, {
            onShare: async (settings) => {
                // Fork if imported
                if (session.importedFrom) {
                    session.forkedFrom = session.importedFrom;
                    session.importedFrom = null;
                    session.importedCiphertext = null;
                    await chatDB.saveSession(session);
                    this.updateUrlWithSession(session.id);
                }
                await this.shareCurrentSessionWithSettings(settings);
                this.updateShareButtonUI();
                await this.renderMessages();
            },
            onRevoke: async () => {
                await this.deleteCurrentSessionShare();
                this.updateShareButtonUI();
                await this.renderMessages();
            },
            showToast: (msg, type, durationMs) => this.showToast(msg, type, durationMs)
            });
    }

    /**
     * Update the share button visibility and state based on current session
     */
    updateShareButtonUI() {
        const btn = this.elements.shareBtn;
        const btnText = this.elements.shareBtnText;
        if (!btn) return;

        const session = this.getCurrentSession();

        // Hide if no session
        if (!session) {
            btn.classList.add('hidden');
            btn.classList.remove('flex');
            return;
        }

        // Show the button
        btn.classList.remove('hidden');
        btn.classList.add('flex');

        // Update button style based on share status
        const shareInfo = session.shareInfo;

        // Remove all color classes first
        btn.classList.remove('text-amber-600', 'text-status-success', 'text-muted-foreground');

        if (shareInfo?.shareId) {
            const isExpired = shareInfo.expiresAt && Date.now() > shareInfo.expiresAt;
            if (isExpired) {
                btn.classList.add('text-amber-600');
                if (btnText) btnText.textContent = 'Expired';
            } else {
                btn.classList.add('text-status-success');
                if (btnText) btnText.textContent = 'Shared';
            }
        } else {
            btn.classList.add('text-muted-foreground');
            if (btnText) btnText.textContent = 'Share';
        }
    }

    updateToastPosition() {
        positionAppToast(document.getElementById('app-toast'), { document, window });
    }

    isWelcomeWorkflowActive() {
        if (!this.welcomePanel?.isOpen) return false;
        return ['welcome', 'redeeming', 'success'].includes(this.welcomePanel.step);
    }

    /**
     * Show a toast notification
     * @param {string} message - Message to display
     * @param {string} type - 'success' or 'error'
     * @param {number} durationMs - Time to auto-dismiss in milliseconds
     */
    showToast(message, type = 'success', durationMs = 3000, { position = 'composer' } = {}) {
        if (this.isWelcomeWorkflowActive()) {
            return;
        }

        this.clearToast();

        const toast = document.createElement('div');
        toast.id = 'app-toast';
        toast.dataset.position = position;
        toast.setAttribute('role', type === 'error' ? 'alert' : 'status');
        const bgColor = type === 'error' ? 'bg-destructive text-destructive-foreground' : 'bg-muted text-foreground';
        // Position independently of the composer's arrival animation.
        toast.className = `fixed left-1/2 -translate-x-1/2 z-[100] px-4 py-2 rounded-lg shadow-lg text-sm border border-border/50 ${bgColor} `;
        toast.textContent = message;
        document.body.appendChild(toast);
        showSurface(toast, 'toast');

        watchToastPosition(toast, { document, window });

        this._toastTimeout = setTimeout(() => {
            stopToastPositioning(toast);
            hideSurface(toast, { remove: true });
        }, durationMs);
    }

    clearToast() {
        const previous = document.getElementById('app-toast');
        if (previous) stopToastPositioning(previous);
        previous?.removeAttribute('id');
        hideSurface(previous, { remove: true });
        clearTimeout(this._toastTimeout);
        this._toastTimeout = null;
    }

    clearAccountHighlight() {
        const btn = document.getElementById('account-tab-btn');
        const showBtn = document.getElementById('show-sidebar-btn');
        if (btn) btn.classList.remove('account-glow');
        if (showBtn) showBtn.classList.remove('account-glow');
    }

    highlightAccountButton() {
        this.clearAccountHighlight();
        const sidebar = this.elements?.sidebar;
        const sidebarWidth = sidebar ? sidebar.getBoundingClientRect().width : 0;
        const sidebarHidden = sidebarWidth < 40;
        const btn = document.getElementById('account-tab-btn');
        const showBtn = document.getElementById('show-sidebar-btn');
        if (btn) {
            btn.classList.add('account-glow');
        }
        if (sidebarHidden && showBtn) {
            showBtn.classList.add('account-glow');
        }
    }

    showLoadingToast(message) {
        if (this.isWelcomeWorkflowActive()) {
            return () => {};
        }

        this.clearToast();

        const toast = document.createElement('div');
        toast.id = 'app-toast';
        // Announced like any other status: the spinner alone says nothing.
        toast.setAttribute('role', 'status');
        toast.setAttribute('aria-live', 'polite');
        // Use same styling as showToast for consistency
        toast.className = 'fixed left-1/2 -translate-x-1/2 z-[100] px-4 py-2 rounded-lg shadow-lg text-sm border border-border/50 bg-muted text-foreground  flex items-center gap-2';

        const spinner = document.createElement('span');
        spinner.className = 'link-preview-spinner';
        const text = document.createElement('span');
        text.textContent = message;

        toast.appendChild(spinner);
        toast.appendChild(text);
        document.body.appendChild(toast);
        showSurface(toast, 'toast');

        watchToastPosition(toast, { document, window });

        return () => {
            stopToastPositioning(toast);
            hideSurface(toast, { remove: true });
        };
    }

    showUpdateToast() {
        if (this.isWelcomeWorkflowActive()) {
            return;
        }

        if (this.updateToastVisible) {
            return;
        }

        const existingToast = document.getElementById('app-update-toast');
        if (existingToast) {
            existingToast.remove();
        }

        const toast = document.createElement('div');
        toast.id = 'app-update-toast';
        toast.className = 'update-toast';
        toast.setAttribute('role', 'status');
        toast.setAttribute('aria-live', 'polite');

        const label = document.createElement('span');
        label.className = 'update-toast__label';
        label.textContent = 'Update available';

        const refreshBtn = document.createElement('button');
        refreshBtn.type = 'button';
        refreshBtn.className = 'update-toast__action';
        refreshBtn.textContent = 'Refresh';
        refreshBtn.addEventListener('click', () => {
            this.clearUpdateToast();
            window.location.reload();
        });

        const dismissBtn = document.createElement('button');
        dismissBtn.type = 'button';
        dismissBtn.className = 'update-toast__dismiss';
        dismissBtn.setAttribute('aria-label', 'Dismiss update');
        dismissBtn.innerHTML = `
            <svg viewBox="0 0 20 20" aria-hidden="true">
                <path d="M5 5l10 10M15 5L5 15" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>
            </svg>
        `;
        dismissBtn.addEventListener('click', () => {
            this.updateToastDismissed = true;
            this.clearUpdateToast();
        });

        toast.appendChild(label);
        toast.appendChild(refreshBtn);
        toast.appendChild(dismissBtn);
        document.body.appendChild(toast);
        showSurface(toast, 'toast');
        this.updateToastVisible = true;
    }


    openSplitCodeDismissWarning(onConfirm, splitDetails = {}) {
        if (this.splitCodeWarningOverlay) return;

        const details = typeof splitDetails === 'string'
            ? { code: splitDetails }
            : (splitDetails || {});
        const code = typeof details.code === 'string' ? details.code : '';
        const ticketsConsumed = Number.isFinite(details.ticketsConsumed) && details.ticketsConsumed > 0
            ? Math.floor(details.ticketsConsumed)
            : null;
        const shareUrl = typeof details.shareUrl === 'string' ? details.shareUrl : '';
        const safeCode = this.escapeHtml(code);
        const safeShareUrl = this.escapeHtml(shareUrl);
        const ticketCountNote = ticketsConsumed
            ? `Ticket code created for ${ticketsConsumed} valid ticket${ticketsConsumed === 1 ? '' : 's'}.`
            : '';

        const overlay = document.createElement('div');
        overlay.className = 'fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4';

        overlay.innerHTML = `
            <div class="dialog-content max-w-[320px] rounded-xl border border-border bg-background shadow-xl p-6">
                <h3 class="text-sm font-medium text-foreground mb-4">Dismiss code?</h3>

                ${ticketCountNote ? `
                <p class="text-xs text-muted-foreground mb-3">
                    ${ticketCountNote}
                </p>
                ` : ''}

                <div class="mb-4 p-3 bg-muted/20 rounded-md border border-border">
                    <code class="block font-mono text-xs text-foreground break-all text-center">${safeCode}</code>
                </div>

                ${shareUrl ? `
                <div class="mb-4 p-3 bg-muted/20 rounded-md border border-border">
                    <div class="text-[10px] text-muted-foreground mb-1">Ticket share link</div>
                    <code class="block font-mono text-[10px] text-foreground break-all">${safeShareUrl}</code>
                </div>
                ` : ''}

                <p class="text-xs text-muted-foreground mb-4">
                    Make sure you've copied this code${shareUrl ? ' and link' : ''}.
                </p>

                <div class="flex gap-2">
                    <button id="cancel-split-code-dismiss" class="btn-ghost-hover flex-1 px-4 py-1.5 text-xs rounded-md border border-border bg-background text-foreground transition-colors" type="button">
                        Cancel
                    </button>
                    <button id="confirm-split-code-dismiss" class="flex-1 px-4 py-1.5 text-xs rounded-md bg-destructive text-destructive-foreground transition-all duration-200 hover:bg-destructive/90" type="button">
                        Dismiss
                    </button>
                </div>
            </div>
        `;

        const closeWarning = () => {
            overlay.remove();
            this.splitCodeWarningOverlay = null;
        };

        overlay.addEventListener('click', (event) => {
            if (event.target === overlay) {
                closeWarning();
            }
        });

        const cancelBtn = overlay.querySelector('#cancel-split-code-dismiss');
        const confirmBtn = overlay.querySelector('#confirm-split-code-dismiss');
        if (cancelBtn) {
            cancelBtn.addEventListener('click', () => closeWarning());
        }
        if (confirmBtn) {
            confirmBtn.addEventListener('click', () => {
                closeWarning();
                if (typeof onConfirm === 'function') {
                    onConfirm();
                }
            });
        }

        document.body.appendChild(overlay);
        this.splitCodeWarningOverlay = overlay;
    }

    clearUpdateToast() {
        const previous = document.getElementById('app-update-toast');
        previous?.removeAttribute('id');
        hideSurface(previous, { remove: true });
        this.updateToastVisible = false;
    }

    getCurrentAppHash() {
        // Extract hash from the loaded app script tag (e.g., app-a1b2c3d4.js)
        const scripts = document.querySelectorAll('script[src*="app-"]');
        for (const script of scripts) {
            const match = script.src.match(/app-([a-z0-9]+)\.js/i);
            if (match) return match[1];
        }
        return null;
    }

    async fetchBuildHash() {
        try {
            const response = await fetch('/build.json', {
                cache: 'no-store',
                credentials: 'omit',
                headers: { 'cache-control': 'no-cache', pragma: 'no-cache' }
            });
            if (!response.ok) return null;
            const data = await response.json();
            return data?.hash || null;
        } catch {
            return null;
        }
    }

    isElectronEnvironment() {
        const ua = navigator?.userAgent || '';
        return !!(window?.process?.versions?.electron || ua.includes('Electron'));
    }

    initUpdateWatcher() {
        // Skip in Electron or dev mode (no hashed script)
        const currentHash = this.getCurrentAppHash();
        if (this.isElectronEnvironment() || !currentHash) {
            return;
        }

        const checkForUpdate = async () => {
            if (this.updateCheckInFlight || this.updateToastDismissed) {
                return;
            }

            this.updateCheckInFlight = true;
            try {
                const latestHash = await this.fetchBuildHash();
                if (!latestHash) return;

                if (latestHash !== currentHash) {
                    this.showUpdateToast();
                }
            } finally {
                this.updateCheckInFlight = false;
            }
        };

        setTimeout(() => {
            checkForUpdate().catch(() => {});
        }, UPDATE_CHECK_INITIAL_DELAY_MS);

        this.updateCheckInterval = setInterval(() => {
            if (document.visibilityState === 'visible') {
                checkForUpdate().catch(() => {});
            }
        }, UPDATE_CHECK_INTERVAL_MS);

        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') {
                checkForUpdate().catch(() => {});
            }
        });
    }

    /**
     * Initialize the verifier service for station verification
     */
    async initVerifier(session) {
        if (session === undefined && this.inferenceService.getBackends) {
            // A paid new-chat default must not skip cached verifier trust for
            // ticket sessions restored later during this same startup.
            for (const backend of this.inferenceService.getBackends()) {
                await this.initVerifier({ inferenceBackend: backend.id });
            }
            return;
        }
        const verifier = this.inferenceService.getVerificationAdapter(session);
        if (!verifier?.supports) {
            return;
        }
        this.initializedVerifiers ||= new Set();
        if (this.initializedVerifiers.has(verifier)) return;

        // Initialize verifier (loads cached broadcast data)
        await verifier.init();
        this.initializedVerifiers.add(verifier);

        // Set up banned warning callback - show warning and clear API key when station gets banned
        verifier.setBannedWarningCallback(async ({ stationId, reason, bannedAt, session }) => {
            console.log(`🚫 Station ${stationId} banned: ${reason}`);

            const accessInfo = session ? this.inferenceService.getAccessInfo(session) : null;
            if (accessInfo?.info?.stationId === stationId) {
                // Show warning modal (which also clears the key)
                await this.showBannedStationWarningModal({
                    stationId,
                    reason,
                    bannedAt,
                    sessionId: session.id
                });
            }
        });

        window.addEventListener('access-verification-updated', (event) => {
            if (event.detail?.sessionId === this.getCurrentSession()?.id) {
                this.rightPanel?.loadSessionData();
            }
        });

        // Start periodic broadcast checks
        verifier.startBroadcastCheck(() => this.getCurrentSession(), { immediate: false });
    }

    setupInputAreaObserver() {
        // Find the input container element
        const inputContainer = document.querySelector('.absolute.bottom-0.left-0.right-0');
        if (!inputContainer) return;

        // Create a ResizeObserver to watch for size changes
        const resizeObserver = new ResizeObserver((entries) => {
            for (const entry of entries) {
                const inputHeight = entry.target.getBoundingClientRect().height;
                // Measure the card itself: on phones it is fixed outside wrapper flow.
                const paddingBottom = inputHeight + 32;
                document.documentElement.style.setProperty('--composer-reserved-height', `${paddingBottom}px`);
                this.elements.messagesContainer.style.paddingBottom = `${paddingBottom}px`;

                // Auto-scroll to bottom using our reliable scroll helper
                this.scrollToBottom();
            }
        });

        resizeObserver.observe(this.elements.inputCard || inputContainer);
    }

    loadModels() {
        // One catalog download at a time. A send that needs the catalog while
        // the page-load download is still in flight shares that download
        // (getFreshInferenceTicketRequirement) instead of starting a second one.
        const load = this.runModelCatalogLoad().finally(() => {
            if (this.modelsLoadPromise === load) this.modelsLoadPromise = null;
        });
        this.modelsLoadPromise = load;
        return load;
    }

    async runModelCatalogLoad() {
        const session = this.getCurrentSession();
        const sessionId = this.state.currentSessionId;
        const backendId = session?.inferenceBackend || this.inferenceService.getDefaultBackendId();
        const request = {};
        this.modelsLoadRequest = request;
        this.state.modelsLoading = true;

        // Tag model fetches with current session if available
        if (window.networkLogger && this.state.currentSessionId) {
            window.networkLogger.setCurrentSession(this.state.currentSessionId);
        }

        try {
            const fetchedModels = await this.inferenceService.fetchModels(session);
            const models = this.filterDisabledModels(fetchedModels, session);
            this.modelCatalogsByBackend ||= new Map();
            this.modelCatalogsByBackend.set(backendId, models);
            const selectedSession = this.getCurrentSession();
            if (this.modelsLoadRequest !== request || this.state.currentSessionId !== sessionId
                || (selectedSession?.inferenceBackend || this.inferenceService.getDefaultBackendId()) !== backendId) return;
            this.state.models = models;
            this.state.modelsBackendId = backendId;
        } catch (error) {
            console.error('Failed to load models:', error);
            // Fallback models are already set in API
        } finally {
            if (this.modelsLoadRequest === request) {
                this.state.modelsVersion += 1;
                this.state.modelsLoading = false;
            }
        }
    }

    async refreshModelsForSessionBackend({ force = false } = {}) {
        if (!this.inferenceService?.fetchModels || !this.inferenceService?.getDefaultBackendId) return;
        const session = this.getCurrentSession();
        const sessionId = session?.id || null;
        const backendId = session?.inferenceBackend || this.inferenceService.getDefaultBackendId();
        if (!force && this.state.modelsBackendId === backendId) return;
        // Replace the previous backend's available models synchronously, before
        // opening the composer or picker for the newly selected session.
        this.cachedModelDisplayMetadata = this.inferenceService.getCachedModels(session);
        this.modelCatalogsByBackend ||= new Map();
        if (this.state.modelsBackendId) this.modelCatalogsByBackend.set(this.state.modelsBackendId, this.state.models);
        this.state.models = this.modelCatalogsByBackend.get(backendId)
            || this.filterDisabledModels(this.cachedModelDisplayMetadata || [], session);
        this.state.modelsBackendId = backendId;
        this.state.modelsVersion += 1;
        await this.loadModels();
        if (this.state.currentSessionId !== sessionId || this.state.modelsBackendId !== backendId) return;
        this.renderCurrentModel();
        this.modelPicker?.renderModels?.();
    }

    /**
     * Migrates sessions in background without blocking UI.
     * Updates local state immediately, persists to DB async.
     */
    migrateSessionsInBackground(sessions) {
        const sessionsToSave = [];

        for (const session of sessions) {
            let needsSave = false;

            // Migrate updatedAt if missing
            if (!session.updatedAt) {
                session.updatedAt = session.createdAt;
                needsSave = true;
            }

            // Normalize model name
            const normalizedModel = this.normalizeModelName(session.model);
            if (normalizedModel !== session.model) {
                session.model = normalizedModel;
                needsSave = true;
            }

            if (!session.inferenceBackend) {
                this.inferenceService.ensureSessionBackend(session);
                needsSave = true;
            }

            if (this.normalizeSessionCouncilState(session)) {
                needsSave = true;
            }

            if (needsSave) {
                sessionsToSave.push(session);
            }
        }

        // Save all migrations in parallel (non-blocking)
        if (sessionsToSave.length > 0) {
            Promise.all(sessionsToSave.map(s => chatDB.saveSession(s)))
                .catch(err => console.warn('Session migration failed:', err));
        }
    }

    /**
     * Generates a unique ID for sessions and messages using ULID.
     * Format: 5-5-5-6 lowercase (e.g., 01j7x-kqnp2-4mvwt-ghr85c)
     * Uses 21 chars: 10 timestamp (48-bit) + 11 random (55-bit)
     * @returns {string} Unique ULID with dashes for readability
     */
    generateId() {
        const raw = generateSessionId();
        return `${raw.slice(0,5)}-${raw.slice(5,10)}-${raw.slice(10,15)}-${raw.slice(15)}`;
    }

    /**
     * Normalize an ID for comparison/lookup (strip dashes, uppercase).
     * Handles both old format and new ULID format with dashes.
     * @param {string} id - ID to normalize
     * @returns {string} Normalized ID
     */
    normalizeId(id) {
        return id.replace(/-/g, '').toUpperCase();
    }

    /**
     * Formats a timestamp for display.
     * @param {number} timestamp - Unix timestamp
     * @returns {string} Formatted time string (HH:MM:SS)
     */
    formatTime(timestamp) {
        const messageTime = new Date(timestamp);
        return messageTime.toLocaleTimeString('en-US', {
            hour12: false,
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit'
        });
    }

    /**
     * Normalizes any stored model reference into the canonical display name
     * used throughout the UI.
     *
     * Accepts:
     * - A model ID (e.g. "openai/gpt-5.1-chat"), which is converted via
     *   backend display-name overrides when available.
     * - Legacy aliases (e.g. "OpenAI: GPT-5.1 Chat"), which are mapped to
     *   canonical display names.
     * - Provider labels with date suffixes (e.g. "... 20260219"), normalized
     *   by the shared model-name standardizer.
     *
     * Returns the original value when no conversion is necessary so that
     * newer/custom names remain untouched.
     *
     * @param {string|null} modelIdOrName
     * @returns {string|null}
     */
    normalizeModelName(modelIdOrName, session = this.getCurrentSession()) {
        return normalizeModelNameValue(modelIdOrName, {
            getStandardizedModelDisplayName,
            getDisplayName: (modelId, fallback) => this.inferenceService.getDisplayName(modelId, fallback, session)
        });
    }

    /**
     * Upgrades users who were effectively on the old default model to the new
     * default model. Only applies to stored *preference* (not per-session model).
     * @param {string|null} normalizedModelName
     * @returns {string|null}
     */
    upgradeDefaultModelPreference(normalizedModelName) {
        return upgradeDefaultModelPreferenceValue(
            normalizedModelName,
            PREVIOUS_DEFAULT_MODEL_NAMES,
            this.getDefaultModelName()
        );
    }

    async refreshDefaultModelPreferenceForAvailabilityUpdate() {
        const storedModelPreference = await chatDB.getSetting('selectedModel');
        const update = resolveDefaultModelPreferenceUpdateValue({
            storedModelPreference,
            pendingModelName: this.state.pendingModelName,
            hasCurrentSession: !!this.getCurrentSession(),
            normalizeModelName: (modelName) => this.normalizeModelName(modelName),
            upgradeDefaultModelPreference: (modelName) => this.upgradeDefaultModelPreference(modelName)
        });

        if (update.shouldSaveStoredPreference) {
            await chatDB.saveSetting('selectedModel', update.upgradedStoredModelPreference);
        }

        if (update.pendingChanged) {
            this.state.pendingModelName = update.nextPendingModelName;
        }

        return update.changed;
    }

    /**
     * Creates a new chat session.
     * @param {string} title - Session title
     * @returns {Promise<Object>} The created session
     */
    async createSession(title = 'New Chat', options = {}) {
        const navigationGeneration = this.sessionNavigationGeneration;
        const backendId = options.inferenceBackend || this.inferenceService.getDefaultBackendId();
        if (!await this.ensureDatabaseReady()) {
            return null;
        }

        // Use pending model if available, otherwise fall back to selected model
        const storedModelPreference = await chatDB.getSetting('selectedModel');
        const normalizedSelectedModelName = this.upgradeDefaultModelPreference(
            this.normalizeModelName(storedModelPreference)
        );
        if (normalizedSelectedModelName && normalizedSelectedModelName !== storedModelPreference) {
            await chatDB.saveSetting('selectedModel', normalizedSelectedModelName);
        }

        this.throwIfAborted(options.signal);
        if (navigationGeneration !== this.sessionNavigationGeneration) return null;
        const pendingModelName = this.normalizeModelName(options.model || this.state.pendingModelName);
        if (pendingModelName !== this.state.pendingModelName) {
            this.state.pendingModelName = pendingModelName;
        }
        const modelNameForNewSession = pendingModelName || normalizedSelectedModelName || null;

        const pendingCouncilConfig = this.pendingCouncilConfig
            ? normalizeCouncilConfig(this.pendingCouncilConfig, modelNameForNewSession)
            : this.buildPersistedParallelCouncilConfig(modelNameForNewSession);
        const usePendingCouncilMode = pendingCouncilConfig.enabled === true;
        this.pendingCouncilConfig = null;
        const session = {
            id: this.generateId(),
            title,
            createdAt: Date.now(),
            updatedAt: Date.now(),
            model: modelNameForNewSession,
            responseMode: usePendingCouncilMode ? RESPONSE_MODE_COUNCIL : RESPONSE_MODE_SINGLE,
            councilConfig: pendingCouncilConfig || buildDefaultCouncilConfig(modelNameForNewSession),
            inferenceBackend: backendId,
            apiKey: null,
            apiKeyInfo: null,
            expiresAt: null,
            memoryKey: null,
            memoryKeyInfo: null,
            memoryRetrievedContext: { version: 1, entries: [] },
            scrubberKey: null,
            scrubberKeyInfo: null,
            searchEnabled: this.searchEnabled
        };

        // Clear pending model since it's now part of the session
        this.state.pendingModelName = null;

        this.state.sessions.unshift(session);
        this.state.sessionsById.set(session.id, session);
        this.state.currentSessionId = session.id;
        options.onCreated?.(session);

        this.chatInput.updateSearchToggleUI();
        this.chatInput.updateMemoryToggleUI();

        await chatDB.saveSession(session);
        if (navigationGeneration !== this.sessionNavigationGeneration || !this.isViewingSession(session.id)) return session;
        saveNavigationSelection(session.id);
        await chatDB.saveSetting('currentSessionId', session.id);
        if (navigationGeneration !== this.sessionNavigationGeneration || !this.isViewingSession(session.id)) return session;

        // Update URL to reflect new session
        this.updateUrlWithSession(session.id);

        // Hide message navigation immediately for new empty session
        if (this.messageNavigation) {
            this.messageNavigation.hide();
        }

        // Hide scroll-to-bottom button for new session
        this.hideScrollToBottomButton();

        this.renderSessions();
        this.renderMessages();
        this.renderCurrentModel();

        // Update input state for new session
        this.updateInputState();
        this.updateShareButtonUI();

        // Notify right panel of session change
        if (this.rightPanel) {
            this.rightPanel.onSessionChange(session);
        }

        return session;
    }

    /**
     * Switches to a different session.
     * @param {string} sessionId - ID of the session to switch to
     */
    async switchSession(sessionId) {
        this.sessionNavigationGeneration += 1;
        const navigationGeneration = this.sessionNavigationGeneration;
        const transition = { targetSessionId: sessionId, generation: navigationGeneration };
        this.sessionSwitchInFlight = transition;
        this.updateInputState();
        try {
        if (!sessionId || sessionId === this.state.currentSessionId) {
            return;
        }

        const previousSessionId = this.state.currentSessionId;
        await this.ensureSessionLoaded(sessionId);

        // Another user action may have switched/cleared sessions while loading.
        if (navigationGeneration !== this.sessionNavigationGeneration || this.state.currentSessionId !== previousSessionId) {
            return;
        }

        this.saveCurrentSessionScrollPosition();
        if (previousSessionId) {
            this.saveChatbarStateForSession(previousSessionId);
        }

        // Clear edit state when switching sessions
        this.editingMessageId = null;
        this.editDrafts.clear();

        this.state.currentSessionId = sessionId;
        this.sidebar?.updateSessionActivity?.();
        saveNavigationSelection(sessionId);
        chatDB.saveSetting('currentSessionId', sessionId);

        // Keep current search state (global setting)
        const session = this.state.sessionsById.get(sessionId) || this.state.sessions.find(s => s.id === sessionId);
        this.cachedModelDisplayMetadata = this.inferenceService.getCachedModels(session);
        void this.refreshModelsForSessionBackend();
        if (session) {
            this.chatInput.updateSearchToggleUI();
        }

        // Update URL to reflect current session
        this.updateUrlWithSession(sessionId);

        // Clear message navigation immediately before switching to prevent showing stale data
        if (this.messageNavigation) {
            this.messageNavigation.hide();
        }

        // Hide scroll-to-bottom button immediately to prevent it from persisting
        this.hideScrollToBottomButton();

        this.renderSessions();
        await this.renderMessages();
        if (navigationGeneration !== this.sessionNavigationGeneration || !this.isViewingSession(sessionId)) return;
        this.renderCurrentModel();
        if (this.sidebar && !this.isMobileView()) {
            this.sidebar.scrollToSession(sessionId);
        }

        // Update UI based on new session's streaming state
        this.resetMessageInputLayout({ resetScroll: true });
        this.restoreChatbarStateForSession(sessionId);
        this.updateShareButtonUI();

        // Notify right panel of session change
        if (this.rightPanel && session) {
            this.rightPanel.onSessionChange(session);
        }
        if (this.floatingPanel && session) {
            this.floatingPanel.render();
        }

        // Close sidebar on mobile after switching session
        if (this.isMobileView()) {
            this.hideSidebar();
        }
        } finally {
            if (this.sessionSwitchInFlight === transition) {
                this.sessionSwitchInFlight = null;
                this.updateInputState();
            }
        }
    }

    /**
     * Gets the current active session.
     * @returns {Object|undefined} Current session or undefined
     */
    getCurrentSession() {
        const sessionId = this.state.currentSessionId;
        if (!sessionId) return null;
        const session = this.state.sessionsById.get(sessionId) || this.state.sessions.find(s => s.id === sessionId);
        if (session) {
            this.inferenceService.ensureSessionBackend(session);
        }
        return session;
    }

    normalizeSessionCouncilState(session) {
        if (!session || typeof session !== 'object') {
            return false;
        }

        let needsSave = false;
        const normalizedResponseMode = normalizeResponseMode(session.responseMode);
        if (session.responseMode !== normalizedResponseMode) {
            session.responseMode = normalizedResponseMode;
            needsSave = true;
        }

        const fallbackModelName = this.normalizeModelName(session.model) || session.model || null;
        const normalizedCouncilState = normalizeCouncilConfig(session.councilConfig, fallbackModelName);
        const hasModernCouncilShape = Object.prototype.hasOwnProperty.call(session.councilConfig || {}, 'synthesisModel')
            && Object.prototype.hasOwnProperty.call(session.councilConfig || {}, 'outputMode')
            && Object.prototype.hasOwnProperty.call(session.councilConfig || {}, 'reviewEnabled')
            && !Object.prototype.hasOwnProperty.call(session.councilConfig || {}, 'chairmanModel');
        if (!areCouncilConfigsEqual(session.councilConfig, normalizedCouncilState) || !hasModernCouncilShape) {
            session.councilConfig = normalizedCouncilState;
            needsSave = true;
        }

        return needsSave;
    }

    isCouncilModeActive(session = this.getCurrentSession()) {
        if (!this.supportsFeature('council', session)) return false;
        if (!COUNCIL_MODE_FEATURE_FLAG || !session) {
            return false;
        }
        const fallbackModelName = this.normalizeModelName(session.model) || session.model || null;
        const normalizedCouncilState = normalizeCouncilConfig(session.councilConfig, fallbackModelName);
        return normalizeResponseMode(session.responseMode) === RESPONSE_MODE_COUNCIL
            && normalizedCouncilState.enabled === true;
    }

    messageUsesCouncilLayout(message) {
        return !!message?.council?.enabled || Array.isArray(message?.council?.stage1);
    }

    messagesUseCouncilLayout(messages = []) {
        return Array.isArray(messages) && messages.some((message) => this.messageUsesCouncilLayout(message));
    }

    getCouncilLayoutLaneCount(session = this.getCurrentSession()) {
        if (!session) return 0;
        const fallbackModelName = this.normalizeModelName(session.model) || session.model || null;
        return normalizeCouncilConfig(session.councilConfig, fallbackModelName).members.length;
    }

    councilLayoutRequiresMultipleColumns(session = this.getCurrentSession()) {
        return this.isCouncilModeActive(session) && this.getCouncilLayoutLaneCount(session) > 1;
    }

    sessionUsesCouncilLayout(session = this.getCurrentSession(), messages = null) {
        if (!COUNCIL_MODE_FEATURE_FLAG) return false;
        const requiresMultipleColumns = this.councilLayoutRequiresMultipleColumns(session);
        if (session?.councilLayoutCollapsed === true && !requiresMultipleColumns) return false;
        return session?.hasCouncilLayoutPreference === true
            || session?.hasCouncilTranscript === true
            || this.messagesUseCouncilLayout(messages);
    }

    async activateCouncilLayoutForSubmittedTurn(session = this.getCurrentSession()) {
        if (!session || !this.councilLayoutRequiresMultipleColumns(session)) return false;

        const changed = session.hasCouncilLayoutPreference !== true
            || session.councilLayoutCollapsed === true;
        session.hasCouncilLayoutPreference = true;
        delete session.councilLayoutCollapsed;

        if (this.shouldUpdateCouncilLayoutForSession(session)) {
            this.updateCouncilLayoutMode(session);
        }
        if (changed) {
            await chatDB.saveSession(session);
        }
        return changed;
    }

    shouldUpdateCouncilLayoutForSession(session) {
        return !!(session?.id && this.isViewingSession(session.id));
    }

    async setSessionCouncilTranscriptHint(session, hasCouncilTranscript, options = {}) {
        if (!session || chatDB.messageReplacements.has(session.id)) return false;

        const nextHasCouncilTranscript = hasCouncilTranscript === true;
        const currentHasCouncilTranscript = session.hasCouncilTranscript === true;
        const changed = currentHasCouncilTranscript !== nextHasCouncilTranscript;

        if (changed) {
            if (nextHasCouncilTranscript) {
                session.hasCouncilTranscript = true;
            } else {
                delete session.hasCouncilTranscript;
            }
        }

        if (this.shouldUpdateCouncilLayoutForSession(session)) {
            this.updateCouncilLayoutMode(session);
        }

        if (changed && options.persist !== false) {
            await chatDB.saveSession(session);
        }

        return changed;
    }

    async markSessionHasCouncilTranscript(session, options = {}) {
        return this.setSessionCouncilTranscriptHint(session, true, options);
    }

    async recomputeSessionCouncilTranscriptHint(session, messages = null, options = {}) {
        if (!session?.id) return false;
        const sessionMessages = Array.isArray(messages)
            ? messages
            : await chatDB.getSessionMessages(session.id);
        return this.setSessionCouncilTranscriptHint(
            session,
            this.messagesUseCouncilLayout(sessionMessages),
            options
        );
    }

    persistCouncilLayoutHintFromMessages(session, messages = []) {
        return this.recomputeSessionCouncilTranscriptHint(session, messages, { persist: true });
    }

    async setCouncilModeForCurrentSession(options = {}) {
        const session = this.getCurrentSession();
        if (!session || !this.supportsFeature('council', session)) return null;

        const fallbackModelName = this.normalizeModelName(session.model)
            || session.model
            || this.inferenceService.getDefaultModelName(session);
        const requestedEnabled = options.enabled !== undefined
            ? options.enabled === true
            : true;
        const requestedMembers = Array.isArray(options.members)
            ? options.members
            : (session.councilConfig?.members || []);
        const currentCouncilConfig = normalizeCouncilConfig(session.councilConfig, fallbackModelName);
        const requestedSynthesisModel = options.synthesisModel !== undefined
            ? options.synthesisModel
            : (options.chairmanModel !== undefined ? options.chairmanModel : currentCouncilConfig.synthesisModel);
        const requestedOutputMode = !requestedEnabled
            ? COUNCIL_OUTPUT_PARALLEL
            : (options.outputMode !== undefined
                ? options.outputMode
                : currentCouncilConfig.outputMode);

        session.responseMode = requestedEnabled
            ? RESPONSE_MODE_COUNCIL
            : RESPONSE_MODE_SINGLE;
        session.councilConfig = normalizeCouncilConfig(
            {
                enabled: requestedEnabled,
                members: requestedMembers,
                synthesisModel: requestedSynthesisModel,
                outputMode: requestedOutputMode,
                reviewEnabled: requestedOutputMode === COUNCIL_OUTPUT_SYNTHESIS
            },
            fallbackModelName
        );
        if (!requestedEnabled && this.councilController) {
            this.councilController.seedSessionAccessFromPrimaryLane(session);
        }
        await chatDB.saveSession(session);
        this.renderSessions();
        this.renderCurrentModel();
        if (this.editingMessageId && this.editDrafts.has(this.editingMessageId)) {
            await this.refreshEditMessage(this.editingMessageId);
        }
        return session;
    }

    getPendingCouncilConfig() {
        return this.pendingCouncilConfig;
    }

    setPendingCouncilConfig(config) {
        const fallbackModelName = this.normalizeModelName(this.state.pendingModelName)
            || this.state.pendingModelName
            || this.inferenceService.getDefaultModelName();
        this.pendingCouncilConfig = normalizeCouncilConfig(config, fallbackModelName);
        if (!this.state.currentSessionId) {
            this.rightPanel?.onSessionChange?.(null);
        }
        return this.pendingCouncilConfig;
    }

    buildPersistedParallelCouncilConfig(fallbackModelName = null) {
        const primaryModel = this.normalizeModelName(fallbackModelName)
            || fallbackModelName
            || this.normalizeModelName(this.state.pendingModelName)
            || this.state.pendingModelName
            || this.inferenceService.getDefaultModelName();
        const secondaryModel = typeof this.parallelSecondaryModel === 'string' && this.parallelSecondaryModel.trim()
            ? this.parallelSecondaryModel.trim()
            : null;
        const synthesisModel = typeof this.parallelSynthesisModel === 'string' && this.parallelSynthesisModel.trim()
            ? this.parallelSynthesisModel.trim()
            : primaryModel;
        return normalizeCouncilConfig({
            enabled: this.parallelModeEnabled,
            members: [primaryModel, secondaryModel].filter(Boolean),
            synthesisModel,
            outputMode: this.parallelOutputMode,
            reviewEnabled: this.parallelOutputMode === COUNCIL_OUTPUT_SYNTHESIS
        }, primaryModel);
    }

    setParallelDefaults(options = {}) {
        this.parallelModeEnabled = options.enabled === true;
        this.parallelSecondaryModel = typeof options.secondaryModel === 'string' && options.secondaryModel.trim()
            ? options.secondaryModel.trim()
            : null;
        this.parallelSynthesisModel = typeof options.synthesisModel === 'string' && options.synthesisModel.trim()
            ? options.synthesisModel.trim()
            : null;
        this.parallelOutputMode = normalizeCouncilOutputMode(options.outputMode);
        return {
            enabled: this.parallelModeEnabled,
            secondaryModel: this.parallelSecondaryModel,
            synthesisModel: this.parallelSynthesisModel,
            outputMode: this.parallelOutputMode
        };
    }

    applyPersistedParallelPendingConfig(fallbackModelName = null) {
        this.pendingCouncilConfig = this.buildPersistedParallelCouncilConfig(fallbackModelName);
        if (!this.state.currentSessionId) {
            this.rightPanel?.onSessionChange?.(null);
        }
        return this.pendingCouncilConfig;
    }

    async ensureDatabaseReady() {
        try {
            await this.dbReadyPromise;
            return true;
        } catch (error) {
            console.error('Database is not ready:', error);
            this.showToast('Failed to open local chat storage. Close other tabs and reload.', 'error');
            return false;
        }
    }

    /**
     * A model that answers in segments (answer a line, call a tool, think,
     * answer on) is not done when its first words arrive. When it thinks
     * again, its settled trace goes back to "Thinking..." so the reply does
     * not look finished while the model is still working.
     * @returns {boolean} true when the thinking has no words (the caller
     *   settles it at the next content); words settle through the usual path
     */
    resumeThinkingDisplay(streamingMessage, streamedReasoning, sessionId) {
        const wordless = !streamedReasoning;
        streamingMessage.streamingReasoning = true;
        if (this.chatArea && this.isViewingSession(sessionId)) {
            if (wordless) this.chatArea.updateWithheldReasoning?.(streamingMessage.id, true);
            this.chatArea.resumeReasoningDisplay(streamingMessage.id);
        }
        return wordless;
    }

    /** The answer continued after wordless thinking: the header takes the new time. */
    settleResumedWithheldThinking(streamingMessage, reasoningStartTime, sessionId) {
        streamingMessage.streamingReasoning = false;
        streamingMessage.reasoningDuration = Date.now() - reasoningStartTime;
        if (this.chatArea && this.isViewingSession(sessionId)) {
            this.chatArea.settleThinkingHeader(streamingMessage.id, streamingMessage.reasoningDuration);
        }
    }

    /**
     * "Still working…" under a reply whose text has stalled: armed by each
     * answer chunk, shown after STILL_WORKING_DELAY_MS without new text,
     * cleared by text, by thinking (the header says so) and by the end.
     */
    createStillWorkingSignal(message, sessionId, turnStopped) {
        const messageId = message.id;
        let timer = null;
        let shown = false;
        let lastTextAt = Date.now();
        const show = (working) => {
            if (shown === working) return;
            shown = working;
            if (this.chatArea && this.isViewingSession(sessionId)) {
                this.chatArea.setStreamingStillWorking?.(messageId, working, lastTextAt);
            }
        };
        const clear = () => {
            if (timer) clearTimeout(timer);
            timer = null;
            show(false);
        };
        const arm = () => {
            clear();
            lastTextAt = Date.now();
            timer = setTimeout(() => {
                timer = null;
                if (!turnStopped()) show(true);
            }, STILL_WORKING_DELAY_MS);
        };
        this.streamingReplyDisplays ??= new Map();
        const display = { message, sessionId, isWorking: () => shown, since: () => lastTextAt, turnStopped };
        this.streamingReplyDisplays.set(messageId, display);
        const dispose = () => {
            clear();
            if (this.streamingReplyDisplays.get(messageId) === display) this.streamingReplyDisplays.delete(messageId);
        };
        return { arm, clear, dispose };
    }

    getStreamingReplyDisplay(messageId, sessionId) {
        const display = this.streamingReplyDisplays?.get(messageId);
        if (!display || display.sessionId !== sessionId || display.turnStopped()) return null;
        const message = display.message;
        return { reasoning: message.reasoning, streamingReasoning: message.streamingReasoning,
            reasoningDuration: message.reasoningDuration, reasoningWithheld: message.reasoningWithheld };
    }

    restoreStreamingReplyDisplays(sessionId) {
        if (!this.isViewingSession(sessionId)) return;
        this.councilController?.restoreStillWorkingDisplays(sessionId);
        for (const [messageId, display] of this.streamingReplyDisplays || []) {
            if (display.sessionId === sessionId && !display.turnStopped() && display.isWorking()) {
                this.chatArea?.setStreamingStillWorking?.(messageId, true, display.since());
            }
        }
    }

    /**
     * Checks if the user is currently viewing the specified session.
     * Used to gate UI updates for streaming to prevent cross-session pollution.
     * @param {string} sessionId - Session ID to check
     * @returns {boolean} True if the user is viewing this session
     */
    isViewingSession(sessionId) {
        return this.state.currentSessionId === sessionId;
    }

    /**
     * Gets the streaming state for a session
     * @param {string} sessionId - Session ID
     * @returns {Object} Streaming state object with isStreaming and abortController
     */
    getSessionStreamingState(sessionId) {
        if (!this.sessionStreamingStates.has(sessionId)) {
            this.sessionStreamingStates.set(sessionId, {
                isStreaming: false,
                abortController: null,
                phase: 'requesting-key'
            });
        }
        return this.sessionStreamingStates.get(sessionId);
    }

    /**
     * Updates streaming state for a session
     * @param {string} sessionId - Session ID
     * @param {boolean} isStreaming - Whether session is streaming
     * @param {AbortController} abortController - Abort controller for the stream
     */
    normalizePendingPhase(phase) {
        return normalizeStreamingPendingPhase(phase);
    }

    advancePendingStateAfterAccessGranted(sessionId, typingId = null) {
        const session = this.state.sessionsById.get(sessionId);
        const phase = this.resolvePendingPhaseForSession(session);
        this.updateSessionStreamingPhase(sessionId, phase);
        if (typingId) {
            this.updateTypingIndicator(typingId, phase);
        }
        return phase;
    }

    isAccessCreditExhaustedError(error) {
        return isAccessCreditExhaustedErrorValue(error);
    }

    getTicketCost(modelId, reasoningEnabled = this.reasoningEnabled) {
        return getTicketCost(modelId, reasoningEnabled);
    }

    hasEligibleModelAccess(session, modelName = null, modelId = null, restore = false) {
        if (!ticketTierPolicyEnabled() || !this.usesTicketAccess(session)) return true;
        const models = this.getModelsForSession(session);
        const selected = modelId || modelName || session.model;
        const entry = models.find(m => m.id === selected || m.name === selected);
        const id = modelId || entry?.id;
        const info = findTierAccess(session, id, id ? this.getTicketCost(id) : NaN, this.inferenceService);
        if (info && restore && info.key !== session.apiKey) this.inferenceService.setAccessInfo(session, info);
        return !!info;
    }

    async getFreshInferenceTicketRequirement(session, { councilStageEntry = null, signal = null,
        modelName: requestedModelName = null, reasoningEnabled = this.reasoningEnabled, refreshPricing = false } = {}) {
        if (!session) return { tickets: 0, label: 'the selected model' };
        const councilActive = this.isCouncilModeActive(session) && this.councilController;
        if (!councilActive && (ticketTierPolicyEnabled() && this.usesTicketAccess(session)
            ? this.hasEligibleModelAccess(session, requestedModelName)
            : this.inferenceService.getAccessToken(session) && !this.inferenceService.isAccessExpired(session))) {
            return { tickets: 0, label: session.model || 'the selected model' };
        }
        let models = this.getModelsForSession(session);
        // The budget check uses the live price map this page holds (fetched at
        // load, on each return to the tab and every ten minutes). It does not
        // ask the org again before the message is accepted. Key acquisition
        // refreshes immediately before spending; rejected counts retry once.
        const councilTicketRequirement = async entries => {
            await this.councilController.refreshStoredTicketAccess?.(session);
            const fresh = this.councilController.getFreshEntriesForAccess(session, entries);
            if (fresh.length === 0) return 0;
            await ensureModelTiersReady({ signal, forceRefresh: true });
            return this.councilController.calculateCouncilTicketRequirement(fresh);
        };

        if (models.length === 0 && this.modelsLoadPromise) {
            // The page-load catalog download is still in flight: wait for it
            // rather than download the same catalog a second time.
            await this.modelsLoadPromise;
            models = this.getModelsForSession(session);
        }
        if (models.length === 0) {
            try {
                const fetchedModels = await this.inferenceService.fetchModels(session);
                this.modelCatalogsByBackend ||= new Map();
                models = this.filterDisabledModels(fetchedModels, session);
                this.modelCatalogsByBackend.set(session.inferenceBackend, models);
                if (!this.state.modelsBackendId || this.state.modelsBackendId === session.inferenceBackend) this.state.models = models;
            } catch (error) {
                console.warn('Unable to load models for ticket preflight:', error);
                return { tickets: 0, label: 'the selected model' };
            }
        }

        if (this.isCouncilModeActive(session) && this.councilController) {
            const entries = this.councilController.resolveModelEntries(session);
            if (councilStageEntry) {
                const laneEntry = this.councilController.resolveEntryForStage1Entry(
                    session,
                    councilStageEntry,
                    entries
                );
                return {
                    tickets: laneEntry?.id
                        ? await councilTicketRequirement([laneEntry])
                        : 0,
                    label: laneEntry?.name || councilStageEntry?.model || 'the selected model'
                };
            }
            const normalizedConfig = normalizeCouncilConfig(
                session.councilConfig,
                session.model || entries[0]?.name || null
            );
            const synthesisEntry = normalizedConfig.outputMode === COUNCIL_OUTPUT_SYNTHESIS
                ? this.councilController.resolveSynthesisEntry(session, entries)
                : null;
            const accessEntries = synthesisEntry ? [...entries, synthesisEntry] : entries;
            return {
                tickets: await councilTicketRequirement(accessEntries),
                label: accessEntries.length > 1 ? 'the selected models' : (accessEntries[0]?.name || 'the selected model')
            };
        }

        if (refreshPricing) await ensureModelTiersReady({ signal, forceRefresh: true });
        else await ensureModelTiersPreviewReady({ signal });
        const modelName = this.normalizeModelName(requestedModelName || session.model, session)
            || requestedModelName || session.model
            || this.inferenceService.getDefaultModelName(session);
        const modelEntry = models.find(model => model.name === modelName)
            || models.find(model => model.id === modelName)
            || this.getFallbackModelEntry(session);

        if (ticketTierPolicyEnabled() && this.usesTicketAccess(session) && modelEntry) {
            const stored = await chatDB.getSession(session.id);
            if (stored) Object.assign(session, mergeTicketAccessHistory(session, stored));
            if (this.hasEligibleModelAccess(session, modelName, modelEntry.id)) {
                return { tickets: 0, label: modelEntry.name || modelName };
            }
        }
        return {
            tickets: modelEntry ? this.getTicketCost(modelEntry.id, reasoningEnabled) : 0,
            label: modelEntry?.name || modelName || 'the selected model'
        };
    }

    /**
     * Resolves with the account state once `ready(state)` holds, or with the
     * current state when the wait is cancelled or `timeoutMs` passes.
     */
    waitForAccountState(ready, { signal = null, timeoutMs = ACCOUNT_SCOPE_WAIT_MS } = {}) {
        const current = accountService.getState();
        if (ready(current) || signal?.aborted) return Promise.resolve(current);
        return new Promise(resolve => {
            let settled = false;
            let unsubscribe = () => {};
            const finish = () => {
                if (settled) return;
                settled = true;
                unsubscribe();
                clearTimeout(timer);
                signal?.removeEventListener?.('abort', finish);
                resolve(accountService.getState());
            };
            const timer = setTimeout(finish, timeoutMs);
            signal?.addEventListener?.('abort', finish, { once: true });
            unsubscribe = accountService.subscribe(state => { if (ready(state)) finish(); });
            if (ready(accountService.getState())) finish();
        });
    }

    async preflightTurnTicketBudget(session, content, options = {}) {
        // Signed out on a host that requires sign-in: the answer is the Log
        // in dialog, not a ticket shortage (which would open the Welcome
        // offers over a page that cannot buy anything).
        if (this.signInRequiredNow()) {
            // Start-up may still be checking the saved session: wait for its
            // answer rather than judging (or restarting) an unverified account.
            await this.accountReadyPromise?.catch?.(() => {});
            await accountService.waitForAuthBootstrap?.();
            this.throwIfAborted(options.signal);
            // Lock-free while the shared binding still names this account; a
            // sign-in or switch made in another window takes the handoff path.
            await accountService.reconcileSharedAccount();
            this.throwIfAborted(options.signal);
            let account = accountService.getState();
            if (!account?.accountId || account.sessionVerified !== true || account.status !== 'unlocked') {
                this.accountModal?.open?.();
                return false;
            }
            if (account.accountHandoffPending || account.accountScopeReady !== true) {
                // The wallet scope is activated by this tab's own start-up
                // (local work). A send in that window waits with the spinner
                // showing instead of being dropped with a notice.
                account = await this.waitForAccountState(
                    state => !state.accountHandoffPending && state.accountScopeReady === true,
                    { signal: options.signal, timeoutMs: ACCOUNT_SCOPE_WAIT_MS }
                );
                this.throwIfAborted(options.signal);
                if (!account?.accountId || account.sessionVerified !== true || account.status !== 'unlocked') {
                    this.accountModal?.open?.();
                    return false;
                }
                if (account.accountHandoffPending || account.accountScopeReady !== true) {
                    this.showToast('Your inference tickets are still loading. Try again shortly.', 'info', 5000);
                    return false;
                }
            }
        }
        if (!this.usesTicketAccess(session)) {
            // An alternate access runtime must authorize its own path. Never
            // fabricate ticket balances or silently fall back to ticket access.
            if (typeof this.runtime.checkCanSend !== 'function') {
                throw new Error('This chat access integration is not configured.');
            }
            const modelName = options.modelName || session?.model;
            const model = this.getModelsForSession(session).find(entry => entry.id === modelName || entry.name === modelName)
                || this.getFallbackModelEntry(session);
            return this.runtime.checkCanSend({ sessionId: session?.id, session, signal: options.signal,
                modelId: model?.id, reasoningEnabled: options.reasoningEnabled ?? this.reasoningEnabled });
        }
        const memoryTickets = (options.memoryFeatureEnabled ?? this.memoryFeatureEnabled)
            && (options.memoryMode ?? this.memoryMode)
            && Boolean(content)
            && !hasValidMemoryKey(session)
            ? CONFIDENTIAL_KEY_TICKETS
            : 0;
        const readRequirement = async (refreshPricing = false) => {
            try {
                return await this.getFreshInferenceTicketRequirement(session, { ...options, refreshPricing });
            } catch (error) {
                if (error?.code !== 'MODEL_TIER_CONFIG_UNAVAILABLE') throw error;
                const message = 'Ticket pricing is temporarily unavailable. Please try again.';
                this.showToast(message, 'error', 7000);
                this.floatingPanel?.showMessage?.(message, 'error', 7000);
                return null;
            }
        };
        let inference = await readRequirement();
        if (!inference) return false;
        const buildBudget = () => buildTurnTicketBudget({
            availableTickets: ticketClient.getTicketCount() - (ticketClient.getHeldTicketCount?.() || 0),
            inferenceTickets: inference.tickets,
            memoryTickets,
            modelLabel: inference.label
        });
        let budget = buildBudget();
        const syncStillStarting = state => Boolean(state?.accountId) && state.status === 'unlocked'
            && state.sessionVerified === true && state.accountScopeReady === true
            && state.ticketSyncReady !== true && state.ticketSyncFailed !== true;
        if (!budget.sufficient && syncStillStarting(accountService.getState())) {
            // The first encrypted sync of this page may still be pulling this
            // account's tickets, which can cover the turn without a purchase.
            // A wallet that already covers it never waits for the sync.
            await this.waitForAccountState(state => !syncStillStarting(state),
                { signal: options.signal, timeoutMs: TICKET_SYNC_WAIT_MS });
            this.throwIfAborted(options.signal);
            budget = buildBudget();
        }
        if (!budget.sufficient && ticketClient.isLegacyTransferRunning?.()) {
            // A move of previous-version tickets may be finishing right now
            // and is the only thing that can turn this shortage into a
            // sufficient balance without a purchase. A wallet that already
            // covers the turn never waits for it: the move starts on every
            // page load, and the first send would otherwise queue behind it.
            await ticketClient.awaitLegacyTransfer?.();
            budget = buildBudget();
        }
        const heldTickets = ticketClient.getHeldTicketCount?.() || 0;

        if (budget.sufficient) return true;

        if (heldTickets > 0) {
            // Old tickets are still waiting to move: never treat that as a
            // shortage (which could start an automatic reload purchase).
            void ticketClient.runLegacyTransfer?.().catch(() => {});
            const message = 'Your tickets from the previous version are still being moved. Try again in a moment.';
            this.showToast(message, 'info', 6000);
            this.floatingPanel?.showMessage?.(message, 'info', 6000);
            return false;
        }

        // A stale preview may overestimate the cost after a price reduction.
        // Refresh before opening offers or attempting a paid reload, rather
        // than making that financial decision from the preview alone.
        if (inference.tickets > 0 && !this.isCouncilModeActive(session)) {
            inference = await readRequirement(true);
            if (!inference) return false;
            budget = buildBudget();
            if (budget.sufficient) return true;
        }

        const accountState = accountService.getState();
        if (accountState?.accountId && (
            accountState.sessionVerified !== true ||
            accountState.status !== 'unlocked' ||
            accountState.accountScopeReady !== true ||
            accountState.ticketSyncReady !== true
        )) {
            const message = accountState.status === 'unlocked'
                ? 'Your inference tickets are still loading. Try again shortly.'
                : 'Unlock your account to load your inference tickets.';
            this.showToast(message, 'info', 5000);
            this.floatingPanel?.showMessage?.(message, 'info', 5000);
            return false;
        }

        // With automatic reloads on, the host reloads the wallet now and the
        // budget is checked once more with the new balance; the request is
        // still unsent, so nothing can be paid for twice.
        if (!options.afterReload) {
            const { retry } = await this.notifyTicketShortage(budget);
            if (retry) return this.preflightTurnTicketBudget(session, content, { ...options, afterReload: true });
        }
        this.showToast(budget.message, 'error', 7000);
        this.floatingPanel?.showMessage?.(budget.message, 'error', 7000);
        return false;
    }

    async refreshAccessAfterCreditExhaustion(session, { typingId = null, signal = null,
        modelNameOverride = null, reasoningEnabled = this.reasoningEnabled } = {}) {
        if (!session) throw new Error('No active session found.');
        this.throwIfAborted(signal);

        const accessLabel = this.inferenceService.getAccessLabel(session);
        this.showToast('Exhausted current ephemeral key, requesting a new key', 'success');

        this.inferenceService.clearAccessInfo(session, { reason: 'credits-exhausted' });
        await chatDB.saveSession(session);
        this.throwIfAborted(signal);
        this.updateSessionStreamingPhase(session.id, 'requesting-key');
        if (typingId) {
            this.updateTypingIndicator(typingId, 'requesting-key');
        }
        if (this.rightPanel && this.isViewingSession(session.id)) {
            this.rightPanel.onSessionChange(session);
        }
        if (this.floatingPanel) {
            this.floatingPanel.showMessage(`Refreshing ${accessLabel}...`, 'info');
        }

        await this.acquireAndSetAccess(session, {
            signal, modelNameOverride, reasoningEnabled,
            onGranted: () => {
                this.advancePendingStateAfterAccessGranted(session.id, typingId);
            }
        });

        if (this.floatingPanel) {
            this.floatingPanel.showMessage(`${accessLabel} refreshed`, 'success', 2000);
        }
    }

    isSessionStreaming(sessionId) {
        return this.sessionStreamingStates.get(sessionId)?.isStreaming === true;
    }

    setSessionStreamingState(sessionId, isStreaming, abortController = null, phase = 'requesting-key') {
        if (!isStreaming) {
            this.pendingProgress.delete(sessionId);
            for (const [id, entry] of this.inferenceHealth || []) {
                if (entry.sessionId === sessionId) this.inferenceHealth.delete(id);
            }
            this.renderInferenceWarnings();
            for (const indicator of this.elements.messagesContainer.querySelectorAll('.typing-indicator')) {
                if (indicator.dataset.pendingSessionId === sessionId || indicator.dataset.sessionId === sessionId) indicator.remove();
            }
        }
        const existingState = this.getSessionStreamingState(sessionId);
        const normalizedPhase = this.normalizePendingPhase(phase);
        this.sessionStreamingStates.set(sessionId, {
            isStreaming,
            abortController,
            phase: isStreaming
                ? (existingState.isStreaming ? this.normalizePendingPhase(existingState.phase) : normalizedPhase)
                : 'requesting-key'
        });

        // Start periodic button visibility check when streaming starts
        if (isStreaming && !this.scrollButtonCheckInterval) {
            this.scrollButtonCheckInterval = setInterval(() => {
                this.updateScrollButtonVisibility();
            }, 200); // Check every 200ms during streaming
        } else if (!isStreaming && this.scrollButtonCheckInterval) {
            clearInterval(this.scrollButtonCheckInterval);
            this.scrollButtonCheckInterval = null;
        }

        if (!isStreaming) {
            this.flushPendingStorageRefresh();
        }

        // Update UI when streaming state changes
        this.updateInputState();
        this.sidebar?.updateSessionActivity?.(sessionId);
    }

    updateSessionStreamingPhase(sessionId, phase) {
        const state = this.getSessionStreamingState(sessionId);
        this.sessionStreamingStates.set(sessionId, {
            ...state,
            phase: this.normalizePendingPhase(phase)
        });
    }

    /**
     * Checks if current session is streaming
     * @returns {boolean}
     */
    isCurrentSessionStreaming() {
        // By id, not through the cached session object: the chat list is
        // rebuilt from storage on cross-tab changes (reloadSessions), and a
        // reply must keep reading as this tab's while that happens.
        const sessionId = this.state.currentSessionId || null;
        if (this.getPendingSend(sessionId)) return true;
        return sessionId ? this.getSessionStreamingState(sessionId).isStreaming === true : false;
    }

    getCurrentSessionStreamingPhase() {
        const session = this.getCurrentSession();
        if (!session) return 'requesting-key';
        const state = this.getSessionStreamingState(session.id);
        return this.normalizePendingPhase(state.phase);
    }

    /**
     * Stops streaming for the current session
     */
    stopCurrentSessionStreaming() {
        const session = this.getCurrentSession();
        this.getPendingSend(session?.id || null)?.controller.abort();
        if (!session) return;

        const state = this.getSessionStreamingState(session.id);
        if (state.isStreaming && state.abortController) {
            state.abortController.abort();
            // The finally block in sendMessage will handle cleanup
        }
    }

    /**
     * Interrupts the current session stream and waits for cleanup to finish.
     * Timeline-mutating actions use this so they can safely restart generation.
     * @param {Object} options
     * @param {number} options.timeoutMs - Max wait time before giving up
     * @returns {Promise<boolean>} True if streaming is stopped or was already idle
     */
    async stopCurrentSessionStreamingAndWait(options = {}) {
        const { timeoutMs = 10000 } = options;
        const session = this.getCurrentSession();
        if (!session) return true;

        const state = this.getSessionStreamingState(session.id);
        if (!state.isStreaming) {
            return true;
        }

        this.stopCurrentSessionStreaming();

        const startTime = Date.now();
        while (this.getSessionStreamingState(session.id).isStreaming) {
            if ((Date.now() - startTime) >= timeoutMs) {
                this.showToast('Unable to stop the current response', 'error');
                return false;
            }
            await new Promise(resolve => setTimeout(resolve, 50));
        }

        return true;
    }

    /**
     * Handles new chat request with validation (prevents empty duplicate sessions).
     */
    async handleNewChatRequest(options = {}) {
        const departingSend = this.getPendingSend();
        this.sessionNavigationGeneration += 1;
        const previousSession = this.getCurrentSession();
        const shouldCancel = typeof this.runtime.shouldCancelOnNewChat === 'function'
            ? this.runtime.shouldCancelOnNewChat({ session: previousSession }) === true
            : Boolean(this.runtime.onNewChat);
        // Notify synchronously so the integration establishes its access
        // barrier before the next Send. Background work never delays typing.
        this.runtime.onNewChat?.({ sessionId: previousSession?.id || null });
        if (shouldCancel) {
            departingSend?.controller.abort();
            if (previousSession?.id) void this.cancelSessionWork(previousSession.id).catch(error => {
                this.showToast(error.message, 'error');
            });
            this.chatArea?.closeQuickAskWindow?.({ abort: true, reset: true });
        }
        // Clear current session - no session is selected
        // The session will be created when the user sends their first message
        await this.clearCurrentSession({ ...options, immediate: true });

        // Close sidebar on mobile after creating new chat
        if (this.isMobileView()) {
            this.hideSidebar();
        }
    }

    /**
     * Desktop-only helper to send a chatbar message without DOM polling.
     * This is a no-op for normal web usage unless invoked explicitly.
     * payload: { text, files, model, searchEnabled }
     */
    async handleChatbarSend(payload = {}) {
        const { text = '', files = [], model = null, searchEnabled } = payload || {};
        if (!text && (!files || files.length === 0)) return;

        await this.handleNewChatRequest({ awaitRender: true, immediate: true, emitDesktop: true });

        if (model && this.modelPicker) {
            await this.modelPicker.selectModel(model);
        }

        if (searchEnabled !== undefined) {
            this.searchEnabled = searchEnabled;
            if (this.chatInput) {
                this.chatInput.updateSearchToggleUI();
            }
        }

        if (files && files.length > 0) {
            await this.handleFileUpload(files);
        }

        if (this.elements.messageInput) {
            this.elements.messageInput.value = text || '';
            this.elements.messageInput.dispatchEvent(new Event('input', { bubbles: true }));
        }

        this.sendMessage();
    }

    /**
     * Clears the current session, returning to the startup state.
     * No session is selected until the user sends their first message.
     */
    async clearCurrentSession(options = {}) {
        this.hideLinkPreview();
        const { awaitRender = false, immediate = false, emitDesktop = false } = options;
        const navigationGeneration = this.sessionNavigationGeneration;
        this.sessionSwitchInFlight = null;
        const previousSessionId = this.state.currentSessionId;
        if (previousSessionId) {
            this.saveChatbarStateForSession(previousSessionId);
        }
        this.saveCurrentSessionScrollPosition();
        this.state.currentSessionId = null;
        this.sidebar?.updateSessionActivity?.();
        void this.refreshModelsForSessionBackend();
        this.updateUrlWithSession(null);
        // Reset before the first asynchronous boundary. Later settings reads
        // must not erase a draft typed into the immediately available composer.
        this.resetMessageInputLayout({ resetScroll: true });
        this.applyChatbarState(null);
        saveNavigationSelection(null);

        if (immediate && this.chatArea?.renderEmptyStateImmediate) {
            this.chatArea.renderEmptyStateImmediate();
        }

        // Load the selected model from settings so UI shows correct model
        const storedModelPreference = await chatDB.getSetting('selectedModel');
        if (navigationGeneration !== this.sessionNavigationGeneration || this.state.currentSessionId) return;
        const normalizedSelectedModelName = this.upgradeDefaultModelPreference(
            this.normalizeModelName(storedModelPreference)
        );
        if (normalizedSelectedModelName && normalizedSelectedModelName !== storedModelPreference) {
            await chatDB.saveSetting('selectedModel', normalizedSelectedModelName);
        }
        if (navigationGeneration !== this.sessionNavigationGeneration || this.state.currentSessionId) return;
        this.state.pendingModelName = normalizedSelectedModelName || null;
        // Another open tab may have changed the explicit Chat/Parallel choice.
        // Refresh the versioned preference before constructing this tab's next
        // empty composer so New Chat follows the latest deliberate choice.
        const storedParallelModePreferenceV2 = await chatDB.getSetting('parallelModePreferenceV2');
        if (navigationGeneration !== this.sessionNavigationGeneration || this.state.currentSessionId) return;
        this.parallelModeEnabled = storedParallelModePreferenceV2 === true;
        this.cachedModelDisplayMetadata = this.inferenceService.getCachedModels();
        this.applyPersistedParallelPendingConfig(this.state.pendingModelName);

        // Update UI to reflect no session selected
        this.renderSessions();
        const renderMessagesPromise = this.renderMessages();
        this.renderCurrentModel();

        // Update input state
        this.updateShareButtonUI();

        // Hide message navigation
        if (this.messageNavigation) {
            this.messageNavigation.hide();
        }

        // Hide scroll-to-bottom button when clearing session
        this.hideScrollToBottomButton();

        // Clear right panel
        if (this.rightPanel) {
            this.rightPanel.onSessionChange(null);
        }

        if (emitDesktop) {
            emitDesktopEvent('oa-desktop:session-cleared', { sessionId: null });
        }

        if (awaitRender) {
            await renderMessagesPromise;
        }

        // Focus input after UI updates complete
        requestAnimationFrame(() => {
            if (navigationGeneration !== this.sessionNavigationGeneration || this.state.currentSessionId) return;
            if (this.elements.messageInput) {
                this.elements.messageInput.focus();
            }
        });
    }

    async updateSessionTitle(sessionId, title, options = {}) {
        const { titleSource = 'manual', titleGenerationPending = false, titleSearchText = null } = options;
        const session = this.state.sessions.find(s => s.id === sessionId);
        if (session) {
            const reservation = this.beginSessionMutation(sessionId);
            if (!reservation) { await this.acknowledgeSessionMutationBusy(sessionId); return false; }
            try {
                const previousTitles = recordPreviousSessionTitle(session, title);
                if (previousTitles) session.previousTitles = previousTitles;
                session.title = title;
                session.titleSource = titleSource;
                session.titleGenerationPending = Boolean(titleGenerationPending);
                if (typeof titleSearchText === 'string') {
                    session.titleSearchText = titleSearchText;
                }
                session.updatedAt = Date.now();
                await chatDB.saveSession(session);
                this.renderSessions();
            } finally {
                this.endSessionMutation(sessionId, reservation);
            }
        }
    }

    buildLocalSessionTitle(content) {
        return buildLocalSessionTitleText(content, {
            fallbackLength: SESSION_TITLE_FALLBACK_LENGTH
        });
    }

    buildSessionTitleSearchText(content) {
        return buildSessionTitleSearchTextValue(content);
    }

    buildForkSessionTitleFields(sourceSession, firstUserContent) {
        return buildForkSessionTitleFieldsValue(sourceSession, firstUserContent);
    }

    normalizeSessionSearchText(content) {
        return normalizeSessionSearchTextValue(content);
    }

    getSearchableMessageText(message) {
        return getSearchableMessageTextValue(message);
    }

    buildSessionConversationSearchText(messages) {
        return buildSessionConversationSearchTextValue(messages, {
            maxChars: SESSION_CONTENT_SEARCH_MAX_CHARS,
            maxMessageChars: SESSION_CONTENT_SEARCH_MESSAGE_MAX_CHARS
        });
    }

    buildSessionSearchIndexFields(messages) {
        return buildSessionSearchIndexFieldsValue(messages, {
            maxChars: SESSION_CONTENT_SEARCH_MAX_CHARS,
            maxMessageChars: SESSION_CONTENT_SEARCH_MESSAGE_MAX_CHARS
        });
    }

    applySessionConversationSearchText(session, messages) {
        if (!session || chatDB.messageReplacements.has(session.id)) return null;
        const fields = this.buildSessionSearchIndexFields(messages);
        Object.assign(session, fields);
        const loadedSession = this.state.sessionsById.get(session.id);
        if (loadedSession && loadedSession !== session) {
            Object.assign(loadedSession, fields);
        }
        return fields;
    }

    refreshSessionSearchTextInBackground(session) {
        Promise.resolve()
            .then(() => this.refreshSessionConversationSearchText(session, null, { persist: true }))
            .catch(error => console.warn('[App] Conversation search index refresh failed:', error?.message || error));
    }

    async refreshSessionConversationSearchText(session, messages = null, options = {}) {
        if (!session?.id || chatDB.messageReplacements.has(session.id)) return null;
        const sourceMessages = Array.isArray(messages)
            ? messages
            : await chatDB.getSessionMessages(session.id);
        if (chatDB.messageReplacements.has(session.id)) return null;
        const fields = this.applySessionConversationSearchText(session, sourceMessages);
        if (options.persist && typeof chatDB.updateSessionSearchIndex === 'function') {
            await chatDB.updateSessionSearchIndex(session.id, fields);
        }
        return fields;
    }

    cleanGeneratedSessionTitle(title) {
        return cleanGeneratedSessionTitleText(title, {
            maxLength: SESSION_TITLE_MAX_LENGTH
        });
    }

    async clearSessionTitleGenerationPending(sessionId) {
        const session = this.state.sessionsById.get(sessionId) || this.state.sessions.find(s => s.id === sessionId);
        if (!session?.titleGenerationPending || session.titleSource === 'manual') return;
        session.titleGenerationPending = false;
        session.updatedAt = Date.now();
        await chatDB.saveSession(session);
        this.renderSessions();
    }

    /**
     * Start the automatic title now, or, when the chat's key was just issued and
     * may still be refused for its first seconds (keyReadiness.js), only once
     * this turn's own request is accepted. A deferred title is not a job: Stop
     * or a failed turn leaves nothing to wait, hold the composer or bill later,
     * and the still-pending title is attempted again only when a Retry of this
     * turn is accepted (a new follow-up message keeps the local title).
     * Returns the starter to call when the stream opens (a no-op otherwise).
     */
    startOrDeferSessionTitle(session, userMessageId) {
        if (!session?.id || !userMessageId) return () => {};
        const start = () => {
            this.generateSessionTitleIfNeeded(session.id, userMessageId).catch(error => {
                console.debug('Session title generation failed:', error);
            });
        };
        if (!getFreshKeyReadiness(this.inferenceService.getAccessToken?.(session))) {
            start();
            return () => {};
        }
        let pending = true;
        return () => {
            if (!pending) return;
            pending = false;
            start();
        };
    }

    async generateSessionTitleIfNeeded(sessionId, userMessageId, options = {}) {
        if (this.isSessionDeleted(sessionId) || this.isSessionBackendChanging(sessionId)) return;
        const previous = this.titleGenerationJobs.get(sessionId);
        if (previous) return previous.promise;
        const job = { controller: new AbortController(), promise: null };
        this.titleGenerationJobs.set(sessionId, job);
        this.updateInputState();
        job.promise = this.generateSessionTitleForJob(sessionId, userMessageId, {
            ...options, signal: job.controller.signal
        }).finally(() => {
            if (this.titleGenerationJobs.get(sessionId) === job) this.titleGenerationJobs.delete(sessionId);
            this.updateInputState();
        });
        return job.promise;
    }

    async generateSessionTitleForJob(sessionId, userMessageId, options = {}) {
        this.throwIfAborted(options.signal);
        const session = this.state.sessionsById.get(sessionId) || this.state.sessions.find(s => s.id === sessionId);
        if (!session || session.titleSource === 'manual' || session.titleSource === 'generated' || !session.titleGenerationPending) return;
        const accessSession = options.accessSession || session;
        if (!this.inferenceService.getAccessToken(accessSession) || this.inferenceService.isAccessExpired(accessSession)) {
            await this.clearSessionTitleGenerationPending(session.id);
            return;
        }

        const messages = await chatDB.getSessionMessages(session.id);
        this.throwIfAborted(options.signal);
        const firstUserMessage = messages.find(message => message.role === 'user' && !message.isLocalOnly);
        if (!firstUserMessage || firstUserMessage.id !== userMessageId) return;

        const prompt = this.getMessageTextContent(firstUserMessage.content).trim();
        if (!prompt) {
            await this.clearSessionTitleGenerationPending(session.id);
            return;
        }

        const expectedTitle = session.title;
        const expectedSource = session.titleSource || 'local';

        try {
            const generated = await this.inferenceService.generateSessionTitle(accessSession, prompt, {
                timeoutMs: 10000,
                signal: options.signal,
                accessModelId: this.getModelsForSession(accessSession).find(model =>
                    model.id === firstUserMessage.model || model.name === firstUserMessage.model)?.id
                    || (firstUserMessage.model?.includes('/') ? firstUserMessage.model : undefined),
                reasoningEnabled: firstUserMessage.reasoningEnabled,
                onUsage: usage => this.tryRecordRuntimeUsage({ sessionId, requestId: `title-${userMessageId}`, usage, kind: 'title' })
            });
            const title = this.cleanGeneratedSessionTitle(generated);
            if (!title) {
                await this.clearSessionTitleGenerationPending(sessionId);
                return;
            }

            const latestSession = this.state.sessionsById.get(sessionId) || this.state.sessions.find(s => s.id === sessionId);
            if (!latestSession) return;
            const latestSource = latestSession.titleSource || 'local';
            if (latestSource !== expectedSource || latestSession.title !== expectedTitle) {
                return;
            }

            latestSession.title = title;
            latestSession.titleSource = 'generated';
            latestSession.titleGenerationPending = false;
            latestSession.titleGeneratedAt = Date.now();
            latestSession.updatedAt = Date.now();
            await chatDB.saveSession(latestSession);
            this.renderSessions();
        } catch (error) {
            console.debug('Session title generation skipped:', error);
            await this.clearSessionTitleGenerationPending(sessionId);
        }
    }

    /**
     * Adds a message to the current session.
     * @param {string} role - Message role ('user' or 'assistant')
     * @param {string} content - Message content
     * @param {Object} metadata - Optional metadata (model, tokenCount, etc.)
     * @returns {Promise<Object>} The created message
     */
    async addMessage(role, content, metadata = {}, targetSession = null) {
        const session = targetSession || this.getCurrentSession();
        if (!session) return;
        const extraFields = metadata.extra && typeof metadata.extra === 'object'
            ? metadata.extra
            : {};

        const message = {
            id: metadata.id ?? this.generateId(),
            sessionId: session.id,
            role,
            content,
            timestamp: Date.now(),
            model: metadata.model || session.model,
            tokenCount: metadata.tokenCount || null,
            streamingTokens: metadata.streamingTokens || null,
            files: metadata.files || null,
            searchEnabled: metadata.searchEnabled || false,
            citations: metadata.citations || null,
            isLocalOnly: Boolean(metadata.isLocalOnly),
            scrubber: metadata.scrubber || null,
            ...extraFields
        };

        // Commit the accepted message and its parent together. Once durable,
        // later title/index/render failures must not leave the draft looking
        // unsent and invite a duplicate submission.
        await chatDB.saveSessionWithMessages(session, [message]);
        metadata.onPersisted?.(message);

        // Update session's updatedAt timestamp
        session.updatedAt = Date.now();
        const messages = await chatDB.getSessionMessages(session.id);
        this.applySessionConversationSearchText(session, messages);
        await chatDB.saveSession(session);

        // Auto-generate title from first user message
        if (role === 'user') {
            if (messages.length === 1) {
                const title = this.buildLocalSessionTitle(content);
                await this.updateSessionTitle(session.id, title, {
                    titleSource: 'local',
                    titleGenerationPending: Boolean(this.getMessageTextContent(content).trim()),
                    titleSearchText: this.buildSessionTitleSearchText(content)
                });
            }
        }

        // Use incremental update instead of full re-render
        if (this.chatArea && this.isViewingSession(session.id)) {
            await this.chatArea.appendMessage(message);
        }
        this.renderSessions(); // Re-render sessions to update sorting
        return message;
    }

    buildConversationText(messages) {
        if (!Array.isArray(messages)) return '';
        return messages
            .filter((message) => !message.isLocalOnly)
            .map((message) => {
                const text = this.getMessageTextContent(message.content).trim();
                if (!text) return '';
                const role = message.role === 'assistant' ? 'Assistant' : 'User';
                return `${role}: ${text}`;
            })
            .filter(Boolean)
            .join('\n\n');
    }

    normalizeMessagesForMemory(messages) {
        return normalizeMessagesForMemory(messages, {
            getMessageTextContent: (content) => this.getMessageTextContent(content),
            getScrubberMessageContent: (message, mode) => this.getScrubberMessageContent(message, mode)
        });
    }

    createCancelledError(message = 'Request cancelled.') {
        const error = new Error(message);
        error.isCancelled = true;
        return error;
    }

    throwIfAborted(signal) {
        if (signal?.aborted) {
            throw this.createCancelledError();
        }
    }

    isCancelledError(error, signal = null) {
        // With the operation's own signal, only that signal (or an error our
        // code marked cancelled) is a Stop; a transport's AbortError is not.
        if (signal) return signal.aborted === true || error?.isCancelled === true;
        return error?.isCancelled === true
            || error?.name === 'AbortError'
            || error?.aborted === true;
    }

    async persistLocalAssistantStatus(message) {
        if (!message?.id) return;
        await chatDB.saveMessage(message);
        if (this.chatArea && this.isViewingSession(message.sessionId)) {
            this.chatArea.updateMessage(message);
        }
    }

    triggerPostTurnMemoryExtraction(session) {
        if (!this.memoryFeatureEnabled || !this.supportsFeature('memory', session)) return;
        if (!session?.id || chatDB.messageReplacements.has(session.id)) return;
        this.runPostTurnMemoryExtraction(session).catch((error) => {
            console.warn('[App] Background memory extraction failed:', error);
        });
    }

    async runPostTurnMemoryExtraction(session) {
        if (!this.memoryFeatureEnabled || !this.supportsFeature('memory', session)) {
            return { status: 'disabled', writeCalls: 0 };
        }
        const memoryRunGeneration = this.memoryWorkGeneration;
        if (!session?.id) {
            return { status: 'skipped', writeCalls: 0 };
        }
        if (this.memoryExtractionInFlight.has(session.id)) {
            return { status: 'skipped', writeCalls: 0 };
        }

        const featureOperation = this.beginFeatureOperation('memory', session, { allowResponseMutation: true });
        if (!featureOperation) return { status: 'disabled', writeCalls: 0 };
        this.memoryExtractionInFlight.add(session.id);
        const abortController = featureOperation.controller;
        this.memoryExtractionAbortControllers.set(session.id, abortController);
        try {
            const messages = await chatDB.getSessionMessages(session.id);
            const normalizedMessages = this.normalizeMessagesForMemory(messages);
            if (normalizedMessages.length < 2) {
                return { status: 'skipped', writeCalls: 0 };
            }
            if (!this.isMemoryFeatureActive(memoryRunGeneration, session)) {
                return { status: 'disabled', writeCalls: 0 };
            }

            const previousMemoryKey = session.memoryKey || null;
            const memoryKey = await ensureMemoryKey(session, ticketClient, {
                signal: abortController.signal
            });
            if (!this.isMemoryFeatureActive(memoryRunGeneration, session)) {
                invalidateMemoryKey(session);
                try {
                    await chatDB.saveSession(session);
                } catch (persistError) {
                    console.warn('[App] Failed to clear memory key after disabling memory extraction:', persistError);
                }
                return { status: 'disabled', writeCalls: 0 };
            }
            if (session.memoryKey && session.memoryKey !== previousMemoryKey) {
                await chatDB.saveSession(session);
            }
            if (!memoryKey) {
                return { status: 'no_key', writeCalls: 0 };
            }

            const result = await ingestMemoryMessages({
                messages: normalizedMessages,
                apiKey: memoryKey,
                model: this.memoryAgentModel,
                options: {
                    signal: abortController.signal
                }
            });
            if (!this.isMemoryFeatureActive(memoryRunGeneration, session)) {
                return { status: 'disabled', writeCalls: 0 };
            }

            if (result?.status !== 'error') {
                session.memoryProcessedAt = Date.now();
                await chatDB.saveSession(session);
            }

            return result || { status: 'processed', writeCalls: 0 };
        } catch (error) {
            if (this.isCancelledError(error, abortController.signal) && !this.isMemoryFeatureActive(memoryRunGeneration, session)) {
                return { status: 'disabled', writeCalls: 0 };
            }
            if (isMemoryAuthError(error)) {
                invalidateMemoryKey(session);
                try {
                    await chatDB.saveSession(session);
                } catch (persistError) {
                    console.warn('[App] Failed to persist invalidated memory key after extraction auth error:', persistError);
                }
            }
            throw error;
        } finally {
            this.finishFeatureOperation(featureOperation);
            this.memoryExtractionInFlight.delete(session.id);
            if (this.memoryExtractionAbortControllers.get(session.id) === abortController) {
                this.memoryExtractionAbortControllers.delete(session.id);
            }
        }
    }

    waitForMemoryApproval(messageId, signal = null, sessionId = this.state.currentSessionId) {
        return new Promise((resolve, reject) => {
            const cleanup = () => {
                if (signal && abortHandler) {
                    signal.removeEventListener('abort', abortHandler);
                }
                this.memoryApprovalRequests.delete(messageId);
            };

            const abortHandler = signal ? () => {
                cleanup();
                reject(this.createCancelledError());
            } : null;

            if (signal?.aborted) {
                reject(this.createCancelledError());
                return;
            }

            if (abortHandler) {
                signal.addEventListener('abort', abortHandler, { once: true });
            }

            this.memoryApprovalRequests.set(messageId, {
                sessionId,
                resolve: (decision) => {
                    cleanup();
                    resolve(decision);
                }
            });
        });
    }

    async setMemoryAutoInclude(enabled, options = {}) {
        const previous = this.memoryAutoInclude === true;
        const next = enabled === true;
        this.memoryAutoInclude = next;
        if (this.chatInput?.refreshMemorySettingsUI) {
            this.chatInput.refreshMemorySettingsUI();
        }
        if (options.persist === false) return;
        await chatDB.saveSetting('memoryAutoInclude', next);
        trackSettingChange('memory_auto_include', previous, next);
    }

    isMemoryFeatureActive(generation = this.memoryWorkGeneration, session = this.getCurrentSession()) {
        return this.memoryFeatureEnabled !== false && generation === this.memoryWorkGeneration
            && this.supportsFeature('memory', session);
    }

    clearMemoryApiOverrideContent(sessionId = this.state?.currentSessionId) {
        if (sessionId) this.memoryApiOverrides?.delete(sessionId);
    }

    setMemoryApiOverrideContent(content, generation = this.memoryWorkGeneration, sessionId = this.state?.currentSessionId) {
        if (!sessionId) return false;
        if (!this.isMemoryFeatureActive(generation, this.state?.sessionsById?.get(sessionId) || null)) {
            this.clearMemoryApiOverrideContent(sessionId);
            return false;
        }
        const normalizedContent = typeof content === 'string' ? content.trim() : '';
        if (!normalizedContent) {
            this.clearMemoryApiOverrideContent(sessionId);
            return false;
        }
        this.memoryApiOverrides ||= new Map();
        this.memoryApiOverrideRevision = (this.memoryApiOverrideRevision || 0) + 1;
        this.memoryApiOverrides.set(sessionId, { content, generation, revision: this.memoryApiOverrideRevision });
        return true;
    }

    getMemoryApiOverrideEntry(sessionId = this.state?.currentSessionId) {
        const entry = sessionId ? this.memoryApiOverrides?.get(sessionId) : null;
        if (!entry) return null;
        if (!this.isMemoryFeatureActive(entry.generation, this.state?.sessionsById?.get(sessionId) || null)) {
            this.clearMemoryApiOverrideContent(sessionId);
            return null;
        }
        return entry;
    }

    getMemoryApiOverrideContent(sessionId = this.state?.currentSessionId) {
        return this.getMemoryApiOverrideEntry(sessionId)?.content || null;
    }

    getMemoryApiOverrideRevision(sessionId = this.state?.currentSessionId) {
        return this.getMemoryApiOverrideEntry(sessionId)?.revision ?? null;
    }

    async setMemoryFeatureEnabled(enabled, options = {}) {
        const wasEnabled = this.memoryFeatureEnabled === true;
        const resolvedState = resolveMemoryFeatureToggleValue({
            currentMemoryMode: this.memoryMode,
            nextMemoryFeatureEnabled: enabled === true
        });
        this.memoryFeatureEnabled = resolvedState.memoryFeatureEnabled;
        this.memoryMode = resolvedState.memoryMode;
        if (!this.memoryFeatureEnabled) {
            this.memoryWorkGeneration += 1;
            this.memoryApiOverrides?.clear();
            for (const controller of this.memoryExtractionAbortControllers.values()) {
                controller.abort();
            }
            for (const controller of this.memoryAugmentAbortControllers.values()) {
                controller.abort();
            }
            this.resolvePendingMemoryApprovalsAsSkipped();
            this.memoryEditor?.handleMemoryFeatureDisabled?.();
            this.clearPendingMemoryApprovalPromptsForCurrentSession().catch((error) => {
                console.warn('[App] Failed to clear pending memory approvals after disabling memory:', error);
            });
        }

        if (this.chatInput?.updateMemoryToggleUI) {
            this.chatInput.updateMemoryToggleUI();
        }
        if (this.chatInput?.refreshMemorySettingsUI) {
            this.chatInput.refreshMemorySettingsUI();
        }

        if (options.persist === false) return;

        const writes = [
            chatDB.saveSetting('memoryFeatureEnabled', this.memoryFeatureEnabled)
        ];
        if (resolvedState.shouldPersistMemoryMode) {
            writes.push(chatDB.saveSetting('memoryMode', false));
        }
        await Promise.all(writes);
        if (wasEnabled !== resolvedState.memoryFeatureEnabled) {
            trackFeatureUsage(resolvedState.memoryFeatureEnabled ? 'memory_enabled' : 'memory_disabled');
            trackSettingChange('memory_saving', wasEnabled, resolvedState.memoryFeatureEnabled);
        }
    }

    resolvePendingMemoryApprovalsAsSkipped() {
        for (const request of Array.from(this.memoryApprovalRequests.values())) {
            request?.resolve?.({ approved: false, alwaysInclude: false });
        }
    }

    async clearPendingMemoryApprovalPromptsForCurrentSession() {
        const session = this.getCurrentSession();
        if (!session?.id) return;

        const messages = await chatDB.getSessionMessages(session.id);
        const pendingMessages = messages.filter((message) =>
            message?.memoryApprovalPrompt?.status === 'pending' || message?.ciPromptDraft?.status === 'pending'
        );
        if (pendingMessages.length === 0) return;

        for (const message of pendingMessages) {
            if (message.ciPromptDraft) {
                message.ciPromptDraft = {
                    ...message.ciPromptDraft,
                    status: 'denied'
                };
            }
            message.memoryApprovalPrompt = null;
            if (message.isLocalOnly) {
                message.content = 'Memory is off in settings. Sending without personal context.';
            }
            await chatDB.saveMessage(message);
            if (this.chatArea && this.isViewingSession(message.sessionId)) {
                this.chatArea.updateMessage(message);
            }
        }
    }

    async setMemoryAgentModel(modelId, options = {}) {
        const nextModel = isAllowedConfidentialModel(modelId)
            ? String(modelId).trim()
            : DEFAULT_MEMORY_AGENT_MODEL;
        this.memoryAgentModel = nextModel;
        if (this.chatInput?.refreshMemorySettingsUI) {
            this.chatInput.refreshMemorySettingsUI();
        }
        if (options.persist === false) return;
        await chatDB.saveSetting('memoryAgentModel', nextModel);
    }

    async handleMemoryApprovalDecision(messageId, decision) {
        const pendingRequest = this.memoryApprovalRequests.get(messageId);
        const owner = pendingRequest?.sessionId
            ? this.state.sessionsById.get(pendingRequest.sessionId) : this.getCurrentSession();
        if (!this.memoryFeatureEnabled || !this.supportsFeature('memory', owner)) {
            if (pendingRequest?.resolve) pendingRequest.resolve({ approved: false, alwaysInclude: false });
            this.showToast?.(this.getFeatureUnavailableReason('memory', owner) || 'Memory is off in settings.', 'info');
            return;
        }

        const alwaysInclude = decision === 'always';
        const approved = decision === 'yes' || alwaysInclude;

        if (alwaysInclude) {
            try { await this.setMemoryAutoInclude(true); }
            catch { this.memoryAutoInclude = true; }
        }

        // Live flow: resolver exists from active runMemoryAugmentFlow
        const request = this.memoryApprovalRequests.get(messageId);
        if (request?.resolve) {
            request.resolve({ approved, alwaysInclude });
            return;
        }

        // Stale flow: page reloaded while approval was pending — resolve directly
        await this.resolveStaleMemoryApproval(messageId, approved, alwaysInclude, owner);
    }

    async resolveStaleMemoryApproval(messageId, approved, alwaysInclude, session = this.getCurrentSession()) {
        const memoryRunGeneration = this.memoryWorkGeneration;
        if (!session || !this.supportsFeature('memory', session)) return;
        const operation = this.beginFeatureOperation('memory', session);
        if (!operation) return;
        try {
        const messages = await chatDB.getSessionMessages(session.id);
        const msg = messages.find(m => m.id === messageId);
        if (!msg?.ciPromptDraft) return;

        const draft = msg.ciPromptDraft;

        if (approved) {
            draft.status = 'approved';
            const rawPrompt = (typeof draft.editedFullPrompt === 'string' && draft.editedFullPrompt.trim())
                ? draft.editedFullPrompt : draft.fullPrompt;
            const recordedContext = await this.recordApprovedMemoryContext(session, draft, memoryRunGeneration);
            if (!this.isMemoryFeatureActive(memoryRunGeneration, session) || !recordedContext) {
                this.clearMemoryApiOverrideContent(session.id);
                msg.content = 'Memory is off in settings. Sending without personal context.';
                msg.memoryApprovalPrompt = null;
                await this.persistLocalAssistantStatus(msg);
                return;
            }
            this.setMemoryApiOverrideContent(stripMemoryPromptUserData(rawPrompt), memoryRunGeneration, session.id);

            const files = draft.memoryFiles || [];
            if (draft.reusedPriorContext || typeof draft.newMemoryFileCount === 'number') {
                msg.content = this.buildMemoryContextSummary({
                    fileCount: draft.newMemoryFileCount || 0,
                    reused: draft.reusedPriorContext === true,
                    hasNewContext: draft.hasNewContext === true,
                    pending: false,
                    alwaysInclude
                });
            } else {
                msg.content = alwaysInclude
                    ? `Retrieved ${files.length} memory file${files.length === 1 ? '' : 's'}. Always include on. Sending now.`
                    : `Retrieved ${files.length} memory file${files.length === 1 ? '' : 's'}. Sending approved prompt.`;
            }
            msg.memoryApprovalPrompt = { status: 'approved', linkedUserMessageId: draft.linkedUserMessageId, autoIncluded: alwaysInclude };
        } else {
            draft.status = 'denied';
            this.clearMemoryApiOverrideContent(session.id);
            msg.content = 'Memory skipped. Sending without personal context.';
            msg.memoryApprovalPrompt = null;
        }

        await this.persistLocalAssistantStatus(msg);
        if (!operation.signal.aborted) await this.regenerateResponse({ skipMemoryAugment: true, sessionId: session.id });
        } finally {
            this.finishFeatureOperation(operation);
        }
    }

    async removeLocalOnlyMessagesAfter(sessionId, messageId) {
        if (!sessionId || !messageId) return;
        const messages = await chatDB.getSessionMessages(sessionId);
        const messageIndex = messages.findIndex((message) => message.id === messageId);
        if (messageIndex === -1) return;

        const localMessages = messages
            .slice(messageIndex + 1)
            .filter((message) => message.isLocalOnly);

        if (localMessages.length === 0) return;

        for (const message of localMessages) {
            await chatDB.deleteMessage(message.id);
            const messageEl = document.querySelector(`[data-message-id="${message.id}"]`);
            if (messageEl) {
                messageEl.remove();
            }
        }
    }

    normalizeMemoryContextText(text, maxChars = MEMORY_CONTEXT_MAX_CHARS) {
        const normalized = String(text || '')
            .replace(/\r\n/g, '\n')
            .replace(/[ \t]+\n/g, '\n')
            .replace(/\n{3,}/g, '\n\n')
            .trim();
        if (!normalized) return '';
        if (normalized.length <= maxChars) return normalized;
        return normalized.slice(0, maxChars).trimEnd() + '\n...(truncated)';
    }

    extractMemoryUserDataContext(reviewPrompt, fallbackText = '') {
        const prompt = String(reviewPrompt || '');
        const matches = [...prompt.matchAll(/\[\[user_data\]\]([\s\S]*?)\[\[\/user_data\]\]/g)]
            .map((match) => this.normalizeMemoryContextText(match[1], MEMORY_CONTEXT_PROMPT_MAX_CHARS))
            .filter(Boolean);
        if (matches.length > 0) {
            return this.normalizeMemoryContextText(matches.join('\n\n'), MEMORY_CONTEXT_PROMPT_MAX_CHARS);
        }
        return this.normalizeMemoryContextText(fallbackText, MEMORY_CONTEXT_PROMPT_MAX_CHARS);
    }

    getMemoryContextEntries(session) {
        const entries = session?.memoryRetrievedContext?.entries;
        if (!Array.isArray(entries)) return [];
        return entries
            .filter((entry) => typeof entry?.context === 'string' && entry.context.trim())
            .map((entry) => ({
                query: typeof entry.query === 'string' ? entry.query.trim() : '',
                context: this.normalizeMemoryContextText(entry.context, MEMORY_CONTEXT_PROMPT_MAX_CHARS),
                paths: Array.isArray(entry.paths)
                    ? entry.paths.filter((path) => typeof path === 'string' && path.trim())
                    : [],
                linkedUserMessageId: typeof entry.linkedUserMessageId === 'string' ? entry.linkedUserMessageId : null,
                createdAt: typeof entry.createdAt === 'number' ? entry.createdAt : 0
            }))
            .filter((entry) => entry.context);
    }

    buildPreviouslyRetrievedMemoryContext(session) {
        const entries = this.getMemoryContextEntries(session);
        if (entries.length === 0) return '';

        const selected = [];
        let usedChars = 0;
        for (let i = entries.length - 1; i >= 0; i -= 1) {
            const entry = entries[i];
            const heading = entry.query ? `Previously retrieved for: ${entry.query}` : 'Previously retrieved memory';
            const block = `${heading}\n${entry.context}`;
            const separatorCost = selected.length ? 2 : 0;
            if (usedChars + block.length + separatorCost > MEMORY_CONTEXT_MAX_CHARS) {
                if (selected.length > 0) break;
                selected.unshift(block.slice(0, MEMORY_CONTEXT_MAX_CHARS).trimEnd() + '\n...(truncated)');
                break;
            }
            selected.unshift(block);
            usedChars += block.length + separatorCost;
        }

        return selected.join('\n\n');
    }

    shouldReusePriorMemoryContext(result) {
        if (result?.skipped !== true) return false;
        const reason = String(result.skipReason || '').toLowerCase();
        if (!reason) return false;
        return /\b(already|covered|sufficient|existing|retrieved context)\b/.test(reason);
    }

    buildReusedMemoryApiPrompt(query, previouslyRetrievedContext) {
        const cleanQuery = this.normalizeMemoryContextText(query, MEMORY_CONTEXT_PROMPT_MAX_CHARS);
        const cleanContext = this.normalizeMemoryContextText(previouslyRetrievedContext, MEMORY_CONTEXT_PROMPT_MAX_CHARS);
        if (!cleanQuery || !cleanContext) return '';

        return `${cleanQuery}\n\nRelevant previously approved personal context for this chat:\n[[user_data]]\n${cleanContext}\n[[/user_data]]`;
    }

    buildMemoryContextSummary({ fileCount = 0, reused = false, hasNewContext = false, pending = true, alwaysInclude = false, autoIncluded = false }) {
        if (reused && !hasNewContext) {
            if (!pending) {
                return 'No new retrieval. Using previously approved memory.';
            }
            return 'Using earlier memory. Review before sending.';
        }

        const retrieved = fileCount > 0
            ? `Retrieved ${fileCount} new memory file${fileCount === 1 ? '' : 's'}`
            : 'Retrieved new memory';
        const prefix = reused ? `${retrieved} plus earlier memory` : retrieved;

        if (!pending) {
            if (autoIncluded) return `${prefix}. Sending automatically.`;
            if (alwaysInclude) return `${prefix}. Always include on. Sending now.`;
            return `${prefix}. Sending approved prompt.`;
        }
        return `${prefix}. Review before sending.`;
    }

    async recordApprovedMemoryContext(session, draft, generation = null) {
        if (!session || !draft || !this.supportsFeature('memory', session)) return false;
        if (generation !== null && !this.isMemoryFeatureActive(generation, session)) return false;
        const sourceEntry = draft.memoryContextEntry || null;
        if (!sourceEntry) return true;

        const usedEditedPrompt = typeof draft.editedFullPrompt === 'string' && draft.editedFullPrompt.trim();
        const approvedPrompt = usedEditedPrompt ? draft.editedFullPrompt : draft.fullPrompt;
        const approvedContext = this.extractMemoryUserDataContext(approvedPrompt, usedEditedPrompt ? '' : sourceEntry.context);
        if (!approvedContext) return true;

        const existingEntries = this.getMemoryContextEntries(session)
            .filter((entry) => entry.linkedUserMessageId !== sourceEntry.linkedUserMessageId);
        const nextEntry = {
            query: typeof sourceEntry.query === 'string' ? sourceEntry.query.slice(0, 1000) : '',
            context: approvedContext,
            paths: Array.isArray(sourceEntry.paths)
                ? [...new Set(sourceEntry.paths.filter((path) => typeof path === 'string' && path.trim()))]
                : [],
            linkedUserMessageId: sourceEntry.linkedUserMessageId || draft.linkedUserMessageId || null,
            createdAt: Date.now()
        };

        const nextEntries = [...existingEntries, nextEntry].slice(-MEMORY_CONTEXT_MAX_ENTRIES);
        session.memoryRetrievedContext = {
            version: 1,
            entries: nextEntries
        };
        await chatDB.saveSession(session);
        if (generation !== null && !this.isMemoryFeatureActive(generation, session)) {
            session.memoryRetrievedContext = {
                version: 1,
                entries: existingEntries
            };
            await chatDB.saveSession(session);
            return false;
        }
        return true;
    }

    async pruneMemoryRetrievedContextFromMessage(session, messages, messageIndex) {
        const entries = session?.memoryRetrievedContext?.entries;
        if (!session || !Array.isArray(entries) || entries.length === 0 || !Array.isArray(messages)) {
            return false;
        }

        const priorUserExists = messages
            .slice(0, Math.max(0, messageIndex))
            .some((message) => message?.role === 'user');
        const affectedUserIds = new Set(
            messages
                .slice(Math.max(0, messageIndex))
                .filter((message) => message?.role === 'user' && typeof message.id === 'string')
                .map((message) => message.id)
        );

        const nextEntries = priorUserExists
            ? entries.filter((entry) => !affectedUserIds.has(entry?.linkedUserMessageId))
            : [];

        if (nextEntries.length === entries.length) {
            return false;
        }

        session.memoryRetrievedContext = {
            version: 1,
            entries: nextEntries
        };
        await chatDB.saveSession(session);
        return true;
    }

    async runMemoryAugmentFlow(query, userMessage, session, options = {}) {
        // Captured per-turn mode cannot be changed by later composer edits.
        // Globally disabling Memory still stops in-flight work for privacy.
        if (!this.memoryFeatureEnabled || !this.supportsFeature('memory', session) || !(options.memoryFeatureEnabled ?? this.memoryFeatureEnabled)
            || !(options.memoryMode ?? this.memoryMode) || !userMessage || !session) return null;
        if (!query || !query.trim()) return null;

        const { conversationText = '', signal = null } = options;
        const memoryRunGeneration = this.memoryWorkGeneration;
        const memoryAbortController = new AbortController();
        const memorySignal = memoryAbortController.signal;
        const parentAbortHandler = signal ? () => memoryAbortController.abort() : null;
        if (signal?.aborted) {
            memoryAbortController.abort();
        } else if (signal && parentAbortHandler) {
            signal.addEventListener('abort', parentAbortHandler, { once: true });
        }
        this.memoryAugmentAbortControllers.add(memoryAbortController);
        const cleanupMemoryAbortController = () => {
            this.memoryAugmentAbortControllers.delete(memoryAbortController);
            if (signal && parentAbortHandler) {
                signal.removeEventListener('abort', parentAbortHandler);
            }
        };
        try {
            this.throwIfAborted(memorySignal);
        } catch (error) {
            cleanupMemoryAbortController();
            throw error;
        }

        const retrievalMessage = await this.addMessage('assistant', '', {
            isLocalOnly: true,
            model: 'memory agent',
            extra: {
                agentTrace: [],
                agentTraceStreaming: true
            }
        }, session);

        if (!retrievalMessage) {
            cleanupMemoryAbortController();
            return null;
        }

        const agentTrace = retrievalMessage.agentTrace;
        let traceRefreshTimer = null;
        const summarizeToolTraceResult = (result) => typeof result === 'string'
            ? result.slice(0, 320)
            : JSON.stringify(result || {}).slice(0, 320);
        const upsertToolTraceEntry = (progress) => {
            const toolCallId = typeof progress.toolCallId === 'string' && progress.toolCallId
                ? progress.toolCallId
                : '';
            const toolState = progress.toolState === 'started' ? 'started' : 'finished';
            let entryIndex = toolCallId
                ? agentTrace.findIndex((entry) => entry?.type === 'tool_call' && entry.toolCallId === toolCallId)
                : -1;

            if (entryIndex === -1 && toolState === 'finished') {
                entryIndex = [...agentTrace]
                    .reverse()
                    .findIndex((entry) => entry?.type === 'tool_call' && entry.tool === progress.tool && entry.state === 'started');
                if (entryIndex !== -1) {
                    entryIndex = agentTrace.length - 1 - entryIndex;
                }
            }

            const summarizedResult = toolState === 'finished'
                ? summarizeToolTraceResult(progress.result)
                : '';

            if (entryIndex === -1) {
                agentTrace.push({
                    type: 'tool_call',
                    tool: progress.tool,
                    args: progress.args || {},
                    result: summarizedResult,
                    state: toolState,
                    toolCallId
                });
                return;
            }

            agentTrace[entryIndex] = {
                ...agentTrace[entryIndex],
                type: 'tool_call',
                tool: progress.tool,
                args: progress.args || {},
                result: summarizedResult,
                state: toolState,
                toolCallId: toolCallId || agentTrace[entryIndex].toolCallId || ''
            };
        };
        const scheduleTraceRefresh = () => {
            if (traceRefreshTimer) return;
            traceRefreshTimer = setTimeout(() => {
                traceRefreshTimer = null;
                if (this.chatArea && this.isViewingSession(retrievalMessage.sessionId)) {
                    this.chatArea.updateMessage(retrievalMessage);
                }
            }, 80);
        };

        const flushTraceRefresh = async () => {
            if (!traceRefreshTimer) return;
            clearTimeout(traceRefreshTimer);
            traceRefreshTimer = null;
            if (this.chatArea && this.isViewingSession(retrievalMessage.sessionId)) {
                this.chatArea.updateMessage(retrievalMessage);
            }
        };
        const handleMemoryProgress = (progress) => {
            if (!progress?.stage) return;
            if (progress.stage === 'tool_call') {
                upsertToolTraceEntry(progress);
            } else if (progress.stage === 'reasoning') {
                const delta = typeof progress.message === 'string' ? progress.message : '';
                const lastEntry = agentTrace[agentTrace.length - 1];
                if (lastEntry?.type === 'reasoning') {
                    lastEntry.text += delta;
                } else {
                    agentTrace.push({ type: 'reasoning', text: delta });
                }
            } else {
                agentTrace.push({
                    type: 'phase',
                    label: progress.message || progress.stage
                });
            }
            scheduleTraceRefresh();
        };
        const handleMemoryModelText = (text, iteration) => {
            agentTrace.push({ type: 'model_text', text, iteration });
            scheduleTraceRefresh();
        };
        const markMemoryDisabled = async () => {
            this.clearMemoryApiOverrideContent(session.id);
            retrievalMessage.agentTraceStreaming = false;
            retrievalMessage.memoryApprovalPrompt = null;
            retrievalMessage.ciPromptDraft = null;
            retrievalMessage.content = 'Memory is off in settings. Sending original prompt.';
            await this.persistLocalAssistantStatus(retrievalMessage);
            return null;
        };

        try {
            if (!this.isMemoryFeatureActive(memoryRunGeneration, session)) {
                return await markMemoryDisabled();
            }
            const previousMemoryKey = session.memoryKey || null;
            const memoryKey = await ensureMemoryKey(session, ticketClient, {
                signal: memorySignal
            });
            if (memorySignal.aborted || !this.isMemoryFeatureActive(memoryRunGeneration, session)) {
                if (session.memoryKey && session.memoryKey !== previousMemoryKey) {
                    invalidateMemoryKey(session);
                }
                try {
                    if (session.memoryKey !== previousMemoryKey || session.memoryKeyInfo) {
                        await chatDB.saveSession(session);
                    }
                } catch (persistError) {
                    console.warn('[App] Failed to clear memory key after disabling memory retrieval:', persistError);
                }
                return await markMemoryDisabled();
            }
            this.throwIfAborted(memorySignal);
            if (session.memoryKey && session.memoryKey !== previousMemoryKey) {
                await chatDB.saveSession(session);
            }

            if (!memoryKey) {
                retrievalMessage.agentTraceStreaming = false;
                retrievalMessage.content = `Memory retrieval needs ${CONFIDENTIAL_KEY_TICKETS} available inference ticket${CONFIDENTIAL_KEY_TICKETS === 1 ? '' : 's'}. Sending without personal context.`;
                await this.persistLocalAssistantStatus(retrievalMessage);
                return null;
            }

            const previouslyRetrievedContext = this.buildPreviouslyRetrievedMemoryContext(session);
            const hasPriorMemoryContext = !!previouslyRetrievedContext;
            trackFeatureUsage('memory_started');
            const result = hasPriorMemoryContext
                ? await runMemoryAugmentQueryAdaptive({
                    query,
                    alreadyRetrievedContext: previouslyRetrievedContext,
                    conversationText,
                    apiKey: memoryKey,
                    model: this.memoryAgentModel,
                    signal: memorySignal,
                    onProgress: handleMemoryProgress,
                    onModelText: handleMemoryModelText
                })
                : await runMemoryAugmentQuery({
                    query,
                    conversationText,
                    apiKey: memoryKey,
                    model: this.memoryAgentModel,
                    signal: memorySignal,
                    onProgress: handleMemoryProgress,
                    onModelText: handleMemoryModelText
                });
            if (!memorySignal.aborted && this.isMemoryFeatureActive(memoryRunGeneration, session)) {
                trackFeatureUsage('memory_completed');
            }
            const memoryRetrievalAssessment = normalizeMemoryRetrievalAssessment(result || {}, {
                treatConfidenceFieldAsExplicit: true
            });
            retrievalMessage.memoryRetrievalAssessment = memoryRetrievalAssessment;

            await flushTraceRefresh();
            this.throwIfAborted(memorySignal);
            if (!this.isMemoryFeatureActive(memoryRunGeneration, session)) {
                return await markMemoryDisabled();
            }

            retrievalMessage.agentTraceStreaming = false;

            const memoryFiles = Array.isArray(result?.files)
                ? result.files.filter((file) => typeof file?.path === 'string' && typeof file?.content === 'string' && file.content.trim())
                : [];
            const newMemoryFilePaths = [...new Set([
                ...memoryFiles.map((file) => file.path),
                ...(Array.isArray(result?.paths) ? result.paths.filter((path) => typeof path === 'string' && path.trim()) : [])
            ])];
            const fullPrompt = typeof result?.reviewPrompt === 'string' ? result.reviewPrompt : '';
            const apiPrompt = typeof result?.apiPrompt === 'string' ? result.apiPrompt : '';
            const memoryFilePaths = newMemoryFilePaths;
            let memoryContextEntry = null;
            let hasNewContext = false;

            if (fullPrompt && apiPrompt) {
                const storedContext = this.extractMemoryUserDataContext(result.reviewPrompt, result.assembledContext);
                if (storedContext) {
                    hasNewContext = true;
                    memoryContextEntry = {
                        query,
                        context: storedContext,
                        paths: newMemoryFilePaths,
                        linkedUserMessageId: userMessage.id
                    };
                }
            }

            if (!fullPrompt || !apiPrompt) {
                const shouldReusePriorContext = hasPriorMemoryContext && this.shouldReusePriorMemoryContext(result);
                const reusedPrompt = shouldReusePriorContext
                    ? this.buildReusedMemoryApiPrompt(query, previouslyRetrievedContext)
                    : '';
                if (reusedPrompt) {
                    if (!this.isMemoryFeatureActive(memoryRunGeneration, session)) {
                        return await markMemoryDisabled();
                    }
                    this.setMemoryApiOverrideContent(stripMemoryPromptUserData(reusedPrompt), memoryRunGeneration, session.id);
                    retrievalMessage.content = 'No new retrieval. Using previously approved memory.';
                } else {
                    retrievalMessage.content = 'No added memory. Sending original prompt.';
                }
                retrievalMessage.memoryApprovalPrompt = null;
                retrievalMessage.ciPromptDraft = null;
                await this.persistLocalAssistantStatus(retrievalMessage);
                if (!this.isMemoryFeatureActive(memoryRunGeneration, session)) {
                    return await markMemoryDisabled();
                }
                return null;
            }

            retrievalMessage.content = this.buildMemoryContextSummary({
                fileCount: newMemoryFilePaths.length,
                reused: hasPriorMemoryContext,
                hasNewContext,
                pending: true
            });
            retrievalMessage.memoryApprovalPrompt = {
                status: 'pending',
                linkedUserMessageId: userMessage.id
            };
            retrievalMessage.ciPromptDraft = {
                fullPrompt,
                editedFullPrompt: null,
                apiPrompt,
                model: this.normalizeModelName(session.model) || session.model || this.state.pendingModelName || this.inferenceService.getDefaultModelName(session),
                memoryFiles: memoryFilePaths,
                memoryContextEntry,
                memoryRetrievalAssessment,
                reusedPriorContext: hasPriorMemoryContext,
                hasNewContext,
                newMemoryFileCount: newMemoryFilePaths.length,
                linkedUserMessageId: userMessage.id,
                status: 'pending'
            };
            await this.persistLocalAssistantStatus(retrievalMessage);

            if (!this.isMemoryFeatureActive(memoryRunGeneration, session)) {
                return await markMemoryDisabled();
            }

            if (this.memoryAutoInclude) {
                const draft = retrievalMessage.ciPromptDraft;
                draft.status = 'approved';
                draft.model = this.normalizeModelName(session.model) || session.model || draft.model;
                const recordedContext = await this.recordApprovedMemoryContext(session, draft, memoryRunGeneration);
                if (!this.isMemoryFeatureActive(memoryRunGeneration, session) || !recordedContext) {
                    return await markMemoryDisabled();
                }
                this.setMemoryApiOverrideContent(stripMemoryPromptUserData(draft.fullPrompt), memoryRunGeneration, session.id);
                retrievalMessage.content = this.buildMemoryContextSummary({
                    fileCount: draft.newMemoryFileCount || 0,
                    reused: draft.reusedPriorContext === true,
                    hasNewContext: draft.hasNewContext === true,
                    pending: false,
                    autoIncluded: true
                });
                retrievalMessage.memoryApprovalPrompt = {
                    status: 'approved',
                    linkedUserMessageId: userMessage.id,
                    autoIncluded: true
                };
                await this.persistLocalAssistantStatus(retrievalMessage);
                if (!this.isMemoryFeatureActive(memoryRunGeneration, session)) {
                    return await markMemoryDisabled();
                }
                return draft;
            }

            const approval = await this.waitForMemoryApproval(retrievalMessage.id, memorySignal, session.id);
            this.throwIfAborted(memorySignal);
            if (!this.isMemoryFeatureActive(memoryRunGeneration, session)) {
                return await markMemoryDisabled();
            }

            const latestMessages = await chatDB.getSessionMessages(retrievalMessage.sessionId);
            const latestRetrievalMessage = latestMessages.find((message) => message.id === retrievalMessage.id);
            if (latestRetrievalMessage?.ciPromptDraft) {
                retrievalMessage.ciPromptDraft = latestRetrievalMessage.ciPromptDraft;
            }

            const draft = retrievalMessage.ciPromptDraft;
            const approved = approval?.approved === true;
            const alwaysInclude = approval?.alwaysInclude === true;
            if (approved) {
                draft.status = 'approved';
                draft.model = this.normalizeModelName(session.model) || session.model || draft.model;
                const rawPrompt = (typeof draft.editedFullPrompt === 'string' && draft.editedFullPrompt.trim())
                    ? draft.editedFullPrompt
                    : draft.fullPrompt;
                const recordedContext = await this.recordApprovedMemoryContext(session, draft, memoryRunGeneration);
                if (!this.isMemoryFeatureActive(memoryRunGeneration, session) || !recordedContext) {
                    return await markMemoryDisabled();
                }
                this.setMemoryApiOverrideContent(stripMemoryPromptUserData(rawPrompt), memoryRunGeneration, session.id);
                retrievalMessage.content = this.buildMemoryContextSummary({
                    fileCount: draft.newMemoryFileCount || 0,
                    reused: draft.reusedPriorContext === true,
                    hasNewContext: draft.hasNewContext === true,
                    pending: false,
                    alwaysInclude
                });
                retrievalMessage.memoryApprovalPrompt = {
                    status: 'approved',
                    linkedUserMessageId: userMessage.id,
                    autoIncluded: alwaysInclude
                };
            } else {
                draft.status = 'denied';
                this.clearMemoryApiOverrideContent(session.id);
                retrievalMessage.content = 'Memory skipped. Sending without personal context.';
                retrievalMessage.memoryApprovalPrompt = null;
            }

            await this.persistLocalAssistantStatus(retrievalMessage);
            if (!this.isMemoryFeatureActive(memoryRunGeneration, session)) {
                return await markMemoryDisabled();
            }
            return draft;
        } catch (error) {
            await flushTraceRefresh();
            retrievalMessage.agentTraceStreaming = false;
            retrievalMessage.memoryApprovalPrompt = null;
            retrievalMessage.ciPromptDraft = retrievalMessage.ciPromptDraft || null;

            if (isMemoryAuthError(error)) {
                invalidateMemoryKey(session);
                await chatDB.saveSession(session);
            }

            if (isExplicitMemoryRetrievalCancellation(error, memorySignal)) {
                if (!this.isMemoryFeatureActive(memoryRunGeneration, session)) {
                    return await markMemoryDisabled();
                }
                retrievalMessage.content = 'Memory retrieval cancelled.';
                await this.persistLocalAssistantStatus(retrievalMessage);
                throw this.createCancelledError();
            }

            console.error('Memory augment query failed:', error);
            const failure = createMemoryRetrievalFailure(error);
            retrievalMessage.content = failure.content;
            retrievalMessage.memoryRetrievalFailure = failure.reason;
            retrievalMessage.ciPromptDraft = null;
            await this.persistLocalAssistantStatus(retrievalMessage);
            return null;
        } finally {
            if (traceRefreshTimer) {
                clearTimeout(traceRefreshTimer);
            }
            this.memoryApprovalRequests.delete(retrievalMessage.id);
            cleanupMemoryAbortController();
        }
    }

    /**
     * Sanitizes messages for API calls by ensuring scrubbed content is used.
     * For assistant messages with scrubber metadata, always uses the redacted
     * (PII-free) response to prevent leaking restored PII to the model.
     *
     * @param {Array} messages - Array of messages from the database
     * @returns {Array} Messages safe for API calls
     */
    sanitizeMessagesForApi(messages) {
        return messages.map(msg => {
            // For assistant messages with scrubber data, always use redacted response
            if (msg.role === 'assistant' && msg.scrubber?.redactedResponse) {
                return { ...msg, content: msg.scrubber.redactedResponse };
            }
            // For user messages with scrubber data, always use redacted prompt
            if (msg.role === 'user' && msg.scrubber?.redacted) {
                return { ...msg, content: msg.scrubber.redacted };
            }
            return msg;
        });
    }

    /**
     * Check whether this session contains any scrubber data that can be restored.
     * @param {Array} messages - Array of messages from the database
     * @returns {boolean}
     */
    hasScrubberContext(messages) {
        if (!Array.isArray(messages)) return false;
        return messages.some(msg => (
            msg?.scrubber?.original ||
            msg?.scrubber?.redacted ||
            msg?.scrubber?.originalPrompt ||
            msg?.scrubber?.redactedPrompt
        ));
    }

    getMessageTextContent(content) {
        return getMessageTextContentValue(content);
    }

    getScrubberMessageContent(message, mode) {
        if (!message) return '';
        if (mode === 'redacted') {
            if (message.role === 'assistant' && message.scrubber?.redactedResponse) {
                return message.scrubber.redactedResponse;
            }
            if (message.role === 'user' && message.scrubber?.redacted) {
                return message.scrubber.redacted;
            }
            return message.content || '';
        }

        if (message.role === 'assistant') {
            if (message.scrubber?.restoredResponse) {
                return message.scrubber.restoredResponse;
            }
            return message.content || message.scrubber?.redactedResponse || '';
        }
        if (message.role === 'user' && message.scrubber?.original) {
            return message.scrubber.original;
        }
        return message.content || '';
    }

    buildScrubberTranscript(messages, mode) {
        if (!Array.isArray(messages)) return '';
        const lines = [];
        for (const message of messages) {
            const roleLabel = message.role === 'assistant'
                ? 'Assistant'
                : message.role === 'user'
                    ? 'User'
                    : message.role;
            const rawContent = this.getScrubberMessageContent(message, mode);
            const text = this.getMessageTextContent(rawContent).trim();
            if (!text) continue;
            lines.push(`${roleLabel}: ${text}`);
        }
        return lines.join('\n\n');
    }

    buildScrubberRestoreContext(messages) {
        return {
            original: this.buildScrubberTranscript(messages, 'original'),
            redacted: this.buildScrubberTranscript(messages, 'redacted')
        };
    }

    createAssistantScrubberMetadata({ originalPrompt, redactedPrompt, hasScrubberContext }) {
        const hasPrompt = !!(originalPrompt && redactedPrompt);
        const mode = hasPrompt ? 'prompt' : (hasScrubberContext ? 'context' : null);
        if (!mode) return null;
        return {
            mode,
            canRestore: true,
            originalPrompt: hasPrompt ? originalPrompt : null,
            redactedPrompt: hasPrompt ? redactedPrompt : null,
            redactedResponse: null,
            restoredResponse: null,
            restored: false
        };
    }

    /**
     * Processes messages with file metadata to convert them to multimodal content format.
     * This ensures files are included in conversation history for all API calls.
     *
     * Image attachment strategy:
     * - Only kicks in when switching from image-generating models to non-image models
     * - Only attaches MODEL OUTPUT images (not user uploads)
     * - Image models (matching /image/i) handle their own images natively
     * - Non-image models need images attached to user messages to see them
     *
     * @param {Array} messages - Array of messages from the database
     * @param {string} currentModelId - The model ID for the current request
     * @returns {Array} Processed messages with multimodal content
     */
    processMessagesWithFiles(messages, currentModelId, sessionId = this.state?.currentSessionId, pdfQuestion) {
        const apiOverrideContent = this.getMemoryApiOverrideContent(sessionId);
        const session = this.state?.sessionsById?.get(sessionId);
        const model = (this.getModelsForSession(session) || []).find(entry => entry.id === currentModelId);
        return processMessagesForApi(messages, currentModelId, {
            apiOverrideContent,
            pdfQuestion,
            supportsClientTools: modelSupportsClientTools(model),
            onTextFileDecodeError: (error, file) => {
                console.error('Failed to decode text file:', file.name, error);
            }
        });
    }

    // Client-rendered tools (charts). Offered only when the feature is on and
    // the selected catalog entry declares tool support; otherwise the request
    // is exactly the text-only request it was before.
    getClientToolOptions(modelEntry) {
        if (!CLIENT_CHARTS_FEATURE_FLAG || !modelSupportsClientTools(modelEntry)) return null;
        return { tools: [RENDER_CHART_TOOL], systemInstructions: CHART_TOOL_SYSTEM_INSTRUCTIONS };
    }

    // Folds a finished response's tool calls into the message: a valid chart
    // becomes its artifact; an invalid one becomes a visible note, never markup.
    applyClientToolResult(message, tokenData) {
        return applyChartToolResult(message, tokenData?.toolCalls);
    }

    refreshProcessedMessagesIfMemoryOverrideChanged(processedMessages, sourceMessages, modelIdForRequest, memoryGenerationAtProcess, sessionId = this.state?.currentSessionId) {
        const currentGeneration = this.getMemoryApiOverrideRevision(sessionId);
        const shouldRebuild = currentGeneration !== memoryGenerationAtProcess;
        if (!shouldRebuild) {
            return {
                processedMessages,
                memoryGenerationAtProcess
            };
        }
        return {
            processedMessages: this.processMessagesWithFiles(sourceMessages, modelIdForRequest, sessionId),
            memoryGenerationAtProcess: currentGeneration
        };
    }

    /**
     * Regenerates the last assistant response without creating a new user message.
     * Used when the regenerate button is clicked on an assistant message.
     */
    async continueLimitedResponse(messageId) {
        const session = this.getCurrentSession();
        if (!session || this.isCurrentSessionStreaming()) return;
        const mutationToken = this.beginSessionMutation(session.id, { exclusive: true });
        if (!mutationToken) {
            await this.acknowledgeSessionMutationBusy(session.id);
            return;
        }
        try {
        if (this.elements.messageInput.value.trim() || this.uploadedFiles.length > 0) {
            this.showToast('Send or clear the current draft before continuing the response.', 'error', 4000);
            this.elements.messageInput.focus();
            return;
        }
        const messages = await chatDB.getSessionMessages(session.id);
        if (this.isSessionDeleted(session.id)) return;
        const lastMessage = messages[messages.length - 1];
        if (lastMessage?.id !== messageId || lastMessage.role !== 'assistant' || lastMessage.finishReason !== 'length') {
            this.showToast('Only the latest response can be continued.', 'error', 4000);
            return;
        }
        const previousUserMessage = [...messages]
            .reverse()
            .find(message => message.role === 'user' && !message.isLocalOnly);
        await this.sendMessage({
            sessionId: session.id,
            rawContent: 'Continue exactly where you left off without repeating the previous text.',
            files: [],
            consumeComposer: false,
            modelName: previousUserMessage?.model || session.model,
            searchEnabled: Boolean(previousUserMessage?.searchEnabled),
            memoryMode: typeof previousUserMessage?.memoryMode === 'boolean'
                ? previousUserMessage.memoryMode
                : this.memoryFeatureEnabled !== false && this.memoryMode === true,
            reasoningEnabled: typeof previousUserMessage?.reasoningEnabled === 'boolean'
                ? previousUserMessage.reasoningEnabled
                : this.reasoningEnabled !== false,
            reasoningEffort: previousUserMessage?.reasoningEffort || this.reasoningEffort,
            mutationToken
        });
        } finally {
            this.endSessionMutation(session.id, mutationToken);
        }
    }

    async regenerateResponse(options = {}) {
        const sessionId = options.sessionId || this.state.currentSessionId;
        if (!sessionId || this.isDeletingAllChats || this.historyDeletionInProgress || this.isSessionDeleted(sessionId)
            || this.regenerationJobs.has(sessionId) || this.getPendingSend(sessionId)) return;
        const mutationOwner = this.exclusiveSessionMutationOwners.get(sessionId);
        if (mutationOwner && mutationOwner !== options.mutationToken) return;
        const job = { controller: new AbortController() };
        this.regenerationJobs.set(sessionId, job);
        startRequestTiming(job.controller.signal, {
            mode: this.runtime?.getMode?.(this.state.sessionsById.get(sessionId)) === 'zkapi' ? 'zkapi' : 'ticket',
            visible: () => document.visibilityState === 'visible' && this.isViewingSession(sessionId)
        });
        this.initializeRequestTimings(job.controller.signal, this.state.sessionsById.get(sessionId));
        let draft = null;
        let replacementError = null;
        try {
            if (options.replaceFromMessageId) {
                draft = await chatDB.beginMessageReplacement(sessionId, options.replaceFromMessageId);
                if (this.isViewingSession(sessionId)) await this.chatArea?.render();
            }
            const result = await this.regenerateCapturedResponse({ ...options, sessionId, abortController: job.controller });
            const completed = result?.completed === true && !job.controller.signal.aborted && !this.isSessionDeleted(sessionId);
            if (draft && completed) {
                await chatDB.finishMessageReplacement(draft, { commit: true });
                draft = null;
                this.triggerPostTurnMemoryExtraction(this.state.sessionsById.get(sessionId));
            }
            return result;
        } catch (error) {
            finishRequestTiming(job.controller.signal, 'error');
            if (!draft) throw error;
            replacementError = error;
        } finally {
            try {
                if (draft) {
                    // A replacement that did not complete. Stop keeps the saved
                    // reply as it was. A failure on the last reply, when that
                    // reply was itself only an error, shows what the new attempt
                    // produced (its error, or a partial answer with its reason).
                    // Otherwise the saved reply and every later turn are kept and
                    // the reason is said once, in plain words. No status box.
                    const stopped = job.controller.signal.aborted
                        || this.isCancelledError(replacementError, job.controller.signal);
                    const original = draft.baseline.find(message => message.id === draft.messageId);
                    // The draft holds only the turns before the regenerated reply:
                    // committing it anywhere but the end would drop later turns.
                    const isLastReply = draft.baseline.at(-1)?.id === draft.messageId;
                    const produced = stopped ? [] : draft.messages()
                        .filter(message => message.role === 'assistant' && draft.createdIds.has(message.id));
                    const producedRow = produced.at(-1) || null;
                    const failureRow = [...produced].reverse().find(message => isFailureReply(message)) || null;
                    const reason = failureRow ? failureReplyText(failureRow)
                        : producedRow?.inferenceError ? String(producedRow.inferenceError).trim()
                            : (replacementError && !stopped ? describeInferenceFailure(replacementError) || getErrorMessage(replacementError) : '');
                    // Only an attempt that ran and failed is reported; a regenerate
                    // that returned before trying (tickets, account) said why itself.
                    const attempted = Boolean(producedRow || replacementError);
                    const kept = original && !isFailureReply(original) ? 'Your answer is unchanged.' : 'The earlier reply is unchanged.';
                    const sayFailure = () => {
                        if (stopped || !attempted) return;
                        this.showToast?.(reason ? `Couldn't regenerate: ${reason.replace(/\.$/, '')}. ${kept}`
                            : `Couldn't regenerate. ${kept}`, 'error');
                    };
                    if (producedRow && isLastReply && isFailureReply(original)) {
                        try {
                            await chatDB.finishMessageReplacement(draft, { commit: true });
                        } catch {
                            // A refused commit (another tab changed the chat) must
                            // still release the draft, or later saves go nowhere.
                            await chatDB.finishMessageReplacement(draft).catch(() => {});
                            sayFailure();
                        }
                    } else {
                        // Discarding a draft releases it even when storage
                        // fails; the saved transcript was never touched.
                        await chatDB.finishMessageReplacement(draft).catch(() => {});
                        sayFailure();
                    }
                }
                if (options.replaceFromMessageId && !this.isSessionDeleted(sessionId)) {
                    const session = this.state.sessionsById.get(sessionId);
                    try {
                        await this.recomputeSessionCouncilTranscriptHint?.(session);
                        await this.refreshSessionConversationSearchText(session, null, { persist: true });
                    } catch {
                        this.showToast?.('The conversation was kept, but its search index could not be updated.', 'info');
                    } finally {
                        if (this.isViewingSession(sessionId)) await this.chatArea?.render();
                    }
                }
            } finally {
                finishRequestTiming(job.controller.signal);
                if (this.regenerationJobs.get(sessionId) === job) this.regenerationJobs.delete(sessionId);
            }
        }
    }

    async regenerateCapturedResponse(options = {}) {
        const session = this.state.sessionsById.get(options.sessionId);
        if (!session) return;
        // Check if current session is already streaming
        const streamingState = this.getSessionStreamingState(session.id);
        if (streamingState.isStreaming) return;

        // Get the last user message to anchor during regeneration
        const messages = await chatDB.getSessionMessages(session.id);
        this.throwIfAborted(options.abortController.signal);
        const lastUserMessage = options.userMessageId
            ? messages.find(message => message.id === options.userMessageId && message.role === 'user')
            : [...messages].reverse().find(m => m.role === 'user');
        if (!lastUserMessage) return;
        // Explicit message actions capture the picker selection at click time.
        // Internal retries without an override preserve the original turn model.
        const requestedRetryModel = options.modelNameOverride || lastUserMessage.model || session.model;
        const retryModelName = this.normalizeModelName(requestedRetryModel) || requestedRetryModel;
        const privacyError = await this.checkZeroDataRetentionForSend({
            sessionId: session.id,
            model: this.isCouncilModeActive(session) ? session.model : retryModelName,
            inferenceBackend: session.inferenceBackend
        }).catch(error => error);
        this.throwIfAborted(options.abortController.signal);
        if (privacyError) {
            this.showToast(privacyError.message, 'error', 6000);
            return;
        }
        if (!options.skipMemoryAugment) this.clearMemoryApiOverrideContent(session.id);

        // Any local regeneration on an imported session forks it from upstream updates.
        if (session.importedFrom) {
            await this.markImportedSessionAsForked(session);
            if (this.isViewingSession(session.id)) this.updateUrlWithSession(session.id);
        }

        if (lastUserMessage.pendingFileObjects?.length) await this.ensureMessageFileMetadata(lastUserMessage);
        this.throwIfAborted(options.abortController.signal);
        const retrySearchEnabled = Boolean(lastUserMessage.searchEnabled);
        const retryMemoryMode = typeof lastUserMessage.memoryMode === 'boolean' ? lastUserMessage.memoryMode : this.memoryMode;
        const retryReasoningEnabled = typeof lastUserMessage.reasoningEnabled === 'boolean' ? lastUserMessage.reasoningEnabled : this.reasoningEnabled;
        const retryReasoningEffort = lastUserMessage.reasoningEffort || this.reasoningEffort;
        const regenerationContent = this.getMessageTextContent(lastUserMessage?.content).trim();
        if (!await this.preflightTurnTicketBudget(session, regenerationContent, {
            signal: options.abortController.signal, modelName: retryModelName,
            reasoningEnabled: retryReasoningEnabled, memoryMode: retryMemoryMode })) return;

        this.reserveAccessAcquisitionHandoff(session);
        this.chatArea?.closeQuickAskWindow?.();

        // Create abort controller for this stream
        const abortController = options.abortController;
        const initialPendingPhase = this.resolvePendingPhaseForSession(session);
        this.setSessionStreamingState(session.id, true, abortController, initialPendingPhase);
        const releaseTurn = holdTurn(session.id);

        // Pause auto-scroll for streaming (set immediately)
        this.isAutoScrollPaused = true;

        // Reposition the prompt while the regenerated response streams.
        if (lastUserMessage && lastUserMessage.id) {
            this.startPromptSlideUpEffect(lastUserMessage.id);
        }

        try {
            const shouldAttemptMemoryAugment = lastUserMessage && retryMemoryMode && !options.skipMemoryAugment;
            if (shouldAttemptMemoryAugment) {
                await this.removeLocalOnlyMessagesAfter(session.id, lastUserMessage.id);
                const memoryMessages = await chatDB.getSessionMessages(session.id);
                const conversationText = this.buildConversationText(memoryMessages);
                try {
                    await this.runMemoryAugmentFlow(lastUserMessage.content || '', lastUserMessage, session, {
                        conversationText,
                        memoryMode: retryMemoryMode,
                        signal: abortController.signal
                    });
                } catch (error) {
                    if (error?.isCancelled) {
                        return;
                    }
                    throw error;
                }
                if (abortController.signal.aborted) {
                    return;
                }
            }

            if (this.isCouncilModeActive(session)) {
                return await this.councilController.runRegenerateTurn({
                    session,
                    userMessage: lastUserMessage,
                    searchEnabled: retrySearchEnabled,
                    abortController,
                    initialPendingPhase,
                    preserveLocalOnlyMessages: shouldAttemptMemoryAugment || options.skipMemoryAugment === true
                });
            }

            const typingModelName = retryModelName || this.inferenceService.getDefaultModelName(session);
            const typingId = this.isViewingSession(session.id)
                ? this.showTypingIndicator(typingModelName, initialPendingPhase)
                : null;

            await this.prepareRuntimeTurn(session, abortController.signal);

            // Automatically acquire API key if needed
            const hasTierAccess = this.hasEligibleModelAccess(session, retryModelName, null, true);
            const hasAccessToken = !!this.inferenceService.getAccessToken(session);
            const isAccessExpired = this.inferenceService.isAccessExpired(session);
            const accessLabel = this.inferenceService.getAccessLabel(session);
            if (!hasAccessToken || isAccessExpired || !hasTierAccess) {
                try {
                    if (this.floatingPanel) {
                        this.floatingPanel.showMessage(`Acquiring ${accessLabel}...`, 'info');
                    }
                    await this.acquireAndSetAccess(session, {
                        signal: abortController.signal,
                        modelNameOverride: retryModelName,
                        reasoningEnabled: retryReasoningEnabled,
                        onGranted: () => {
                            this.advancePendingStateAfterAccessGranted(session.id, typingId);
                        }
                    });
                    if (this.floatingPanel) {
                        this.floatingPanel.showMessage(`Successfully acquired ${accessLabel}!`, 'success', 2000);
                    }
                } catch (error) {
                    if (typingId) this.removeTypingIndicator(typingId);
                    if (lastUserMessage?.id) {
                        await this.clearSessionTitleGenerationPending(session.id);
                    }
                    // Stopped by the person (or the chat closed): nothing to report.
                    if (this.isCancelledError(error, abortController.signal)) return;
                    const accessFailure = accessFailureText(error);
                    if (this.floatingPanel) {
                        this.floatingPanel.showMessage(accessFailure, 'error', 5000);
                    }
                    await this.addMessage('assistant', `**Error:** ${accessFailure}`, { isLocalOnly: true }, session);
                    return;
                }
            }

            const startTitleOnAcceptance = this.startOrDeferSessionTitle(session, lastUserMessage?.id);

            // Set current session for network logging
            if (window.networkLogger) {
                window.networkLogger.setCurrentSession(session.id);
            }

            let modelNameToUse = retryModelName;

            let selectedModelEntry = modelNameToUse
                ? this.getModelsForSession(session).find(m => m.name === modelNameToUse)
                : null;

            if (!selectedModelEntry) {
                const fallbackModel = this.getFallbackModelEntry(session);
                if (fallbackModel) {
                    selectedModelEntry = fallbackModel;
                    modelNameToUse = this.normalizeModelName(fallbackModel.name);
                    if (session.model !== modelNameToUse) {
                        session.model = modelNameToUse;
                        await chatDB.saveSession(session);
                        this.renderCurrentModel();
                    }
                }
            }

            if (!modelNameToUse || !selectedModelEntry) {
                console.warn('No available models to send message.');
                await this.addMessage('assistant', 'No models are available right now. Please add a model and try again.', { isLocalOnly: true }, session);
                return;
            }

            const modelIdForRequest = selectedModelEntry.id;

            let streamingMessage = null;
            // How long the model has been thinking, readable from the catch
            // below (the timing variables live inside the attempt).
            let thinkingDuration = () => null;
            let stillWorking = { arm() {}, clear() {}, dispose() {} };
            let streamedContent = '';
            let streamedReasoning = '';
            let firstChunkReceived = false;

            try {
                // Get AI response from inference backend with streaming
                const messages = await chatDB.getSessionMessages(session.id);
                const filteredMessages = messages.filter(msg => !msg.isLocalOnly);
                const sanitizedMessages = this.sanitizeMessagesForApi(await prepareLegacyPdfText(filteredMessages, session, { signal: abortController.signal }));
                const hasScrubberContext = this.hasScrubberContext(filteredMessages);
                let scrubberOriginalPrompt = null;
                let scrubberRedactedPrompt = null;
                for (let i = filteredMessages.length - 1; i >= 0; i--) {
                    if (filteredMessages[i]?.role === 'user') {
                        scrubberOriginalPrompt = filteredMessages[i].scrubber?.original || null;
                        scrubberRedactedPrompt = filteredMessages[i].scrubber?.redacted || null;
                        break;
                    }
                }
                const scrubberMetadata = this.createAssistantScrubberMetadata({
                    originalPrompt: scrubberOriginalPrompt,
                    redactedPrompt: scrubberRedactedPrompt,
                    hasScrubberContext
                });

                // Process messages to include file content from stored metadata
                let processedMessages = this.processMessagesWithFiles(sanitizedMessages, modelIdForRequest, session.id);
                let memoryGenerationAtProcess = this.getMemoryApiOverrideRevision(session.id);

                // Create a placeholder message for streaming
                const streamingMessageId = this.generateId();
                let streamingTokenCount = 0;

                // The placeholder is a pending turn like a send's (local-only,
                // so it never enters model context, shares or memory): saved
                // at once so switching chats finds it, and so a reload before
                // the first chunk shows an interrupted reply with Retry rather
                // than a prompt that looks unanswered. The first chunk clears
                // the marker.
                streamingMessage = {
                    id: streamingMessageId,
                    sessionId: session.id,
                    role: 'assistant',
                    content: '',
                    reasoning: '',
                    timestamp: Date.now(),
                    model: modelNameToUse,
                    tokenCount: null,
                    streamingTokens: 0,
                    streamingReasoning: false,
                    streamingPending: true, // Indicates waiting for first chunk
                    streamingPhase: this.getSessionStreamingState(session.id).phase || initialPendingPhase,
                    scrubber: scrubberMetadata,
                    accessTrace: this.takeAccessTrace(session.id),
                    isLocalOnly: true,
                    pendingTurn: true
                };
                await this.persistPendingTurn(streamingMessage);
                ({
                    processedMessages,
                    memoryGenerationAtProcess
                } = this.refreshProcessedMessagesIfMemoryOverrideChanged(
                    processedMessages,
                    sanitizedMessages,
                    modelIdForRequest,
                    memoryGenerationAtProcess,
                    session.id
                ));

                let lastSaveLength = 0;
                const SAVE_INTERVAL_CHARS = 100;
                let reasoningStartTime = null;
                let reasoningEndTime = null;
                // Thinking is timed from when the stream opens: some providers
                // (Grok) send their reasoning in one burst just before the
                // answer, so timing from the first reasoning event read ~0s.
                let streamOpenedAt = null;
                thinkingDuration = () => (reasoningStartTime ? (reasoningEndTime || Date.now()) - reasoningStartTime : null);
                // Wordless thinking that resumed after part of the answer; the
                // next content settles it again.
                let resumedWithheldThinking = false;

                // Stop settles this reply from the catch block below while a
                // delivery callback can still be inside one of its awaited
                // IndexedDB writes. A callback that starts or resumes after Stop
                // must neither change the reply nor repaint it.
                const turnStopped = () => abortController.signal.aborted;
                stillWorking = this.createStillWorkingSignal(streamingMessage, session.id, turnStopped);

                // Stream the response with token tracking
                const streamResponse = () => this.streamCompletionWithRuntime(
                    processedMessages,
                    modelIdForRequest,
                    session,
                    async (chunk, imageData) => {
                        if (turnStopped()) return;
                        if (chunk) stillWorking.arm();
                        if (imageData?.toolCallPending) {
                            // The model started a chart; its data streams for a
                            // while, so the card shows a placeholder meanwhile.
                            streamingMessage.pendingArtifact = 'chart';
                            if (firstChunkReceived && this.chatArea && this.isViewingSession(session.id)) {
                                this.chatArea.showPendingArtifact(streamingMessageId, 'chart');
                            }
                        }
                        // On first chunk (of any kind), remove typing indicator and append message
                        if (!firstChunkReceived) {
                            firstChunkReceived = true;
                            this.markPendingTurnStarted(streamingMessage);

                            // Clear pending flag now that we have actual content
                            streamingMessage.streamingPending = false;
                            streamingMessage.streamingPhase = null;
                            // Thinking the provider kept to itself ends with the first word of the answer.
                            if (streamingMessage.reasoningWithheld && reasoningStartTime && !reasoningEndTime) {
                                reasoningEndTime = Date.now();
                                streamingMessage.reasoningDuration = reasoningEndTime - reasoningStartTime;
                            }

                            // Handle text content
                            if (chunk) {
                                streamedContent += chunk;
                                streamingMessage.content = streamedContent;
                                streamingMessage.streamingTokens = Math.ceil(streamedContent.length / 4);
                            }

                            // Handle image data
                            if (imageData && imageData.images) {
                                if (!streamingMessage.images) streamingMessage.images = [];
                                this.addImagesWithDedup(streamingMessage.images, imageData.images);
                            }

                            // Save message to DB (always) and append to UI (only if viewing this session)
                            if (chunk || (imageData && imageData.images) || imageData?.toolCallPending) {
                                await chatDB.saveMessage(streamingMessage);
                                if (this.chatArea && this.isViewingSession(session.id)) {
                                    await this.chatArea.appendMessage(streamingMessage);
                                }
                            }
                            return; // Exit after first chunk handling
                        }

                        // Handle subsequent chunks
                        if (chunk) {
                            streamedContent += chunk;
                            // First content after reasoning: the thinking is over, settle its trace.
                            if (!reasoningEndTime && reasoningStartTime && streamedReasoning.length > 0) {
                                reasoningEndTime = Date.now();
                                streamingMessage.streamingReasoning = false;
                                streamingMessage.reasoningDuration = reasoningEndTime - reasoningStartTime;
                                if (this.chatArea && this.isViewingSession(session.id)) {
                                    this.chatArea.settleReasoningDisplay(
                                        streamingMessageId,
                                        streamedReasoning,
                                        reasoningEndTime - reasoningStartTime
                                    );
                                }
                            } else if (resumedWithheldThinking) {
                                this.settleResumedWithheldThinking(streamingMessage, reasoningStartTime, session.id);
                                resumedWithheldThinking = false;
                                reasoningEndTime = Date.now();
                            }
                        }

                        // Handle image data
                        if (imageData && imageData.images) {
                            if (!streamingMessage.images) streamingMessage.images = [];
                            this.addImagesWithDedup(streamingMessage.images, imageData.images);
                            await chatDB.saveMessage(streamingMessage);
                            if (turnStopped()) return;
                            // Only update UI if still viewing the same session
                            if (this.chatArea && this.isViewingSession(session.id)) {
                                this.chatArea.updateStreamingImages(streamingMessageId, streamingMessage.images);
                            }
                        }

                        if (streamedContent.length - lastSaveLength >= SAVE_INTERVAL_CHARS) {
                            streamingMessage.content = streamedContent;
                            streamingMessage.streamingTokens = Math.ceil(streamedContent.length / 4);
                            await chatDB.saveMessage(streamingMessage);
                            lastSaveLength = streamedContent.length;
                        }

                        // Only update UI if still viewing the same session
                        if (turnStopped()) return;
                        if (chunk && this.chatArea && this.isViewingSession(session.id)) {
                            this.chatArea.updateStreamingMessage(streamingMessageId, streamedContent);
                        }
                    },
                    (tokenUpdate) => {
                        if (!tokenUpdate.modelOnly) streamingTokenCount = tokenUpdate.completionTokens || 0;
                        this.updateResponseModel(streamingMessage, tokenUpdate.model,
                            modelIdForRequest, modelNameToUse, session);
                    },
                    [], // No files for regeneration (files are included in processedMessages)
                    retrySearchEnabled, // Reuse the accepted prompt settings
                    abortController,
                    async () => {
                        streamOpenedAt ??= Date.now();
                        startTitleOnAcceptance();
                        this.updateSessionStreamingPhase(session.id, 'stream-open');
                        streamingMessage.streamingPhase = this.getSessionStreamingState(session.id).phase;
                        if (typingId) {
                            this.updateTypingIndicator(typingId, 'stream-open');
                        }
                    },
                    async (reasoningChunk, meta) => {
                        if (turnStopped()) return;
                        stillWorking.clear();
                        // Reasoning the provider withholds: no words to show, so the
                        // pending line says "Thinking..." and the trace is timed from here.
                        if (meta?.withheld) {
                            if (!reasoningStartTime) {
                                reasoningStartTime = streamOpenedAt ?? Date.now();
                                streamingMessage.reasoningWithheld = true;
                                this.updateSessionStreamingPhase(session.id, 'thinking');
                                streamingMessage.streamingPhase = this.getSessionStreamingState(session.id).phase;
                                if (typingId) this.updateTypingIndicator(typingId, 'thinking');
                            }
                            if (firstChunkReceived) {
                                // Thinking again after part of the answer: the trace says so until the answer continues.
                                reasoningEndTime = null;
                                resumedWithheldThinking = this.resumeThinkingDisplay(streamingMessage, streamedReasoning, session.id);
                            }
                            return;
                        }
                        // Handle reasoning trace streaming
                        if (!firstChunkReceived) {
                            firstChunkReceived = true;
                            this.markPendingTurnStarted(streamingMessage);
                            reasoningStartTime = streamOpenedAt ?? Date.now();
                            // Clear pending flag now that we have actual content
                            streamingMessage.streamingPending = false;
                            streamingMessage.streamingPhase = null;
                            streamingMessage.reasoning = reasoningChunk;
                            streamingMessage.streamingReasoning = true;
                            streamedReasoning = reasoningChunk;
                            await chatDB.saveMessage(streamingMessage);
                            // Only update UI if still viewing the same session
                            if (this.chatArea && this.isViewingSession(session.id)) {
                                await this.chatArea.appendMessage(streamingMessage);
                            }
                        } else {
                            streamedReasoning += reasoningChunk;
                            // Thinking after an answer segment (tools): the trace settles again at the next content.
                            reasoningEndTime = null;
                            streamingMessage.reasoning = streamedReasoning;
                            streamingMessage.streamingReasoning = true;
                            reasoningStartTime ??= streamOpenedAt ?? Date.now();
                            // Save reasoning frequently so session switch can restore state
                            await chatDB.saveMessage(streamingMessage);
                        }

                        // Only update UI if still viewing the same session
                        if (turnStopped()) return;
                        if (this.chatArea && this.isViewingSession(session.id)) {
                            this.chatArea.updateStreamingReasoning(streamingMessageId, streamedReasoning);
                        }
                    },
                    retryReasoningEnabled,
                    retryReasoningEffort,
                    streamingMessageId,
                    'response',
                    this.getClientToolOptions(selectedModelEntry)
                );

                let tokenData;
                try {
                    tokenData = await streamResponse();
                } catch (error) {
                    if (streamOpenedAt !== null || firstChunkReceived || this.pageUnloading
                        || this.isCancelledError(error, abortController.signal) || !this.isAccessCreditExhaustedError(error)) {
                        throw error;
                    }
                    await this.refreshAccessAfterCreditExhaustion(session, {
                        typingId, signal: abortController.signal,
                        modelNameOverride: modelNameToUse, reasoningEnabled: retryReasoningEnabled
                    });
                    this.throwIfAborted(abortController.signal);
                    if (this.pageUnloading) return;
                    streamingMessage.accessTrace = this.takeAccessTrace(session.id);
                    tokenData = await streamResponse();
                }

                // Save the final message content with token data, reasoning, and citations
                stillWorking.dispose();
                this.markPendingTurnStarted(streamingMessage);
                streamingMessage.content = streamedContent;
                const clientToolResult = this.applyClientToolResult(streamingMessage, tokenData);
                if (clientToolResult.hasVisibleOutput && !firstChunkReceived) {
                    firstChunkReceived = true;
                    streamingMessage.streamingPending = false;
                    streamingMessage.streamingPhase = null;
                    if (this.chatArea && this.isViewingSession(session.id)) {
                        await this.chatArea.appendMessage(streamingMessage);
                    }
                }
                if (streamingMessage.scrubber) {
                    streamingMessage.scrubber.redactedResponse = streamingMessage.content;
                }
                const rawReasoning = tokenData.reasoning || streamedReasoning || null;
                // Parse and save the cleaned reasoning
                streamingMessage.reasoning = rawReasoning ? parseReasoningContent(rawReasoning) : null;
                streamingMessage.tokenCount = tokenData.totalTokens || tokenData.completionTokens || streamingTokenCount;
                streamingMessage.finishReason = tokenData.finishReason || null;
                await this.recordRuntimeUsage(session, streamingMessage, tokenData);
                this.updateResponseModel(streamingMessage, tokenData.model,
                    modelIdForRequest, modelNameToUse, session);
                streamingMessage.streamingTokens = null;
                streamingMessage.streamingReasoning = false;
                streamingMessage.streamingPending = false;
                streamingMessage.citations = tokenData.citations || null;

                // Calculate reasoning duration if reasoning was used
                if ((streamingMessage.reasoning || streamingMessage.reasoningWithheld) && reasoningStartTime) {
                    streamingMessage.reasoningDuration = (reasoningEndTime || Date.now()) - reasoningStartTime;
                }

                await chatDB.saveMessage(streamingMessage);
                if (this.isViewingSession(session.id)) this.announceChatOperation('Response complete.');
                // The reply is on disk. Search indexing is bookkeeping, not part
                // of the reply: it runs in the background so it can neither keep
                // the composer waiting nor turn a finished reply into an error.
                this.refreshSessionSearchTextInBackground(session);

                // Derive citation metadata locally and update UI.
                if (streamingMessage.citations && streamingMessage.citations.length > 0) {
                    this.enrichCitationsAndUpdateUI(streamingMessage);
                }

                // Only update UI if still viewing the same session
                if (this.chatArea && this.isViewingSession(session.id)) {
                    // Re-render the completed message so partial streaming markdown/citation DOM
                    // is replaced by the final render pipeline.
                    if (reasoningStartTime) {
                        this.chatArea.settleThinkingHeader(streamingMessage.id, streamingMessage.reasoningDuration);
                    }
                    await this.chatArea.finalizeStreamingMessage(streamingMessage);
                    // Finalize reasoning display with markdown processing and timing
                    if (streamingMessage.reasoning) {
                        this.chatArea.finalizeReasoningDisplay(streamingMessageId, streamingMessage.reasoning, streamingMessage.reasoningDuration);
                    }
                }

                // Pre-cache scrubber restoration in background (if applicable)
                if (streamingMessage.scrubber?.canRestore) {
                    this.preCacheScrubberRestore(streamingMessage);
                }

                this.triggerPostTurnMemoryExtraction(session);
                return { completed: Boolean(streamingMessage.content?.trim() || streamingMessage.images?.length || streamingMessage.artifacts?.length) };

            } catch (error) {
                console.error('Error getting AI response:', error);
                stillWorking.dispose();
                if (typingId) this.removeTypingIndicator(typingId);

                if (this.isCancelledError(error, abortController.signal)) {
                    // If cancelled before first chunk, delete the placeholder message
                    if (streamingMessage && !firstChunkReceived) {
                        await chatDB.deleteMessage(streamingMessage.id);
                        // Remove from UI if viewing this session
                        if (this.isViewingSession(session.id)) {
                            const messageEl = document.querySelector(`[data-message-id="${streamingMessage.id}"]`);
                            if (messageEl) {
                                messageEl.remove();
                            }
                        }
                    }
                    if (streamingMessage && firstChunkReceived) {
                        if (streamedContent.trim() || streamedReasoning.trim() || streamingMessage.images?.length) {
                            const interruptedThinkingDuration = thinkingDuration();
                            if (interruptedThinkingDuration !== null) {
                                streamingMessage.reasoningDuration = interruptedThinkingDuration;
                            }
                            this.preserveInterruptedResponse(streamingMessage, streamedContent, streamedReasoning);
                            streamingMessage.streamingPending = false;
                            await chatDB.saveMessage(streamingMessage);
                            // Only update UI if still viewing the same session
                            if (this.chatArea && this.isViewingSession(session.id)) {
                                await this.chatArea.finalizeStreamingMessage(streamingMessage);
                                // Finalize reasoning display with markdown processing
                                if (streamingMessage.reasoning) {
                                    this.chatArea.finalizeReasoningDisplay(streamingMessage.id, streamingMessage.reasoning, streamingMessage.reasoningDuration);
                                }
                            }
                        } else {
                            await chatDB.deleteMessage(streamingMessage.id);
                            // Only remove from UI if still viewing the same session
                            if (this.isViewingSession(session.id)) {
                                const messageEl = document.querySelector(`[data-message-id="${streamingMessage.id}"]`);
                                if (messageEl) {
                                    messageEl.remove();
                                }
                            }
                        }
                    }
                } else {
                    // A busy provider reads the same as on a first send.
                    const hadPartial = Boolean(streamedContent?.trim() || streamedReasoning?.trim() || streamingMessage?.images?.length);
                    if (firstChunkReceived && streamingMessage) {
                        this.preserveInterruptedResponse(streamingMessage, streamedContent, streamedReasoning,
                            transientFailureReply(error, { hadPartial })
                                || `**Response interrupted:** ${getErrorMessage(error, 'Please retry.')}`);
                        await chatDB.saveMessage(streamingMessage);
                        // Only update UI if still viewing the same session
                        if (this.chatArea && this.isViewingSession(session.id)) {
                            await this.chatArea.finalizeStreamingMessage(streamingMessage);
                        }
                    } else {
                        // Error before first chunk - delete placeholder and show error
                        if (streamingMessage) {
                            await chatDB.deleteMessage(streamingMessage.id);
                            // Remove from UI if viewing this session
                            if (this.isViewingSession(session.id)) {
                                const messageEl = document.querySelector(`[data-message-id="${streamingMessage.id}"]`);
                                if (messageEl) {
                                    messageEl.remove();
                                }
                            }
                        }
                        await this.addMessage('assistant', transientFailureReply(error)
                            || `**Error:** ${getErrorMessage(error, 'The response failed. Please retry.')}`, { isLocalOnly: true }, session);
                    }
                }
            }
        } finally {
            this.clearMemoryApiOverrideContent(session.id);
            releaseTurn();
            this.setSessionStreamingState(session.id, false, null);
            // Reset auto-scroll state and hide button
            this.isAutoScrollPaused = false;
            this.updateScrollButtonVisibility();
            requestAnimationFrame(() => {
                if (this.isViewingSession(session.id)) this.focusMessageInput();
            });
        }
    }

    async regenerateCouncilLane(messageId, laneId, options = {}) {
        const session = this.getCurrentSession();
        if (!session || !messageId || !laneId) return;
        if (!this.supportsFeature('council', session)) {
            this.showToast?.(this.getFeatureUnavailableReason('council', session), 'info');
            return;
        }
        const operation = this.beginFeatureOperation('council', session);
        if (!operation) return;
        const mutation = this.beginSessionMutation(session.id, { exclusive: true });
        if (!mutation) { this.finishFeatureOperation(operation); return; }
        try {
        const streamingState = this.getSessionStreamingState(session.id);
        if (streamingState.isStreaming) return;
        const messages = await chatDB.getSessionMessages(session.id);
        if (operation.signal.aborted || this.isSessionDeleted(session.id)) return;
        const messageIndex = messages.findIndex(m => m.id === messageId);
        if (messageIndex === -1) return;

        const assistantMessage = messages[messageIndex];
        if (assistantMessage?.role !== 'assistant' || !Array.isArray(assistantMessage?.council?.stage1)) return;
        if (assistantMessage.council.synthesis) {
            this.showToast?.('Per-model regenerate is available in Parallel mode before Council review.');
            return;
        }
        const stageEntry = this.findCouncilStageEntryByLane(assistantMessage, laneId);
        if (!stageEntry?.response) return;

        const userMessage = [...messages.slice(0, messageIndex)].reverse().find(m => m.role === 'user');
        if (!userMessage) return;
        const entry = this.councilController.resolveEntryForStage1Entry(
            session, stageEntry, this.councilController.resolveModelEntries(session));
        if (!entry?.id) return;
        const privacyError = await this.checkZeroDataRetentionForSend({
            sessionId: session.id, model: entry.id, inferenceBackend: session.inferenceBackend, singleModel: true
        }).catch(error => error);
        if (operation.signal.aborted || this.isSessionDeleted(session.id)) return;
        if (privacyError) {
            this.showToast(privacyError.message, 'error', 6000);
            return;
        }
        if (!options.skipMemoryAugment) this.clearMemoryApiOverrideContent(session.id);

        if (session.importedFrom) {
            await this.markImportedSessionAsForked(session);
            if (this.isViewingSession(session.id)) this.updateUrlWithSession(session.id);
        }

        this.reserveAccessAcquisitionHandoff(session);
        this.chatArea?.closeQuickAskWindow?.();

        const regenerationContent = options.skipMemoryAugment
            ? ''
            : this.getMessageTextContent(userMessage.content).trim();
        if (!await this.preflightTurnTicketBudget(session, regenerationContent, {
            councilStageEntry: stageEntry, signal: operation.signal
        })) return;
        if (operation.signal.aborted || this.isSessionDeleted(session.id)) return;

        const messagesToDelete = messages.slice(messageIndex + 1);
        for (const msg of messagesToDelete) {
            await chatDB.deleteMessage(msg.id);
        }
        const remainingMessages = messages.slice(0, messageIndex + 1);
        await this.recomputeSessionCouncilTranscriptHint?.(session, remainingMessages);
        if (this.chatArea && this.isViewingSession(session.id)) {
            await this.chatArea.render();
        }

        const abortController = operation.controller;
        const initialPendingPhase = this.resolvePendingPhaseForSession(session);
        this.setSessionStreamingState(session.id, true, abortController, initialPendingPhase);
        this.isAutoScrollPaused = true;

        if (userMessage.id) {
            this.startPromptSlideUpEffect(userMessage.id);
        }

        try {
            const shouldAttemptMemoryAugment = userMessage && !options.skipMemoryAugment;
            if (shouldAttemptMemoryAugment) {
                const conversationText = this.buildConversationText(messages.slice(0, messageIndex));
                try {
                    await this.runMemoryAugmentFlow(userMessage.content || '', userMessage, session, {
                        conversationText,
                        signal: abortController.signal
                    });
                } catch (error) {
                    if (error?.isCancelled) {
                        return;
                    }
                    throw error;
                }
                if (abortController.signal.aborted) {
                    return;
                }
            }

            await this.councilController.runRegenerateLaneTurn({
                session,
                assistantMessageId: messageId,
                laneId,
                userMessage,
                searchEnabled: this.searchEnabled,
                abortController,
                initialPendingPhase
            });

            if (this.chatArea && this.isViewingSession(session.id)) {
                await this.chatArea.render();
            }
        } catch (error) {
            if (!this.isCancelledError(error, abortController.signal)) {
                const metadata = buildSafeAccessErrorMetadata(error);
                const safeDetail = [
                    metadata.status ? `HTTP ${metadata.status}` : null,
                    metadata.code
                ].filter(Boolean).join(', ');
                const safeMessage = safeDetail
                    ? `Parallel lane regeneration failed (${safeDetail}).`
                    : 'Parallel lane regeneration failed.';
                console.error('Error regenerating Parallel lane:', metadata);
                if (this.floatingPanel) {
                    this.floatingPanel.showMessage(safeMessage, 'error', 5000);
                }
                if (this.isViewingSession(session.id)) {
                    await this.addMessage('assistant', `**Error:** ${safeMessage}`, { isLocalOnly: true });
                }
            }
        } finally {
            this.clearMemoryApiOverrideContent(session.id);
            this.setSessionStreamingState(session.id, false, null);
            this.isAutoScrollPaused = false;
            this.updateScrollButtonVisibility();
            requestAnimationFrame(() => {
                if (this.isViewingSession(session.id)) this.focusMessageInput();
            });
        }
        } finally {
            this.endSessionMutation(session.id, mutation);
            this.finishFeatureOperation(operation);
        }
    }

    /**
     * Sends a user message and streams the AI response.
     * Handles API key acquisition, model selection, and streaming updates.
     */
    initializeRequestTimings(signal, session, modelName = session?.model) {
        if (!session || !hasRequestTiming(signal)) return;
        try {
            if (this.isCouncilModeActive(session)) {
                for (const entry of this.councilController.resolveModelEntries(session)) requestTiming(signal, entry.laneId, entry.id);
            } else {
                const entry = this.getModelsForSession(session).find(model => model.id === modelName || model.name === modelName);
                requestTiming(signal, 'single', entry?.id);
            }
        } catch { /* Optional timing cannot interfere with preparation. */ }
    }

    initializeZeroDataRetention() {
        zeroDataRetention.configure({
            settingsStore: chatDB,
            // Public list, fetched like the model catalog.
            fetchJson: async url => {
                const { response, data } = await networkProxy.fetchWithRetryJson(
                    url,
                    { method: 'GET', headers: {} },
                    {
                        context: 'Zero data retention providers',
                        maxAttempts: 3,
                        timeoutMs: 15000,
                        proxyConfig: { bypassProxy: true }
                    }
                );
                if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
                return data;
            }
        });
        zeroDataRetention.onChange(() => {
            this.modelPicker?.handleZeroDataRetentionChange?.();
        });
        zeroDataRetention.ensureReady().then(() => zeroDataRetention.ensureCatalog())
            .catch(error => console.warn('Zero data retention initialization failed:', error));
    }

    resolveModelIdForZeroDataRetention(modelName, session = null) {
        if (!modelName) return '';
        const models = session ? this.getModelsForSession(session) : this.state.models;
        const match = (models || []).find(model => model.name === modelName || model.id === modelName);
        return match?.id || modelName;
    }

    /**
     * Refuses a send before any ticket or key is used when Zero data retention
     * is on and a model in this turn has no eligible provider. The request
     * layer enforces the same rule again for every OpenRouter call.
     */
    async checkZeroDataRetentionForSend(submission) {
        if (!zeroDataRetention.isReady()) await zeroDataRetention.ensureReady();
        if (!zeroDataRetention.isEnabled()) return null;
        const session = submission.sessionId ? this.state.sessionsById.get(submission.sessionId) : null;
        const backendId = submission.inferenceBackend || 'openrouter';
        const modelNames = new Set([submission.model || this.getPrimaryModelName?.()].filter(Boolean));
        const fallbackModelName = submission.model || session?.model || this.state.pendingModelName;
        const council = submission.singleModel ? null : session
            ? (this.isCouncilModeActive(session) ? normalizeCouncilConfig(session.councilConfig, fallbackModelName) : null)
            : (this.supportsFeature('council', null)
                ? normalizeCouncilConfig(this.pendingCouncilConfig || this.buildPersistedParallelCouncilConfig(fallbackModelName), fallbackModelName)
                : null);
        if (council?.enabled) {
            council.members.forEach(name => modelNames.add(name));
            // Council can fill a missing secondary or resolve a catalog fallback.
            // Validate the same actual lanes that its execution path will use.
            const candidate = { ...session, model: fallbackModelName,
                responseMode: RESPONSE_MODE_COUNCIL, councilConfig: council, inferenceBackend: backendId };
            const entries = this.councilController?.resolveModelEntries(candidate) || [];
            entries.forEach(entry => modelNames.add(entry.name || entry.id));
            if (council.outputMode === COUNCIL_OUTPUT_SYNTHESIS && council.synthesisModel) {
                modelNames.add(council.synthesisModel);
                const synthesis = this.councilController?.resolveSynthesisEntry(candidate, entries);
                if (synthesis) modelNames.add(synthesis.name || synthesis.id);
            }
        }
        for (const modelName of modelNames) {
            const error = await zeroDataRetention.checkModel(
                this.resolveModelIdForZeroDataRetention(modelName, session), backendId);
            if (error) {
                if (error.reason === 'model') error.message = error.message.replace('This model', modelName);
                return error;
            }
        }
        return null;
    }

    async sendMessage(options = {}) {
        // A dialog owns the page; never send from the composer behind it.
        if (hasOpenModalDialog()) return;
        if (this.sessionSwitchInFlight) return;
        const sessionId = options.sessionId || this.state.currentSessionId;
        if (this.isDeletingAllChats || this.historyDeletionInProgress || this.isSessionDeleted(sessionId)) return;
        if (this.getPendingSend(sessionId)) return;
        const owner = this.exclusiveSessionMutationOwners.get(sessionId);
        if (owner && owner !== options.mutationToken) return;
        // getPendingSend deduplicates the current empty composer by navigation
        // generation, then by session once created. Each submission needs its
        // own key so it cannot reserve a later New Chat until streaming ends.
        const submissionKey = sessionId || Symbol('new-chat');
        if (this.sendSubmissionsInFlight.has(submissionKey)) return;
        // A composer send carries any "Add to chat" annotations ahead of the
        // typed text; sends with explicit content (retry, edit) never do.
        const composerText = options.rawContent ?? this.elements.messageInput.value ?? '';
        const annotations = options.rawContent === undefined && sessionId === this.state.currentSessionId
            ? (this.chatArea?.getComposerAnnotations?.() || { ids: [], annotations: [] })
            : { ids: [], annotations: [] };
        const { content: rawContent, layout: annotationLayout } = buildAnnotatedMessage(annotations.annotations, composerText);
        const files = [...(options.files || this.uploadedFiles)];
        if (!rawContent.trim() && !files.length) return;
        const submission = {
            sessionId,
            inferenceBackend: this.state.sessionsById.get(sessionId)?.inferenceBackend
                || this.inferenceService?.getDefaultBackendId?.(),
            generation: this.sessionNavigationGeneration,
            controller: new AbortController(),
            rawContent,
            composerText,
            annotationIds: annotations.ids,
            annotationSources: annotations.sources,
            annotationLayout,
            files,
            searchEnabled: options.searchEnabled ?? this.searchEnabled,
            reasoningEnabled: options.reasoningEnabled ?? this.reasoningEnabled,
            reasoningEffort: options.reasoningEffort ?? this.reasoningEffort,
            memoryMode: options.memoryMode ?? this.memoryMode,
            memoryFeatureEnabled: this.supportsFeature('memory', this.state.sessionsById.get(sessionId) || null)
                && (options.memoryFeatureEnabled ?? this.memoryFeatureEnabled),
            scrubberPending: this.scrubberPending,
            model: options.modelName || this.state.sessionsById.get(sessionId)?.model || this.state.pendingModelName,
            consumeComposer: options.consumeComposer !== false,
            accepted: false
        };
        const clearPdfIndicator = () => this.removeTypingIndicator(`typing-pdf-${submission.pdfPreview.id}`);
        this.sendSubmissionsInFlight.set(submissionKey, submission);
        try {
            // The rendered transcript already identifies its PDF attachments.
            // Looking them up in storage here would delay the follow-up bubble.
            const pdfFollowUp = sessionId && options.rawContent === undefined &&
                this.elements.messagesContainer?.querySelector?.(':scope > [data-pdf-session]')?.dataset.pdfSession === sessionId;
            if ((pdfFollowUp || files.some(isPdfAttachment)) && this.chatArea && this.isViewingSession(sessionId)) {
                submission.pdfPreview = { id: this.generateId(), role: 'user', model: submission.model,
                    content: rawContent.trim(), annotationLayout, annotationSources: annotations.sources, files: files.map(({ name, type, size }) => ({ name, type, size })) };
                submission.controller.signal.addEventListener('abort', clearPdfIndicator, { once: true });
                if (submission.consumeComposer && options.rawContent === undefined && options.files === undefined) {
                    submission.pdfDraft = this.buildCurrentChatbarState();
                    this.applyChatbarState(null);
                    dismissSubmittedPhoneKeyboard(this.elements.messageInput);
                    this.resetMessageInputLayout({ resetScroll: true });
                }
                await this.showPendingPdfPrompt(sessionId);
            }
            // A restored off preference needs no asynchronous preflight. Keep
            // send/Stop ownership synchronous until captured work starts.
            if (!zeroDataRetention.isReady() || zeroDataRetention.isEnabled()) {
                this.updateInputState();
                const zeroDataRetentionError = await this.checkZeroDataRetentionForSend(submission);
                this.throwIfAborted(submission.controller.signal);
                if (zeroDataRetentionError) {
                    this.showToast(zeroDataRetentionError.message, 'error', 6000);
                    return;
                }
            }
            startRequestTiming(submission.controller.signal, {
                mode: this.runtime?.getMode?.(this.state.sessionsById.get(sessionId)) === 'zkapi' ? 'zkapi' : 'ticket',
                visible: () => document.visibilityState === 'visible' && this.isViewingSession(submission.sessionId)
            });
            this.initializeRequestTimings(submission.controller.signal, this.state.sessionsById.get(sessionId), submission.model);
            this.updateInputState();
            return await this.sendCapturedMessage(submission);
        } catch (error) {
            finishRequestTiming(submission.controller.signal, 'error');
            if (!error?.isCancelled && error?.name !== 'AbortError') {
                this.showToast(error?.message || 'Could not send the message. Please try again.', 'error', 3000);
            }
        } finally {
            finishRequestTiming(submission.controller.signal);
            if (this.sendSubmissionsInFlight.get(submissionKey) === submission) {
                this.sendSubmissionsInFlight.delete(submissionKey);
            }
            if (submission.pdfPreview) {
                submission.controller.signal.removeEventListener('abort', clearPdfIndicator);
                clearPdfIndicator();
            }
            if (submission.pdfDraft && !submission.accepted) this.restorePendingPdfDraft(submission);
            this.updateInputState();
            // A rejected or stopped preflight removes its temporary transcript row.
            // Repaint from storage only if this chat still displays its preview.
            if (submission.pdfPreview && this.isViewingSession(submission.sessionId) &&
                this.elements.messagesContainer.querySelector(`[data-message-id="${submission.pdfPreview.id}"][inert]`)) {
                if (this.activePromptScroll?.messageId === submission.pdfPreview.id) this.detachPromptSlideUpEffect();
                await this.renderMessages();
            }
        }
    }

    restorePendingPdfDraft(submission) {
        const { sessionId, generation, pdfDraft } = submission;
        if (this.isDeletingAllChats || this.historyDeletionInProgress || this.isSessionDeleted(sessionId)) return;
        // A switch selects its target before loading that chat's composer.
        const loadingComposer = this.sessionSwitchInFlight?.targetSessionId === sessionId && Boolean(sessionId);
        const visible = !loadingComposer && this.isViewingSession(sessionId)
            && (sessionId != null || generation === this.sessionNavigationGeneration);
        if (!visible && (!sessionId || !this.state.sessionsById.has(sessionId))) return;
        const current = visible ? this.buildCurrentChatbarState() : this.sessionChatbarStates.get(sessionId);
        const restored = { ...pdfDraft,
            text: [pdfDraft.text, current?.text].filter(Boolean).join('\n\n'),
            uploadedFiles: [...pdfDraft.uploadedFiles, ...(current?.uploadedFiles || [])],
            fileUndoStack: [...pdfDraft.fileUndoStack, ...(current?.fileUndoStack || [])],
            scrubberPending: current?.text ? current.scrubberPending : pdfDraft.scrubberPending };
        if (visible) this.applyChatbarState(restored);
        else this.sessionChatbarStates.set(sessionId, restored);
    }

    async showPendingPdfPrompt(sessionId) {
        const pending = this.getPendingSend(sessionId);
        const preview = pending?.pdfPreview;
        if (!preview || pending.pdfPrepared || pending.controller.signal.aborted ||
            !this.chatArea || !this.isViewingSession(sessionId)) return;
        const container = this.elements.messagesContainer;
        const selector = `[data-message-id="${preview.id}"]`;
        if (!pending.accepted && !container.querySelector(selector)) {
            await this.chatArea.appendMessage(preview, { pendingPdf: true });
            if (!this.isViewingSession(sessionId) || pending.controller.signal.aborted) return;
            const row = container.querySelector(selector);
            if (row && !pending.accepted) {
                row.inert = true;
                this.startPromptSlideUpEffect(preview.id, { persist: false });
            }
        }
        if (container.querySelector(selector) && !container.querySelector(`#typing-pdf-${preview.id}`)) {
            this.showTypingIndicator(preview.model, 'preparing-pdf', preview.id);
        }
    }

    async validateCapturedInput(session, submission, content) {
        const history = await chatDB.getSessionMessages(session.id);
        const model = this.getModelsForSession(session).find(entry => entry.name === submission.model || entry.id === submission.model) || {};
        const messages = [...history.filter(message => !message.isLocalOnly), { role: 'user', content }];
        const original = needsOriginalPdf(messages);
        const prepared = await prepareLegacyPdfText(messages, session, { signal: submission.controller.signal });
        const files = [];
        for (const file of submission.files) {
            const pdfText = !original && isPdfAttachment(file) ? await extractPdfText(file, submission.controller.signal) : null;
            if (pdfText) (prepared.at(-1).files ||= []).push({ name: file.name, detectedType: 'pdf', pdfText });
            else files.push(file);
        }
        validateConversationInput(prepared, model, files, model.id || submission.model);
    }

    async sendCapturedMessage(submission) {
        if (!await this.ensureDatabaseReady()) {
            return;
        }
        this.throwIfAborted(submission.controller.signal);

        // Check if there's content to send
        const rawContent = submission.rawContent;
        const content = rawContent.trim();
        const hasFiles = submission.files.length > 0;
        if (!content && !hasFiles) return;
        this.clearMemoryApiOverrideContent(submission.sessionId);

        // Create session if none exists (first message creates the session)
        if (!submission.sessionId) {
            if (submission.generation !== this.sessionNavigationGeneration) return;
            const created = await this.createSession('New Chat', {
                model: submission.model,
                inferenceBackend: submission.inferenceBackend,
                signal: submission.controller.signal,
                onCreated: session => { submission.sessionId = session.id; }
            });
            // Navigation can abandon creation before a session exists. Never
            // redirect that old prompt to whichever chat is now selected.
            if (!created) return;
            submission.sessionId = created.id;
        }

        this.throwIfAborted(submission.controller.signal);
        const session = this.state.sessionsById.get(submission.sessionId);
        if (!session) return; // Safety check
        this.initializeRequestTimings(submission.controller.signal, session, submission.model);

        // Session creation or a model edit may have changed the group while
        // the initial preflight waited. Recheck the actual lanes before any
        // memory or inference access can spend tickets.
        if (!zeroDataRetention.isReady() || zeroDataRetention.isEnabled()) {
            const privacyError = await this.checkZeroDataRetentionForSend({ ...submission,
                inferenceBackend: session.inferenceBackend || submission.inferenceBackend });
            this.throwIfAborted(submission.controller.signal);
            if (privacyError) throw privacyError;
        }

        // Any local user message on an imported session forks it from upstream updates.
        if (session.importedFrom) {
            await this.markImportedSessionAsForked(session);
            if (this.isViewingSession(session.id)) this.updateUrlWithSession(session.id);
        }

        // Block sending if station is banned (check both state and cached broadcast data)
        const verifier = this.inferenceService.getVerificationAdapter(session);
        const accessInfo = this.inferenceService.getAccessInfo(session);
        const accessId = verifier?.getAccessId?.(accessInfo?.info);
        if (verifier?.supports &&
            accessId &&
            hasUsableVerifierApprovalForAccessInfo(accessInfo?.info)) {
            const stationState = verifier.getAccessState(accessId);
            // Also check cached broadcast data directly
            const isBannedInCache = verifier.isAccessBanned(accessId);

            if (stationState?.banned || isBannedInCache) {
                console.log(`🚫 Station ${accessId} is banned (state: ${stationState?.banned}, cache: ${isBannedInCache})`);
                // Get ban info from state or cache
                const broadcastData = verifier.getLastBroadcastData();
                const bannedInfo = broadcastData?.banned_stations?.find(s => s.station_id === accessId);

                this.showBannedStationWarningModal({
                    stationId: accessId,
                    reason: stationState?.banReason || bannedInfo?.reason || 'Unknown',
                    bannedAt: stationState?.bannedAt || bannedInfo?.banned_at,
                    sessionId: session.id
                });
                return; // Block the message
            }
        }

        // Check if current session is already streaming
        const streamingState = this.getSessionStreamingState(session.id);
        if (streamingState.isStreaming) return;

        await this.validateCapturedInput(session, submission, content);
        this.throwIfAborted(submission.controller.signal);

        // Memory and model access draw from the same wallet. Check the complete
        // turn before either path can consume a ticket, so Memory cannot spend
        // the final ticket and leave the selected model unable to start.
        if (!await this.preflightTurnTicketBudget(session, content, { signal: submission.controller.signal,
            modelName: submission.model, reasoningEnabled: submission.reasoningEnabled,
            memoryMode: submission.memoryMode, memoryFeatureEnabled: submission.memoryFeatureEnabled })) return;
        this.throwIfAborted(submission.controller.signal);

        // Keep the composer at normal reading width while Parallel is being
        // configured. Expand only once a multi-model turn is actually sent,
        // before its prompt and response lanes render.
        await this.activateCouncilLayoutForSubmittedTurn(session);

        this.reserveAccessAcquisitionHandoff(session);
        this.chatArea?.closeQuickAskWindow?.();

        // Create abort controller for this stream
        const abortController = submission.controller;
        const initialPendingPhase = this.resolvePendingPhaseForSession(session);
        this.setSessionStreamingState(session.id, true, abortController, initialPendingPhase);
        // Other tabs painting this chat from storage ask this lock whether the
        // reply is still being written here (turnOwnership.js).
        const releaseTurn = holdTurn(session.id);

        // Store current files and search state before clearing
        const currentFiles = submission.files;
        const searchEnabled = submission.searchEnabled;
        // The turn's assistant row, persisted before any network work (see below).
        let pendingTurn = null;

        try {

            let scrubberOriginalPrompt = null;
            let scrubberRedactedPrompt = null;
            if (submission.scrubberPending && submission.scrubberPending.redacted?.trim() === content) {
                scrubberOriginalPrompt = submission.scrubberPending.original;
                scrubberRedactedPrompt = submission.scrubberPending.redacted;
            }
            if (this.scrubberPending === submission.scrubberPending) this.scrubberPending = null;

            // Add user message with file metadata
            const metadata = { model: submission.model || session.model, extra: {
                reasoningEnabled: submission.reasoningEnabled, reasoningEffort: submission.reasoningEffort,
                memoryMode: Boolean(submission.memoryFeatureEnabled && submission.memoryMode) } };
            if (submission.pdfPreview) metadata.id = submission.pdfPreview.id;
            if (submission.annotationLayout?.length) {
                metadata.extra.annotationLayout = submission.annotationLayout;
                metadata.extra.annotationSources = submission.annotationSources;
            }
            if (hasFiles) {
                // The files' bytes are saved with the message before decoding, so
                // a reload or failed conversion keeps them retryable. Bytes, not
                // File objects: iPhone Safari can refuse to store a picked File.
                metadata.files = submission.pdfPreview?.files ?? currentFiles.map(({ name, type, size }) => ({ name, type, size }));
                metadata.extra.pendingFileObjects = await toStorableFiles(currentFiles);
            }
            if (searchEnabled) {
                metadata.searchEnabled = true;
            }
            // Store scrubber info on user message for toggle functionality
            if (scrubberOriginalPrompt && scrubberRedactedPrompt) {
                metadata.scrubber = {
                    original: scrubberOriginalPrompt,
                    redacted: scrubberRedactedPrompt,
                    showingOriginal: false
                };
            }
            this.isAutoScrollPaused = true;
            this.throwIfAborted(abortController.signal);
            metadata.onPersisted = message => {
                submission.accepted = true;
                submission.messageId = message.id;
                if (this.isViewingSession(session.id)) this.announceChatOperation('Message accepted.');
                if (submission.consumeComposer && submission.annotationIds?.length) {
                    this.chatArea?.clearComposerAnnotations?.(submission.annotationIds, session.id);
                }
                if (submission.consumeComposer && !submission.pdfDraft && this.isViewingSession(session.id)) {
                    if (this.elements.messageInput.value === (submission.composerText ?? rawContent)) {
                        this.elements.messageInput.value = '';
                        dismissSubmittedPhoneKeyboard(this.elements.messageInput);
                    }
                    this.uploadedFiles = this.uploadedFiles.filter(file => !currentFiles.includes(file));
                    this.fileUndoStack = [];
                    this.renderFilePreviews();
                    this.updateFileCountBadge();
                    this.updateInputState();
                    this.resetMessageInputLayout({ resetScroll: true });
                }
            };
            const userMessage = await this.addMessage('user', content || '', metadata, session);
            submission.accepted = Boolean(userMessage);
            if (userMessage?.id) {
                emitDesktopEvent('oa-desktop:user-message-added', {
                    sessionId: session.id,
                    messageId: userMessage.id
                });
            }

            // Position the saved prompt before attachment conversion can wait
            // on PDF.js. A visible preview already started the same movement.
            if (userMessage?.id && this.isViewingSession(session.id)) {
                if (submission.pdfPreview && this.activePromptScroll?.messageId === userMessage.id) {
                    this.setPromptSlideUpAnchor(session.id, userMessage.id);
                } else {
                    this.startPromptSlideUpEffect(userMessage.id);
                }
            }

            if (hasFiles) await this.ensureMessageFileMetadata(userMessage, currentFiles);
            if (submission.pdfPreview) {
                submission.pdfPrepared = true;
                if (this.isViewingSession(session.id)) this.updateInputState();
            }
            this.throwIfAborted(abortController.signal);

            if (submission.memoryFeatureEnabled && submission.memoryMode && content && userMessage) {
                const memoryMessages = await chatDB.getSessionMessages(session.id);
                const conversationText = this.buildConversationText(memoryMessages);
                try {
                    await this.runMemoryAugmentFlow(content, userMessage, session, {
                        conversationText,
                        memoryMode: submission.memoryMode,
                        memoryFeatureEnabled: submission.memoryFeatureEnabled,
                        signal: abortController.signal
                    });
                } catch (error) {
                    if (error?.isCancelled) {
                        return;
                    }
                    throw error;
                }
                if (abortController.signal.aborted) {
                    return;
                }
            }

            if (this.isCouncilModeActive(session)) {
                await this.councilController.runSendTurn({
                    session,
                    userMessage,
                    searchEnabled,
                    abortController,
                    initialPendingPhase,
                    scrubberOriginalPrompt,
                    scrubberRedactedPrompt
                });
                return;
            }

            const typingModelName = this.normalizeModelName(submission.model || session.model) || submission.model || session.model || this.inferenceService.getDefaultModelName(session);
            let typingId = this.isViewingSession(session.id)
                ? this.showTypingIndicator(typingModelName, initialPendingPhase, submission.pdfPreview?.id)
                : null;

            // Persist the turn before any key request or network work. Local-only
            // (never model context, shares or memory), it only exists so that a
            // reload before the first chunk shows an interrupted reply with Retry
            // instead of a user message that looks unanswered. The streaming
            // message below reuses its id; the first chunk clears the marker.
            pendingTurn = {
                id: this.generateId(),
                sessionId: session.id,
                role: 'assistant',
                content: '',
                reasoning: '',
                timestamp: Date.now(),
                model: typingModelName,
                tokenCount: null,
                streamingTokens: 0,
                streamingReasoning: false,
                streamingPending: true,
                streamingPhase: initialPendingPhase,
                isLocalOnly: true,
                pendingTurn: true
            };
            await this.persistPendingTurn(pendingTurn);

            await this.prepareRuntimeTurn(session, abortController.signal);

            // Automatically acquire API key if needed
            const hasTierAccess = this.hasEligibleModelAccess(session, submission.model, null, true);
            const hasAccessToken = !!this.inferenceService.getAccessToken(session);
            const isAccessExpired = this.inferenceService.isAccessExpired(session);
            const accessLabel = this.inferenceService.getAccessLabel(session);
            if (!hasAccessToken || isAccessExpired || !hasTierAccess) {
                try {
                    if (this.floatingPanel) {
                        this.floatingPanel.showMessage(`Acquiring ${accessLabel}...`, 'info');
                    }
                    await this.acquireAndSetAccess(session, {
                        signal: abortController.signal,
                        modelNameOverride: submission.model,
                        reasoningEnabled: submission.reasoningEnabled,
                        onGranted: () => {
                            this.advancePendingStateAfterAccessGranted(session.id, typingId);
                        }
                    });
                    if (this.floatingPanel) {
                        this.floatingPanel.showMessage(`${accessLabel} ready`, 'success', 2000);
                    }
                } catch (error) {
                    if (typingId) this.removeTypingIndicator(typingId);
                    if (this.pageUnloading === true) return;
                    if (userMessage?.id) {
                        await this.clearSessionTitleGenerationPending(session.id);
                    }
                    if (error?.code === 'TICKET_SHORTAGE') {
                        // The offers are open (or a reload did not land). The
                        // prompt stays; its reply is interrupted with Retry.
                        await this.keepPendingTurnForTicketShortage(pendingTurn, error, session);
                        return;
                    }
                    await this.discardPendingTurn(pendingTurn);
                    // Stopped by the person (or the chat closed): nothing to report.
                    if (this.isCancelledError(error, abortController.signal)) return;
                    const accessFailure = accessFailureText(error);
                    if (this.floatingPanel) {
                        this.floatingPanel.showMessage(accessFailure, 'error', 5000);
                    }
                    await this.addMessage('assistant', `**Error:** ${accessFailure}`, { isLocalOnly: true }, session);
                    return; // Return early if key acquisition fails
                }
            }

            const startTitleOnAcceptance = this.startOrDeferSessionTitle(session, userMessage?.id);

            // Set current session for network logging
            if (window.networkLogger) {
                window.networkLogger.setCurrentSession(session.id);
            }

            let modelNameToUse = this.normalizeModelName(submission.model || session.model, session);
            if (!submission.model && modelNameToUse !== session.model) {
                session.model = modelNameToUse;
                await chatDB.saveSession(session);
            }

            let selectedModelEntry = modelNameToUse
                ? this.getModelsForSession(session).find(m => m.name === modelNameToUse)
                : null;

            if (!selectedModelEntry) {
                const fallbackModel = this.getFallbackModelEntry(session);
                if (fallbackModel) {
                    selectedModelEntry = fallbackModel;
                    modelNameToUse = this.normalizeModelName(fallbackModel.name);
                    if (session.model !== modelNameToUse) {
                        session.model = modelNameToUse;
                        await chatDB.saveSession(session);
                        this.renderCurrentModel();
                    }
                }
            }

            if (!modelNameToUse || !selectedModelEntry) {
                console.warn('No available models to send message.');
                await this.discardPendingTurn(pendingTurn);
                await this.addMessage('assistant', 'No models are available right now. Please add a model and try again.', { isLocalOnly: true }, session);
                return; // Return early
            }

            const modelIdForRequest = selectedModelEntry.id;

            // Declare variables outside try block so they're accessible in catch
            let streamingMessage = null;
            // How long the model has been thinking, readable from the catch
            // below (the timing variables live inside the attempt).
            let thinkingDuration = () => null;
            let stillWorking = { arm() {}, clear() {}, dispose() {} };
            let firstChunkReceived = false;
            let streamedContent = '';
            let streamedReasoning = '';

            // Retry configuration for transient errors
            const MAX_RETRIES = 2;
            let retryCount = 0;
            let accessRefreshAttempted = false;

            // Helper to check if error is retryable (only before streaming starts)
            const isRetryableError = isRetryableInferenceError;

            retryLoop: while (retryCount <= MAX_RETRIES) {
            try {
                // Get AI response from inference backend with streaming
                const messages = await chatDB.getSessionMessages(session.id);
                const filteredMessages = messages.filter(msg => !msg.isLocalOnly);
                const sanitizedMessages = this.sanitizeMessagesForApi(await prepareLegacyPdfText(filteredMessages, session, { signal: abortController.signal }));
                const hasScrubberContext = this.hasScrubberContext(filteredMessages);
                const scrubberMetadata = this.createAssistantScrubberMetadata({
                    originalPrompt: scrubberOriginalPrompt,
                    redactedPrompt: scrubberRedactedPrompt,
                    hasScrubberContext
                });

                // Process messages to include file content from stored metadata
                let processedMessages = this.processMessagesWithFiles(sanitizedMessages, modelIdForRequest, session.id);
                let memoryGenerationAtProcess = this.getMemoryApiOverrideRevision(session.id);

                // Create a placeholder message for streaming (the pending turn's row)
                const streamingMessageId = pendingTurn.id;
                streamedContent = '';
                streamedReasoning = '';
                let streamingTokenCount = 0;

                // Prepare the assistant message. It is persisted at once as a
                // pending turn (local-only, so it never enters model context,
                // shares or memory): a reload before the first chunk then shows
                // an interrupted reply with Retry instead of a user message
                // that looks unanswered. The first chunk clears the marker.
                streamingMessage = Object.assign(pendingTurn, {
                    id: streamingMessageId,
                    sessionId: session.id,
                    role: 'assistant',
                    content: '',
                    reasoning: '',
                    timestamp: Date.now(),
                    model: modelNameToUse,
                    tokenCount: null,
                    streamingTokens: 0,
                    streamingReasoning: false,
                    streamingPending: true,
                    streamingPhase: this.getSessionStreamingState(session.id).phase || initialPendingPhase,
                    scrubber: scrubberMetadata,
                    accessTrace: this.takeAccessTrace(session.id),
                    isLocalOnly: true,
                    pendingTurn: true
                });
                await this.persistPendingTurn(streamingMessage);

                // Track progress for periodic saves
                let lastSaveLength = 0;
                const SAVE_INTERVAL_CHARS = 100; // Save every 100 characters
                firstChunkReceived = false;
                let firstContentChunk = true; // Track when content starts (after reasoning)
                let reasoningStartTime = null;
                let reasoningEndTime = null;
                // Thinking is timed from when the stream opens: some providers
                // (Grok) send their reasoning in one burst just before the
                // answer, so timing from the first reasoning event read ~0s.
                let streamOpenedAt = null;
                thinkingDuration = () => (reasoningStartTime ? (reasoningEndTime || Date.now()) - reasoningStartTime : null);
                // Wordless thinking that resumed after part of the answer; the
                // next content settles it again.
                let resumedWithheldThinking = false;
                ({
                    processedMessages,
                    memoryGenerationAtProcess
                } = this.refreshProcessedMessagesIfMemoryOverrideChanged(
                    processedMessages,
                    sanitizedMessages,
                    modelIdForRequest,
                    memoryGenerationAtProcess,
                    session.id
                ));

                // Stop settles this reply from the catch block below while a
                // delivery callback can still be inside one of its awaited
                // IndexedDB writes. A callback that starts or resumes after Stop
                // must neither change the reply nor repaint it.
                const turnStopped = () => abortController.signal.aborted;
                stillWorking = this.createStillWorkingSignal(streamingMessage, session.id, turnStopped);

                // Stream the response with token tracking
                const tokenData = await this.streamCompletionWithRuntime(
                    processedMessages,
                    modelIdForRequest,
                    session,
                    async (chunk, imageData) => {
                        if (turnStopped()) return;
                        if (chunk) stillWorking.arm();
                        if (imageData?.toolCallPending) {
                            // The model started a chart; its data streams for a
                            // while, so the card shows a placeholder meanwhile.
                            streamingMessage.pendingArtifact = 'chart';
                            if (firstChunkReceived && this.chatArea && this.isViewingSession(session.id)) {
                                this.chatArea.showPendingArtifact(streamingMessageId, 'chart');
                            }
                        }
                        // On first chunk (of any kind), remove typing indicator and append message
                        if (!firstChunkReceived) {
                            firstChunkReceived = true;
                            this.markPendingTurnStarted(streamingMessage);
                            streamingMessage.streamingPending = false;
                            streamingMessage.streamingPhase = null;
                            // Thinking the provider kept to itself ends with the first word of the answer.
                            if (streamingMessage.reasoningWithheld && reasoningStartTime && !reasoningEndTime) {
                                reasoningEndTime = Date.now();
                                streamingMessage.reasoningDuration = reasoningEndTime - reasoningStartTime;
                            }

                            // Handle text content
                            if (chunk) {
                                streamedContent += chunk;
                                streamingMessage.content = streamedContent;
                                streamingMessage.streamingTokens = Math.ceil(streamedContent.length / 4);

                                // If reasoning happened before content, finalize reasoning display now
                                if (reasoningStartTime && streamedReasoning.length > 0) {
                                    reasoningEndTime = Date.now();
                                    const reasoningDuration = reasoningEndTime - reasoningStartTime;
                                    streamingMessage.streamingReasoning = false;
                                    streamingMessage.reasoningDuration = reasoningDuration;

                                    // Settle the trace now: the answer has begun, so the thinking is over.
                                    if (this.chatArea && this.isViewingSession(session.id)) {
                                        this.chatArea.settleReasoningDisplay(
                                            streamingMessageId,
                                            streamedReasoning,
                                            reasoningDuration
                                        );
                                    }
                                    firstContentChunk = false; // Mark that we've handled the transition
                                } else if (streamingMessage.reasoningWithheld && reasoningStartTime) {
                                    firstContentChunk = false;
                                }
                            }

                            // Handle image data
                            if (imageData && imageData.images) {
                                if (!streamingMessage.images) streamingMessage.images = [];
                                this.addImagesWithDedup(streamingMessage.images, imageData.images);
                            }

                            // Save message to DB (always) and append to UI (only if viewing this session)
                            if (chunk || (imageData && imageData.images) || imageData?.toolCallPending) {
                                await chatDB.saveMessage(streamingMessage);
                                if (this.chatArea && this.isViewingSession(session.id)) {
                                    await this.chatArea.appendMessage(streamingMessage);
                                }
                            }
                            return; // Exit after first chunk handling
                        }

                        // Handle subsequent chunks
                        if (chunk) {
                            streamedContent += chunk;

                            // If this is the first content chunk after reasoning, finalize reasoning display
                            if (firstContentChunk && reasoningStartTime && streamedReasoning.length > 0) {
                                firstContentChunk = false;
                                reasoningEndTime = Date.now();
                                const reasoningDuration = reasoningEndTime - reasoningStartTime;
                                streamingMessage.streamingReasoning = false;
                                streamingMessage.reasoningDuration = reasoningDuration;

                                // Settle the trace now: the answer has begun, so the thinking is over.
                                if (this.chatArea && this.isViewingSession(session.id)) {
                                    this.chatArea.settleReasoningDisplay(
                                        streamingMessageId,
                                        streamedReasoning,
                                        reasoningDuration
                                    );
                                }
                            } else if (resumedWithheldThinking) {
                                this.settleResumedWithheldThinking(streamingMessage, reasoningStartTime, session.id);
                                resumedWithheldThinking = false;
                                firstContentChunk = false;
                                reasoningEndTime = Date.now();
                            }
                        }

                        if (imageData && imageData.images) {
                            if (!streamingMessage.images) streamingMessage.images = [];
                            this.addImagesWithDedup(streamingMessage.images, imageData.images);
                            await chatDB.saveMessage(streamingMessage);
                            if (turnStopped()) return;
                            // Only update UI if still viewing the same session
                            if (this.chatArea && this.isViewingSession(session.id)) {
                                this.chatArea.updateStreamingImages(streamingMessageId, streamingMessage.images);
                            }
                        }

                        // Periodically save partial content
                        if (chunk && streamedContent.length - lastSaveLength >= SAVE_INTERVAL_CHARS) {
                            streamingMessage.content = streamedContent;
                            streamingMessage.streamingTokens = Math.ceil(streamedContent.length / 4);
                            await chatDB.saveMessage(streamingMessage);
                            lastSaveLength = streamedContent.length;
                        }

                        // Update UI with new content (only if viewing this session)
                        if (turnStopped()) return;
                        if (chunk && this.chatArea && this.isViewingSession(session.id)) {
                            this.chatArea.updateStreamingMessage(streamingMessageId, streamedContent);
                        }
                    },
                    (tokenUpdate) => {
                        if (!tokenUpdate.modelOnly) streamingTokenCount = tokenUpdate.completionTokens || 0;
                        this.updateResponseModel(streamingMessage, tokenUpdate.model,
                            modelIdForRequest, modelNameToUse, session);
                    },
                    [], // Files are now included in processedMessages, not passed separately
                    searchEnabled,
                    abortController,
                    async () => {
                        streamOpenedAt ??= Date.now();
                        startTitleOnAcceptance();
                        this.updateSessionStreamingPhase(session.id, 'stream-open');
                        streamingMessage.streamingPhase = this.getSessionStreamingState(session.id).phase;
                        if (typingId) {
                            this.updateTypingIndicator(typingId, 'stream-open');
                        }
                    },
                    async (reasoningChunk, meta) => {
                        if (turnStopped()) return;
                        stillWorking.clear();
                        // Reasoning the provider withholds: no words to show, so the
                        // pending line says "Thinking..." and the trace is timed from here.
                        if (meta?.withheld) {
                            if (!reasoningStartTime) {
                                reasoningStartTime = streamOpenedAt ?? Date.now();
                                streamingMessage.reasoningWithheld = true;
                                this.updateSessionStreamingPhase(session.id, 'thinking');
                                streamingMessage.streamingPhase = this.getSessionStreamingState(session.id).phase;
                                if (typingId) this.updateTypingIndicator(typingId, 'thinking');
                            }
                            if (firstChunkReceived) {
                                // Thinking again after part of the answer: the trace says so until the answer continues.
                                reasoningEndTime = null;
                                firstContentChunk = true;
                                resumedWithheldThinking = this.resumeThinkingDisplay(streamingMessage, streamedReasoning, session.id);
                            }
                            return;
                        }
                        // Handle reasoning trace streaming
                        if (!firstChunkReceived) {
                            firstChunkReceived = true;
                            this.markPendingTurnStarted(streamingMessage);
                            reasoningStartTime = streamOpenedAt ?? Date.now();
                            streamingMessage.streamingPending = false;
                            streamingMessage.streamingPhase = null;
                            streamingMessage.reasoning = reasoningChunk;
                            streamingMessage.streamingReasoning = true;
                            streamedReasoning = reasoningChunk;
                            await chatDB.saveMessage(streamingMessage);
                            // Only update UI if still viewing the same session
                            if (this.chatArea && this.isViewingSession(session.id)) {
                                await this.chatArea.appendMessage(streamingMessage);
                            }
                        } else {
                            streamedReasoning += reasoningChunk;
                            // Thinking after an answer segment (tools): the trace settles again at the next content.
                            firstContentChunk = true;
                            reasoningEndTime = null;
                            streamingMessage.reasoning = streamedReasoning;
                            streamingMessage.streamingReasoning = true;
                            reasoningStartTime ??= streamOpenedAt ?? Date.now();
                        }

                        // Update UI with new reasoning content (only if viewing this session)
                        if (turnStopped()) return;
                        if (this.chatArea && this.isViewingSession(session.id)) {
                            this.chatArea.updateStreamingReasoning(streamingMessageId, streamedReasoning);
                        }
                    },
                    submission.reasoningEnabled,
                    submission.reasoningEffort,
                    streamingMessageId,
                    'response',
                    this.getClientToolOptions(selectedModelEntry)
                );

                // Save the final message content with token data, reasoning, and citations
                stillWorking.dispose();
                this.markPendingTurnStarted(streamingMessage);
                streamingMessage.content = streamedContent;
                const clientToolResult = this.applyClientToolResult(streamingMessage, tokenData);
                if (clientToolResult.hasVisibleOutput && !firstChunkReceived) {
                    firstChunkReceived = true;
                    streamingMessage.streamingPending = false;
                    streamingMessage.streamingPhase = null;
                    if (this.chatArea && this.isViewingSession(session.id)) {
                        await this.chatArea.appendMessage(streamingMessage);
                    }
                }
                if (streamingMessage.scrubber) {
                    streamingMessage.scrubber.redactedResponse = streamingMessage.content;
                }
                const rawReasoning = tokenData.reasoning || streamedReasoning || null;
                // Parse and save the cleaned reasoning
                streamingMessage.reasoning = rawReasoning ? parseReasoningContent(rawReasoning) : null;
                streamingMessage.tokenCount = tokenData.completionTokens || streamingTokenCount;
                streamingMessage.finishReason = tokenData.finishReason || null;
                await this.recordRuntimeUsage(session, streamingMessage, tokenData);
                this.updateResponseModel(streamingMessage, tokenData.model,
                    modelIdForRequest, modelNameToUse, session);
                streamingMessage.streamingPending = false;
                streamingMessage.streamingPhase = null;
                streamingMessage.streamingTokens = null; // Clear streaming tokens after completion
                streamingMessage.streamingReasoning = false; // Clear streaming reasoning flag
                streamingMessage.citations = tokenData.citations || null;

                // Calculate reasoning duration if reasoning was used
                if ((streamingMessage.reasoning || streamingMessage.reasoningWithheld) && reasoningStartTime) {
                    // Use already-calculated end time if available, otherwise calculate now
                    const finalReasoningEndTime = reasoningEndTime || Date.now();
                    streamingMessage.reasoningDuration = finalReasoningEndTime - reasoningStartTime;
                }

                await chatDB.saveMessage(streamingMessage);
                if (this.isViewingSession(session.id)) this.announceChatOperation('Response complete.');
                // The reply is on disk. Search indexing is bookkeeping, not part
                // of the reply: it runs in the background so it can neither keep
                // the composer waiting nor turn a finished reply into an error.
                this.refreshSessionSearchTextInBackground(session);

                // Derive citation metadata locally and update UI.
                if (streamingMessage.citations && streamingMessage.citations.length > 0) {
                    this.enrichCitationsAndUpdateUI(streamingMessage);
                }

                // Re-render the message to finalize its state (only if viewing this session)
                if (this.chatArea && this.isViewingSession(session.id)) {
                    if (reasoningStartTime) {
                        this.chatArea.settleThinkingHeader(streamingMessage.id, streamingMessage.reasoningDuration);
                    }
                    await this.chatArea.finalizeStreamingMessage(streamingMessage);
                    // Finalize reasoning display with markdown processing and timing
                    if (streamingMessage.reasoning) {
                        this.chatArea.finalizeReasoningDisplay(streamingMessage.id, streamingMessage.reasoning, streamingMessage.reasoningDuration);
                    }
                }

                // Pre-cache scrubber restoration in background (if applicable)
                if (streamingMessage.scrubber?.canRestore) {
                    this.preCacheScrubberRestore(streamingMessage);
                }

                this.triggerPostTurnMemoryExtraction(session);

                break retryLoop; // Success - exit retry loop

            } catch (error) {
                console.error('Error getting AI response:', error);
                stillWorking.dispose();
                if (typingId) this.removeTypingIndicator(typingId);
                // A turn that never produced a chunk leaves no pending row
                // behind; the branches below persist the outcome themselves.
                if (streamingMessage && !firstChunkReceived) await this.discardPendingTurn(streamingMessage);
                // The page is going away: no retries, no error rows, nothing
                // else to persist over the pending turn the next load shows.
                if (this.pageUnloading === true) break retryLoop;

                // Check if error was due to cancellation
                if (error?.isCancelled) {
                    // Keep the partial message if there's content, otherwise remove it
                    if (streamingMessage && firstChunkReceived) {
                        if (streamedContent.trim() || streamedReasoning.trim() || streamingMessage.images?.length) {
                            // Save the partial content with a note
                            const interruptedThinkingDuration = thinkingDuration();
                            if (interruptedThinkingDuration !== null) {
                                streamingMessage.reasoningDuration = interruptedThinkingDuration;
                            }
                            this.preserveInterruptedResponse(streamingMessage, streamedContent, streamedReasoning);
                            await chatDB.saveMessage(streamingMessage);
                            // Only update UI if still viewing the same session
                            if (this.chatArea && this.isViewingSession(session.id)) {
                                await this.chatArea.finalizeStreamingMessage(streamingMessage);
                                // Finalize reasoning display with markdown processing
                                if (streamingMessage.reasoning) {
                                    this.chatArea.finalizeReasoningDisplay(streamingMessage.id, streamingMessage.reasoning, streamingMessage.reasoningDuration);
                                }
                            }
                        } else {
                            // Remove empty message if no content was generated
                            await chatDB.deleteMessage(streamingMessage.id);
                            // Only remove from UI if still viewing the same session
                            if (this.isViewingSession(session.id)) {
                                const messageEl = document.querySelector(`[data-message-id="${streamingMessage.id}"]`);
                                if (messageEl) {
                                    messageEl.remove();
                                }
                            }
                        }
                    }
                    // If firstChunkReceived is false, message was never added to UI or DB, nothing to clean up
                    break retryLoop; // Don't retry cancelled requests
                }

                let terminalError = error;

                if (!firstChunkReceived && !accessRefreshAttempted && this.isAccessCreditExhaustedError(error)) {
                    accessRefreshAttempted = true;
                    const refreshPendingPhase = 'requesting-key';
                    this.updateSessionStreamingPhase(session.id, refreshPendingPhase);
                    typingId = this.isViewingSession(session.id) ? this.showTypingIndicator(modelNameToUse, refreshPendingPhase) : null;

                    try {
                        await this.refreshAccessAfterCreditExhaustion(session, { typingId,
                            signal: abortController.signal, modelNameOverride: submission.model,
                            reasoningEnabled: submission.reasoningEnabled });
                        continue retryLoop;
                    } catch (refreshError) {
                        console.error('Failed to refresh exhausted ephemeral key:', refreshError);
                        terminalError = refreshError;
                    }
                }

                // Check if we should retry (only if no content received yet)
                // A request that went out was already given its resends
                // (resend.js); this loop only retries what failed before it.
                if (!firstChunkReceived && retryCount < MAX_RETRIES && !error?.resendHandled && isRetryableError(error)) {
                    retryCount++;
                    console.log(`Retrying request (attempt ${retryCount + 1}/${MAX_RETRIES + 1}) after error:`, getErrorMessage(error));
                    // Small delay before retry (500ms * attempt number)
                    await new Promise(r => setTimeout(r, 500 * retryCount));
                    // Re-show typing indicator for retry
                    if (typingId) this.removeTypingIndicator(typingId);
                    const retryPendingPhase = this.resolvePendingPhaseForSession(session);
                    this.updateSessionStreamingPhase(session.id, retryPendingPhase);
                    typingId = this.isViewingSession(session.id) ? this.showTypingIndicator(modelNameToUse, retryPendingPhase) : null;
                    continue retryLoop;
                }

                // Non-retryable or exhausted retries - show error to user
                const errorMessage = getErrorMessage(terminalError);

                // Customize messages for specific error types
                let userFriendlyMessage = `Sorry, I encountered an error while processing your request. Try re-submitting the query. **Error**: ${errorMessage}`;
                // A busy or unavailable provider, by HTTP status or by its code
                // inside the stream: one "Error: …" line naming the status, the
                // same words a Parallel lane uses. Resends already happened.
                const hadPartial = Boolean(streamedContent?.trim() || streamedReasoning?.trim() || streamingMessage?.images?.length);
                const transientLine = transientFailureReply(terminalError, { hadPartial });

                // The following are inference backend HTTP status codes, not OA infra
                if (terminalError?.status === 402 ||
                    (terminalError?.status === 403 && this.isAccessCreditExhaustedError(terminalError))) {
                    // Credit/token limit errors (a spent key limit arrives as 403 since 2026-10)
                    userFriendlyMessage = `Sorry, I encountered an error while processing your request. Try submitting the query again. **Error**: ${errorMessage}`;
                } else if (terminalError?.status === 401 && terminalError?.inferenceAuthRejected === true) {
                    // The provider rejected the inference request itself, after
                    // the same request was already resent with the same key.
                    const attempts = (Number(terminalError.authRetryCount) || 0) + 1;
                    const attemptNote = attempts > 1 ? ` ${attempts} times` : '';
                    userFriendlyMessage = `The provider rejected this chat's access key${attemptNote} (HTTP 401). Try again in a moment. If it keeps failing, start a new chat, which uses a new key, and submit an [issue](https://docs.google.com/forms/d/e/1FAIpQLSfIwuJ6sMTm1XISiVyb3P1ueK3SFZ_4vLj9-KH4FATodVfyxA/viewform?usp=publish-editor).`;
                } else if (terminalError?.status === 401) {
                    // Other authentication errors (e.g. private-access issuance)
                    userFriendlyMessage = `Authentication error. Please check the system panel (right side) and submit an issue at [issue](https://docs.google.com/forms/d/e/1FAIpQLSfIwuJ6sMTm1XISiVyb3P1ueK3SFZ_4vLj9-KH4FATodVfyxA/viewform?usp=publish-editor)!`;
                } else if (transientLine) {
                    // The provider's own text stays in the Activity Timeline.
                    userFriendlyMessage = transientLine;
                } else if (terminalError?.name === 'AbortError' || /\boperation was aborted\b/i.test(errorMessage)) {
                    // Aborted without the person asking: the transport (relay
                    // session or browser connection) closed under the request.
                    userFriendlyMessage = 'The connection closed before the model replied.';
                } else if (errorMessage.includes('proxy') || errorMessage.includes('Proxy')) {
                    // Proxy/connection errors
                    userFriendlyMessage = `Proxy error. Please take a look at the system panel and submit an issue at [issue](https://docs.google.com/forms/d/e/1FAIpQLSfIwuJ6sMTm1XISiVyb3P1ueK3SFZ_4vLj9-KH4FATodVfyxA/viewform?usp=publish-editor).`;
                } else if (errorMessage.includes('No API key')) {
                    // No API key errors
                    userFriendlyMessage = `API key error. Please take a look at the system panel and submit an issue at [issue](https://docs.google.com/forms/d/e/1FAIpQLSfIwuJ6sMTm1XISiVyb3P1ueK3SFZ_4vLj9-KH4FATodVfyxA/viewform?usp=publish-editor).`;
                } else {
                    // Generic fallback: the reason in plain words, one label
                    // (below a partial answer the row adds "Error:" itself).
                    userFriendlyMessage = hadPartial ? errorMessage : `**Error:** ${errorMessage}`;
                }

                if (firstChunkReceived && streamingMessage) {
                    // Message was already added to UI, update it with error
                    this.preserveInterruptedResponse(streamingMessage, streamedContent, streamedReasoning, userFriendlyMessage);
                    await chatDB.saveMessage(streamingMessage);
                    // Only update UI if still viewing the same session
                    if (this.chatArea && this.isViewingSession(session.id)) {
                        await this.chatArea.finalizeStreamingMessage(streamingMessage);
                    }
                } else {
                    if (typingId && this.isViewingSession(session.id)) this.removeTypingIndicator(typingId);
                    // Persist failures even when the user is viewing another chat.
                    // Error before first chunk - message never added to UI, add new error message
                    await this.addMessage('assistant', userFriendlyMessage, { isLocalOnly: true }, session);
                }
                break retryLoop; // Exit after showing error
            }
            } // End of retryLoop
        } finally {
            this.clearMemoryApiOverrideContent(session.id);
            // A turn that ended without a chunk, an error row or a page unload
            // must not leave a pending row behind.
            if (pendingTurn?.pendingTurn) await this.discardPendingTurn(pendingTurn);
            // The row is settled on disk: let other tabs repaint it.
            releaseTurn();
            // Clear streaming state for this session
            this.setSessionStreamingState(session.id, false, null);
            // Reset auto-scroll state and hide button
            this.isAutoScrollPaused = false;
            this.updateScrollButtonVisibility();
            // Use requestAnimationFrame to ensure focus happens after UI updates
            requestAnimationFrame(() => {
                if (this.isViewingSession(session.id)) this.focusMessageInput();
            });
        }
    }

    /**
     * Shows a typing indicator at the bottom of the message list.
     * @param {string} modelName - Display name of the model that's "typing"
     * @returns {string} ID of the typing indicator element
     */
    showTypingIndicator(modelName, phase = 'requesting-key', pdfPreviewId = null) {
        const model = this.state.models.find(m => m.name === modelName || m.id === modelName);
        const specialProviderName = ['LLM Council', 'Council', 'Compare', 'Parallel'].includes(modelName)
            ? modelName
            : '';
        const providerName = specialProviderName || (model?.provider
            ? resolveProvider(model.provider).displayName
            : resolveProviderFromModelReference(modelName).displayName);
        const preparingPdf = phase === 'preparing-pdf';
        const id = preparingPdf ? `typing-pdf-${pdfPreviewId}` : 'typing-' + Date.now();
        const timestamp = Date.now();
        const session = this.getCurrentSession();
        const sessionId = session?.id || '';
        const displayPhase = preparingPdf ? this.resolvePendingPhaseForSession(session) : phase;
        const typingHtml = this.ui.buildTypingIndicator(id, providerName, modelName, timestamp, displayPhase,
            this.getSessionPendingProgress?.(sessionId) || null, sessionId, { pdfPreview: preparingPdf });
        const container = this.elements.messagesContainer;
        const previous = !preparingPdf && pdfPreviewId && container.querySelector(`#typing-pdf-${pdfPreviewId}`);
        if (previous) previous.outerHTML = typingHtml;
        else container.insertAdjacentHTML('beforeend', typingHtml);
        this.updateActivePromptScrollSpacer();
        if (!preparingPdf && this.shouldAutoScrollChat()) {
            this.scrollToBottom(true);
        }
        return id;
    }

    resolvePendingPhaseForSession(session) {
        if (!session) return 'requesting-key';
        if (this.inferenceService.isTransportAccessReady) {
            return this.inferenceService.isTransportAccessReady(session) ? 'waiting-response' : 'requesting-key';
        }
        const hasAccessToken = !!this.inferenceService.getAccessToken(session);
        const isAccessExpired = this.inferenceService.isAccessExpired(session);
        return (!hasAccessToken || isAccessExpired) ? 'requesting-key' : 'waiting-response';
    }

    async resolveModelForQuickAsk(session, signal) {
        const models = this.filterDisabledModels(this.getModelsForSession(session), session);
        const backendId = session.inferenceBackend || this.inferenceService.getDefaultBackendId();
        let selectedModelEntry;
        for (const id of QUICK_ASK_MODEL_IDS) {
            const model = models.find(entry => entry.id === id);
            if (!model) continue;
            const isFallback = id !== QUICK_ASK_MODEL_IDS[0];
            if (isFallback && !hasLowQuickAskRates(model.pricing)) continue;

            const privacyError = await zeroDataRetention.checkModel(id, backendId);
            this.throwIfAborted(signal);
            if (privacyError?.reason === 'model') continue;
            if (privacyError) throw privacyError;

            if (isFallback && this.usesTicketAccess(session)) {
                try {
                    const tickets = await this.inferenceService.getAccessTicketCost(session, {
                        modelId: id, signal, forceRefresh: false
                    });
                    if (tickets !== 1) continue;
                } catch (error) {
                    if (error?.code === 'MODEL_TIER_UNAVAILABLE') continue;
                    throw error;
                }
            }
            selectedModelEntry = model;
            break;
        }
        if (!selectedModelEntry) {
            const message = zeroDataRetention.isEnabled()
                ? 'Ask could not find an available low-cost model with a zero data retention endpoint. Try again later.'
                : 'Ask could not find an available low-cost model. Try again later.';
            throw Object.assign(new Error(message), { code: 'quick_ask_model_unavailable' });
        }
        const quickAskModel = {
            modelId: selectedModelEntry.id,
            modelName: this.normalizeModelName(selectedModelEntry.name || selectedModelEntry.id, session)
        };

        if (this.isCouncilModeActive(session) && this.councilController) {
            const entries = this.councilController.resolveModelEntries(session);
            const primaryEntry = entries.find(entry => entry.laneId === 'primary') || entries[0] || null;
            if (primaryEntry?.id === selectedModelEntry.id) {
                quickAskModel.laneId = primaryEntry.laneId || 'primary';
                quickAskModel.laneEntry = primaryEntry;
                quickAskModel.laneEntries = entries;
            }
        }

        return quickAskModel;
    }

    getQuickAskAccessSession(session, quickAskModel) {
        if (quickAskModel?.laneId && this.councilController?.buildLaneSession) {
            return this.councilController.buildLaneSession(session, quickAskModel.laneId);
        }
        return session;
    }

    getBannedAccessWarning(accessSession) {
        const verifier = this.inferenceService.getVerificationAdapter(accessSession);
        const accessInfo = this.inferenceService.getAccessInfo(accessSession);
        const accessId = verifier?.getAccessId?.(accessInfo?.info);
        if (!verifier?.supports ||
            !accessId ||
            !hasUsableVerifierApprovalForAccessInfo(accessInfo?.info)) {
            return null;
        }

        const stationState = verifier.getAccessState(accessId);
        const isBannedInCache = verifier.isAccessBanned(accessId);
        if (!stationState?.banned && !isBannedInCache) return null;

        const broadcastData = verifier.getLastBroadcastData();
        const bannedInfo = broadcastData?.banned_stations?.find(s => s.station_id === accessId);
        return {
            stationId: accessId,
            reason: stationState?.banReason || bannedInfo?.reason || 'Unknown',
            bannedAt: stationState?.bannedAt || bannedInfo?.banned_at
        };
    }

    async ensureQuickAskAccess(session, quickAskModel, abortController, options = {}) {
        const accessLabel = this.inferenceService.getAccessLabel(session);

        if (quickAskModel?.laneId && quickAskModel?.laneEntry && this.councilController) {
            const entry = quickAskModel.laneEntry;
            this.councilController.seedPrimaryLaneAccessFromSession(session, entry);
            let quickAskAccessSession = this.getQuickAskAccessSession(session, quickAskModel);
            const needsFreshAccess = this.councilController.needsFreshLaneAccess(session, entry);

            if (needsFreshAccess) {
                options.onStatus?.('requesting-key');
                try {
                    if (this.floatingPanel) {
                        this.floatingPanel.showMessage(`Acquiring ${accessLabel} for ${entry.name}...`, 'info');
                    }
                    await this.councilController.ensureAccessForEntries(
                        session,
                        [entry],
                        null,
                        abortController.signal
                    );
                    options.onStatus?.('waiting-response');
                    if (this.floatingPanel) {
                        this.floatingPanel.showMessage(`${accessLabel} ready`, 'success', 2000);
                    }
                } catch (error) {
                    if (this.floatingPanel) {
                        this.floatingPanel.showMessage(error.message, 'error', 5000);
                    }
                    throw error;
                }
                quickAskAccessSession = this.getQuickAskAccessSession(session, quickAskModel);
            } else {
                // A retained paid lane may be eligible while the active lane is not.
                await this.councilController.ensureAccessForEntries(session, [entry], null, abortController.signal);
                quickAskAccessSession = this.getQuickAskAccessSession(session, quickAskModel);
                options.onStatus?.('waiting-response');
            }

            if (abortController.signal.aborted) {
                const error = new Error('Quick ask cancelled.');
                error.isCancelled = true;
                throw error;
            }

            return quickAskAccessSession;
        }

        const accessSession = this.getQuickAskAccessSession(session, quickAskModel);
        const bannedAccess = this.getBannedAccessWarning(accessSession);
        if (bannedAccess) {
            this.showBannedStationWarningModal({
                ...bannedAccess,
                sessionId: session.id
            });
            throw new Error('The current station is banned.');
        }

        const hasTierAccess = this.hasEligibleModelAccess(accessSession, quickAskModel.modelName, quickAskModel.modelId, true);
        const hasAccessToken = !!this.inferenceService.getAccessToken(accessSession);
        const isAccessExpired = this.inferenceService.isAccessExpired(accessSession);
        if (!hasAccessToken || isAccessExpired || !hasTierAccess) {
            options.onStatus?.('requesting-key');
            try {
                if (this.floatingPanel) {
                    this.floatingPanel.showMessage(`Acquiring ${accessLabel}...`, 'info');
                }
                await this.acquireAndSetAccess(session, {
                    modelIdOverride: quickAskModel.modelId,
                    modelNameOverride: quickAskModel.modelName,
                    signal: abortController.signal,
                    onGranted: () => {
                        options.onStatus?.('waiting-response');
                    }
                });
                if (this.floatingPanel) {
                    this.floatingPanel.showMessage(`${accessLabel} ready`, 'success', 2000);
                }
            } catch (error) {
                if (this.floatingPanel) {
                    this.floatingPanel.showMessage(error.message, 'error', 5000);
                }
                throw error;
            }
        } else {
            options.onStatus?.('waiting-response');
        }

        if (abortController.signal.aborted) {
            const error = new Error('Quick ask cancelled.');
            error.isCancelled = true;
            throw error;
        }

        return accessSession;
    }

    getQuickAskConversationMessages(filteredMessages, quickAskModel) {
        if (quickAskModel?.laneEntry && this.councilController?.buildLaneConversationMessages) {
            return this.councilController.buildLaneConversationMessages(
                filteredMessages,
                quickAskModel.laneEntry,
                quickAskModel.laneEntries || []
            );
        }
        return filteredMessages;
    }

    async inlineQuickAsk(selectionText, options = {}) {
        const sessionId = this.state.currentSessionId;
        if (!sessionId || this.isSessionDeleted(sessionId)) throw new Error('This chat is unavailable.');
        if (this.exclusiveSessionMutationOwners.has(sessionId)) throw new Error('Wait for the current chat action to finish before using Quick Ask.');
        const job = { controller: options.abortController || new AbortController() };
        let jobs = this.quickAskJobs.get(sessionId);
        if (!jobs) this.quickAskJobs.set(sessionId, jobs = new Set());
        jobs.add(job);
        this.updateInputState();
        try {
            return await this.performInlineQuickAsk(selectionText, { ...options,
                abortController: job.controller, sessionId });
        } finally {
            jobs.delete(job);
            if (!jobs.size) this.quickAskJobs.delete(sessionId);
            this.updateInputState();
        }
    }

    async performInlineQuickAsk(selectionText, options = {}) {
        const selectedText = normalizeQuickAskSelection(selectionText);
        const question = buildQuickAskQuestion(selectedText);
        if (!question) {
            throw new Error('Select text in a model response to ask about it.');
        }

        const session = this.state.sessionsById.get(options.sessionId);
        if (!session) {
            throw new Error('Start a chat before using inline quick ask.');
        }

        if (this.getSessionStreamingState(session.id).isStreaming) {
            throw new Error('Quick ask is unavailable while this chat is streaming.');
        }

        const abortController = options.abortController || new AbortController();
        if (abortController.signal.aborted) {
            const error = new Error('Quick ask cancelled.');
            error.isCancelled = true;
            throw error;
        }

        const quickAskModel = await this.resolveModelForQuickAsk(session, abortController.signal);
        const { modelId, modelName } = quickAskModel;
        this.throwIfAborted(abortController.signal);
        await this.runtime.prepareTurn?.({ sessionId: session.id, signal: abortController.signal,
            onProgress: () => options.onStatus?.('requesting-key') });
        this.throwIfAborted(abortController.signal);
        let quickAskAccessSession = await this.ensureQuickAskAccess(session, quickAskModel, abortController, options);
        if (this.getSessionStreamingState(session.id).isStreaming) {
            throw new Error('Quick ask is unavailable while this chat is streaming.');
        }

        if (window.networkLogger) {
            window.networkLogger.setCurrentSession(session.id);
        }

        const messages = await chatDB.getSessionMessages(session.id);
        const filteredMessages = messages.filter(msg => !msg.isLocalOnly);
        const conversationMessages = this.getQuickAskConversationMessages(filteredMessages, quickAskModel);
        const sanitizedMessages = this.sanitizeMessagesForApi(await prepareLegacyPdfText(conversationMessages, session, { question, signal: abortController.signal }));
        const processedMessages = this.processMessagesWithFiles(sanitizedMessages, modelId, session.id, question);
        const quickAskMessages = buildQuickAskMessages(processedMessages, selectedText);
        if (this.getSessionStreamingState(session.id).isStreaming) {
            throw new Error('Quick ask is unavailable while this chat is streaming.');
        }
        if (abortController.signal.aborted) {
            const error = new Error('Quick ask cancelled.');
            error.isCancelled = true;
            throw error;
        }

        let content = '';
        let reasoning = '';
        let streamingTokenCount = 0;
        let firstChunkReceived = false;
        const streamQuickAsk = () => this.streamCompletionWithRuntime(
            quickAskMessages,
            modelId,
            quickAskAccessSession,
            async (chunk) => {
                if (!firstChunkReceived) {
                    firstChunkReceived = true;
                    options.onStatus?.('streaming');
                }
                if (!chunk) return;
                content += chunk;
                options.onChunk?.(content, chunk);
            },
            (tokenUpdate) => {
                streamingTokenCount = tokenUpdate.completionTokens || streamingTokenCount;
                options.onTokenUpdate?.(streamingTokenCount);
            },
            [],
            this.searchEnabled,
            abortController,
            () => {
                options.onStatus?.('stream-open');
            },
            async (reasoningChunk) => {
                if (!firstChunkReceived) {
                    firstChunkReceived = true;
                    options.onStatus?.('streaming');
                }
                reasoning += reasoningChunk || '';
                options.onReasoningChunk?.(reasoning, reasoningChunk);
            },
            this.reasoningEnabled,
            this.reasoningEffort,
            this.generateId(),
            'quick-ask',
            this.getClientToolOptions(this.getModelsForSession(session).find(model => model.id === modelId))
        );

        let tokenData;
        try {
            tokenData = await streamQuickAsk();
        } catch (error) {
            if (
                quickAskModel.laneId &&
                quickAskModel.laneEntry &&
                !firstChunkReceived &&
                this.isAccessCreditExhaustedError(error)
            ) {
                this.councilController.clearLaneAccess(session, quickAskModel.laneId);
                await chatDB.saveSession(session);
                options.onStatus?.('requesting-key');
                await this.councilController.requestLaneAccess(
                    session,
                    quickAskModel.laneEntry,
                    null,
                    abortController.signal
                );
                quickAskAccessSession = this.getQuickAskAccessSession(session, quickAskModel);
                if (abortController.signal.aborted) {
                    const cancelled = new Error('Quick ask cancelled.');
                    cancelled.isCancelled = true;
                    throw cancelled;
                }
                options.onStatus?.('waiting-response');
                tokenData = await streamQuickAsk();
            } else {
                throw error;
            }
        }

        const rawReasoning = tokenData.reasoning || reasoning || null;
        const result = {
            question,
            selectedText,
            content,
            reasoning: rawReasoning ? parseReasoningContent(rawReasoning) : null,
            tokenCount: tokenData.totalTokens || tokenData.completionTokens || streamingTokenCount || null,
            model: this.normalizeModelName(
                this.inferenceService.getDisplayName(tokenData.model || modelId, modelName, session)
            ) || modelName,
            citations: tokenData.citations || null
        };
        this.applyClientToolResult(result, tokenData);
        options.onDone?.(result);
        return result;
    }

    updateTypingIndicator(id, phase) {
        const indicator = document.getElementById(id);
        if (!indicator) return;
        this.ui.updatePendingIndicator(indicator, phase,
            this.getSessionPendingProgress?.(indicator.dataset.pendingSessionId || this.state.currentSessionId) || null);
    }

    /**
     * Removes a typing indicator from the DOM.
     * @param {string} id - ID of the typing indicator element
     */
    removeTypingIndicator(id) {
        const indicator = document.getElementById(id);
        if (indicator) {
            indicator.remove();
        }
    }

    /**
     * Deletes a session and its messages.
     * @param {string} sessionId - ID of the session to delete
     */
    async deleteSession(sessionId) {
        if (this.deletingSessionIds.has(sessionId)) return false;
        this.deletingSessionIds.add(sessionId);
        try {
            await this.cancelSessionWork(sessionId, { waitForMutations: true });
            await this.runtime.beforeDelete?.({ sessionIds: [sessionId] });
            await this.deleteIdleSession(sessionId);
            this.deletedSessionIds.add(sessionId);
            return true;
        } catch (error) {
            this.showToast(error?.message || 'Could not delete the chat. Please try again.', 'error');
            return false;
        } finally {
            this.deletingSessionIds.delete(sessionId);
        }
    }

    async deleteIdleSession(sessionId) {
        if (!this.state.sessionsById.has(sessionId)) return;
        const generation = this.sessionNavigationGeneration;
        await chatDB.deleteSessionWithMessages(sessionId);
        // Search has its own cache and may still be scanning an older snapshot.
        // Retire the ID before rendering or letting that scan publish results.
        this.deletedSessionIds.add(sessionId);
        this.state.sessions = this.state.sessions.filter(session => session.id !== sessionId);
        this.state.sessionsById.delete(sessionId);
        if (Array.isArray(this.state.sessionSearchResults)) {
            this.state.sessionSearchResults = this.state.sessionSearchResults.filter(session => session.id !== sessionId);
        }
        this.sessionScrollPositions.delete(sessionId);
        this.sessionPromptScrollAnchors.delete(sessionId);
        if (this.activePromptScroll?.sessionId === sessionId) this.detachPromptSlideUpEffect();
        this.clearChatbarStateForSession(sessionId);
        this.renderSessions();
        // Removing A must not overwrite the user's selection/draft in B while
        // IndexedDB is finishing. Only the still-owned view may navigate.
        if (generation !== this.sessionNavigationGeneration || !this.isViewingSession(sessionId)) return;
        this.editingMessageId = null;
        this.editDrafts.clear();
        const next = this.state.sessions.find(session => !this.isSessionDeleted(session.id));
        if (next) await this.switchSession(next.id);
        else await this.clearCurrentSession({ immediate: true });
    }

    /**
     * Returns template options for rendering a specific message
     * @param {string} messageId - Message ID
     * @returns {Object} Template options
     */
    getMessageTemplateOptions(messageId) {
        const editDraft = this.editDrafts.get(messageId) || null;
        const session = this.getCurrentSession();
        const editParallelEnabled = this.isCouncilModeActive(session);
        const editPrimaryModelName = this.chatInput?.getPrimaryModelName?.()
            || this.normalizeModelName(session?.model)
            || session?.model
            || this.getDefaultModelName();
        const editSecondaryModelName = editParallelEnabled
            ? (this.chatInput?.getSelectedCouncilSecondaryModelName?.(editPrimaryModelName) || '')
            : '';
        return {
            isEditing: this.editingMessageId === messageId,
            pendingProgress: this.getSessionPendingProgress(session?.id),
            editContent: editDraft?.content,
            editFiles: editDraft?.files,
            editParallelEnabled,
            editPrimaryModelName,
            editSecondaryModelName,
            memoryFeatureEnabled: this.memoryFeatureEnabled !== false && this.supportsFeature('memory', session)
        };
    }

    cloneMessageFiles(files) {
        return Array.isArray(files)
            ? files.map(file => ({ ...file }))
            : [];
    }

    async ensureMessageFileMetadata(message, rawFiles = null) {
        if (!message?.id) return [];
        if (this.isSessionDeleted(message.sessionId)) throw this.createCancelledError();
        const pendingFiles = Array.isArray(rawFiles) && rawFiles.length
            ? rawFiles
            : revivePendingFiles(message.pendingFileObjects);
        if (!pendingFiles.length) return message.files || [];
        const existing = this.messageFilePreparationInFlight.get(message.id);
        if (existing) {
            const files = await existing;
            if (this.isSessionDeleted(message.sessionId)) throw this.createCancelledError();
            message.files = files;
            delete message.pendingFileObjects;
            // The caller may be a separately loaded IndexedDB clone carrying a
            // newer delivery state (for example, Cancel followed by Retry).
            // Re-save that hydrated clone so the older preparation object cannot
            // leave the durable receipt looking canceled while Retry is active.
            await chatDB.saveMessage(message);
            if (this.chatArea && this.isViewingSession(message.sessionId)) {
                await this.chatArea.appendMessage(message);
            }
            return files;
        }

        const preparation = (async () => {
            const preparedFiles = await this.buildMessageFileMetadata(pendingFiles);
            if (this.isSessionDeleted(message.sessionId)) throw this.createCancelledError();
            const latestMessages = await chatDB.getSessionMessages(message.sessionId);
            if (this.isSessionDeleted(message.sessionId)) throw this.createCancelledError();
            const latestMessage = latestMessages.find(entry => entry.id === message.id) || message;
            const files = this.mergePreparedMessageFiles(
                latestMessage.files || message.files,
                pendingFiles,
                preparedFiles
            );
            latestMessage.files = files;
            delete latestMessage.pendingFileObjects;
            await chatDB.saveMessage(latestMessage);
            Object.assign(message, latestMessage);
            delete message.pendingFileObjects;
            if (this.chatArea && this.isViewingSession(latestMessage.sessionId)) {
                await this.chatArea.appendMessage(latestMessage);
            }
            return files;
        })().finally(() => {
            if (this.messageFilePreparationInFlight.get(message.id) === preparation) {
                this.messageFilePreparationInFlight.delete(message.id);
                this.messageFilePreparationSessions.delete(message.id);
            }
        });
        this.messageFilePreparationInFlight.set(message.id, preparation);
        this.messageFilePreparationSessions.set(message.id, message.sessionId);
        return preparation;
    }

    mergePreparedMessageFiles(existingFiles = [], pendingFiles = [], preparedFiles = []) {
        const merged = this.cloneMessageFiles(existingFiles);
        const usedIndexes = new Set();
        for (let index = 0; index < preparedFiles.length; index += 1) {
            const rawFile = pendingFiles[index];
            const preparedFile = preparedFiles[index];
            const placeholderIndex = merged.findIndex((file, candidateIndex) =>
                !usedIndexes.has(candidateIndex)
                && !file?.dataUrl
                && file?.name === rawFile?.name
                && file?.type === rawFile?.type
                && file?.size === rawFile?.size
            );
            if (placeholderIndex >= 0) {
                merged[placeholderIndex] = preparedFile;
                usedIndexes.add(placeholderIndex);
            } else {
                merged.push(preparedFile);
            }
        }
        return merged;
    }

    async buildMessageFileMetadata(files) {
        const { getFileType, extractDocxText } = await import('./services/fileUtils.js');
        return Promise.all(files.map(async (file) => {
            const dataUrl = await this.createImagePreview(file);
            const detectedType = await getFileType(file);
            const metadata = {
                name: file.name,
                type: file.type,
                size: file.size,
                dataUrl,
                detectedType
            };
            if (detectedType === 'pdf') metadata.pdfText = await extractPdfText(file);
            if (detectedType === 'docx') {
                metadata.extractedText = await extractDocxText(file);
            }
            return metadata;
        }));
    }

    updateEditDraftContent(messageId, content) {
        const draft = this.editDrafts.get(messageId);
        if (!draft) return;
        draft.content = content;
    }

    async refreshEditMessage(messageId, { focusTextarea = false } = {}) {
        const session = this.getCurrentSession();
        if (!session || !this.chatArea) return;
        const messages = await chatDB.getSessionMessages(session.id);
        const message = messages.find(m => m.id === messageId);
        if (!message) return;
        this.chatArea.updateMessage(message);
        this.chatArea.initializeEditForm?.();
        if (focusTextarea) {
            requestAnimationFrame(() => {
                const textarea = document.querySelector(`.edit-prompt-textarea[data-message-id="${messageId}"]`);
                textarea?.focus();
            });
        }
    }

    async handleEditFileUpload(messageId, files) {
        const draft = this.editDrafts.get(messageId);
        if (!draft || !files?.length) return;

        const { validateFile } = await import('./services/fileUtils.js');
        const validFiles = [];
        const errors = [];

        for (const file of files) {
            const validation = await validateFile(file);
            if (validation.valid) {
                validFiles.push(file);
            } else {
                errors.push(validation.error);
            }
        }

        if (validFiles.length > 0) {
            const fileMetadata = await this.buildMessageFileMetadata(validFiles);
            draft.files.push(...fileMetadata);
            await this.refreshEditMessage(messageId, { focusTextarea: true });
        }

        if (errors.length > 0) {
            this.showErrorNotification(errors.join('\n\n'));
        }
    }

    async removeEditAttachment(messageId, index) {
        const draft = this.editDrafts.get(messageId);
        if (!draft || index < 0 || index >= draft.files.length) return;
        draft.files.splice(index, 1);
        await this.refreshEditMessage(messageId, { focusTextarea: true });
    }

    /**
     * Normalizes a message into a static snapshot for forked sessions.
     * Forks should capture visible content without carrying active streaming state.
     * @param {Object} message - Source message
     * @returns {Object|null} Snapshot message or null if it is only an empty pending placeholder
     */
    createForkMessageSnapshot(message) {
        if (!message) return null;

        const snapshot = { ...message };
        if (snapshot.role !== 'assistant') {
            return snapshot;
        }

        const hasText = typeof snapshot.content === 'string' && snapshot.content.trim().length > 0;
        const hasReasoning = typeof snapshot.reasoning === 'string' && snapshot.reasoning.trim().length > 0;
        const hasImages = Array.isArray(snapshot.images) && snapshot.images.length > 0;
        const hasArtifacts = Array.isArray(snapshot.artifacts) && snapshot.artifacts.length > 0;

        // Ignore empty pending placeholders; they have no user-visible content yet.
        if (snapshot.streamingPending && !hasText && !hasReasoning && !hasImages && !hasArtifacts) {
            return null;
        }

        if (snapshot.streamingReasoning && hasReasoning) {
            snapshot.reasoning = parseReasoningContent(snapshot.reasoning);
        }

        snapshot.streamingPending = false;
        snapshot.streamingPhase = null;
        snapshot.streamingReasoning = false;
        snapshot.streamingTokens = null;

        return snapshot;
    }

    findCouncilStageEntryByLane(message, laneId) {
        const stageEntries = Array.isArray(message?.council?.stage1)
            ? message.council.stage1
            : [];
        if (!laneId || stageEntries.length === 0) return null;
        return stageEntries.find((entry) => entry?.laneId === laneId)
            || stageEntries.find((entry) => entry?.label === laneId)
            || null;
    }

    /**
     * Enters edit mode for a user message
     * @param {string} messageId - Message ID to edit
     */
    async enterEditMode(messageId) {
        const session = this.getCurrentSession();
        if (!session) return;

        const messages = await chatDB.getSessionMessages(session.id);
        const message = messages.find(m => m.id === messageId);

        if (!message || message.role !== 'user') {
            return;
        }

        this.editDrafts.clear();
        this.editDrafts.set(messageId, {
            content: message.content || '',
            files: this.cloneMessageFiles(message.files)
        });
        this.editingMessageId = messageId;
        await this.chatArea.render();

        // Focus the textarea
        requestAnimationFrame(() => {
            const textarea = document.querySelector(`.edit-prompt-textarea[data-message-id="${messageId}"]`);
            if (textarea) {
                textarea.focus();
                // Place cursor at end
                textarea.setSelectionRange(textarea.value.length, textarea.value.length);
            }
        });
    }

    /**
     * Cancels edit mode
     * @param {string} messageId - Message ID being edited
     */
    cancelEditMode(messageId) {
        if (this.editingMessageId === messageId) {
            this.editingMessageId = null;
            this.editDrafts.delete(messageId);
            this.chatArea.render();
        }
    }

    /**
     * Confirms and applies the edited prompt
     * @param {string} messageId - Message ID being edited
     */
    async confirmEditPrompt(messageId) {
        const session = this.getCurrentSession();
        if (!session) return;

        const textarea = document.querySelector(`.edit-prompt-textarea[data-message-id="${messageId}"]`);
        if (!textarea) return;

        const newContent = textarea.value.trim();
        const draft = this.editDrafts.get(messageId);
        const draftFiles = this.cloneMessageFiles(draft?.files);
        if (!newContent && draftFiles.length === 0) return;

        const mutationToken = this.beginSessionMutation(session.id, { exclusive: true, interruptStreaming: true });
        if (!mutationToken) {
            await this.acknowledgeSessionMutationBusy(session.id);
            return;
        }
        try {
        const stopped = await this.stopSessionStreamingAndWait(session.id);
        if (!stopped || this.isSessionDeleted(session.id)) return;

        if (session.importedFrom) {
            await this.markImportedSessionAsForked(session);
            if (this.isViewingSession(session.id)) this.updateUrlWithSession(session.id);
        }

        const messages = await chatDB.getSessionMessages(session.id);
        if (this.isSessionDeleted(session.id)) return;
        const messageIndex = messages.findIndex(m => m.id === messageId);

        if (messageIndex === -1) return;

        const message = messages[messageIndex];

        // Update the message content and attachment set as one committed edit.
        if (message.content !== newContent) {
            delete message.annotationLayout;
            delete message.annotationSources;
        }
        message.content = newContent;
        message.files = draftFiles.length > 0 ? draftFiles : null;
        delete message.pendingFileObjects;
        // The edited prompt is resubmitted to the model shown on the edit card's
        // chip, which is the session's current model; record that on the prompt
        // so its stored model matches the reply it gets.
        const resubmitModelName = this.normalizeModelName(session.model, session) || session.model;
        if (resubmitModelName) message.model = resubmitModelName;
        message.timestamp = Date.now();
        await chatDB.saveMessage(message);

        // Delete all messages after this one (truncate conversation)
        const messagesToDelete = messages.slice(messageIndex + 1);
        for (const msg of messagesToDelete) {
            await chatDB.deleteMessage(msg.id);
        }

        // Update session timestamp
        session.updatedAt = Date.now();

        // Update session title if this was the first message
        if (messageIndex === 0) {
            const title = this.buildLocalSessionTitle(newContent);
            session.title = title;
            session.titleSource = 'local';
            session.titleGenerationPending = Boolean(this.getMessageTextContent(newContent).trim());
            session.titleSearchText = this.buildSessionTitleSearchText(newContent);
            delete session.titleGeneratedAt;
        }

        const remainingMessages = messages.slice(0, messageIndex + 1);
        remainingMessages[messageIndex] = message;
        this.applySessionConversationSearchText(session, remainingMessages);
        await this.recomputeSessionCouncilTranscriptHint(session, remainingMessages, { persist: false });
        await chatDB.saveSession(session);

        // Clear edit mode
        if (this.isViewingSession(session.id)) this.editingMessageId = null;
        this.editDrafts.delete(messageId);

        // Log the edit action
        if (window.networkLogger) {
            window.networkLogger.logRequest({
                type: 'local',
                method: 'LOCAL',
                status: 200,
                sessionId: session.id,
                action: 'prompt-edit',
                message: 'Edited prompt and truncated conversation',
                response: {
                    messageIndex: messageIndex,
                    messagesDeleted: messagesToDelete.length
                }
            });
        }

        // Optimally update DOM instead of full re-render
        if (this.chatArea && this.isViewingSession(session.id)) {
            this.chatArea.updateMessage(message);
            this.chatArea.removeMessagesAfter(message.id);
        }

        this.renderSessions();

        // Trigger regeneration
        await this.regenerateResponse({ sessionId: session.id, userMessageId: message.id, mutationToken });
        } finally {
            this.endSessionMutation(session.id, mutationToken);
        }
    }

    /**
     * Forks the conversation from a specific message
     * @param {string} messageId - Message ID to fork from
     */
    async forkConversation(messageId) {
        const session = this.getCurrentSession();
        if (!session) return;
        const sourceSessionId = session.id;
        const forkNavigationGeneration = ++this.sessionNavigationGeneration;
        const mutationToken = this.beginSessionMutation(sourceSessionId, { exclusive: true, snapshotWhileStreaming: true });
        if (!mutationToken) {
            await this.acknowledgeSessionMutationBusy(sourceSessionId);
            return;
        }
        let newSessionId = null;
        try {
            const messages = await chatDB.getSessionMessages(sourceSessionId);
            if (this.isSessionDeleted(sourceSessionId)) return;
            const messageIndex = messages.findIndex(m => m.id === messageId);

            if (messageIndex === -1) return;

            // Copy messages up to and including the fork point.
            const messagesToCopy = messages
                .slice(0, messageIndex + 1)
                .map(message => {
                    const snapshot = this.createForkMessageSnapshot(message);
                    return snapshot ? (this.runtime.transformForkMessage?.(snapshot) || snapshot) : null;
                })
                .filter(Boolean);

            // Product runtimes may require fresh access for each conversation.
            newSessionId = this.generateId();
            const firstUserMessage = messagesToCopy.find(m => m.role === 'user');
            const titleFields = this.buildForkSessionTitleFields(session, firstUserMessage?.content);
            const newSession = {
                id: newSessionId,
                title: titleFields.title,
                titleSource: titleFields.titleSource,
                titleGenerationPending: false,
                titleSearchText: titleFields.titleSearchText,
                createdAt: Date.now(),
                updatedAt: Date.now(),
                model: session.model,
                inferenceBackend: session.inferenceBackend || this.inferenceService.getDefaultBackendId(),
                apiKey: null,
                apiKeyInfo: null,
                expiresAt: null,
                searchEnabled: this.searchEnabled,
                hasCouncilLayoutPreference: session.hasCouncilLayoutPreference === true || this.messagesUseCouncilLayout(messagesToCopy),
                hasCouncilTranscript: this.messagesUseCouncilLayout(messagesToCopy),
                forkedFrom: sourceSessionId
            };
            this.applySessionConversationSearchText(newSession, messagesToCopy);

            const accessInfo = this.runtime.reuseAccessOnFork === false
                ? null : this.inferenceService.getAccessInfo(session);
            if (accessInfo?.token) {
                newSession.apiKey = accessInfo.token;
                newSession.apiKeyInfo = accessInfo.info;
                newSession.expiresAt = accessInfo.expiresAt;
            }

            const baseTime = Date.now();
            const forkMessages = messagesToCopy.map((message, index) => ({
                ...message,
                id: this.generateId(),
                sessionId: newSessionId,
                timestamp: baseTime + index
            }));
            forkMessages.push({
                id: this.generateId(),
                sessionId: newSessionId,
                role: 'system',
                type: 'divider',
                content: 'Branched from past session',
                forkedFromSessionId: sourceSessionId,
                timestamp: baseTime + messagesToCopy.length
            });

            // Persist the fork atomically so Clear History can never observe a
            // session without its transcript (or half a transcript).
            if (typeof chatDB.saveSessionWithMessages === 'function') {
                await chatDB.saveSessionWithMessages(newSession, forkMessages);
            } else {
                await chatDB.saveSession(newSession);
                for (const message of forkMessages) await chatDB.saveMessage(message);
            }
            if (this.isSessionDeleted(sourceSessionId)) {
                await chatDB.deleteSessionMessages(newSessionId);
                await chatDB.deleteSession(newSessionId);
                return;
            }

            this.state.sessions.unshift(newSession);
            this.state.sessionsById.set(newSession.id, newSession);

            if (window.networkLogger) {
                window.networkLogger.logRequest({
                    type: 'local',
                    method: 'LOCAL',
                    status: 200,
                    sessionId: newSessionId,
                    action: 'session-fork',
                    message: 'Forked chat to new session',
                    response: {
                        sourceSessionId,
                        messagesCopied: messagesToCopy.length,
                        sharedAccess: !!accessInfo?.token,
                        sourceWasStreaming: this.getSessionStreamingState(sourceSessionId).isStreaming
                    }
                });
            }

            const shouldSelectFork = this.sessionNavigationGeneration === forkNavigationGeneration
                && this.state.currentSessionId === sourceSessionId
                && !this.isSessionDeleted(sourceSessionId);
            if (shouldSelectFork) {
                this.saveChatbarStateForSession(sourceSessionId);
                this.state.currentSessionId = newSessionId;
                this.isAutoScrollPaused = false;
                await chatDB.saveSetting('currentSessionId', newSessionId);
            }

            const forkIsStillSelected = shouldSelectFork
                && this.sessionNavigationGeneration === forkNavigationGeneration
                && this.state.currentSessionId === newSessionId
                && !this.isSessionDeleted(sourceSessionId)
                && !this.isSessionDeleted(newSessionId);
            this.renderSessions();
            if (!forkIsStillSelected) return;

            // Clear edit state only while this action still owns navigation.
            this.editingMessageId = null;
            this.editDrafts.clear();
            saveNavigationSelection(newSessionId);
            this.updateUrlWithSession(newSessionId);

            if (this.sidebar) this.sidebar.scrollToTop();
            this.renderMessages();
            this.renderCurrentModel();
            this.resetMessageInputLayout({ resetScroll: true });
            this.restoreChatbarStateForSession(newSessionId);
            this.rightPanel?.onSessionChange?.(newSession);

            this.runtime.onNewChat?.({ sessionId: sourceSessionId });

            if (this.isMobileView()) this.hideSidebar();
        } finally {
            this.endSessionMutation(sourceSessionId, mutationToken);
        }
    }

    async deleteAllChats() {
        if (this.historyDeletionInProgress) return;
        this.historyDeletionInProgress = true;
        const ids = [...this.state.sessionsById.keys()];
        for (const id of ids) this.deletingSessionIds.add(id);
        try {
            await this.cancelSessionWork(null, { waitForMutations: true });
            await this.runtime.beforeDelete?.({ sessionIds: ids, all: true });
            await this.deleteAllIdleChats();
            for (const id of ids) this.deletedSessionIds.add(id);
        } finally {
            for (const id of ids) this.deletingSessionIds.delete(id);
            this.historyDeletionInProgress = false;
        }
    }

    async deleteAllIdleChats() {
        // Stop any in-flight streaming to prevent inconsistent state
        this.sessionStreamingStates.forEach((state) => {
            if (state?.abortController) {
                state.abortController.abort();
            }
        });
        this.sessionStreamingStates.clear();
        this.sessionScrollPositions.clear();
        this.sessionPromptScrollAnchors.clear();
        this.detachPromptSlideUpEffect();
        this.clearAllChatbarStates();
        this.editingMessageId = null;
        this.editDrafts.clear();

        this.state.sessions = [];
        this.state.sessionsById = new Map();
        this.state.currentSessionId = null;
        saveNavigationSelection(null);

        if (typeof chatDB.clearAllChats === 'function') {
            await chatDB.clearAllChats();
        } else {
            await this.clearAllChatsIncompatFallback();
        }
        await chatDB.saveSetting('currentSessionId', null);

        // Render empty state while the new session is created
        this.renderSessions();
        this.renderMessages();
        this.applyChatbarState(null);

        await this.createSession();
    }

    async clearAllChatsIncompatFallback() {
        const sessions = await chatDB.getAllSessions();

        for (const session of sessions) {
            await chatDB.deleteSession(session.id);
            await chatDB.deleteSessionMessages(session.id);
        }
    }

    renderDeleteHistoryModalContent() {
        const modal = this.elements.deleteHistoryModal;
        const template = document.getElementById('delete-history-modal-template');
        if (!modal || !template) {
            return;
        }

        modal.innerHTML = '';
        modal.appendChild(template.content.cloneNode(true));

        const htmlEnabledKeys = new Set(['body', 'highlightBody']);

        modal.querySelectorAll('[data-delete-history]').forEach(el => {
            const key = el.dataset.deleteHistory;
            if (key && Object.prototype.hasOwnProperty.call(DELETE_HISTORY_COPY, key)) {
                if (htmlEnabledKeys.has(key)) {
                    el.innerHTML = DELETE_HISTORY_COPY[key];
                } else {
                    el.textContent = DELETE_HISTORY_COPY[key];
                }
            }
        });

        this.elements.deleteHistoryCancelBtn = document.getElementById('cancel-delete-history');
        this.elements.deleteHistoryConfirmBtn = document.getElementById('confirm-delete-history');
        if (this.elements.deleteHistoryConfirmBtn) {
            this.elements.deleteHistoryConfirmBtn.dataset.originalText = DELETE_HISTORY_COPY.confirmLabel;
        }

        this.attachDownloadLinkHandler(modal);
    }

    openDeleteHistoryModal() {
        const modal = this.elements.deleteHistoryModal;
        if (!modal) return;

        this.deleteHistoryReturnFocusEl = document.activeElement;
        showSurface(modal);

        requestAnimationFrame(() => {
            if (!modal.classList.contains('hidden')) this.elements.deleteHistoryCancelBtn?.focus();
        });
    }

    closeDeleteHistoryModal() {
        const modal = this.elements.deleteHistoryModal;
        if (!modal) return;

        hideSurface(modal);

        if (this.deleteHistoryReturnFocusEl && typeof this.deleteHistoryReturnFocusEl.focus === 'function') {
            this.deleteHistoryReturnFocusEl.focus();
        }
        this.deleteHistoryReturnFocusEl = null;
    }

    isDeleteHistoryModalOpen() {
        const modal = this.elements.deleteHistoryModal;
        if (!modal) return false;
        return !modal.classList.contains('hidden');
    }

    async handleConfirmDeleteHistory() {
        if (this.isDeletingAllChats) return;
        this.isDeletingAllChats = true;

        const confirmBtn = this.elements.deleteHistoryConfirmBtn;
        const defaultLabel = confirmBtn?.dataset.originalText || confirmBtn?.textContent?.trim() || 'Delete all chats';

        if (confirmBtn) {
            confirmBtn.dataset.originalText = defaultLabel;
            confirmBtn.textContent = 'Deleting...';
            confirmBtn.disabled = true;
        }

        try {
            await this.deleteAllChats();
            this.closeDeleteHistoryModal();
        } catch (error) {
            console.error('Failed to delete chat history:', error);
            window.alert('Unable to delete chat history. Please try again.');
        } finally {
            if (confirmBtn) {
                confirmBtn.disabled = false;
                confirmBtn.textContent = defaultLabel;
            }
            this.isDeletingAllChats = false;
        }
    }

    setupDeleteHistoryControls() {
        const {
            deleteHistoryBtn,
            deleteHistoryCancelBtn,
            deleteHistoryConfirmBtn,
            deleteHistoryModal
        } = this.elements;

        if (!deleteHistoryBtn || !deleteHistoryCancelBtn || !deleteHistoryConfirmBtn || !deleteHistoryModal) {
            return;
        }

        deleteHistoryBtn.addEventListener('click', () => {
            this.openDeleteHistoryModal();
        });

        deleteHistoryCancelBtn.addEventListener('click', () => {
            this.closeDeleteHistoryModal();
        });

        if (!deleteHistoryConfirmBtn.dataset.originalText) {
            deleteHistoryConfirmBtn.dataset.originalText = deleteHistoryConfirmBtn.textContent.trim();
        }
        deleteHistoryConfirmBtn.addEventListener('click', () => {
            this.handleConfirmDeleteHistory();
        });

        deleteHistoryModal.addEventListener('click', (event) => {
            if (event.target === deleteHistoryModal) {
                this.closeDeleteHistoryModal();
            }
        });
    }

    /**
     * Escapes HTML special characters in text.
     * @param {string} text - The text to escape
     * @returns {string} HTML-safe text
     */
    escapeHtml(text) {
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }

    sanitizePersistedSessionAccess(session) {
        if (!this.inferenceService.sanitizePersistedAccess(session)) return;
        chatDB.saveSession(session).catch(error => {
            console.warn(
                'Failed to persist removal of an unverified session key:',
                error
            );
        });
    }

    cacheSessions(sessions) {
        if (!Array.isArray(sessions)) return;
        sessions.forEach(session => {
            if (session && session.id) {
                this.sanitizePersistedSessionAccess(session);
                this.normalizeSessionCouncilState(session);
                this.noteLoadedSession(session);
                this.state.sessionsById.set(session.id, session);
            }
        });
    }

    // Diagnostics only: a chat loaded from storage without the unexpired key
    // this tab held for it leaves an access-missing timeline event.
    noteLoadedSession(session) {
        const previous = this.state.sessionsById.get(session.id) || this.sessionsBeforeReload?.get(session.id) || null;
        if (previous === session) return;
        noteLoadedSession(session, previous);
    }

    insertSessionIntoList(session) {
        if (!session || !session.id) return;
        if (this.state.sessions.some(item => item.id === session.id)) return;
        // Search also populates the cache; cache membership is not sidebar membership.
        session = this.state.sessionsById.get(session.id) || session;
        this.sanitizePersistedSessionAccess(session);
        this.noteLoadedSession(session);

        this.normalizeSessionCouncilState(session);

        const updatedAt = session.updatedAt || session.createdAt || 0;
        let insertIndex = this.state.sessions.length;
        for (let i = 0; i < this.state.sessions.length; i += 1) {
            const compareSession = this.state.sessions[i];
            const compareUpdatedAt = compareSession.updatedAt || compareSession.createdAt || 0;
            if (updatedAt > compareUpdatedAt) {
                insertIndex = i;
                break;
            }
        }

        this.state.sessions.splice(insertIndex, 0, session);
        this.state.sessionsById.set(session.id, session);
    }

    async loadInitialSessions({ preserveSessions = false } = {}) {
        this.state.isLoadingSessions = true;
        try {
            if (typeof chatDB.getSessionsPage === 'function') {
                const { sessions, nextCursor } = await chatDB.getSessionsPage(SESSION_PAGE_SIZE);
                this.state.sessions = sessions;
                if (!preserveSessions) this.state.sessionsById = new Map();
                this.cacheSessions(sessions);
                this.state.sessionsPageCursor = nextCursor;
                this.state.hasMoreSessions = Boolean(nextCursor);
                return;
            }

            const fallbackSessions = await chatDB.getAllSessions();
            fallbackSessions.sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0));
            const page = fallbackSessions.slice(0, SESSION_PAGE_SIZE);
            this.state.sessions = page;
            if (!preserveSessions) this.state.sessionsById = new Map();
            this.cacheSessions(page);
            this.state.sessionsPageCursor = null;
            this.state.hasMoreSessions = fallbackSessions.length > page.length;
        } finally {
            this.state.isLoadingSessions = false;
        }
    }

    async loadMoreSessions() {
        if (this.state.isLoadingSessions || !this.state.hasMoreSessions) return;
        if (this.hasActiveSessionListCriteria()) return;

        this.state.isLoadingSessions = true;
        try {
            const { sessions, nextCursor } = await chatDB.getSessionsPage(
                SESSION_PAGE_SIZE,
                this.state.sessionsPageCursor
            );
            const listedIds = new Set(this.state.sessions.map(session => session.id));
            const newSessions = sessions
                .filter(session => !listedIds.has(session.id))
                .map(session => this.state.sessionsById.get(session.id) || session);
            this.migrateSessionsInBackground(newSessions);
            this.cacheSessions(newSessions);
            this.state.sessions.push(...newSessions);
            this.state.sessionsPageCursor = nextCursor;
            this.state.hasMoreSessions = Boolean(nextCursor);
        } finally {
            this.state.isLoadingSessions = false;
        }
        this.renderSessions();
    }

    async ensureSessionLoaded(sessionId) {
        if (!sessionId) return;
        const cachedSession = this.state.sessionsById.get(sessionId);
        // A chat carried across a reload (reloadSessions) is still re-read.
        if (cachedSession && cachedSession !== this.sessionsBeforeReload?.get(sessionId)) {
            this.insertSessionIntoList(cachedSession);
            return;
        }
        const session = await chatDB.getSession(sessionId);
        if (session) {
            this.migrateSessionsInBackground([session]);
            if (cachedSession) {
                this.noteLoadedSession(session);
                this.state.sessionsById.set(session.id, session);
            }
            this.insertSessionIntoList(session);
        }
    }

    /** Chats this tab is showing or writing in: a send, a reply or a retry in flight. */
    liveSessionIds() {
        const ids = new Set();
        if (this.state.currentSessionId) ids.add(this.state.currentSessionId);
        for (const [id, state] of this.sessionStreamingStates || []) if (state?.isStreaming) ids.add(id);
        for (const entry of (this.sendSubmissionsInFlight || new Map()).values()) if (entry?.sessionId) ids.add(entry.sessionId);
        for (const id of (this.regenerationJobs || new Map()).keys()) ids.add(id);
        return ids;
    }

    async reloadSessions() {
        // Kept until the reload has cached its sessions, so a chat that comes
        // back without the key this tab held is noticed (noteLoadedSession).
        this.sessionsBeforeReload = this.state.sessionsById;
        this.state.sessions = [];
        // The chats this tab is showing or writing in stay resolvable while
        // the list is rebuilt from storage: a send that lands during the
        // reload must find its session, and a reply being written must keep
        // reading as this tab's (otherwise it is painted as interrupted).
        // Fresh copies replace them as the pages load.
        const carried = new Map();
        for (const id of this.liveSessionIds()) {
            const session = this.sessionsBeforeReload.get(id);
            if (session) carried.set(id, session);
        }
        this.state.sessionsById = new Map(carried);
        this.state.sessionsPageCursor = null;
        this.state.hasMoreSessions = true;
        this.state.sessionSearchResults = null;
        this.state.sessionSearchResultsQuery = '';
        this.state.sessionSearchResultsKey = '';
        this.state.sessionSearchPending = false;
        try {
            await this.loadInitialSessions({ preserveSessions: true });
            await this.ensureSessionLoaded(this.state.currentSessionId);
        } finally {
            this.sessionsBeforeReload = null;
            // A carried chat that storage no longer has (deleted in another
            // tab) is dropped as before, unless this tab is still writing in it.
            for (const [id, session] of carried) {
                if (this.state.sessionsById.get(id) !== session) continue;
                const busy = this.sessionStreamingStates?.get(id)?.isStreaming === true
                    || Boolean(this.getPendingSend(id)) || this.regenerationJobs?.has(id) === true;
                if (!busy) this.state.sessionsById.delete(id);
            }
        }
        if (this.hasActiveSessionListCriteria()) {
            await this.updateSessionSearchResults();
        } else {
            this.renderSessions();
        }
    }

    handleStorageEvent(type, payload) {
        if (this.isCurrentSessionStreaming()) {
            this.pendingStorageRefresh = true;
            return;
        }

        if (type === 'sessions-updated' || type === 'sessions-cleared') {
            this.scheduleStorageReload();
        }

        if (type === 'messages-updated') {
            const sessionId = payload?.sessionId;
            if (!sessionId || sessionId === this.state.currentSessionId) {
                void this.renderMessages();
            }
        }
    }

    scheduleStorageReload() {
        if (this.storageReloadTimer) return;
        this.storageReloadTimer = setTimeout(async () => {
            this.storageReloadTimer = null;
            await this.reloadSessions();
        }, 400);
    }

    flushPendingStorageRefresh() {
        if (!this.pendingStorageRefresh) return;
        this.pendingStorageRefresh = false;
        this.scheduleStorageReload();
        void this.renderMessages();
    }

    mergeSessionLists(primary, secondary) {
        const merged = [];
        const seen = new Set();
        [primary, secondary].forEach(list => {
            if (!Array.isArray(list)) return;
            list.forEach(session => {
                if (!session || seen.has(session.id)) return;
                seen.add(session.id);
                merged.push(session);
            });
        });
        merged.sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0));
        return merged;
    }

    getNormalizedSessionSearchQuery() {
        return this.sessionSearchQuery.trim().toLowerCase();
    }

    hasActiveSessionFilters() {
        return Boolean(
            this.sessionFilters.starredOnly ||
            this.sessionFilters.dateMode !== 'all' ||
            this.sessionFilters.customDate
        );
    }

    hasActiveSessionListCriteria() {
        return Boolean(this.getNormalizedSessionSearchQuery() || this.hasActiveSessionFilters());
    }

    getSessionResultsKey() {
        return JSON.stringify({
            query: this.getNormalizedSessionSearchQuery(),
            starredOnly: this.sessionFilters.starredOnly,
            dateMode: this.sessionFilters.dateMode,
            customDate: this.sessionFilters.customDate || ''
        });
    }

    getSessionTimestamp(session) {
        return Number(session?.updatedAt || session?.createdAt || 0);
    }

    getLocalDateKey(timestamp) {
        const date = new Date(Number.isFinite(timestamp) ? timestamp : Date.now());
        const year = date.getFullYear();
        const month = String(date.getMonth() + 1).padStart(2, '0');
        const day = String(date.getDate()).padStart(2, '0');
        return `${year}-${month}-${day}`;
    }

    getStartOfLocalDay(date = new Date()) {
        return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
    }

    sessionMatchesDateFilter(session) {
        const timestamp = this.getSessionTimestamp(session);
        if (!timestamp) return false;

        const mode = this.sessionFilters.dateMode;
        if (this.sessionFilters.customDate) {
            return this.getLocalDateKey(timestamp) === this.sessionFilters.customDate;
        }
        if (mode === 'all') return true;

        const todayStart = this.getStartOfLocalDay();
        const sessionDayStart = this.getStartOfLocalDay(new Date(timestamp));
        const dayMs = 24 * 60 * 60 * 1000;

        if (mode === 'today') {
            return sessionDayStart === todayStart;
        }
        if (mode === 'yesterday') {
            return sessionDayStart === todayStart - dayMs;
        }
        if (mode === '7d') {
            return sessionDayStart >= todayStart - (6 * dayMs);
        }
        if (mode === '30d') {
            return sessionDayStart >= todayStart - (29 * dayMs);
        }
        return true;
    }

    sessionMatchesSidebarFilters(session) {
        if (!session) return false;
        if (this.sessionFilters.starredOnly && !session.starred) return false;
        return this.sessionMatchesDateFilter(session);
    }

    getSessionListEmptyText() {
        if (!this.hasActiveSessionListCriteria()) {
            return 'No chats yet';
        }
        if (this.sessionFilters.starredOnly && !this.getNormalizedSessionSearchQuery() &&
            this.sessionFilters.dateMode === 'all' && !this.sessionFilters.customDate) {
            return 'No starred chats';
        }
        return 'No matching chats';
    }

    resetSessionSearchResults() {
        this.state.sessionSearchResults = null;
        this.state.sessionSearchResultsQuery = '';
        this.state.sessionSearchResultsKey = '';
        this.state.sessionSearchPending = false;
    }

    async toggleSessionStar(sessionId) {
        if (!sessionId) return;
        const reservation = this.beginSessionMutation(sessionId);
        if (!reservation) { await this.acknowledgeSessionMutationBusy(sessionId); return false; }
        try {
            await this.ensureSessionLoaded(sessionId);
            const session = this.state.sessionsById.get(sessionId) || this.state.sessions.find(s => s.id === sessionId);
            if (!session) return;

            const nextStarred = !session.starred;
            session.starred = nextStarred;
            if (nextStarred) {
                session.starredAt = Date.now();
            } else {
                delete session.starredAt;
            }

            await chatDB.saveSession(session);
            this.resetSessionSearchResults();
            this.renderSessions();
            if (this.hasActiveSessionListCriteria()) {
                void this.updateSessionSearchResults();
            }
        } finally {
            this.endSessionMutation(sessionId, reservation);
        }
    }

    isValidSessionDateInput(value) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return false;
        const date = new Date(`${value}T00:00:00`);
        return !Number.isNaN(date.getTime()) && this.getLocalDateKey(date.getTime()) === value;
    }

    applySessionFilterChange(nextFilters = {}) {
        const current = this.sessionFilters;
        this.sessionFilters = {
            starredOnly: Boolean(nextFilters.starredOnly ?? current.starredOnly),
            dateMode: nextFilters.dateMode ?? current.dateMode,
            customDate: nextFilters.customDate ?? current.customDate
        };

        if (this.sessionFilters.dateMode !== 'custom' && nextFilters.customDate === undefined) {
            this.sessionFilters.customDate = '';
        }
        if (this.sessionFilters.customDate) {
            this.sessionFilters.dateMode = 'custom';
        }

        this.resetSessionSearchResults();
        this.renderSessions();
        this.updateSidebarFilterUI();
        if (this.sidebar) {
            this.sidebar.scrollToTop();
        }
        void this.updateSessionSearchResults();
    }

    clearSidebarFilters() {
        this.applySessionFilterChange({
            starredOnly: false,
            dateMode: 'all',
            customDate: ''
        });
    }

    updateSidebarFilterUI() {
        const btn = this.elements.sidebarFilterBtn;
        const menu = this.elements.sidebarFilterMenu;
        const rangeSelect = this.elements.sidebarFilterRangeSelect;
        const dateInput = this.elements.sidebarFilterDateInput;
        const filtersActive = this.hasActiveSessionFilters();

        if (btn) {
            btn.dataset.active = filtersActive ? 'true' : 'false';
            btn.setAttribute('aria-expanded', menu && !menu.classList.contains('hidden') ? 'true' : 'false');
        }
        if (!menu) return;

        const starToggle = menu.querySelector('[data-session-star-filter-toggle]');
        if (starToggle) {
            starToggle.classList.toggle('active', this.sessionFilters.starredOnly);
            starToggle.setAttribute('aria-pressed', this.sessionFilters.starredOnly ? 'true' : 'false');
        }
        if (rangeSelect && rangeSelect.value !== this.sessionFilters.dateMode) {
            rangeSelect.value = this.sessionFilters.customDate ? 'all' : this.sessionFilters.dateMode;
        }
        if (dateInput && dateInput.value !== this.sessionFilters.customDate) {
            dateInput.value = this.sessionFilters.customDate || '';
        }
        const clearBtn = this.elements.clearSidebarFiltersBtn;
        if (clearBtn) {
            clearBtn.disabled = !filtersActive;
            clearBtn.classList.toggle('opacity-50', !filtersActive);
        }
    }

    openSidebarFilterMenu() {
        const menu = this.elements.sidebarFilterMenu;
        if (!menu) return;
        showSurface(menu, 'dropdown');
        this.updateSidebarFilterUI();
    }

    closeSidebarFilterMenu() {
        const menu = this.elements.sidebarFilterMenu;
        if (!menu) return;
        hideSurface(menu);
        this.updateSidebarFilterUI();
    }

    toggleSidebarFilterMenu() {
        const menu = this.elements.sidebarFilterMenu;
        if (!menu) return;
        if (menu.classList.contains('hidden')) {
            this.openSidebarFilterMenu();
        } else {
            this.closeSidebarFilterMenu();
        }
    }

    async updateSessionSearchResults() {
        const rawQuery = this.sessionSearchQuery.trim();
        const hasCriteria = this.hasActiveSessionListCriteria();
        const resultsKey = this.getSessionResultsKey();
        if (!hasCriteria) {
            this.sessionSearchRequestId += 1;
            this.state.sessionSearchResults = null;
            this.state.sessionSearchResultsQuery = '';
            this.state.sessionSearchResultsKey = '';
            this.state.sessionSearchPending = false;
            this.renderSessions();
            return;
        }

        if (typeof chatDB.getAllSessions !== 'function') {
            this.sessionSearchRequestId += 1;
            this.state.sessionSearchResults = null;
            this.state.sessionSearchResultsQuery = '';
            this.state.sessionSearchResultsKey = '';
            this.state.sessionSearchPending = false;
            this.renderSessions();
            return;
        }

        const query = rawQuery.toLowerCase();
        const requestId = ++this.sessionSearchRequestId;
        this.state.sessionSearchPending = true;
        this.renderSessions();

        const results = [];
        try {
            const allSessions = await chatDB.getAllSessions();
            if (requestId !== this.sessionSearchRequestId) return;
            allSessions.sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0));

            let processed = 0;
            for (const session of allSessions) {
                // Large indexed histories otherwise monopolize the main thread
                // without an await. Let taps and newer searches run between batches.
                if (processed > 0 && processed % 50 === 0) {
                    await new Promise(resolve => setTimeout(resolve, 0));
                }
                if (requestId !== this.sessionSearchRequestId) {
                    return;
                }
                processed += 1;
                if (this.deletedSessionIds.has(session.id)) continue;

                let sessionToMatch = session;
                const filterMatches = this.sessionMatchesSidebarFilters(sessionToMatch);
                let matches = filterMatches;
                if (filterMatches && query) {
                    matches = this.sessionMatchesSearchQuery(sessionToMatch, query);
                }
                if (filterMatches && !matches && query && typeof sessionToMatch.conversationSearchText !== 'string') {
                    try {
                        await this.refreshSessionConversationSearchText(sessionToMatch, null, { persist: true });
                        matches = this.sessionMatchesSearchQuery(sessionToMatch, query);
                    } catch (error) {
                        console.warn('Failed to index session for sidebar search:', error);
                    }
                }

                if (matches) {
                    const loadedSession = this.state.sessionsById.get(sessionToMatch.id);
                    sessionToMatch = loadedSession || sessionToMatch;
                    results.push(sessionToMatch);
                    if (query && results.length >= SESSION_SEARCH_LIMIT) {
                        break;
                    }
                }
            }
        } catch (error) {
            console.warn('Session search failed:', error);
        }

        if (requestId !== this.sessionSearchRequestId) {
            return;
        }

        // A deletion can finish while another row's index or a batch yield is awaited.
        const liveResults = results.filter(session => !this.deletedSessionIds.has(session.id));
        this.state.sessionSearchResults = liveResults;
        this.state.sessionSearchResultsQuery = query;
        this.state.sessionSearchResultsKey = resultsKey;
        this.state.sessionSearchPending = false;
        this.cacheSessions(liveResults);
        this.renderSessions();
    }

    /**
     * Filters sessions based on the sidebar search query.
     * @returns {Array} Filtered sessions array
     */
    getFilteredSessions() {
        if (!this.hasActiveSessionListCriteria()) {
            return this.state.sessions;
        }

        const query = this.getNormalizedSessionSearchQuery();
        const inMemory = this.state.sessions.filter(session => {
            if (!this.sessionMatchesSidebarFilters(session)) return false;
            return !query || this.sessionMatchesSearchQuery(session, query);
        });

        if (this.state.sessionSearchResults && this.state.sessionSearchResultsKey === this.getSessionResultsKey()) {
            return this.mergeSessionLists(inMemory, this.state.sessionSearchResults);
        }

        return inMemory;
    }

    sessionMatchesSearchQuery(session, query) {
        if (!session || !query) return false;
        return this.searchFieldMatches(query, session.title) ||
            (Array.isArray(session.previousTitles) && session.previousTitles.some(title => this.searchFieldMatches(query, title))) ||
            this.searchFieldMatches(query, session.titleSource !== 'manual' ? session.titleSearchText : '') ||
            this.searchFieldMatches(query, session.conversationSearchText);
    }

    normalizeSearchQueryText(value) {
        return String(value || '')
            .toLowerCase()
            .replace(/\s+/g, ' ')
            .trim();
    }

    searchFieldMatches(query, field) {
        const normalizedQuery = this.normalizeSearchQueryText(query);
        const normalizedText = this.normalizeSearchQueryText(field);
        if (!normalizedQuery || !normalizedText) return false;

        if (normalizedText.includes(normalizedQuery)) {
            return true;
        }

        const queryTerms = normalizedQuery.split(' ').filter(Boolean);
        if (queryTerms.length > 1) {
            return queryTerms.every(term => this.searchTermMatchesText(term, normalizedText));
        }

        const [term] = queryTerms;
        if (this.searchTermMatchesText(term, normalizedText)) {
            return true;
        }
        return false;
    }

    searchTermMatchesText(term, text) {
        if (!term || !text) return false;
        const words = text.match(/[a-z0-9]+/g) || [];
        return words.some(word => {
            if (word === term) return true;
            if (term.length >= 3 && word.includes(term)) return true;
            return term.length >= 2 && word.startsWith(term);
        });
    }

    /**
     * Renders the sessions list (delegated to Sidebar component).
     */
    renderSessions() {
        // Hide skeleton loader when sessions are rendered for the first time
        const skeleton = document.getElementById('sessions-skeleton');
        const sessionsList = document.getElementById('sessions-list');
        const isFirstRender = skeleton && !skeleton.classList.contains('hidden');

        if (isFirstRender) {
            skeleton.classList.add('hidden');
            // Trigger reveal animation on sessions list
            if (sessionsList) {
                sessionsList.classList.add('sessions-revealing');
            }
        }

        if (this.sidebar) {
            this.sidebar.render();
        }
    }

    /**
     * Renders the current model display (delegated to ModelPicker component).
     */
    renderCurrentModel() {
        if (this.modelPicker) {
            this.modelPicker.renderCurrentModel();
        }
        this.chatInput?.refreshMultiModelSettingsUI?.();
        this.chatArea?.updateEditModelPickerButton?.();
        this.chatInput?.updateMemoryToggleUI?.();
        this.chatInput?.refreshFeatureAvailability?.();
        this.updateCouncilLayoutMode();
        this.rightPanel?.onModelSelectionChange?.();
    }

    updateCouncilLayoutMode(session = this.getCurrentSession(), messages = null) {
        if (typeof document === 'undefined') return;
        const isCouncilLayoutMode = this.sessionUsesCouncilLayout(session, messages);
        const isCouncilModeEnabled = session
            ? this.isCouncilModeActive(session)
            : this.supportsFeature('council', null) && this.pendingCouncilConfig?.enabled === true;
        const storedOutputMode = session?.councilConfig?.outputMode
            || this.pendingCouncilConfig?.outputMode
            || COUNCIL_OUTPUT_PARALLEL;
        const outputMode = isCouncilModeEnabled ? storedOutputMode : COUNCIL_OUTPUT_PARALLEL;
        document.documentElement.classList.toggle('council-layout-mode', isCouncilLayoutMode);
        document.documentElement.classList.toggle(
            'council-synthesis-layout-mode',
            isCouncilLayoutMode && outputMode === COUNCIL_OUTPUT_SYNTHESIS
        );
        this.updateWideModeButtonVisibility();
    }

    /**
     * Renders all messages for the current session (delegated to ChatArea component).
     */
    async renderMessages() {
        this.hideLinkPreview();
        const session = this.getCurrentSession();
        if (this.chatArea) {
            await this.chatArea.render();
        }
        this.renderInferenceWarnings();
        this.updateWideModeButtonVisibility();
        // Recovery never holds up the transcript, and uses its captured owner
        // rather than whichever chat happens to be selected after the read.
        if (session && this.runtime.restoreSession) void this.restoreRuntimeSession(session);
    }

    async restoreRuntimeSession(session) {
        if (!session || !this.runtime.restoreSession || this.deletingSessionIds.has(session.id)) return;
        try {
            const messages = await chatDB.getSessionMessages(session.id);
            if (this.deletingSessionIds.has(session.id) || !this.state.sessionsById.has(session.id)) return;
            await this.runtime.restoreSession(this.state.sessionsById.get(session.id), messages);
        } catch (error) {
            console.warn('Could not recover local usage estimates:', error?.message || 'Storage unavailable');
        }
    }

    /**
     * Updates wide mode button visibility and position.
     * Shows only when a session is active, adjusts position based on sidebar state.
     */
    updateWideModeButtonVisibility() {
        const btn = this.elements.wideModeBtn;
        if (!btn) return;

        const hasSession = !!this.getCurrentSession();
        const isMobile = this.isMobileView();
        const session = this.getCurrentSession();
        const usesParallelLayout = this.sessionUsesCouncilLayout(session);
        const parallelRequiresWide = usesParallelLayout
            && this.councilLayoutRequiresMultipleColumns(session);
        const isWide = document.documentElement.classList.contains('wide-mode') || usesParallelLayout;

        if (hasSession && !isMobile && !parallelRequiresWide) {
            btn.classList.remove('hidden');
            btn.classList.add('flex');
            // The toolbar's flex row places it: first, or after the
            // show-sidebar control when that is shown. (It once carried
            // left-4 / left-14 offsets from an absolute layout; those became
            // live again the moment the button got a tooltip, which makes it
            // position: relative, and pushed it up to 56px off its slot.)
            btn.classList.remove('left-4', 'left-14');
        } else {
            btn.classList.add('hidden');
            btn.classList.remove('flex');
        }
        btn.classList.toggle('wide-active', isWide);
        btn.setAttribute('aria-label', isWide ? 'Collapse view' : 'Expand view');
        btn.setAttribute('data-tooltip', isWide ? 'Narrow chat' : 'Widen chat');
        btn.setAttribute('aria-pressed', String(isWide));
        btn.querySelector('[data-wide-mode-icons]')?.setAttribute('data-state', isWide ? 'b' : 'a');
    }

    /**
     * Initializes wide mode state from persistent preferences.
     */
    async initWideMode() {
        const isWide = await preferencesStore.getPreference(PREF_KEYS.wideMode);
        this.applyWideMode(!!isWide);
    }

    /**
     * Initializes left sidebar visibility from persistent preferences.
     * Desktop restores the last explicit toggle state; mobile defaults to hidden.
     */
    async initSidebarVisibility() {
        if (this.isMobileView()) {
            this.hideSidebar({ persist: false, predictToolbar: false });
            return;
        }

        const isVisible = await preferencesStore.getPreference(PREF_KEYS.leftSidebarVisible, {
            isMobile: false
        });

        if (isVisible === false) {
            this.hideSidebar({ persist: false, predictToolbar: false });
        } else {
            this.showSidebar({ persist: false, predictToolbar: false });
        }
    }

    preserveChatBottomDuringWidthChange() {
        this.cancelWidthScrollAnchor?.();
        const sessionId = this.state.currentSessionId;
        this.cancelWidthScrollAnchor = preserveBottomDuringWidthChange({
            scroller: this.elements.chatArea,
            content: this.elements.messagesContainer,
            transitionElements: [this.elements.sidebar, document.getElementById('right-panel')],
            isCurrent: () => this.state.currentSessionId === sessionId
        });
    }

    applyWideMode(isWide) {
        if (document.documentElement.classList.contains('wide-mode') !== isWide) {
            this.preserveChatBottomDuringWidthChange();
        }
        document.documentElement.classList.toggle('wide-mode', isWide);
        this.updateWideModeButtonVisibility();
    }

    /**
     * Toggles wide mode on/off.
     */
    toggleWideMode() {
        const session = this.getCurrentSession();
        const hasParallelLayoutHistory = Boolean(
            session?.hasCouncilLayoutPreference ||
            session?.hasCouncilTranscript
        );
        if (hasParallelLayoutHistory && !this.councilLayoutRequiresMultipleColumns(session)) {
            this.preserveChatBottomDuringWidthChange();
            const isWide = document.documentElement.classList.contains('wide-mode') ||
                this.sessionUsesCouncilLayout(session);
            if (isWide) {
                session.councilLayoutCollapsed = true;
                this.applyWideMode(false);
                preferencesStore.savePreference(PREF_KEYS.wideMode, false);
            } else {
                delete session.councilLayoutCollapsed;
            }
            void chatDB.saveSession(session);
            this.updateCouncilLayoutMode(session);
            setTimeout(() => this.updateToolbarDivider(), 200);
            return;
        }
        const isWide = !document.documentElement.classList.contains('wide-mode');
        this.applyWideMode(isWide);
        preferencesStore.savePreference(PREF_KEYS.wideMode, isWide);
        // Recalculate toolbar divider after max-width transition completes (200ms)
        setTimeout(() => this.updateToolbarDivider(), 200);
    }

    /**
     * Exports the current chat session to a PDF file.
     * Delegates to pdfExport service.
     */
    async exportChatToPdf() {
        if (!this.getCurrentSession()) return;

        try {
            const { exportToPdf } = await import('./services/pdfExport.js');
            await exportToPdf(this.elements.messagesContainer);
        } catch (error) {
            console.error('PDF export failed:', error);
        }
    }

    /**
     * Exports one chat session as a local Markdown file without changing sessions.
     */
    async exportChatAsMarkdown(sessionId = this.state.currentSessionId) {
        const session = this.state.sessionsById?.get?.(sessionId) ||
            this.state.sessions.find(candidate => candidate.id === sessionId);
        if (!session) {
            this.showToast('Chat not found', 'error');
            return false;
        }

        try {
            const messages = await chatDB.getSessionMessages(session.id);
            const { downloadChatAsMarkdown } = await import('./services/chatMarkdownExport.js');
            downloadChatAsMarkdown(session, messages);
            this.showToast('Chat exported as Markdown', 'success');
            return true;
        } catch (error) {
            console.error('Markdown export failed:', error);
            this.showToast('Failed to export chat', 'error');
            return false;
        }
    }

    setSidebarHiddenAttribute(isHidden) {
        if (isHidden) {
            document.documentElement.setAttribute('data-left-sidebar-hidden', 'true');
        } else {
            document.documentElement.removeAttribute('data-left-sidebar-hidden');
        }
        const button = this.elements.showSidebarBtn;
        const label = isHidden ? 'Expand sidebar' : 'Collapse sidebar';
        button?.setAttribute('aria-expanded', String(!isHidden));
        button?.setAttribute('aria-label', label);
        const tooltipLabel = button?.querySelector('[data-sidebar-toggle-label]');
        if (tooltipLabel) tooltipLabel.textContent = label;
    }

    setSidebarClosingAttribute(isClosing) {
        if (isClosing) {
            document.documentElement.setAttribute('data-left-sidebar-closing', 'true');
        } else {
            document.documentElement.removeAttribute('data-left-sidebar-closing');
        }
    }

    getCurrentSidebarWidth() {
        const sidebar = this.elements.sidebar;
        if (!sidebar) return SIDEBAR_WIDTH;

        const inlineWidth = parseFloat(sidebar.style.width);
        if (Number.isFinite(inlineWidth) && inlineWidth > 0) {
            return inlineWidth;
        }

        const measuredWidth = sidebar.getBoundingClientRect().width;
        if (measuredWidth > 0) {
            return measuredWidth;
        }

        return SIDEBAR_WIDTH;
    }

    toggleSidebar() {
        const sidebar = this.elements.sidebar;
        if (!sidebar) return;

        const isHidden = sidebar.classList.contains('sidebar-hidden')
            || (this.isMobileView() && !sidebar.classList.contains('mobile-visible'));

        if (isHidden) {
            this.showSidebar();
        } else {
            this.hideSidebar();
        }
    }

    hideSidebar(options = {}) {
        this.sidebar?.closeAllMenus?.();
        const shouldPersist = options.persist ?? !this.isMobileView();
        const shouldPredictToolbar = options.predictToolbar !== false;
        const sidebar = this.elements.sidebar;
        const backdrop = this.elements.mobileSidebarBackdrop;

        if (!this.isMobileView() && sidebar && !sidebar.classList.contains('sidebar-hidden')) {
            this.preserveChatBottomDuringWidthChange();
        }

        clearTimeout(this.sidebarToggleButtonTimer);
        this.setSidebarClosingAttribute(true);

        if (sidebar) {
            // Use CSS class instead of inline styles
            sidebar.classList.add('sidebar-hidden');
            sidebar.classList.remove('mobile-visible');
            sidebar.inert = true;
        }
        this.setSidebarHiddenAttribute(true);
        this.sidebarToggleButtonTimer = setTimeout(() => {
            this.setSidebarClosingAttribute(false);
        }, SIDEBAR_CLOSE_DURATION_MS);
        if (backdrop) {
            backdrop.classList.remove('visible');
        }
        if (shouldPersist) {
            preferencesStore.savePreference(PREF_KEYS.leftSidebarVisible, false);
        }
        this.updateWideModeButtonVisibility();
        if (shouldPredictToolbar) {
            const sidebarWidth = this.getCurrentSidebarWidth();
            // Predict final width: sidebar is closing, main area will be WIDER
            // Only affects width on desktop, on mobile sidebar overlays
            // Cover before movement; measured gutters track each animation frame.
            this.updateToolbarDivider(this.isMobileView() ? 0 : sidebarWidth);
        } else {
            this.updateToolbarDivider();
        }
    }

    showSidebar(options = {}) {
        const shouldPersist = options.persist ?? !this.isMobileView();
        const shouldPredictToolbar = options.predictToolbar !== false;
        const sidebar = this.elements.sidebar;
        const backdrop = this.elements.mobileSidebarBackdrop;

        if (!this.isMobileView() && sidebar && sidebar.classList.contains('sidebar-hidden')) {
            this.preserveChatBottomDuringWidthChange();
        }

        clearTimeout(this.sidebarToggleButtonTimer);
        this.setSidebarClosingAttribute(false);

        // Only the phone app and phone browser use mutually exclusive rails.
        // This automatic dismissal must not change synced panel preferences.
        if (isPhoneAppLayout() && this.rightPanel) {
            this.rightPanel.closeRightPanel({ persist: false });
        }

        if (sidebar) {
            // Use CSS class instead of inline styles
            sidebar.classList.remove('sidebar-hidden');
            sidebar.inert = false;
            if (this.isMobileView()) {
                sidebar.classList.add('mobile-visible');
            } else {
                sidebar.classList.remove('mobile-visible');
            }
        }
        this.setSidebarHiddenAttribute(false);
        // Show backdrop only on mobile
        if (backdrop && this.isMobileView()) {
            backdrop.classList.add('visible');
        }
        if (shouldPersist) {
            preferencesStore.savePreference(PREF_KEYS.leftSidebarVisible, true);
        }
        this.updateWideModeButtonVisibility();
        if (shouldPredictToolbar) {
            const sidebarWidth = this.getCurrentSidebarWidth();
            // Predict final width: sidebar is opening, main area will be NARROWER
            // Only affects width on desktop, on mobile sidebar overlays
            this.updateToolbarDivider(this.isMobileView() ? 0 : -sidebarWidth);
        } else {
            this.updateToolbarDivider();
        }
    }

    isMobileView() {
        return window.innerWidth < 1100;
    }

    setupSidebarFilterControls() {
        if (this.sidebarFilterControlsAttached) return;
        this.sidebarFilterControlsAttached = true;

        if (this.elements.sidebarFilterBtn) {
            this.elements.sidebarFilterBtn.addEventListener('click', (event) => {
                event.stopPropagation();
                this.toggleSidebarFilterMenu();
            });
        }

        if (this.elements.sidebarFilterMenu) {
            this.elements.sidebarFilterMenu.addEventListener('click', (event) => {
                event.stopPropagation();

                const starToggle = event.target.closest('[data-session-star-filter-toggle]');
                if (starToggle) {
                    this.applySessionFilterChange({
                        starredOnly: !this.sessionFilters.starredOnly
                    });
                    return;
                }

                if (event.target.closest('#clear-sidebar-filters')) {
                    this.clearSidebarFilters();
                }
            });
        }

        if (this.elements.sidebarFilterRangeSelect) {
            this.elements.sidebarFilterRangeSelect.addEventListener('click', (event) => {
                event.stopPropagation();
            });
            this.elements.sidebarFilterRangeSelect.addEventListener('change', (event) => {
                this.applySessionFilterChange({
                    dateMode: event.target.value || 'all',
                    customDate: ''
                });
            });
        }

        if (this.elements.sidebarFilterDateInput) {
            this.elements.sidebarFilterDateInput.addEventListener('click', (event) => {
                event.stopPropagation();
            });
            this.elements.sidebarFilterDateInput.addEventListener('change', (event) => {
                const value = event.target.value;
                const isValidDate = this.isValidSessionDateInput(value);
                this.applySessionFilterChange({
                    dateMode: value && isValidDate ? 'custom' : 'all',
                    customDate: isValidDate ? value : ''
                });
            });
        }

        document.addEventListener('click', (event) => {
            const menu = this.elements.sidebarFilterMenu;
            const button = this.elements.sidebarFilterBtn;
            if (!menu || menu.classList.contains('hidden')) return;
            if (menu.contains(event.target) || button?.contains(event.target)) return;
            this.closeSidebarFilterMenu();
        });

        document.addEventListener('keydown', (event) => {
            if (event.key === 'Escape') {
                this.closeSidebarFilterMenu();
            }
        });
        this.updateSidebarFilterUI();
    }

    setupPageLifecycleListeners() {
        // Preserve pending turns only once navigation actually hides the page.
        // beforeunload can be canceled, leaving the current page active.
        window.addEventListener('pagehide', () => { this.pageUnloading = true; });
        window.addEventListener('pageshow', () => { this.pageUnloading = false; });
    }

    /**
     * Sets up all event listeners. Delegates component-specific listeners to respective components.
     */
    setupEventListeners() {
        if (this.eventListenersAttached) {
            return;
        }
        this.eventListenersAttached = true;

        // Delegate to components for their specific listeners
        if (this.chatInput) {
            this.chatInput.setupEventListeners();
        }
        if (this.modelPicker) {
            this.modelPicker.setupEventListeners();
        }

        this.setupDeleteHistoryControls();

        this.setupPageLifecycleListeners();

        // New chat button
        this.elements.newChatBtn.addEventListener('click', () => {
            this.handleNewChatRequest();
        });

        // Status dot button handler - toggles floating panel
        const statusDotBtn = document.getElementById('status-dot-btn');
        if (statusDotBtn) {
            statusDotBtn.addEventListener('click', () => {
                if (this.floatingPanel) {
                    this.floatingPanel.toggle();
                }
            });
        }

        // Toggle right panel button (shows when panel is hidden, but acts as toggle)
        if (this.elements.showRightPanelBtn) {
            this.elements.showRightPanelBtn.addEventListener('click', () => {
                if (this.rightPanel) {
                    this.rightPanel.toggle();
                }
            });
        }

        // Share button
        if (this.elements.shareBtn) {
            this.elements.shareBtn.addEventListener('click', async () => {
                await this.showShareManagementModal();
            });
        }

        // One fixed control opens and closes the sidebar without moving focus.
        if (this.elements.showSidebarBtn) {
            this.elements.showSidebarBtn.addEventListener('click', () => {
                this.toggleSidebar();
            });
        }

        // Wide mode button
        if (this.elements.wideModeBtn) {
            this.elements.wideModeBtn.addEventListener('click', () => {
                this.toggleWideMode();
            });
        }

        // Close sidebar on mobile when clicking outside
        document.addEventListener('click', (e) => {
            if (this.isMobileView()) {
                const sidebar = this.elements.sidebar;
                const showBtn = this.elements.showSidebarBtn;

                if (sidebar && sidebar.classList.contains('mobile-visible')) {
                    // Check if click is outside sidebar and not on the show button
                    if (!sidebar.contains(e.target) && !showBtn?.contains(e.target)) {
                        this.hideSidebar();
                    }
                }
            }
        });

        this.setupFileDragAndDrop();

        // Close sidebar when clicking backdrop
        if (this.elements.mobileSidebarBackdrop) {
            this.elements.mobileSidebarBackdrop.addEventListener('click', () => {
                this.hideSidebar();
            });
        }

        // Session search input
        if (this.elements.searchRoomsInput) {
            this.elements.searchRoomsInput.addEventListener('input', (e) => {
                this.sessionSearchQuery = e.target.value;
                this.renderSessions();
                clearTimeout(this.sessionSearchDebounce);
                if (!this.sessionSearchQuery.trim()) {
                    this.updateSessionSearchResults();
                    return;
                }
                this.sessionSearchDebounce = setTimeout(() => {
                    this.updateSessionSearchResults();
                }, SESSION_SEARCH_DEBOUNCE);
            });
        }

        this.setupSidebarFilterControls();

        if (this.elements.sessionsScrollArea) {
            this.elements.sessionsScrollArea.addEventListener('scroll', () => {
                if (this.sidebar) {
                    this.sidebar.handleScroll();
                }
                if (this.hasActiveSessionListCriteria()) return;
                const { scrollTop, scrollHeight, clientHeight } = this.elements.sessionsScrollArea;
                if (scrollHeight - scrollTop - clientHeight < SESSION_SCROLL_LOAD_THRESHOLD) {
                    this.loadMoreSessions();
                }
            }, { passive: true });
        }

        // File upload button - triggers file input
        if (this.elements.fileUploadBtn) {
            this.elements.fileUploadBtn.addEventListener('click', () => {
                this.elements.fileUploadInput.click();
            });
        }

        // File input change - handles file selection
        if (this.elements.fileUploadInput) {
            this.elements.fileUploadInput.addEventListener('change', async (e) => {
                const files = Array.from(e.target.files);
                if (files.length > 0) {
                    await this.handleFileUpload(files);
                    // Reset the input value to allow re-selecting the same files
                    e.target.value = '';
                }
            });
        }

        // Keyboard shortcuts
        document.addEventListener('keydown', (e) => {
            // Cmd/Ctrl + / for new chat
            if ((e.metaKey || e.ctrlKey) && e.key === '/') {
                e.preventDefault();
                this.handleNewChatRequest();
            }

            // Cmd/Ctrl + K for model picker
            if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
                e.preventDefault();
                if (this.modelPicker) {
                    this.modelPicker.toggle({ focusSearch: true });
                }
            }

            // Cmd/Ctrl + J for the second Parallel model picker
            if ((e.metaKey || e.ctrlKey) && e.key === 'j') {
                const session = this.getCurrentSession();
                const pendingCouncilEnabled = this.supportsFeature('council', session) && this.pendingCouncilConfig?.enabled === true;
                if (this.modelPicker && (this.isCouncilModeActive(session) || pendingCouncilEnabled)) {
                    e.preventDefault();
                    this.modelPicker.toggle({ selectionMode: 'council-secondary', focusSearch: true });
                }
            }

            // Cmd/Ctrl + L for the Council synthesis model picker
            if ((e.metaKey || e.ctrlKey) && (e.key === 'l' || e.key === 'L')) {
                const session = this.getCurrentSession();
                const isCouncilReviewEnabled = session
                    ? this.isCouncilModeActive(session) && session?.councilConfig?.outputMode === COUNCIL_OUTPUT_SYNTHESIS
                    : this.pendingCouncilConfig?.enabled === true && this.pendingCouncilConfig?.outputMode === COUNCIL_OUTPUT_SYNTHESIS;
                const isSettingsOpen = this.elements.settingsMenu
                    && !this.elements.settingsMenu.classList.contains('hidden');
                if (this.supportsFeature('council', session) && this.modelPicker && (isCouncilReviewEnabled || isSettingsOpen)) {
                    e.preventDefault();
                    if (isSettingsOpen) {
                        hideSurface(this.elements.settingsMenu);
                        this.elements.settingsBtn?.classList.remove('tooltip-disabled');
                    }
                    this.modelPicker.toggle({ selectionMode: 'council-synthesis', focusSearch: true });
                }
            }

            // Cmd/Ctrl + \ for sidebar collapse/expand
            if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && (e.key === '\\' || e.code === 'Backslash')) {
                e.preventDefault();
                this.toggleSidebar();
            }

            // Cmd/Ctrl + Shift + M for memory editor
            if ((e.metaKey || e.ctrlKey) && e.shiftKey && (e.key === 'm' || e.key === 'M')) {
                e.preventDefault();
                if (this.memoryFeatureEnabled === false || !this.supportsFeature('memory')) {
                    this.showToast?.(this.getFeatureUnavailableReason('memory') || 'Memory is off in settings.', 'info', 3000);
                    return;
                }
                if (this.memoryEditor) {
                    this.memoryEditor.isOpen ? this.memoryEditor.close() : this.memoryEditor.open();
                }
            }

            // Cmd/Ctrl + Shift + F for search focus
            if ((e.metaKey || e.ctrlKey) && e.shiftKey && (e.key === 'f' || e.key === 'F')) {
                e.preventDefault();
                this.elements.searchRoomsInput?.focus();
            }

            // Cmd/Ctrl + Z for undo - handle file paste undo if there are file operations
            if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key === 'z') {
                if (this.fileUndoStack.length > 0) {
                    e.preventDefault();
                    this.undoFilePaste();
                }
                // If no file undo available, let native text undo work
            }

            // Cmd/Ctrl + Shift + Backspace for clear chat (temporarily disabled)
            // if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key === 'Backspace') {
            //     e.preventDefault();
            //     const session = this.getCurrentSession();
            //     if (session) {
            //         chatDB.deleteSessionMessages(session.id);
            //         this.renderMessages();
            //     }
            // }

            // Escape to close modal
            if (e.key === 'Escape' && !this.elements.modelPickerModal.classList.contains('hidden')) {
                if (this.modelPicker) {
                    this.modelPicker.close();
                }
            }

            if (e.key === 'Escape' && this.isDeleteHistoryModalOpen()) {
                this.closeDeleteHistoryModal();
            }

            // Escape to close settings menu and session menus
            if (e.key === 'Escape') {
                if (!this.elements.settingsMenu.classList.contains('hidden')) {
                    hideSurface(this.elements.settingsMenu);
                }
                document.querySelectorAll('.session-menu').forEach(menu => {
                    hideSurface(menu);
                });
            }

            // Arrow key navigation for sidebar sessions
            if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && this.sidebar) {
                const active = document.activeElement;
                const isSearchFocused = active === this.elements.searchRoomsInput;
                const isTextInputFocused = active && (
                    active.tagName === 'TEXTAREA' ||
                    (active.tagName === 'INPUT' && !isSearchFocused) ||
                    active.isContentEditable
                );

                // Don't interfere with text input navigation
                if (isTextInputFocused) {
                    return;
                }

                // If search input is focused and pressing down, navigate to first result
                if (isSearchFocused && e.key === 'ArrowDown') {
                    e.preventDefault();
                    const orderedSessions = this.sidebar.getSessionsInDisplayOrder();
                    if (orderedSessions.length > 0) {
                        this.switchSession(orderedSessions[0].id);
                        this.elements.searchRoomsInput.blur();
                    }
                    return;
                }

                // If search is focused and up is pressed, do nothing (stay in input)
                if (isSearchFocused && e.key === 'ArrowUp') {
                    return;
                }

                // Navigate between sessions when no text input is focused
                e.preventDefault();
                const direction = e.key === 'ArrowUp' ? 'up' : 'down';
                this.sidebar.navigateSession(direction);
                return;
            }

            // Check if any input field is currently focused
            const activeElement = document.activeElement;
            const isInputFocused = activeElement && (
                activeElement.tagName === 'INPUT' ||
                activeElement.tagName === 'TEXTAREA' ||
                activeElement.isContentEditable
            );

            // Enter and Space activate a focused control using its native click.
            if ((e.key === 'Enter' || e.key === ' ') && e.target?.closest?.('button, summary, a[href], [role="button"]')) return;

            // Send message on Enter if no input is focused and there's unsent text.
            // Never from behind a dialog (Log in, Account, Welcome): the page
            // the message would go to is not the one the person is looking at.
            if (e.key === 'Enter' &&
                !isInputFocused &&
                !e.shiftKey &&
                !e.metaKey &&
                !e.ctrlKey &&
                !e.altKey &&
                !this.elements.sendBtn.disabled &&
                this.elements.modelPickerModal.classList.contains('hidden') &&
                !hasOpenModalDialog()) {
                e.preventDefault();
                const pending = this.getPendingSend();
                const action = enterKeyAction({
                    streaming: this.isCurrentSessionStreaming() || !!pending,
                    draft: this.elements.messageInput?.value,
                    sendDisabled: this.elements.sendBtn.disabled,
                    pendingText: pending ? pending.composerText ?? pending.rawContent ?? '' : null
                });
                if (action === 'stop') {
                    this.stopCurrentSessionStreaming();
                } else if (action === 'send') {
                    this.sendMessage();
                }
                return;
            }

            // Auto-focus message input when typing
            // Only auto-focus if:
            // - No input/textarea is currently focused
            // - Not using modifier keys (Cmd/Ctrl/Alt)
            // - Key is a printable character
            // - Model picker is closed
            // - No share modal is open
            // - No dialog is up (typing belongs to the dialog, not the page behind it)
            if (!isInputFocused &&
                !e.metaKey &&
                !e.ctrlKey &&
                !e.altKey &&
                e.key.length === 1 &&
                this.elements.modelPickerModal.classList.contains('hidden') &&
                !this.ui.shareModals.currentModal &&
                !hasOpenModalDialog()) {
                this.elements.messageInput.focus();
            }
        });

        // Handle global paste events for files and text
        document.addEventListener('paste', async (e) => {
            const activeElement = document.activeElement;
            const isInputFocused = activeElement && (
                activeElement.tagName === 'INPUT' ||
                activeElement.tagName === 'TEXTAREA' ||
                activeElement.isContentEditable
            );

            const items = e.clipboardData?.items;
            if (!items) return;

            // Extract files and text SYNCHRONOUSLY before any async operations
            // (clipboard data becomes inaccessible after async operations)
            const fileBlobsData = [];
            let hasTextItem = false;

            for (let i = 0; i < items.length; i++) {
                if (items[i].kind === 'file') {
                    const blob = items[i].getAsFile();
                    if (blob) {
                        fileBlobsData.push({ blob, type: items[i].type });
                    }
                } else if (items[i].kind === 'string' && items[i].type === 'text/plain') {
                    hasTextItem = true;
                }
            }

            // If input is focused and there are NO files, let native text paste work
            if (isInputFocused && fileBlobsData.length === 0) {
                return;
            }

            // Handle files (always, regardless of focus state - native behavior doesn't support file paste)
            if (fileBlobsData.length > 0) {
                e.preventDefault();
                try {
                    const { getExtensionFromMimeType, validateFile } = await import('./services/fileUtils.js');
                    const filesToUpload = [];
                    const editTextarea = activeElement?.closest?.('.edit-prompt-textarea');
                    const editMessageId = editTextarea?.dataset?.messageId || null;

                    for (const { blob } of fileBlobsData) {
                        let filename = blob.name;
                        if (!filename) {
                            const extension = getExtensionFromMimeType(blob.type);
                            filename = `pasted-file-${Date.now()}.${extension || 'bin'}`;
                        }

                        const file = this.convertBlobToFile(blob, filename);
                        const validation = await validateFile(file);
                        if (validation.valid) {
                            filesToUpload.push(file);
                        } else {
                            console.warn('File validation failed:', validation.error);
                        }
                    }

                    if (filesToUpload.length > 0) {
                        if (editMessageId && this.editDrafts.has(editMessageId)) {
                            await this.handleEditFileUpload(editMessageId, filesToUpload);
                        } else {
                            await this.handleFileUpload(filesToUpload);
                            // Focus input after file upload
                            requestAnimationFrame(() => {
                                this.elements.messageInput.focus();
                            });
                        }
                    }
                } catch (error) {
                    console.error('Error handling pasted files:', error);
                }
                return; // Don't also paste text when pasting files
            }

            // Handle text paste only when NO input is focused (global text paste)
            const pastedText = e.clipboardData.getData('text/plain');
            if (pastedText) {
                e.preventDefault();
                const input = this.elements.messageInput;
                input.focus();
                // Use execCommand to insert text - preserves browser's undo/redo stack
                // Note: execCommand is deprecated but has no modern replacement for undo-compatible text insertion
                document.execCommand('insertText', false, pastedText); // eslint-disable-line
                // Trigger input event to update UI (auto-resize, send button state)
                input.dispatchEvent(new Event('input', { bubbles: true }));
            }
        });
    }

    /**
     * Sets up file drag and drop events for the entire window.
     * Shows an overlay when files are dragged over the window.
     */
    setupFileDragAndDrop() {
        const overlay = this.elements.dropZoneOverlay;
        if (!overlay) return;

        let dragCounter = 0;
        let activeEditDropCard = null;

        const isFileDrag = (event) => (
            event.dataTransfer
            && event.dataTransfer.types
            && event.dataTransfer.types.includes('Files')
        );

        const getEditDropCard = (target) => {
            const hoveredCard = target?.closest?.('.edit-prompt-input-card') || null;
            if (hoveredCard) return hoveredCard;

            const activeTextarea = document.activeElement?.closest?.('.edit-prompt-textarea') || null;
            if (activeTextarea) return activeTextarea.closest?.('.edit-prompt-input-card') || null;

            if (this.editingMessageId && this.editDrafts.has(this.editingMessageId)) {
                const editingTextarea = Array.from(document.querySelectorAll('.edit-prompt-textarea'))
                    .find(textarea => textarea.dataset.messageId === this.editingMessageId);
                return editingTextarea?.closest?.('.edit-prompt-input-card') || null;
            }

            return null;
        };

        const clearEditDropCard = () => {
            if (activeEditDropCard) {
                activeEditDropCard.classList.remove('edit-prompt-drag-active');
                activeEditDropCard = null;
            }
        };

        const updateDragFeedback = (target) => {
            const editDropCard = getEditDropCard(target);
            if (editDropCard) {
                overlay.classList.add('hidden');
                if (activeEditDropCard && activeEditDropCard !== editDropCard) {
                    activeEditDropCard.classList.remove('edit-prompt-drag-active');
                }
                activeEditDropCard = editDropCard;
                activeEditDropCard.classList.add('edit-prompt-drag-active');
                return;
            }

            clearEditDropCard();
            overlay.classList.remove('hidden');
        };

        const clearDragFeedback = () => {
            overlay.classList.add('hidden');
            clearEditDropCard();
        };

        window.addEventListener('dragenter', (e) => {
            e.preventDefault();
            // Check if dragging files
            if (isFileDrag(e)) {
                dragCounter++;
                if (dragCounter === 1) {
                    updateDragFeedback(e.target);
                }
            }
        });

        window.addEventListener('dragleave', (e) => {
            e.preventDefault();
            if (isFileDrag(e)) {
                dragCounter--;
                if (dragCounter <= 0) {
                    dragCounter = 0;
                    clearDragFeedback();
                }
            }
        });

        window.addEventListener('dragover', (e) => {
            e.preventDefault(); // Necessary to allow dropping
            if (isFileDrag(e)) {
                updateDragFeedback(e.target);
            }
        });

        window.addEventListener('drop', async (e) => {
            e.preventDefault();
            dragCounter = 0;
            const editCard = getEditDropCard(e.target);
            clearDragFeedback();

            if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                const files = Array.from(e.dataTransfer.files);
                const droppedEditMessageId = editCard?.querySelector?.('.edit-prompt-textarea')?.dataset?.messageId || null;
                const activeEditMessageId = document.activeElement?.closest?.('.edit-prompt-textarea')?.dataset?.messageId || null;
                const editMessageId = droppedEditMessageId || activeEditMessageId;

                if (editMessageId && this.editDrafts.has(editMessageId)) {
                    await this.handleEditFileUpload(editMessageId, files);
                } else {
                    await this.handleFileUpload(files);
                }
            }
        });
    }

    /**
     * Updates theme controls based on current preference (delegated to ChatInput).
     * @param {string} preference - Theme preference
     * @param {string} effectiveTheme - Actual theme being used
     */
    updateThemeControls(preference, effectiveTheme) {
        if (this.chatInput) {
            this.chatInput.updateThemeControls(preference, effectiveTheme);
        }
    }

    /**
     * Enriches citations with locally derived metadata and updates the UI.
     * @param {Object} message - The message containing citations
     */
    async enrichCitationsAndUpdateUI(message) {
        if (!message.citations || message.citations.length === 0) return;

        try {
            // Import the local-only URL metadata service.
            const { fetchUrlMetadata } = await import('./services/urlMetadata.js');

            // Derive metadata for all citations without network requests.
            const metadataPromises = message.citations.map(citation =>
                fetchUrlMetadata(citation.url)
                    .then(metadata => {
                        // Update citation with metadata
                        citation.title = metadata.title || citation.title;
                        citation.description = metadata.description;
                        citation.favicon = metadata.favicon;
                        citation.domain = metadata.domain;
                    })
                    .catch(err => {
                        console.debug('Failed to fetch metadata for', citation.url);
                    })
            );

            await Promise.all(metadataPromises);

            // Save updated message with enriched citations
            await chatDB.saveMessage(message);

            // Re-render the message to show updated citations
            if (this.chatArea) {
                await this.chatArea.finalizeStreamingMessage(message, { forceFullRender: true });
            }
        } catch (error) {
            console.debug('Error enriching citations:', error);
        }
    }

    resetMessageInputLayout({ resetScroll = false } = {}) {
        const input = this.elements.messageInput;
        if (!input) return;
        input.style.height = '24px';
        if (resetScroll) {
            input.scrollTop = 0;
            input.scrollLeft = 0;
            // Force Safari to completely recalculate textarea layout
            // by toggling display - this clears Safari's cached content rendering
            const origDisplay = input.style.display;
            input.style.display = 'none';
            void input.offsetHeight; // Force reflow
            input.style.display = origDisplay || '';
        }
    }

    deferInitialInputFocus() {
        const retryFocus = () => this.focusMessageInput();

        // Initial focus right away
        this.focusMessageInput({ force: true });
        // Re-assert focus after initial layout/render passes
        requestAnimationFrame(retryFocus);
        setTimeout(retryFocus, 150);
        window.addEventListener('load', retryFocus, { once: true });
        window.addEventListener('focus', retryFocus, { once: true });
    }

    focusMessageInput({ force = false } = {}) {
        const input = this.elements.messageInput;
        if (!input || input.disabled || isPhoneComposer(input)) return;
        // Startup autofocus must not steal focus from an authentication intent.
        if (this.accountModal?.isOpen) return;

        const active = document.activeElement;
        if (!force && active && active !== document.body && active !== document.documentElement && active !== input) {
            return;
        }

        if (input.offsetParent === null) return;

        input.focus({ preventScroll: true });
        try {
            const len = input.value.length;
            input.setSelectionRange(len, len);
        } catch (error) {
            // Some browsers may not support selection on focus; ignore.
        }
    }

    updateInputState() {
        const hasContent = Boolean(this.elements.messageInput.value.trim() || this.uploadedFiles.length > 0
            || this.chatArea?.hasComposerAnnotations?.());
        const isStreaming = this.isCurrentSessionStreaming();
        const sessionId = this.state.currentSessionId;
        const isSwitchingSession = Boolean(this.sessionSwitchInFlight);
        const isAcceptingSend = Boolean(this.getPendingSend(sessionId)) && !isStreaming;
        const isTimelineBusy = Boolean(this.exclusiveSessionMutationOwners?.has(sessionId)) && !isStreaming;
        const isPreparing = isStreaming && this.getSessionStreamingState(sessionId).phase === 'preparing-access';
        const isBusy = isSwitchingSession || isAcceptingSend || isTimelineBusy || isPreparing;
        const shouldBeDisabled = isSwitchingSession || isAcceptingSend || isTimelineBusy || (!isStreaming && !hasContent);

        // Drafting remains available while work runs. Only navigation briefly
        // locks it while the selected chat and its transcript are changing.
        this.elements.messageInput.disabled = isSwitchingSession;
        this.elements.sendBtn.disabled = shouldBeDisabled;

        this.elements.sendBtn.classList.toggle('opacity-40', shouldBeDisabled && !isBusy);
        this.elements.sendBtn.classList.toggle('opacity-100', !shouldBeDisabled || isBusy);
        this.elements.sendBtn.setAttribute('aria-busy', String(isBusy));

        const renderSendVisual = (state, html) => {
            if (this.elements.sendBtn.dataset.visualState === state) return;
            this.elements.sendBtn.dataset.visualState = state;
            this.elements.sendBtn.innerHTML = html;
        };

        // Update button icon based on streaming state
        if (isBusy) {
            renderSendVisual('busy', '<span class="chat-send-progress" aria-hidden="true"></span>');
            this.elements.sendBtn.setAttribute('aria-label', isSwitchingSession ? 'Loading selected chat'
                : isPreparing ? 'Cancel preparation' : isAcceptingSend ? 'Sending message' : 'Finishing chat action');
            this.elements.sendBtn.classList.add('bg-primary', 'hover:bg-primary/90', 'text-primary-foreground');
            this.elements.sendBtn.classList.remove('bg-destructive', 'hover:bg-destructive/90', 'text-destructive-foreground');
            this.elements.messageInput.placeholder = isSwitchingSession ? 'Loading selected chat…' : 'Ask anything';
        } else if (isStreaming) {
            // Change to stop icon (simple square)
            renderSendVisual('streaming', `
                <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" class="w-3 h-3">
                    <rect x="4" y="4" width="16" height="16" rx="2"/>
                </svg>
            `);
            this.elements.sendBtn.setAttribute('aria-label', 'Stop response');
            // Change button style to indicate stop
            this.elements.sendBtn.classList.add('bg-destructive', 'hover:bg-destructive/90', 'text-destructive-foreground');
            this.elements.sendBtn.classList.remove('bg-primary', 'hover:bg-primary/90', 'text-primary-foreground');
            this.elements.messageInput.placeholder = 'Waiting for response...';
        } else {
            // Restore send icon
            renderSendVisual('idle', `
                <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor" class="w-4 h-4">
                    <path stroke-linecap="round" stroke-linejoin="round" d="M4.5 10.5 12 3m0 0 7.5 7.5M12 3v18" />
                </svg>
            `);
            this.elements.sendBtn.setAttribute('aria-label', 'Send message');
            // Restore primary button style
            this.elements.sendBtn.classList.add('bg-primary', 'hover:bg-primary/90', 'text-primary-foreground');
            this.elements.sendBtn.classList.remove('bg-destructive', 'hover:bg-destructive/90', 'text-destructive-foreground');

            // Set placeholder based on state
            if (this.searchEnabled) {
                // For now, use the same placeholder as the default when search is enabled
                this.elements.messageInput.placeholder = "Ask anything";
            } else {
                this.elements.messageInput.placeholder = "Ask anything";
            }
        }
        this.uiOptions?.presentation?.renderComposer?.(this.getCurrentSession());
    }

    async handleFileUpload(files) {
        const { validateFile } = await import('./services/fileUtils.js');

        const validFiles = [];
        const errors = [];

        for (const file of files) {
            const validation = await validateFile(file);
            if (validation.valid) {
                validFiles.push(file);
            } else {
                errors.push(validation.error);
            }
        }

        if (validFiles.length > 0) {
            // Track for undo: record how many files were added
            this.fileUndoStack.push(validFiles.length);
            this.uploadedFiles.push(...validFiles);
            this.renderFilePreviews();
            this.updateFileCountBadge();
            this.updateInputState();
            // Focus the input field so user can immediately type
            this.elements.messageInput.focus();
        }

        if (errors.length > 0) {
            this.showErrorNotification(errors.join('\n\n'));
        }
    }

    /**
     * Undo the most recent file paste operation.
     * @returns {boolean} True if an undo was performed
     */
    undoFilePaste() {
        if (this.fileUndoStack.length === 0) return false;

        const count = this.fileUndoStack.pop();
        // Remove the last 'count' files from uploadedFiles
        this.uploadedFiles.splice(-count, count);
        this.renderFilePreviews();
        this.updateFileCountBadge();
        this.updateInputState();
        return true;
    }

    /**
     * Converts a Blob (from clipboard) to a File object with proper metadata.
     * @param {Blob} blob - The image blob from clipboard
     * @param {string} filename - The filename to assign
     * @returns {File} File object
     */
    convertBlobToFile(blob, filename) {
        return new File([blob], filename, {
            type: blob.type,
            lastModified: Date.now()
        });
    }

    showErrorNotification(message) {
        // Create notification element
        const notification = document.createElement('div');
        notification.className = 'fixed top-4 right-4 z-50 max-w-md bg-destructive/90 text-white px-4 py-3 rounded-lg shadow-lg border border-destructive animate-in slide-in-from-top-5 fade-in';
        notification.innerHTML = `
            <div class="flex items-start gap-3">
                <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor" class="w-5 h-5 flex-shrink-0 mt-0.5">
                    <path stroke-linecap="round" stroke-linejoin="round" d="M12 9v3.75m9-.75a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9 3.75h.008v.008H12v-.008Z" />
                </svg>
                <div class="flex-1">
                    <div class="font-semibold text-sm mb-1">Error</div>
                    <div class="text-sm opacity-90 whitespace-pre-line">${message}</div>
                </div>
                <button onclick="this.parentElement.parentElement.remove()" class="flex-shrink-0 hover:opacity-70 transition-opacity">
                    <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor" class="w-5 h-5">
                        <path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12" />
                    </svg>
                </button>
            </div>
        `;

        document.body.appendChild(notification);

        // Auto-remove after 6 seconds
        setTimeout(() => {
            notification.remove();
        }, 6000);
    }

    /**
     * Shows a warning when attempting to use a banned station's API key
     * Clears the key and shows an error message
     */
    async showBannedStationWarningModal({ stationId, reason, bannedAt, sessionId }) {
        // Get the session
        const session = this.state.sessions.find(s => s.id === sessionId) || this.getCurrentSession();

        if (session) {
            // Clear the API key
            this.inferenceService.clearAccessInfo(session, { reason: 'station-banned' });
            await chatDB.saveSession(session);

            // Update UI
            if (this.rightPanel) {
                this.rightPanel.onSessionChange(session);
            }
        }

        // Format the ban timestamp
        const bannedDate = bannedAt ? new Date(bannedAt).toLocaleString() : 'Unknown';

        // Show error message in chat with itemized format
        const errorMessage = `**Station Banned**

The station that issued your API key has been banned.

- **Station ID:** \`${stationId || 'Unknown'}\`
- **Reason:** ${reason || 'Not specified'}
- **Banned at:** ${bannedDate}

Your API key has been cleared. A new key from a different station will be obtained automatically when you send your next message.`;

        await this.addMessage('assistant', errorMessage, { isLocalOnly: true });

        // Also show a toast notification
        this.showErrorNotification(`Station banned: ${reason || 'Unknown reason'}. Your API key has been cleared.`);
    }

    async renderFilePreviews() {
        const container = this.elements.filePreviewsContainer;
        const renderVersion = ++this.filePreviewRenderVersion;
        const files = [...this.uploadedFiles];
        (this.composerImageUrls ||= createComposerImageUrls()).setFiles(files);
        if (files.length === 0) {
            container.innerHTML = '';
            container.classList.add('hidden');
            return;
        }

        container.classList.remove('hidden');

        // Generate previews with a horizontal card layout
        const previewPromises = files.map(async (file, index) => {
            const fileSize = this.formatFileSize(file.size);
            const isImage = file.type.startsWith('image/');

            // Get icon or image preview
            let iconOrPreview = '';

            if (isImage) {
                const imageUrl = await this.createComposerThumbnail(file);
                const imageId = `preview-image-${Date.now()}-${index}`;
                iconOrPreview = `
                    <img
                        src="${imageUrl}"
                        class="w-full h-full object-cover cursor-pointer hover:opacity-90 transition-opacity"
                        alt="${file.name}"
                        data-image-id="${imageId}"
                        data-full-src="${this.getComposerFullImageUrl(file)}"
                        onclick="window.expandImage('${imageId}')"
                    >
                `;
            } else {
                // For non-images, determine file type and use the appropriate SVG icon
                const { getFileType } = await import('./services/fileUtils.js');
                const detectedType = await getFileType(file);
                const isPdf = detectedType === 'pdf' || file.type === 'application/pdf';
                const isDocx = detectedType === 'docx';
                const isAudio = detectedType === 'audio' || file.type.startsWith('audio/');
                const isText = detectedType === 'text' ||
                              file.type.startsWith('text/') ||
                              file.type.includes('json') ||
                              file.type.includes('javascript') ||
                              file.type.includes('xml') ||
                              file.type.includes('sh') ||
                              file.type.includes('yaml') ||
                              file.type.includes('toml') ||
                              // Also check by file extension for code files that might have generic MIME types
                              /\.(go|py|js|ts|jsx|tsx|java|c|cpp|h|hpp|cs|rb|php|swift|kt|rs|scala|r|m|mm|sql|sh|bash|zsh|pl|lua|vim|el|clj|ex|exs|erl|hrl|hs|lhs|ml|mli|fs|fsx|fsi|v|sv|svh|vhd|vhdl|tcl|awk|sed|diff|patch|md|markdown|rst|tex|bib|csv|tsv|txt|log|cfg|conf|ini|toml|yaml|yml|xml|html|css|scss|sass|less|json|jsonl|proto|thrift)$/i.test(file.name);

                let fileTypeForIcon = null;
                if (isPdf) fileTypeForIcon = 'pdf';
                else if (isDocx) fileTypeForIcon = 'docx';
                else if (isAudio) fileTypeForIcon = 'audio';
                else if (isText) fileTypeForIcon = 'text';

                iconOrPreview = getFileIconSvg(fileTypeForIcon, file.type, 'w-8 h-8');
            }

            return `
                <div class="group relative flex items-center p-2 gap-3 bg-muted/30 hover:bg-muted/50 dark:bg-secondary/10 dark:hover:bg-secondary/20 border border-border dark:border-border/50 rounded-xl w-auto max-w-[240px] transition-all select-none overflow-hidden">
                    <!-- Icon/Preview Container -->
                    <div class="flex-shrink-0 w-10 h-10 rounded-lg overflow-hidden flex items-center justify-center bg-background border border-border/50 shadow-sm">
                        ${iconOrPreview}
                    </div>

                    <!-- Text Info -->
                    <div class="flex flex-col min-w-0 pr-6">
                        <span class="text-xs font-medium text-foreground truncate leading-tight" title="${file.name}">
                            ${file.name}
                        </span>
                        <span class="text-[10px] text-muted-foreground truncate">
                            ${fileSize}
                        </span>
                    </div>

                    <!-- Remove Button -->
                    <button
                        class="absolute top-1.5 right-1.5 p-1 rounded-full text-muted-foreground/70 hover:text-destructive hover:bg-destructive/10 transition-all opacity-0 group-hover:opacity-100"
                        onclick="event.stopPropagation(); app.removeFile(${index})"
                        title="Remove file"
                    >
                        <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2.5" stroke="currentColor" class="w-3 h-3">
                            <path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12" />
                        </svg>
                    </button>
                </div>
            `;
        });

        const previews = await Promise.all(previewPromises);
        if (renderVersion !== this.filePreviewRenderVersion) return;
        container.innerHTML = previews.join('');
    }

    createImagePreview(file) {
        return new Promise((resolve) => {
            const reader = new FileReader();
            reader.onload = (e) => resolve(e.target.result);
            reader.readAsDataURL(file);
        });
    }

    /** The composer's small preview, drawn once per file (see createImageThumbnail). */
    createComposerThumbnail(file) {
        const thumbnails = (this.composerThumbnails ||= new WeakMap());
        if (!thumbnails.has(file)) {
            thumbnails.set(file, createImageThumbnail(file).catch(() => this.createImagePreview(file)));
        }
        return thumbnails.get(file);
    }

    /** Tapping a composer preview opens the picture itself, read only then. */
    getComposerFullImageUrl(file) {
        try { return this.composerImageUrls?.getUrl(file) || ''; } catch { return ''; }
    }

    formatFileSize(bytes) {
        if (bytes === 0) return '0 Bytes';
        const k = 1024;
        const sizes = ['Bytes', 'KB', 'MB', 'GB'];
        const i = Math.floor(Math.log(bytes) / Math.log(k));
        return Math.round(bytes / Math.pow(k, i) * 100) / 100 + ' ' + sizes[i];
    }

    updateFileCountBadge() {
        if (this.uploadedFiles.length > 0) {
            this.elements.fileCountBadge.textContent = this.uploadedFiles.length;
            this.elements.fileCountBadge.classList.remove('hidden');
        } else {
            this.elements.fileCountBadge.classList.add('hidden');
        }
    }

    removeFile(index) {
        this.uploadedFiles.splice(index, 1);
        this.fileUndoStack = []; // Clear undo stack - manual removal invalidates undo history
        this.renderFilePreviews();
        this.updateFileCountBadge();
        this.updateInputState();
    }

    /**
     * Build a persistable snapshot of the latest submit_key verification result.
     * Stored on session.apiKeyInfo so it survives page refreshes.
     */
    buildVerifierSubmitKeyProof(verifyResult, accessInfo = null) {
        return buildVerifierSubmitKeyProofValue(verifyResult, accessInfo);
    }

    /**
     * Persist verifier submit_key proof into the active session access record.
     */
    persistVerifierSubmitKeyProof(session, verifyResult) {
        persistVerifierSubmitKeyProofValue(session, verifyResult);
    }

    getAccessAcquisitionKey(session, modelNameOverride = null, modelIdOverride = null) {
        const backendId = session?.inferenceBackend || this.inferenceService.getDefaultBackendId();
        const modelKey = modelIdOverride ||
            this.normalizeModelName(modelNameOverride || session?.model, session) ||
            modelNameOverride ||
            session?.model ||
            this.inferenceService.getDefaultModelName(session) ||
            'default-model';
        return `${backendId}:${session?.id || 'no-session'}:${modelKey}`;
    }

    reserveAccessAcquisitionHandoff(session, durationMs = 5000) {
        const key = this.getAccessAcquisitionKey(session);
        const entry = this.accessAcquisitionInFlight.get(key);
        if (!entry) return;
        entry.keepAliveUntil = Math.max(entry.keepAliveUntil || 0, Date.now() + durationMs);
    }

    abortAccessAcquisitionWhenUnclaimed(entry) {
        if (!entry || entry.waiters > 0 || entry.controller.signal.aborted) return;

        const keepAliveDelay = Math.max(0, (entry.keepAliveUntil || 0) - Date.now());
        if (keepAliveDelay > 0) {
            if (entry.abortTimer) {
                clearTimeout(entry.abortTimer);
            }
            entry.abortTimer = window.setTimeout(() => {
                entry.abortTimer = null;
                if (entry.waiters === 0 && this.accessAcquisitionInFlight.get(entry.key) === entry) {
                    entry.controller.abort();
                }
            }, keepAliveDelay);
            return;
        }

        entry.controller.abort();
    }

    async waitForAccessAcquisition(entry, options = {}) {
        const signal = options.signal || null;
        this.throwIfAborted(signal);

        entry.waiters += 1;
        if (entry.abortTimer) {
            clearTimeout(entry.abortTimer);
            entry.abortTimer = null;
        }
        let abortHandler = null;

        try {
            const token = signal
                ? await Promise.race([
                    entry.promise,
                    new Promise((_, reject) => {
                        abortHandler = () => reject(this.createCancelledError());
                        signal.addEventListener('abort', abortHandler, { once: true });
                    })
                ])
                : await entry.promise;

            if (typeof options.onGranted === 'function') {
                try {
                    await options.onGranted(token);
                } catch (error) {
                    console.warn('Pending-state update after access grant failed:', error);
                }
            }

            return token;
        } finally {
            if (signal && abortHandler) {
                signal.removeEventListener('abort', abortHandler);
            }
            entry.waiters = Math.max(0, entry.waiters - 1);
            if (signal?.aborted && entry.waiters === 0) {
                this.abortAccessAcquisitionWhenUnclaimed(entry);
            }
        }
    }

    async acquireAndSetAccess(session, options = {}) {
        const timing = requestTiming(options.signal);
        timing?.acquiring();
        this.throwIfAborted(options.signal || null);
        if (this.isSessionDeleted(session.id) || this.isSessionBackendChanging(session.id)) throw this.createCancelledError();
        const models = this.getModelsForSession(session);
        const key = this.getAccessAcquisitionKey(session, options.modelNameOverride, options.modelIdOverride);
        let entry = this.accessAcquisitionInFlight.get(key);

        if (!entry) {
            const controller = new AbortController();
            entry = {
                key,
                sessionId: session.id,
                controller,
                waiters: 0,
                keepAliveUntil: 0,
                abortTimer: null,
                promise: null
            };
            entry.promise = (async () => {
                if (this.usesTicketAccess(session)) await ensureModelTiersReady({ signal: controller.signal });
                this.throwIfAborted(controller.signal);
                const requestedName = options.modelNameOverride || session.model;
                const requestedId = options.modelIdOverride || models.find(m => m.name === requestedName || m.id === requestedName)?.id;
                return acquireSessionAccess({
                    tierPurchase: ticketTierPolicyEnabled() && this.usesTicketAccess(session)
                        ? { modelId: requestedId, cost: requestedId ? getTicketCost(requestedId) : NaN } : null,
                    acquireAccess: this.runtime.acquireAccess,
                    requestTiming: timing,
                    session,
                    models,
                    reasoningEnabled: options.reasoningEnabled ?? this.reasoningEnabled,
                    inferenceService: this.inferenceService,
                    ticketClient,
                    chatDB,
                    getTicketCost,
                    getFallbackModelEntry: (targetSession) => this.getFallbackModelEntry(targetSession),
                    modelIdOverride: options.modelIdOverride,
                    modelNameOverride: options.modelNameOverride,
                    signal: controller.signal,
                    ticketsRequiredOverride: options.ticketsRequiredOverride,
                    ticketRequirementLabel: options.ticketRequirementLabel
                        || this.normalizeModelName(options.modelNameOverride || session.model, session)
                        || options.modelNameOverride || session.model || 'this model',
                    onTicketUsed: skipped => this.showTicketSweepPending(session.id, skipped),
                    onTicketSweepEnd: outcome => this.settleTicketSweep(session.id, outcome),
                    onNetworkSession: (sessionId) => {
                        if (window.networkLogger) {
                            window.networkLogger.setCurrentSession(sessionId);
                        }
                    },
                    onAccessRequestError: (error) => {
                        console.error('Failed to automatically acquire API access:', error);
                    },
                    onVerificationWarning: (...args) => {
                        console.warn(...args);
                    },
                    // The price rose between the send's budget check and the
                    // key request. Same answer as a shortage found before the
                    // send: reload the wallet automatically (the pending reply
                    // says so) or open the offers.
                    onTicketShortage: shortage => this.handleAcquisitionTicketShortage(session, shortage, controller.signal),
                    onSessionChanged: (changedSession) => {
                        if (this.rightPanel && this.isViewingSession(changedSession.id)) {
                            this.rightPanel.onSessionChange(changedSession);
                        }
                    }
                });
            })().finally(() => {
                if (entry.abortTimer) {
                    clearTimeout(entry.abortTimer);
                    entry.abortTimer = null;
                }
                if (this.accessAcquisitionInFlight.get(key) === entry) {
                    this.accessAcquisitionInFlight.delete(key);
                }
                this.updateInputState();
            });
            this.accessAcquisitionInFlight.set(key, entry);
            this.updateInputState();
        }

        return this.waitForAccessAcquisition(entry, options);
    }

    /**
     * Toggles citation visibility for a message.
     * @param {string} messageId - The message ID
     */
    toggleCitations(messageId) {
        const toggle = document.getElementById(`citations-toggle-${messageId}`);
        this.setCitationsOpen(messageId, toggle?.getAttribute('aria-expanded') !== 'true');
    }

    setCitationsOpen(messageId, opening) {
        const carousel = document.getElementById(`citations-content-${messageId}`);
        const toggle = document.getElementById(`citations-toggle-${messageId}`);
        const section = carousel?.closest('.citations-section');
        const panel = section?.querySelector('.t-acc-panel');
        const inner = section?.querySelector('.t-acc-panel-inner');
        if (!panel || !toggle || !inner) return;

        const scroller = this.elements.chatArea;
        cancelSourceReveal(scroller);
        const bottomTarget = () => {
            const spacer = this.activePromptScroll?.spacerEl;
            const spacerHeight = spacer?.isConnected && !spacer.hidden ? spacer.getBoundingClientRect().height : 0;
            return Math.max(0, scroller.scrollHeight - scroller.clientHeight - spacerHeight);
        };
        // A lower Parallel lane/synthesis or a later user turn also counts as
        // later content. Never jump past it when opening an older response.
        const followBottom = isLastSourceResponse(section, this.elements.messagesContainer)
            && (opening || Math.abs(bottomTarget() - scroller.scrollTop) <= 4);
        panel.getBoundingClientRect(); // Commit the starting layout for a reversible CSS transition.
        if (!opening && inner.contains(document.activeElement)) toggle.focus({ preventScroll: true });
        section.setAttribute('data-open', String(opening));
        toggle.setAttribute('data-open', String(opening));
        toggle.setAttribute('aria-expanded', String(opening));
        inner.inert = !opening;
        inner.setAttribute('aria-hidden', String(!opening));
        const sessionId = this.state.currentSessionId;
        revealSources({
            scroller, panel, trigger: toggle, opening, followBottom, bottomTarget,
            toolbar: document.getElementById('chat-toolbar'), composer: this.elements.inputCard,
            isCurrent: () => this.state.currentSessionId === sessionId
                && section.getAttribute('data-open') === String(opening),
            onUpdate: () => this.updateScrollButtonVisibility()
        });
        this.updateScrollButtonVisibility();
    }

    /** Scroll to a source using the same disclosure motion as its button. */
    scrollToCitation(messageId, citationNum) {
        this.setCitationsOpen(messageId, true);
        const carousel = document.getElementById(`citations-content-${messageId}`);
        const citationEl = document.getElementById(`citation-${messageId}-${citationNum}`);
        if (citationEl && carousel) {
            citationEl.classList.add('citation-highlight');
            setTimeout(() => citationEl.classList.remove('citation-highlight'), 2000);
            const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
            carousel.scrollTo({
                left: carousel.scrollLeft + citationEl.getBoundingClientRect().left - carousel.getBoundingClientRect().left
                    - carousel.clientWidth / 2 + citationEl.offsetWidth / 2,
                behavior: reduced ? 'instant' : 'smooth'
            });
        }
    }

    /**
     * Toggle scrubber restoration for an assistant message.
     * @param {string} messageId
     */
    async toggleScrubberRestore(messageId) {
        const session = this.getCurrentSession();
        if (!session) return;

        const messages = await chatDB.getSessionMessages(session.id);
        const messageIndex = messages.findIndex(msg => msg.id === messageId);
        if (messageIndex === -1) return;
        const message = messages[messageIndex];
        const canRestore = message?.scrubber?.canRestore || message?.scrubber?.redactedPrompt;
        if (!canRestore) return;

        if (message.scrubber.restored) {
            // Toggle back to redacted version
            const redactedResponse = message.scrubber.redactedResponse || message.content || '';
            message.content = redactedResponse;
            message.scrubber.restored = false;
            await chatDB.saveMessage(message);
            if (this.chatArea && this.isViewingSession(session.id)) {
                this.chatArea.updateMessage(message);
            }
            return;
        }

        // Check if we have a pre-cached restored response
        if (message.scrubber.restoredResponse) {
            // Use cached version - instant restore!
            if (!message.scrubber.redactedResponse) {
                message.scrubber.redactedResponse = message.content || '';
            }
            message.scrubber.restored = true;
            message.content = message.scrubber.restoredResponse;
            message.tokenCount = Math.ceil(message.scrubber.restoredResponse.length / 4);
            await chatDB.saveMessage(message);
            if (this.chatArea && this.isViewingSession(session.id)) {
                this.chatArea.updateMessage(message);
            }
            this.showToast('PII restored', 'success');
            return;
        }

        // No cached version - confidential inference needs this session's capability.
        const featureOperation = this.beginFeatureOperation('scrubber', session);
        if (!featureOperation) {
            this.showToast(this.getFeatureUnavailableReason('scrubber', session) || 'Wait for the current chat action to finish.', 'info');
            return;
        }
        const stopLoading = this.showLoadingToast('Restoring PII...');
        try {
            const responseText = message.content || message.scrubber.redactedResponse || '';
            if (!message.scrubber.redactedResponse) {
                message.scrubber.redactedResponse = responseText;
            }
            const useContextRestore = message.scrubber?.mode === 'context' ||
                (!message.scrubber?.redactedPrompt && message.scrubber?.canRestore);
            let restoreResult = null;
            if (useContextRestore) {
                const historyMessages = messages.slice(0, messageIndex).filter(msg => !msg.isLocalOnly);
                const { original, redacted } = this.buildScrubberRestoreContext(historyMessages);
                if (!original.trim() || !redacted.trim()) {
                    this.showToast('Restore failed', 'error');
                    return;
                }
                restoreResult = await this.scrubberService.restoreResponseWithContext({
                    originalContext: original,
                    redactedContext: redacted,
                    responseText,
                    session,
                    signal: featureOperation.signal
                });
            } else {
                restoreResult = await this.scrubberService.restoreResponse({
                    originalPrompt: message.scrubber.originalPrompt || '',
                    redactedPrompt: message.scrubber.redactedPrompt || '',
                    responseText,
                    session,
                    signal: featureOperation.signal
                });
            }
            if (restoreResult?.success && restoreResult.text) {
                message.scrubber.restoredResponse = restoreResult.text;
                message.scrubber.restored = true;
                message.content = restoreResult.text;
                message.tokenCount = Math.ceil(restoreResult.text.length / 4);
                await chatDB.saveMessage(message);
                if (this.chatArea && this.isViewingSession(session.id)) {
                    this.chatArea.updateMessage(message);
                }
                this.showToast('PII restored', 'success');
            } else {
                this.showToast('Restore failed', 'error');
            }
        } catch (error) {
            console.warn('Scrubber restore failed:', error);
            this.showToast('Restore failed', 'error');
        } finally {
            this.finishFeatureOperation(featureOperation);
            if (typeof stopLoading === 'function') {
                stopLoading();
            }
        }
    }

    /**
     * Pre-cache scrubber restoration for an assistant message in the background.
     * Called after response completes to have the restored version ready when user clicks restore.
     * @param {Object} message - The assistant message with scrubber metadata
     */
    async preCacheScrubberRestore(message) {
        // Only pre-cache if message has scrubber data and can be restored
        if (!message?.scrubber?.canRestore) return;
        // Skip if already cached
        if (message.scrubber.restoredResponse) return;
        // Skip if no response content
        if (!message.content) return;

        const session = this.state.sessionsById.get(message.sessionId);
        if (!session || !this.supportsFeature('scrubber', session)) return;
        const featureOperation = this.beginFeatureOperation('scrubber', session, { allowResponseMutation: true });
        if (!featureOperation) return;
        try {

            const messages = await chatDB.getSessionMessages(session.id);
            const messageIndex = messages.findIndex(msg => msg.id === message.id);
            if (messageIndex === -1) return;

            const responseText = message.content;
            const useContextRestore = message.scrubber?.mode === 'context' ||
                (!message.scrubber?.redactedPrompt && message.scrubber?.canRestore);

            let restoreResult = null;
            if (useContextRestore) {
                const historyMessages = messages.slice(0, messageIndex).filter(msg => !msg.isLocalOnly);
                const { original, redacted } = this.buildScrubberRestoreContext(historyMessages);
                if (!original.trim() || !redacted.trim()) return;
                restoreResult = await this.scrubberService.restoreResponseWithContext({
                    originalContext: original,
                    redactedContext: redacted,
                    responseText,
                    session,
                    signal: featureOperation.signal
                });
            } else {
                if (!message.scrubber.originalPrompt || !message.scrubber.redactedPrompt) return;
                restoreResult = await this.scrubberService.restoreResponse({
                    originalPrompt: message.scrubber.originalPrompt,
                    redactedPrompt: message.scrubber.redactedPrompt,
                    responseText,
                    session,
                    signal: featureOperation.signal
                });
            }

            if (restoreResult?.success && restoreResult.text) {
                // Cache the restored response without showing it
                message.scrubber.restoredResponse = restoreResult.text;
                message.scrubber.redactedResponse = responseText;
                await chatDB.saveMessage(message);
                console.log('[Scrubber] Pre-cached restoration for message:', message.id);
            }
        } catch (error) {
            // Silently fail - this is just a background optimization
            console.warn('[Scrubber] Pre-cache failed:', error);
        } finally {
            this.finishFeatureOperation(featureOperation);
        }
    }
}

export function createChatApp(options = {}) {
    // This public analytics endpoint must never inherit the first-party
    // SuperTokens cookie in a same-origin disposable deployment.
    if (options.analytics !== false) fetch(`${ORG_API_BASE}/chat/v1/analytics/pageview`, {
        method: 'POST',
        credentials: 'omit'
    }).catch(() => {});
    const app = new ChatApp(options);
    window.app = app;
    window.oaDesktopReady = true;
    return app;
}

export { ChatApp };
