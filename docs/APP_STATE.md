## 2026-12-07 — Key renewal when resubmitting an edited prompt

Saving a prompt edit uses single-model regeneration. If OpenRouter rejects the
chat’s spent key before opening the stream, regeneration now renews it once and
retries the edited prompt with the selected model and original turn settings.
The retry uses the same pending assistant message and Stop controller.

## 2026-12-02 — GPT-6 Luna for ZDR chat titles (staging candidate)

Ticket and zkAPI chats select the default title model after the ZDR preference
loads. With ZDR on, the helper uses GPT-6 Luna with reasoning explicitly
disabled and a 24-token output cap. If it has no eligible provider the local title
stays in the sidebar. With ZDR off the helper uses Mistral Small 3.2.

## 2026-11-30 — Mistral Small 3.2 conversation titles (staging candidate)

Ticket and zkAPI chats use `mistralai/mistral-small-3.2-24b-instruct` for the
first-message title. The prompt asks for distinguishing terms and the relationship
in a question, in the user's language. The shared request retains its 24-token
cap and omits reasoning. With ZDR on, eligible providers come from the live list.
Without an eligible route the sidebar keeps the local first-message title.

## 2026-11-11 — Retry/Resend follows the selected model (candidate)

Single-model Retry and Resend capture `session.model` at click time and pass
`modelNameOverride` to regeneration. That model drives the privacy preflight,
ticket checks, key eligibility/acquisition and inference. Later picker changes
do not retarget this retry. Original prompt metadata, files, search, Memory and
reasoning settings keep their existing behavior. Internal automatic retries
without an override retain the original prompt model; Council still uses its
configured lanes. No new telemetry or relaxation of privacy/ticket enforcement.
The companion org patch repairs missing known Latest aliases in the price map.
This entry describes a local candidate, not a completed deployment.

## 2026-11-10 — Chart requests and missing values

Explicit plot requests now take priority over the “a sentence/table is enough”
chart guidance. Line/bar arrays accept null gaps, retaining all categories and
known sibling values. Null never participates in axes, marks, or interpolation;
hover/table/Copy report “Not available”, and share/history retain null. Pies remain
complete-data-only. No automatic extra model call or transport/payment change.
See [CLIENT_CHARTS.md](CLIENT_CHARTS.md) and the synthetic forecast browser fixture.

## 2026-11-09 — Model shields indicate enabled ZDR

- Hide model-row shields while ZDR is off. Show them only when ZDR is on and
  the model has an eligible endpoint. Toggle changes already re-render the
  picker, so shields clear immediately. Request routing is unchanged.

## 2026-11-09 — Compact unavailable ZDR rows

- Keep unavailable models dimmed and unselectable, but omit the visible ZDR
  reason line. The existing reason/loading text remains screen-reader-only,
  keeping ordinary ticket-model rows the same height. Routing is unchanged.

## 2026-11-09 — Model picker selection and ZDR alignment

- Opening, filtering and catalog/ZDR refreshes no longer automatically highlight
  the first eligible row. Only arrow-key navigation adds a keyboard highlight;
  Enter still selects the first eligible result when no row has keyboard focus.
- The ZDR header shield shares the Pinned heading’s left inset.
- The info tooltip uses the user’s approved “unlinkable and anonymous” wording;
  retention enforcement and the documented direct-connection limits are unchanged.

## 2026-11-08 — staging port of the inference 401 / fresh-key readiness fix (local, not deployed)

Ports production commits `ca9a0797` (same-key 401 resends) and `721cd0ae`
(fresh-key readiness window, deferred title) onto staging pin `d58dd6a5` with
`cherry-pick --no-commit`; the production branch is not merged and production
is unchanged. The two entries below describe the behavior itself.
- Conflicts resolved by keeping both sides: `chat/api.js` keeps staging's
  `provider_dispatch_ms` mark and `rateLimitDetails` beside the 401 tagging;
  `accessController.js` records key receipt after staging's `access_ms` span
  (`requestTiming` instrumentation untouched); the tests kept staging's
  contended-ticket retry test.
- Staging's `OpenRouterAPI.fetchWithRetry` wraps each transport attempt in
  `restrictFetchAttempt`, so the 401 loop in `fetchWithOpenRouterCreditRecovery`
  reapplies ZDR on every resend without new code. "Same body" therefore means
  same body unless the ZDR preference changed: turning ZDR on during a backoff
  narrows the resend (`provider.only`) or throws `ZdrUnavailableError` before
  sending. `test/services/zeroDataRetention.test.js` pins both policies (short
  and fresh-key window), eligible and blocked, with an earlier 402 reduced cap
  that must survive and a single billing-adapter run. Removing the per-attempt
  restriction fails exactly those four tests.
- Title deferral composes with staging's ZDR title skip: the deferred starter
  still goes through `generateSessionTitle`, which returns '' with ZDR on.
- The timing experiment marks `provider_dispatch_ms` once before the first
  send, so a recovered 401 wait is inside that turn's measured time. No timing
  fields were added. This revision still carries the staging experiment and
  MUST NOT become a production pin.
- Local test setup: `npm ci --ignore-scripts --cache "$TMPDIR/npm-cache"` (the
  default npm cache is not writable in the sandbox), `git submodule update
  --init nanomem`, then `node scripts/patch-zkapi-sdk.mjs`.

## 2026-11-08 — fresh-key readiness window for inference 401 (local, not deployed)

Implements the fix proposed in the diagnosis note below. Details:
[inference reliability](INFERENCE_RELIABILITY.md).

**Registry.** `chat/services/inference/keyReadiness.js` is an in-memory,
per-tab registry.
- It is keyed by a non-cryptographic FNV-1a lookup tag. That tag is not a
  protection, so nothing is logged or persisted.
- At most 16 windows are open at once. At most 64 keys are remembered as
  already used, and each key gets a window at most once per page load.

**Enrollment.** Keys are enrolled only by `acquireVerifiedAccess`, the
verified-acquisition step that the chat, QuickAsk and council lanes share.
- The window opens only when the verifier result is explicitly `verified`.
  Trusted-station fallback, loopback bypass, and custom or private (zkAPI)
  access are never enrolled.
- The 60 s window is measured on the monotonic clock from when the station
  returned the key, before verification. A slow verifier therefore uses up
  the window.

**Resends.** `fetchWithOpenRouterCreditRecovery` decides at a call's first
send whether that call uses a window.
- If it does, the identical request is resent after 1, 2 and 4 s, then every
  5 s, but only while the next send would still fall before the deadline and
  the key's expiry.
- Hard cap: 16 requests.
- The window and the expiry are rechecked immediately before every resend,
  so a pause that overruns (throttled timers, a sleeping device) sends
  nothing more.
- A call that started in a window never falls back to the short policy.
- Each call snapshots the window's deadline and expiry at its first send.
  A 2xx or 402 answer removes the registry entry, so later calls get no
  window. A call already pausing (for example an inline QuickAsk sharing the
  chat's key) still resends on its own snapshot, deadline, signal and
  attempt cap.
- Keys without a window keep the 1/2/4 s policy.

**Title.**
- For a key still in its window, `startOrDeferSessionTitle` in `app.js`
  starts the automatic title only from this turn's stream-open callback, on
  both the send and the Retry paths.
- Stop or an early failure therefore leaves no title job behind. That job
  would otherwise hold `isSessionBusy`, the composer and payment-mode
  switching, and could bill later.
- `titleGenerationPending` stays set, so the next accepted Retry titles the
  chat. A follow-up message does not: titles key off the first user message,
  as before.
- `_generateSessionTitle` itself never waits.

**Android native and tests.**
- Android native streaming gets no readiness resends. Its stream-open only
  closes the window.
- Tests inject `inferenceTiming.authClock` (`now`, `wallNow`, `sleep`). The
  transport never receives it.

## 2026-11-07 — inference 401 follow-up: fresh-key readiness delay (diagnosis only)

A user capture on the deployed same-key-retry build showed a freshly issued,
verifier-approved ticket key rejected with OpenRouter `401 "User not found."`
for roughly the first half-minute after issuance. The background title request
was rejected the same way. The identical key and request body were then
accepted with no new key and no payload change. Learnings:
- **Fact:** the 1/2/4 s per-call budget (about 7-8 s) is too short for this
  delay. A manual Retry starts a fresh budget, which is why "Retry a few
  times" eventually works.
- **Inference, not established:** an upstream authentication
  readiness/consistency delay for new keys. The provider's internals are
  unknown.
- **Title path:** title generation (`_generateSessionTitle` via
  `fetchWithRetryJson`) never resends a 401 and fails silently into the local
  title.
- **Proposed fix (not implemented):** a bounded readiness window anchored to
  the local monotonic time when this tab received a fresh, verified key.
  Within it, resend the same request only; there is no window for keys of
  unknown age.
- **Better upstream fix:** the station should confirm acceptance of the new
  key before returning it. A single-endpoint probe is not proof that every
  region is ready.

## 2026-11-07 — inference 401: bounded same-key retry (local); cause still unknown

See [inference reliability](INFERENCE_RELIABILITY.md). The report
was an OA-ticket inference `POST openrouter.ai/.../chat/completions` that
returned 401 on Sonnet 5.5. The upstream body was not captured, and fresh and
reused Sonnet keys both worked on live `1afdc812`. The user says pressing
Retry a few times works. Implemented locally, not deployed: resend the
identical request 3 times (1 s, 2 s, 4 s). Non-obvious learnings:
- The retry lives in `fetchWithOpenRouterCreditRecovery`, beside the 402
  resends. It runs inside one `withRequestAccess` scope, so private mode
  keeps the same checked-out lease. Do not add 401 to
  `isRetryableInferenceError` or `fetchRetry`: those also see issuance,
  verifier and wallet 401s, which must stay fail-closed.
- `chat/api.js` tags the final response 401 (`inferenceAuthRejected`,
  `authRetryCount`) only when the recovery module handled it
  (`isInferenceAuthRetryResponse`); a daemon or other base-URL 401 stays
  untagged. Only tagged errors get the "provider rejected this chat's access
  key" copy; other 401s keep "Authentication error".
- Each resend writes a sanitized `console.warn`. The timeline still logs one
  entry per stream call, so 401s that recovered are visible only in the
  console.
- The schedule can be overridden for tests via
  `inferenceTiming.authRetryDelaysMs`. It is stripped before reaching the
  transport.
- Android native streaming does not resend. QuickAsk, council lanes and
  regeneration do, because they share `streamCompletion`.
- Unchanged and still open: no automatic key rotation (a purchase costs the
  tier price, 3 tickets for Sonnet 5.5); panel "Regenerate key" can
  reinstall the same eligible key via `findTierAccess`; ticket-key expiry
  uses the device clock.
- `npm run test` hardcodes `/tmp` for its bundle, which sandboxes may block.
  An equivalent copy of the runner using `$TMPDIR` works. The two Anvil /
  real-EVM payment tests fail on baseline too.

## 2026-11-05 — Combined ZDR and ticket usage staging follow-up

- ZDR is reapplied for credit/affordability retries and JSON transport retries,
  then again after relay initialization and before direct fallback. These checks
  do not rerun billing adapters or raise reduced output caps. Privacy refusals
  are not proxy failures and cannot trigger an unrestricted fallback.
- The real model-picker interface forwards failed-save toasts. Normal regeneration
  validates the saved user-message model before memory/import/access changes;
  full Council validates its executing group, and a single Parallel retry validates
  its resolved historical lane only.
- Usage reads always hold the account-data/ticket lock, including already seeded
  logs. The host waits for a known account before starting a read. Counts and spent
  tickets commit in one settings transaction so a failed write cannot increment
  counts ahead of durable consumption. Shares seed the prior archive without
  adding their own count, including when sharing is the first action after rollout.
- Existing lower-tier key reuse, explicit full-price upgrades, retained-key expiry,
  search/PDF behavior and picker-only shields are preserved. This combined source
  includes the existing staging timing experiment and must not go to production.

## 2026-11-05 — Daily ticket usage log for the Account chart (staging)

- `services/ticketUsageLog.js` keeps `tickets-usage-daily`: `{ version, backfilled, days: { 'YYYY-MM-DD': count } }`
  in local calendar days. Dates and counts only. It is account-scoped (listed in
  `getAccountScopedSettingKeys`, switched like `tickets-leases`) and never uploaded
  (`readUploadSnapshot` does not read it). Capped at 3,660 days.
- Why a separate log: when a monthly key is invalidated, the `TICKET_KEY_INVALIDATED`
  branch of `consumeTickets` deletes that key's *spent* tickets from `tickets-archive` too,
  so the archive only ever holds the current ticket month.
- `consumeTickets` prepares usage inside the ticket lock and commits it with `persistTickets`, for the
  success branch and for tickets the server consumed during a failed request
  (`error.consumeTickets`). Shares pass `recordUsage: false` (`ticketClient.splitTickets`).
  Expired-key cleanup records nothing and never touches the log. A failed log read only
  warns; it never fails a spend. Ticket/archive/count writes share one transaction.
- First use seeds once from the archive as it is then (`backfilled: true`), taking the
  larger count per day so it cannot double count. Pre-rollout shares in that archive cannot
  be told apart and are counted; months already expired before rollout are gone.
- Exposed to the host as `tickets.getUsageHistory()` → frozen `[{ day, count }]`, oldest
  first. Per device: other devices' spends are only included via the one-time seed.
- Tests: `test/services/ticketUsageLog.test.js`.

## 2026-11-05 — Zero data retention switch (staging)

- Copy follow-up: unavailable-model toasts say "Choose a model with a ZDR
  endpoint" instead of referring to the picker shield. Both preflight and final
  request preparation use the updated wording; routing behavior is unchanged.
- Preference errors now explain that a failed load blocks the message and asks
  the person to set ZDR in the model picker. Failed-save copy names the current
  on/off state and asks the person to check it after reloading. It reads the current
  state when the save fails, so a newer toggle is reflected. Enforcement is unchanged.

- UI follow-up: green ZDR shields belong only in the model picker modal, never
  beside the selected model in the chat bar. Keep the current switch label and
  omit the proposed search-retention notices; search may remain available with
  a ZDR model. The composer retains its existing unavailable-model text.
- This checkout starts from supplied bundle commit `9c4cd7de`; claimed fix commit
  `cc7008cf` was absent. Local follow-up now restores the saved preference before
  requests, rejects unreadable settings, retains full endpoint slugs, and excludes
  mixed/unknown-retention provider groups. No deployment has been made.
- The model picker has a "Zero data retention" switch under search, with the shared info tooltip. Models with an eligible provider show a green shield; with the switch on, the rest are dimmed and inert (`aria-disabled`, skipped by `getModelOptions`). See `docs/ZERO_DATA_RETENTION.md`.
- Enforcement lives in `OpenRouterAPI.prepareRequestBody` (applied after every adapter), with readiness/model preflight before API request access and app-level checks in `sendMessage`/`regenerateCapturedResponse`/`regenerateCouncilLane`. Some app paths can still acquire session access before API preflight; see the feature doc.
- `provider.zdr: true` alone can admit Safety Retention endpoints; `provider.only` preserves full routing slugs and excludes an entire model/provider group if any listed endpoint retains data or has an unknown policy. Display names are not routing identifiers.
- Preference storage remains the existing IndexedDB chat setting. Configure it at controller construction before handlers can send. Request preparation fails closed while restoration is pending or failed. A newer toggle wins over late reads; writes are serialized and failed saves show an error. Once readiness is resolved, normal startup does not restore again over a new choice.
- Send lifecycle follow-up: the initial ZDR patch awaited even a known-off
  preference, changing synchronous Send/Stop ownership and failing five existing
  runtime tests. Skip async preflight when ready/off; keep pending checks inside
  the send's try/finally, update the pending input state, and honor cancellation
  before captured work. The original 137 runtime tests now pass unchanged.
- Parallel/Council preflight includes new-chat pending or remembered members and
  active synthesis, plus the controller's resolved automatic secondary/fallback
  entries. Recheck the actual created session before spending, and check
  Quick Ask's target before runtime preparation/access. Cached checks add no
  network calls; cold catalog loading and restricted upstream routes can affect
  TTFT. Existing model choices are never silently replaced.
- Title generation is skipped (local title kept) when ZDR is on, because the title model (Gemini Flash Lite) has no strict-ZDR provider.
- Final exact-lock validation: full `npm test` passes 4,852 tests, zero failures,
  12 existing skips. Installed lock metadata matches the lockfile. Final review
  approved; preparing a committed local staging candidate, with no push or deployment.
- Staging preparation carries forward the production retained-key expiry fixes
  from `2792c72f`, with two regression tests; see [TICKET_TIER_ACCESS.md](TICKET_TIER_ACCESS.md).
- New picker CSS must sit before the phone follow-up marker in `styles.css`; `phoneOverlays.test.js` requires everything after it to be phone-only.

## 2026-11-04 — Multiple charts and visible chart failures

Replies retain up to four valid charts; each tool call validates independently.
Copy, history, share/import and every chart surface use the full list. Replay IDs
are unique by turn/chart. Streamed calls are bounded to eight plus bounded limit
errors. Finalizing reasoning with new text and no existing text bubble uses a full
render so validation errors cannot vanish when the placeholder clears. Source
prompt guidance is not data verification. See [CLIENT_CHARTS.md](CLIENT_CHARTS.md).

## 2026-11-04 — Remove chart labels from model picker

The picker omits “Charts” and “No charts” labels and their hover descriptions.
Chart capability checks remain in request handling; model names, selection and
pricing are unchanged.

## 2026-11-03 — Interactive chart values

Line/bar charts now inspect the nearest category with exact values for all series,
a dashed guide and active line points. Pie slices, touch taps and keyboard navigation
share the same inspector. One document delegate covers dynamic charts and Quick Ask;
responsive narrow cards place the tooltip below the plot. Nothing is persisted or
sent. See [CLIENT_CHARTS.md](CLIENT_CHARTS.md).

## 2026-11-03 — Chart Copy and request-path parity

Copy on chart-only replies now includes title/units/exact table values. Ticket and
zkAPI requests, Parallel lanes, Council synthesis and Quick Ask share chart tools.
Lane charts stay lane-scoped through history, regeneration, synthesis and sharing.
Models without catalog-declared tools receive text chart history. Picker capability
labels were removed on 2026-11-04 at the user’s request. Quick Ask charts stay in its temporary panel. Tool fragments count
as output before retry decisions; no acquisition/payment policy changes.
See [CLIENT_CHARTS.md](CLIENT_CHARTS.md) for contracts and tests.

The provider-fault fixture now waits for startup proxy requests to settle before
selecting its local direct mock connection, replacing an unreliable 800 ms delay.
It preserves the real active-request guard, retries only that specific setup race,
and fails after 30 seconds. No live proxy or fallback policy changed.
The heartbeat-tail and held-SDK-import ordering regressions use controlled clocks
so host scheduling cannot create false silence or expire their tiny test budgets.
The tail test still checks usage retention, exact output, cancellation and no
silence, and now explicitly checks completion within 43 simulated milliseconds.

## 2026-11-03 — Chart actions stay below live charts

The streaming chart slot is inserted inside the assistant content group before
generated images or the action-row anchor. Previously a chart arriving after
reasoning (or text) could be appended after the whole group, leaving Copy,
Regenerate and Fork above it until reload. The restored-message template already
had the correct ordering. `test-browser/chart-layout.mjs` exercises both live
arrival paths, targeted completion and restored rendering with the real DOM.

## 2026-11-03 — Client-rendered charts (generative UI, first increment)

- Release review: bounded numeric axes and overflow-safe scales; exact values
  in data tables/tooltips; pending chart placeholders clear on Stop/failure.
  Integrated on current staging to preserve daemon authorization.

- A tool-capable model may call the client-side `render_chart` function; the
  browser validates the spec, stores it as `message.artifacts[0]` (`version: 1,
  type: "chart"`) and draws it as inline SVG. See `docs/CLIENT_CHARTS.md`.
- `api.js` now accumulates streamed `tool_calls`, sends `tools`/`tool_choice`
  only when the caller passes client tools, round-trips assistant tool calls
  and `tool` results, keeps `supported_parameters` on catalog entries, and
  treats a tool-only reply as an answer. Without client tools the request body
  is byte-identical to before.
- The first tool fragment is output: it arms the watchdog, sets the first-token
  flag, and reaches the resend policy through `onChunk(null, { toolCallPending: true })`,
  so a failure after it is shown rather than silently resent.
- `ChatArea.finalizeStreamingMessage` keeps its pinned targeted path; the chart
  slot (outside `.message-content`) is settled by `syncChartSlot` inside it.
- Flag `CLIENT_CHARTS_FEATURE_FLAG` (`config.js`). Quick Ask, Parallel and
  Council remain text-only. Share export/import carry only re-validated charts.
- Staging only until reviewed; this branch inherits the staging timing
  restriction below and must not be promoted wholesale to production.

## 2026-10-31: Authorizing oa-clientd (staging)

- `#oa-daemon=` opens an approval dialog after ordinary sign-in; see
  [DAEMON_AUTHORIZATION.md](DAEMON_AUTHORIZATION.md). `#oa-daemon-devices` lists and revokes,
  through `POST /auth/daemon/devices/list`: a same-origin GET carries no Origin.
- `application/daemonAuthorizationFlow.js` reads the address first thing in `ChatApp.init`,
  because later boot code rewrites the address without its fragment. It then polls every 500 ms
  until the account is ready and the account dialog is closed: closing that dialog changes no
  account state, so there is no event to wait for.
- A fresh browser hits the first-visit redirect, so the commercial landing page forwards the
  fragment as `/?auth=daemon#...`. Without that a new visitor would stay on `/login` and the
  request would be lost.
- `sessionStorage` `oa-daemon-authorization` carries the intent across a same-tab sign-in, including
  the landing page's own Google redirect. No secret is stored.
- `consumeTickets` takes tickets under another device's unexpired `tickets-leases` entry last and
  never reports a shortage because of one. The port from `main` refused instead, which could stall a
  small wallet and open the shortage and billing paths.
- `TICKET_REQUEST_IN_PROGRESS` (503) keeps the ticket, sets it aside in memory for 60 seconds and
  tries others, bounded to two retries. Earlier `TICKET_ALREADY_SPENT` could archive a ticket whose
  holder then rolled back.
- `chat/tailwind.generated.css` is committed, not built: new classes render as nothing until
  `npm run tailwind:build`. Regenerating here also dropped the unused-in-source
  `focus-visible:opacity-100` rule, kept by hand so this change alters no other surface.
  A test pins the dialog's own classes.
- `scripts/run-unit-tests.mjs` bundles tests elsewhere: `test/services/*` must find fixtures
  from `process.cwd()`, not `import.meta.url`.
- `loginGeneration`, not the account ID alone, scopes an approval: an ID comparison passes after
  A to B to A. `revalidate` also ends an approving attempt until the POST starts, and `fail` ignores late
  answers once terminal. Modal callbacks carry an owner token, because `this.overlay` is truthy for a newer
  dialog too. `open` and `openDevices` return whether they accepted; the flow keeps the request until true.
- The first-visit redirect cannot be tested through `page.route`: Playwright does not re-intercept the
  redirected request, so it would reach the real network. The browser script uses real local servers instead.
- Not exercised against a real org with a real passkey and Google return.

## 2026-10-31 — Ticket expiry notice with next step

The `ticket-key-invalidated` listener now shows the neutral, text-only
“Your unused tickets have expired. Tickets expire at the end of each month.
Open Account to get more tickets.” notice for five seconds, and only when
`removedCount` is a positive integer. This is a confirmed invalidation/removal
notice, not a midnight timer: it appears when a key request discovers a retired
issuer key. The event cannot distinguish scheduled monthly expiry from a manual
rotation. Per the user's October 31 copy request, it explains the monthly expiry
rule without attributing the removed tickets to a particular month. The server's
UTC month boundary remains authoritative.
No ticket spending, deletion, syncing, or expiry policy changed.

## October 30, 2026 — Quick Ask excludes raw PDF attachments

- `buildQuickAskMessages` replaces PDF file parts in its outgoing context with
  a short omission marker. Existing conversation text, selected text, images,
  other file types and any already available document text are retained.
  Filename and data-URL MIME checks cover stored PDF attachments. The marker
  keeps PDF-only turns nonempty and tells the model the source was omitted.
- This is an in-memory Quick Ask transformation after normal file processing;
  stored messages and the normal send/regenerate file path remain unchanged.
  PDF-only context no longer activates the API's Mistral OCR plugin for Quick
  Ask. Quick Ask relies on the visible explanation, so questions needing the
  original PDF should use normal chat. This does not add a PDF-text cache,
  change key budgets, or address balance errors for other attachment types.
- Regression coverage in `test/domain/quickAsk.test.js` checks earlier PDFs,
  attachment-only turns, mixed content, and unchanged stored/normal messages.
- This branch inherits the staging timing restriction below; production must
  receive only the isolated fix, never a blanket promotion of this source.

## 2026-10-30 — Ticket expiry notice

The `ticket-key-invalidated` listener now shows the neutral, text-only
“Unused tickets are no longer valid.” notice for five seconds, and only when
`removedCount` is a positive integer. This is a confirmed invalidation/removal
notice, not a midnight timer: it appears when a key request discovers a retired
issuer key. The event cannot distinguish scheduled monthly expiry from a manual
rotation, so do not label it “last month's” without additional server evidence.
No ticket spending, deletion, syncing, or expiry policy changed.

## October 28, 2026 — local QR module loading

The unbundled development server bundles only the two QR helper modules for
browser consumption. Both import npm packages that browsers cannot resolve
directly. This restores local chat startup and provider-fault checks after
pairing integration; deployed artifacts already bundle these dependencies.

## October 28, 2026 — additive staging pairing integration

Port the existing production phone pairing feature onto current staging without
replacing its payment or timing implementation. Retain the existing double-click
rename and landing integration. Build definitions retain the staging experiment
and add the separate phone-pairing flag. Live org pairing is not certified here;
user accepts staging UI/check coverage and a later production-device ceremony.

## October 27, 2026 — incompatible passkey storage guidance

Username signup now says: “This passkey storage option doesn’t support account
encryption. Choose another option to save your passkey.” This replaces the
misleading suggestion to use browser storage after an incompatible browser
profile credential fails PRF. Copy only; encryption requirements and retry
behavior are unchanged. No provider compatibility promises are added.

## October 26, 2026 — saved-memory setting label

The Memory setting is now labelled “Use saved memories”, with matching on/off
tooltips. This is copy only; automatic inclusion behavior and stored settings
are unchanged.

## October 26, 2026 — currency review preserves coefficients and units

The staging integration narrows the amount-prefix currency heuristic to
currency words (billion, million, dollars, per, etc.). An arbitrary word
following a number is not sufficient: `$2 xy + 3 yz$`, `$2 ab = 4$` and
`$10 cm^2$` must remain math, in both inline and display forms. A regression
case fails on the supplied patch and passes with the narrower rule.

## October 26, 2026 — reasoning header no longer strobes during thinking

`ChatArea.updateStreamingReasoning` called `resumeReasoningDisplay` on every
reasoning chunk since `4eaf6bc8` (Oct 15). That write puts "Thinking..." in the
header synchronously; the debounced `flushReasoningBuffer` put the latest
provider heading back about 80 ms later, so for models whose traces carry
`**bold**` or `#` headings (GPT-6.1 Sol, for example) the header flashed between
the two for the whole thinking phase. Traces without headings never showed it
because both writers agree on "Thinking...". The call now runs only inside the
settled-trace branch, which is the settled → thinking-again transition it was
added for (a tool call between answer segments). Behavior there is unchanged,
and withheld reasoning has its own path. `test/components/reasoningHeaderStrobe.test.js`
drives the real method with a recording subtitle element: two headed chunks never
write "Thinking..." between flushes, and a resume after settling still does.

## October 26, 2026 — double-click rename, old names stay searchable

- Double-clicking a sidebar title starts the same inline rename as the row
  menu's Rename (`Sidebar.startInlineEdit`). Nothing suppresses the first
  click of the pair, so a double-click on another chat also switches to it,
  and that switch rebuilds the list with `innerHTML` while the rename is in
  progress. `renderFullList` and `renderVirtualRange` now capture the editing
  input (session id, value, original value, selection) before the rebuild and
  restore it on the new row afterwards. Browsers differ on whether removing
  the focused input fires `blur` (Firefox/Safari: no; Chrome: yes, while the
  node is still connected), so `captureInlineEdit` makes the old input
  read-only before the rebuild — the capturing `blur` listener already
  ignores read-only inputs — and also skips a disconnected input. A row that
  the virtualized range no longer renders after a rebuild simply drops the
  edit without saving, as before. `scrollToSession` leaves a fully visible row alone, so the
  restored edit survives a normal double-click (the restore focuses with
  `preventScroll` so focus itself cannot trigger that commit); a row that was
  only partly in view still scrolls, and that scroll commits the edit as
  before. The phone layout ignores double-tap: the first tap closes the
  sidebar overlay, and the row menu's Rename remains.
- `updateSessionTitle` records the title being replaced in
  `session.previousTitles` (`domain/sessionSearch.recordPreviousSessionTitle`:
  newest first, deduplicated, at most 5, never "New Chat" or the new title).
  `sessionMatchesSearchQuery` matches those names alongside `title`, so both
  the in-memory filter and the IndexedDB scan find a chat by what it used to
  be called. Generated titles replacing the local first-prompt title do not
  go through `updateSessionTitle`; that first prompt is already covered by
  `titleSearchText` / `conversationSearchText`. The field is a plain session
  property saved by `chatDB.saveSession`, like `starred`; no migration.
  Retention policy: old names are searchable on purpose (the request was that
  search reflect the new name *and* the old), so a rename cannot be used to
  take text out of a chat's searchable identity; there is no purge affordance
  yet. This deliberately differs from the manual-title exclusion of
  `titleSearchText`, which keeps the 1000-character first prompt out of
  title matching — `previousTitles` holds only short former titles. The
  share payload (`services/sharePayload.js`) copies explicit fields, so old
  titles never leave the device; the local JSON export includes whole session
  records, as it does for every other session field.
- Tests: `test/components/sidebarRename.test.js` (double-click start, deleting
  rows ignored, capture/restore across a rebuild, disconnected blur) and
  `recordPreviousSessionTitle` cases in `test/domain/sessionSearch.test.js`.

## October 26, 2026 — reply lifecycle, links that keep the chat, relaunch return point

- `domain/messageLifecycle.js` names the reply states the send pipeline already
  encodes: pending (`streamingPending`), streaming (`streamingTokens` is a
  number, `streamingReasoning`, or `answeringElsewhere`), complete, interrupted
  (error with partial output) and error. `MessageTemplates` renders Copy/Retry
  only once `replyHasEnded`; while text arrives the row is the reserved
  placeholder, and `finalizeStreamingMessage` swaps in the real row (it already
  did for reasoning-first replies). Before, any visible text rendered the full
  row from the first chunk. Interrupted and error replies keep Retry.
- Web links in answers now open with `target="_blank" rel="noopener noreferrer"`.
  They used to navigate the chat tab itself, which unloads the page: the
  stream died mid-reply and the person had to find their way back.
- Navigation stays tab-scoped (sessionStorage). An installed web app (iOS home
  screen / display-mode standalone) also keeps `oa-chat-return-point-v1` in
  localStorage: the open chat plus scroll, written on `visibilitychange` hidden
  and `pagehide`, valid 24 hours, cleared by New Chat. Only a fresh installed
  launch with no tab selection reads it, so browser tabs still open New Chat.
- What leaving does to a paid request: switching chats or New Chat does not
  stop an OA ticket reply. New Chat from a zkAPI chat still cancels that chat's
  stream before settling its key (`shouldCancelOnNewChat`, the settlement gate
  kept on purpose); tokens already generated are billed, the rest is never
  produced. Reload, closing the page or iOS suspending it ends the request with
  the page: there is no server to hold the stream, so on return the reply shows
  as interrupted with its partial text and Retry. Not changed here.

## October 26, 2026 — currency dollars never open math

Reported on iPhone (Haiku answer about the Treasury swap line): "$20 billion in
Argentine pesos from the central bank" rendered as one italic KaTeX run. Any
opening `$20` could pair with a later dollar that has no digit after it (for
example one ending a line), and everything between became math. The October 14
display-dollar scanner fixed price ratings and table rows, but nothing judged
what was *inside* a pair. `looksLikeCurrencyProse` now rejects a pair whose body
starts with an amount and a currency word ("20 billion") or holds three bare words in a
row; words inside `\text{}`, `\mathrm{}`, `\begin{}` and other commands do not
count, so `$\text{total cost in dollars} = 20b$` still renders. Inline and
display (`$$`) scanning share the rule; a rejected display pair removes both
delimiters from consideration so its closer cannot consume the next real pair.

`processContentWithLatex` moved out of `app.js` into
`renderMarkdownWithMath` (mathRendering.js) so the whole placeholder round trip
is unit-tested: math inside bold, lists, headings, tables, quotes, links,
strikethrough and beside code is restored, and no streaming cut of a math-heavy
answer leaks a placeholder. The `md://content?type=math&identifier=N` strings
in the reported Opus answer do not exist anywhere in this client, oa-commercial,
nanomem or their dependencies; OA placeholders are `OAMATH…PLACEHOLDER…END`.
They came from the model's own text, so there is no math source to restore.

## October 21, 2026 — Sepolia password remembered across reloads

Staging (Sepolia) asked for the shared service password on every reload. The
host now remembers an accepted password in `localStorage`
`oa-zkapi-sepolia-access-v1`, bound to the Sepolia protocol server URL, and
offers it once after the first successful wallet client start
(`chat/zkapi/services/testnetPasswordMemory.mjs`, wired in `chat/zkapi/index.js`
through `createPaymentModeRuntime({ initializeClient })`). Details and edge
cases: [SEPOLIA_AUTH.md](SEPOLIA_AUTH.md).

- The SDK still owns validation and the in-memory credential; the module only
  wraps the `requestTestnetPassword` callback. The vm-evaluated
  `walletMethod.mjs` and `WalletMethodControls.js` are unchanged.
- Restoration never opens a dialog. **Change Sepolia password** always does;
  its **Remember in this browser** checkbox replaces the entry (checked) or
  deletes it (unchecked). A 401 for the saved value deletes it; network errors
  keep it. The checkbox is hidden when storage refuses a write.
- The key is shared by every tab: automatic removal (401, failed save)
  compares the stored string with the snapshot that tab read and deletes only
  on an exact match, so a delayed 401 cannot erase a newer password another tab
  saved, or another service's entry. The explicit opt-out clears only this
  service's entry.
- Mainnet never reads or writes the key. Not in chatDB, account sync or
  `SYNCABLE_PREF_KEYS`.
- The "Enter/Change Sepolia password" label follows `zkapiClient.testnetAuthenticated`, which
  is set before the runtime's first publish because restoration runs inside its
  `initializeClient`.
- Manual check still needed: reload staging after unlocking, with Remember
  checked and unchecked, in a normal and a private window.

## October 20, 2026 — PR31 leaf-bound Sepolia integration

The `leaf-bound-v2` host adapter distinguishes PR31's revision-4 ABI from the
older `concession-v2` proved-activation ABI even though their circuit IDs and
revision numbers are the same. The new withdrawal tuple has 16 words: word 3
is the stored leaf and word 8 packs the note ID, deposit amount and expiry.
Both the Send Ethereum transaction signer and the sponsored-operation signer
read the high 32 bits of that canonical 224-bit word as the note ID; malformed
high bits are refused before signing or forwarding. They retain the existing
destination, concession, operation and fee checks.

This family inherits the normal balance UI and has no activation wait or
exit-kit controls. Its profile pins the minimum deposit and fresh-slot gas
schedule. Historical staging families retain their adapters, SDK pins, wallet
records and recovery routes; no intermediate migration is introduced. Mainnet
continues to use its existing version 1 profile.

## October 20, 2026 — additive staging port of provider recovery

Based on the client already served by staging (`ecba5110`). Applies only the
reviewed provider-recovery delta from production candidate `df24d23c`; does not
merge the production branch or replace staging's newer payment/build sources.
The staging timing argument remains wired into each inference attempt; timing
recorder/uploader payload, privacy guards, wallet versioning, access issuance
and web serving configuration are preserved. The completion timing hook uses
the shared cancellation classifier: a transport abort keeps the existing
record open for recovery instead of freezing it as a person's cancellation.
Integration tests cover 429 recovery, transport recovery and Stop with the
existing staging recorder. No new fields or collection destinations are added. The host keeps its timing-build test and
adds the required 89-scenario browser fault suite. This revision contains the
existing staging experiment and MUST NOT become a production pin. The separate
production candidate remains `df24d23c`.

## October 20, 2026 — finalized short provider retry policy

Supersedes the earlier October 20 retry limits below. All four UI paths use
one automatic retry (two provider attempts total), only before any text or
reasoning, and never after a person stops the request. Default wait: 2 s for
429, 1 s for other transient failures. Retry-After remains a minimum for every
eligible status, with upward jitter capped inside a **6 s maximum scheduled
wait**. A hint above 6 s ends immediately with the ordinary error; it is never
truncated to retry early. The existing slow-failure protection now uses a 15 s
deadline for starting the retry, including the first attempt and wait. This is
not a timeout for the retried answer. Background-tab wakeups past that deadline
cannot resend. The independent access-credit refresh remains separate.

A terminal 429 says "The model is temporarily busy. Please try again." in the
reply, regenerate toast, Parallel lane and quick ask. No provider-wait sentence
or countdown is shown there. Exact status and available headers remain in the
local System Panel. Parallel keeps its structured stored status but maps 429 to
the same shared message; legacy saved wait sentences are discarded on render. Non-user transport aborts can retry before output; the
client watchdog stays terminal and partial output stays visible.

The real-UI fault suite adds the 6 s boundary, 7 s and 30 s rejection, repeated
429, missing Retry-After, HTTP 502/503/504, 503 with short/long hints, and 429
after text, across all paths. Four cancellation-during-wait cases now use a
5 s hint so they actually enter the shorter wait. Total: 89 scenarios. Exact
boundary and delayed-tab cases also have deterministic clock tests.

Sentry reporting is unchanged. See the legibility follow-up in `SENTRY.md`:
fixed readable titles first, then a separate reviewed classification change.
No model/request identifiers, success events or timing experiment were added.
## October 27, 2026 — production-based pairing candidate, local only

Pairing changes are selectively applied to production client 5ba13ac5. Staging
request-timing source is excluded. Existing production Google/passkey transport
and current UI fixes are preserved. Server candidate is based on a read-only
snapshot of the deployed source, including its stricter account-bound keyring ADD
check. Server, web and iOS pairing stay off by default. No deployment or phone
installation. Candidate evidence: workspace
`deployment/phone-pairing-20261027/production-candidate/`.

## October 19, 2026 — local review of database-close recovery

`831654b` is distinct from the withdrawn history-hardening candidate: healthy
message saves still resolve on request success. Local Mac full-suite validation
of that commit passed (4,477 tests, 12 skipped). A fresh adversarial review found
two recovery edge cases; local follow-up changes address them:

- If the reopened handle closes or receives `versionchange` while its database
  marker is being adopted, reject recovery and retain the lost/reload-required
  state. Do not announce a dead handle as recovered. Late schema-change events
  on replaced handles cannot close the current database.
- Before restoring account settings/keys from memory after a reset, verify the
  authenticated `/auth/keyring` account ID matches the captured account under
  the account-data lock. Session existence alone was insufficient after a
  missed cross-tab account switch. Missing/mismatched identity, request failure,
  or a concurrent account change prevents restoration and sync. This request
  is only in reset recovery; normal saves and startup add no such request.

Final candidate plus follow-up: 4,483 tests passed, 12 skipped, zero failures.
Independent re-review approved the fixes and reran all 36 focused tests.
Follow-up remains uncommitted in the isolated review worktree; publish neither
the original candidate alone nor this staging-based source to production.
New regression tests cover the lifecycle race and identity failures. No staging,
production, desktop publication, live sign-in, chat send or ticket spend occurred.
The supplied storage benchmark is not an end-to-end response/startup benchmark.
See workspace `release-evidence/db-close-recovery-20261019/VALIDATION.md`.

## October 18, 2026 — chat storage closed under an open tab (recovery, not a cause)

Context: staging lost every conversation (the database had 0 sessions) and the
Account controls needed a refresh. The cause is unknown; browser eviction under
disk pressure is one unproven hypothesis. This change fixes the recovery gap,
whatever closed the database.

- Before this change, a browser-closed `IDBDatabase` (site data removed, eviction,
  disk error) stayed dead: every operation threw `InvalidStateError` until reload,
  and the next window focus ran `restoreSharedAccount`, whose catch called
  `lock({ accountChanged: true })`. That locked the tab out of its account (reproduced in real
  Chromium with CDP `Storage.clearDataForOrigin`, and in
  `test/services/dbConnectionRecovery.test.js`).
- `chatDB` now marks the connection lost on `close` or `InvalidStateError` but
  **keeps the dead reference**: external `chatDB.db` checks must not read
  "no database" and fall back to empty values (the ticket wallet could be
  saved back empty). `init()` reopens whenever `connectionLost` is set, so every
  caller does, and it holds all the bookkeeping. After a failed reopen it fails fast for 3 s.
  `versionchange` still refuses to reopen ("Reload to continue").
- **Reset detection.** Each created database stores a random `db-incarnation` in
  `settings`. Databases from before markers get one on first open. A reopen
  that created the database, or that finds a missing or different marker
  (because another tab or an older build recreated it), sets `resetAt` and
  `resetReconnectCount` and fires `oa-db-reset`. A marker that cannot be read
  counts as unknown, not as a reset.
- **After a reset**, `saveSession` and `saveSessionWithMessages` refuse to create
  a row that is absent and was created before the reset (`CHAT_STORAGE_RESET`),
  and `saveMessage` refuses a message whose chat row is absent. Imports pass
  `{ allowRecreate: true }`. New chats save normally ("new" means `createdAt >=
  resetAt` by wall clock; a clock moved backwards after a reset can refuse a new
  chat's save. The toast shows and the composer keeps its text, so nothing is
  lost, but don't build on this check). One toast says the browser
  cleared chat storage and to copy what's needed before reloading. **Export
  reads the database, not the tab, so the copy never promises Export.**
  `collectChats` now throws on a read failure instead of producing an empty file.
  A failed ticket read while the connection is lost throws instead of reading
  as an empty wallet.
- **Account.** `oa-db-reconnected` fires synchronously before the reopened
  connection is handed out. `restoreSharedAccount` first awaits
  `chatDB.connection()`, starts recovery itself if this reconnect hasn't been
  handled, and waits for it. When storage can't open, or the connection was
  lost mid-check, it does not lock.
- **Recovery.** If the account record is present, re-run sync (await one already
  started after this reconnect, never cancel it). If the record is missing
  *and* the latest reconnect was a reset *and* SuperTokens still has a session
  in this browser, write the record and key bundle back from memory in one
  `updateSettings` call. A record missing after a plain close means a sign-out
  and is left alone.
- **Persistent storage.** `storageManager` records `persisted()`/`persist()`
  locally only (no telemetry, no UI: the owner declined a Settings note on
  2026-10-19). Persistence is requested again on `appinstalled`. Encrypted sync
  carries tickets and preferences only, never chats.
- Speed: 1000 `saveMessage` and 200 `getSessionsPage` per round, headless
  Chromium, 6+ alternating rounds against `3fa32bdb`: no difference beyond
  noise (about 0.6 ms per save both ways). Normal-state operations check the connection flags and do not await
  `connection()` unless storage is missing or lost.

## October 18, 2026 — truthful upload acknowledgment (web release candidate)

Remote status checks establish download readiness only. They no longer turn a
failed upload into “synced.” Account-scoped pending state and a local fingerprint
of the exact accepted snapshot survive restart and detect edits before debounce.
Every submitted blob ID must be accepted; partial acceptance remains pending.
The existing identity-backed fixed cadence and early billing readiness event are
preserved. See [upload acknowledgment](SYNC_UPLOAD_ACKNOWLEDGEMENT.md).
Local follow-up adds exact UTF-8 byte batching at 3.5 MiB and 100 items; oversized
single items fail before any batch sends. The desktop native layer separately
allows 4 MiB on the validated sync POST only. A full 4 MiB unauthenticated probe
reached the production auth gate; authenticated acceptance remains a candidate
validation step. The signed local candidate has since returned HTTP 200 for all
three real-wallet batches and cleared the Account checking-balance notice at
578 tickets; cross-device confirmation remains separate. The shared fix is now ported onto the existing staging web baseline; no website deployment has occurred. Desktop startup-only changes were not imported. See the
same document for measurements, scope, and conservative-bound caveats.

## October 17, 2026 — restore earlier reasoning labels, retain stalled-text feedback

The user confirmed restoring the summer rounded-seconds wording. Positive short durations round to seconds
(`Thought for 0s` / `Thought for 1s`), streaming traces can show the provider's
latest explicit heading, and restored untimed traces use their heading or
`Reasoning complete`. Live untimed completion retains its original
`Reasoning complete` fallback. Provider headings are escaped in HTML templates.
This supersedes the fixed-header/quiet-label choices documented below; do not
simplify these labels again as part of unrelated stall work.

No reported reasoning still means no reasoning header. Existing hidden-reasoning
headers remain non-expandable and use the same rounded time (or `Thought` when
the duration is unknown). Do not restore the October 9 “not shared by the
provider” suffix: it was not summer wording and was mistakenly restored in the
initial local draft. This restores the requested rounding, not the entire summer
UI. Resumed hidden thinking still says `Thinking...`. Visible words take
precedence over the withheld flag. Existing duration measurement is unchanged.

Keep the one-second `Still working…` line after answer text stalls in an open
reply, including replies with no reasoning. Reasoning/text resumption and terminal
cleanup, chat-switch restoration, and model → reasoning → answer ordering remain.
No transport, storage, analytics or production/staging experiment code changes.
These are local source changes; the previously signed desktop 0.1.43 does not
contain this restoration and must not be presented as the updated release.
## October 17, 2026 — Sepolia withdrawal fees paid from the payout

The revision-4 Sepolia profile now enables the withdrawal fee choice with the
reviewed SDK pin `d482e4d2fb8b8e6914bd01846eb46969ed85dbf5`. A user can pay
from the withdrawal without funding the signing account with ETH. The review
shows the maximum fee and minimum net payout; an escape labels its two-step
amount as an estimate. The signed operation and recovery journal keep the
approved fee bounds and withdrawal identity through retries, replacements and
concurrent tabs. Older profiles without support retain wallet-paid withdrawals.
This supersedes the dormant-sponsorship and prepared-operation review gap noted
in the earlier revision-4 rollout entry below.

The Sepolia profile pins paymaster `0xDd5c8a38052E6024C970C6bd6b43D2C0e700123C`
and its compact account factory, with the explicitly measured Glamsterdam gas
schedule. The hosted bundler is restricted to this deployment and canonical
EntryPoint v0.7. Its RPC admits only the reviewed method allowlist; the testnet
service uses bounded private validation without generic opcode/storage tracing.
This is a restricted Sepolia staging configuration, not a mainnet rollout.

Actual browser SDK acceptance used an isolated signing account with exactly
zero ETH before withdrawing note 6. It signed once and sent no wallet
transaction. Bundle `0x2946fb8c21bee4eb6d6596202af6fcbdf24df9ba1f01f355f3317fb2d0512a6c`
was included at Sepolia block 11938808: the 100,000,000,000,000-wei payout paid
25,850,080 wei in fees, below the approved 89,505,680-wei maximum, and delivered
99,999,974,149,920 wei to the intended account. Independent RPC checks confirmed
the receipt, exact net balance, and zero transit balance, debt and credit. The
SDK cleared the closed note and continues finality checks in the background;
this entry records inclusion, not finalized-chain status.

## October 17, 2026 — quiet balance versions and removed exit-kit UI

Balance details is the only location for the protocol-version pill. It names
`zkAPI v0.1`, `v0.2` or `v0.3` from the registry, with a muted “A new version is
available.” line for an older balance. The panel and composer keep their normal
layout. Upgrade banners, countdown reminders, completion prompts and reminder
toasts are removed. Existing expiry, unavailable-service, withdrawal and
cross-device recovery messages remain; a saved balance's expiry notice speaks
of withdrawal, not upgrading. Version selection still follows the local wallet;
no funds are moved and no transaction or reload is initiated by a notice.

Exit-kit creation, download, status rows and reminders are removed from the web
app, including the dialog and its helper module. Old kit metadata and SDK export
APIs remain compatible; existing balances, journals and backups are not changed
or cleared. The host no longer advertises exit-kit UI as required family wiring.
Tests cover absent controls and stale action dispatch, all reminder tiers, normal
expiry notices, and current/older version details. This supersedes the historical
exit-kit and upgrade-notification descriptions below.

## 2026-10-15: One version pill, in balance details only

- The System Panel no longer shows the version pill, its `?` or any help panel;
  balance details shows one muted pill named for the zkAPI protocol version
  (`zkAPI v0.2`) with a tooltip-only `?`. `protocolVersion` is a new optional
  registry row field (`0.1` for version 1, `0.2` for version 2; shape
  `N.N[.N]`); a row without it falls back to its `label`, and `VersionState.current`
  carries it. The pill is always muted: amber is gone.
- The neutral "Version N is available. Your balance ... keeps working until"
  notice (and the neutral set-aside note) is dropped on every surface. Reminder
  tiers (7/3/1 days, overdue) are unchanged and still carry the Upgrade button,
  so the voluntary "Upgrade now" link no longer appears before the prompt window.
- `patchVersionNotices` takes `badge: false` for a host that mounts no pill (the
  System Panel); without it a missing pill reads as structural and re-renders on
  every clock tick.
- `version 1`'s `0.1` is the registry's own choice, not read from the SDK:
  confirm it against the real v1 protocol naming before shipping.

## October 17, 2026 — revision-4 Sepolia staging rollout

The `concession-v2` adapter supports circuit `zkapi-v2-concession-v2`, vault
revision 4, and the SDK pinned at `22ef8f770bd78573969901ec9a5a569b17ea9548`.
Version 3 is active on Sepolia at vault
`0x7ff4ba0662a8218d0954c1a11ae61df6c3548ea4`, creation block 11937653.
Version 2 becomes exit-only there. Both older versions retain their SDK pins,
profiles, wallet stores and routes. Mainnet remains on version 1; its newer
versions stay pending. This source is authorized for staging only.

Deposits are recorded before the operator activates them in the request tree.
The balance panel distinguishes waiting, paused and unknown activation status;
only sanitized status, queue position and pause state reach the host snapshot.
The new withdrawal ABI binds directly to the stored note, with 17 tuple words
and 27 total words. The funding signer checks the new selectors and offsets.

The SDK includes the existing confirmed withdrawal identity checks and fee
budget API. A revision-specific, hash-checked provider verification patch keeps
the host's verifier policy and cached-key recheck. Sponsored withdrawals remain
disabled; their inherited prepared-UserOp resume identity gap is not covered by
this wallet-transaction recovery review. See the revision-4 note in
[the versioning guide](ZKAPI_VERSIONING.md#revision-4-sepolia-staging-rollout).

## October 15, 2026 — late reasoning stays below the model header

Live insertion of first visible or withheld reasoning now anchors after the model
header (and any standalone access trace), matching restored-message order. The
previous group-level prepend put Thinking/Thought above the model name. The
anchor works without a text bubble, including image-only replies; hidden-to-visible
replacement keeps a single trace. Parallel lane bodies keep their existing order.
The browser regression fixture checks DOM order and rendered geometry for live,
settled, restored and hidden-to-visible reasoning, alongside stall behavior.

## October 15, 2026 — Sentry client repairs for staging

Security Details now tolerates a failed native version getter. Sync status checks
use the existing five-second background request policy, preserve unknown/error
results rather than reporting up-to-date, validate the server timestamp, and
ignore stale-account responses. Existing Sentry status diagnostics are retained.
See [investigation and verification](SENTRY_TRIAGE_20261015.md). No ticket merge,
redemption, provider retry, encryption or request-timing behavior changed.

## October 15, 2026 — deleted chats leave filtered sidebar results

Live staging QA found that Delete succeeded in IndexedDB but left its row in
an active sidebar search until the query changed or the page reloaded. Search
merges a separate result cache with the paged session list; deleting only from
the latter resurrected the visible row. Successful deletion now prunes both
lists and records the completed-deletion ID before rendering. Searches exclude
those IDs both while scanning and before publishing/caching their results, so
an older snapshot or an awaited index refresh cannot restore a deleted row.
Storage failures retain the existing row. Controller regressions cover text
and starred filters, stale reads, deletion during indexing, and failed writes.
This fix adds no network calls, persisted data, or telemetry. Local candidate;
live staging needs rechecking after deployment.

## October 15, 2026 — one-second stalled-text feedback

The staging candidate now includes `e05aba3a` and supersedes the earlier
"Thinking until the end" choice below. The header shows "Thinking..." only during
reasoning, settles to "Thought for Ns" at answer text, and reopens if thinking
resumes. Existing paragraph boundaries and measured durations are preserved.
Single replies and Parallel lanes show "Still working…" after one second without
new answer text while the stream remains open and is not reasoning. Text,
reasoning, completion, failure and Stop clear it, using the existing lane fade.

Integration handles visible or withheld reasoning that first starts after answer
text, including Parallel/synthesis headers. Hidden-to-visible lane reasoning
replaces its header rather than duplicating IDs. A small per-turn in-memory map
restores a single reply's live reasoning flags and stalled line when switching
back to its chat; it is removed on every terminal path. It adds no storage,
network requests or telemetry. Only disclosed reasoning is rendered.

The browser fixture `test/fixtures/stall-browser.html` exercises actual ChatApp
signals, ChatArea DOM methods, message templates and shipped CSS with synthetic
text and no wallet or provider calls. Bundle `test/fixtures/stall-browser.js` to
`local/stall-browser.js` with esbuild (browser ESM), serve the repository, then
click "Run streaming checks". Controller tests use fake clocks for exact timing,
short pauses, Stop, completion, hidden thinking and navigation restoration.

## October 15, 2026 — successor SDK startup compatibility

The Sepolia successor SDK rejected `verifyProviderKey` and `assertProviderKey`
at real browser startup, producing the generic zkAPI unavailable toast. The
host passed those options to both versions, but only the legacy SDK had the
provider-verification patch. Unit tests with boot import seams and artifact
checks did not exercise the real SDK configuration call.

`provider-verification-v2c` ports the existing host policy to the pinned
`67e505c1` successor SDK, with exact before/after file hashes. It accepts and
validates both callbacks, runs verification only after native quote, cap,
origin and evidence checks, preserves safe proof metadata, checks cancellation,
and rechecks cached leases before incrementing their in-flight count. No wallet
storage or deployment identity changes. The registry explicitly applies the
patch; installation refuses unreviewed SDK bytes. Regression coverage calls the
real successor configuration/runtime, alongside the legacy verification suite.

## October 15, 2026 — earlier thinking header choice (superseded above)

The candidate includes the complete `79e33389` branch alongside the menu and
scoped diagnostics fixes. The chosen behavior applies to all models: an existing
reasoning header says "Thinking..." throughout the reply, then "Thought for Ns"
when it completes. Reasoning text still settles when answer text starts; only
the header remains active. No alternative header designs are pending.

Duration starts when the stream opens and ends at the last thinking stretch,
rather than measuring only a provider's late reasoning burst or the whole reply.
Resumed withheld reasoning updates that duration and preserves paragraph breaks
between answer segments. Interrupted single-model replies retain their measured
duration when saved and reloaded. Council text-reasoning headers likewise stay
active until their lane completes. This does not add provider reasoning that was
never disclosed, or introduce any additional telemetry.

Integration review also keeps the fixed header during live heading updates and
session restoration (provider headings remain in the trace body), and corrects
Stop during resumed thinking to persist the latest duration rather than the
first segment's time. Deterministic tests cover text and withheld reasoning.

## October 15, 2026 — staging menu and scoped diagnostics candidate

The row menu is portaled outside the scrolling list, opens below when it fits,
flips above near the bottom, and scrolls on the roomier side in short windows.
Keyboard activation focuses its first action; Escape restores the trigger.
Outside click/focus, list scroll, window resize, keyboard shortcuts and hiding
the sidebar close it. The deletion VM test now supports the named placement
helper export. Test top/bottom rows and Star, Rename, Delete in a browser.

Diagnostics add four fixed-value tags and catalogued incidents, at most once
per minute per name, ten per name and sixty per page. The existing handled
request-error reporter retains its separate twenty-category per-page cap.
The desktop tag requires the actual Electron bridge, not app readiness.

The selected privacy boundary is option (a): no global Activity Timeline trail.
Each failed access/verification/completion observation or stream watchdog owns
its own buffer. Steps use fixed names and relative milliseconds rounded to 100ms,
up to forty entries. There are no shared current-session lookups or transmitted
request/turn IDs. Unscoped incidents and uncaught exceptions have no trail.
A trail describes only the failing operation within the turn, not every earlier
operation in that turn. The real SDK envelope tests cover both diagnostics and
captureException; the latter must attach its trail through beforeSend's hint,
because captureException does not accept a top-level breadcrumbs context.
Newer ticket removal counts, shortage copy and 45-second idle policy are retained.
See [SENTRY.md](SENTRY.md#diagnostics-and-the-trail--2026-10-14).

Source-map uploads, server instrumentation and hosted Sentry IP/geography
settings are separate work; none is configured by this client change.

## October 14, 2026 — compact spent-ticket activity and steady relay toggle

The RHS groups adjacent ticket-selection / already-spent request-key refusal
pairs into one expandable "Used tickets · N checks" row. Grouping is presentation
only: raw in-memory network logs, cleanup, ticket retirement, retries, account
boundaries and telemetry are unchanged. Counts are checks, not tickets lost:
requests can contain several tickets but retire only the refused one. The first
selection's row ID/time stay stable while a group grows. Success, other failures,
intervening activity, chat/origin changes and pending selections stay separate.
Counts cover the retained memory-log window, not a lifetime wallet total.

The same grouping covers confidential key requests during scrubbing. Five
consecutive spent-ticket checks appear as one expandable row, followed by the
final ticket selection and the confidential key grant. An unrelated HTTP error
gets its own failed-request row.

The proxy toggle already retained its DOM nodes, but `data-busy` dimmed it to
55% on every request and then restored it, creating a flash during a sweep.
Only that toggle now stays opaque during ordinary request activity. Its busy
cursor, aria-disabled state, explicit-toggle guard and existing t-toggle motion
remain. User-initiated disabled/pending controls retain their original styling.

Release regression: inject 100 spent-ticket refusal pairs and assert one summary,
then a visible success or unrelated failure. Verify expansion, raw-log retention,
and live counts. Alternate proxy active/idle state while sampling computed opacity
and confirm it stays 1, with the same connected switch node and busy guard.
Check light/dark and reduced motion. No real tickets should be consumed for this
synthetic UI check.

## October 14, 2026 — keep proxy controls attached and preserve error provenance (local)

Review of cb9fed96 found that replacing a parent's innerHTML and reinserting
its old proxy section still detached the live controls. Real Chrome interaction
lost keyboard focus, restarted CSS animation, and swallowed a click when a
wallet update landed between mousedown and mouseup. The partial render now
parses new markup off-page and updates only siblings around an unchanged proxy
section. The section stays attached throughout. Help visibility is managed in
place by setOpenHelp, independently of the proxy render key.

The cached-HTML fast path also checks the live proxy presentation key. Retry
mutates the switch/icon while its request is pending; a failure returning to
the same logical status must still clear that transient DOM state. A failed
Retry now restores an enabled switch and the unavailable icon. Retained retry
controls use one transitionend handler, so repeated notifications do not
accumulate animation callbacks.

Compact lane and Council-review errors retain their origin: `(HTTP 504)` versus
`(provider error 504)`. The regressions assert the final rendered message.
The earlier ticket, provider diagnostic, and 45-second timeout code is unchanged;
the shorter timeout still needs slow-provider/relay validation before release.

Regression acceptance for the System Panel: focus Security Details, update
wallet markup, and verify focus and animation continuity; update during a native
press and verify the click still arrives. Exercise failed Retry returning to
the original unavailable state, repeated notifications, and opening/closing
help. Use synthetic fixtures for failures; do not mutate a personal wallet or
change live relay preferences to induce them. No transport, account, telemetry
or privacy-protocol behavior is changed by these UI repairs.

Validation: official runner 1,661 core + 893 payment tests passed (2 skipped);
fresh independent adversarial review approved the repair. Native Chrome checks
retain focus and deliver the click without restarting animation. Local changes
only; no new release pin or deployment has been created.

## October 14, 2026 — the System Panel's proxy section holds still (local)

The panel's top section was rebuilt from scratch on every account
notification and every wallet change (start-up sync steps, the periodic sync,
the shared-account check on each window focus, every `tickets-updated`
broadcast from any tab). Each rebuild replaced the network-proxy status icon —
restarting its "connecting" pulse, which read as a flashing icon — dropped its
tooltip, and put a new Security Details button under the pointer, so a press
that straddled a rebuild (the first click after switching back to the tab is
the common case: focus runs the account check, which notifies) never became a
click. `renderTopSectionOnly` now leaves markup identical to the last render
alone, and when the section does change it keeps the live proxy section
(`#proxy-section`, keyed by its controls through `proxySectionKey`) instead
of replacing it; in-place status updates record
the new key (`syncProxySectionKey`). A full `render()` resets the comparison.

The Security Details dialog treats "open" as the overlay being on the page:
a flag left behind by a build that threw, or by an overlay removed without
`close()`, no longer makes every later press a no-op; a failed build resets
the flag.

Tests: `components/rightPanelTopSection` (5), `components/tlsSecurityModalOpen` (2).

## October 14, 2026 — shorter failure copy; a silent stream ends at 45 s (local)

Failure lines say what happened and stop: "The provider stopped the reply
with an error." (the provider's own text stays in the Activity Timeline),
"The provider stopped responding.", "The connection closed before the model
replied." — no "Any partial answer has been kept" or "Retry sends a new
request" (the kept text and the regenerate action show both). A stream that
sends no byte at all for 45 s, heartbeats included, now ends the turn; it
used to show "Taking longer than usual…" at 45 s and wait until 180 s.
Routers send keep-alives while a model thinks, so a thinking model is not
cut off. The 120 s limit for the provider to open a response is unchanged.

## October 14, 2026 — one error line everywhere; the ticket sweep in two toasts (local)

Dominic's review of the state mockups. A failed reply now reads the same
wherever it fails: "**Error:** …" in answer type (`buildResponseErrorHtml`),
as a turn that failed before any text always did. Below a partial answer it
is the next line (the red-ruled box and its "Retry response" button are gone;
retry is the reply's own regenerate action). A failed Parallel lane and a
failed Council review use the same line ("Error: Gateway timeout (504).");
the lane's retry is its regenerate action. The already-used-ticket sweep no
longer changes the pending row: one loading toast "Removing already-used
tickets…" for the whole sweep, then "Removed N already-used tickets" (or
"…. No tickets left for this message." when it emptied the wallet, instead
of a second toast). Shortage toasts are no longer red. The stalled-sweep
error now says "Couldn’t update the tickets saved on this device."
## October 14, 2026 — a failed Parallel lane keeps its model and names its status

Seen on prod: a Parallel lane that failed before answering was labelled
"unknown" with a "U" avatar and said only "Request failed." The router's error
event (HTTP 200, one event, `error.code` 502) carried `"model": "unknown"`, and
two things turned that into the lane's header and a bare message.

- **The stream parser published the error event's model.** Any `model` string
  on an event became the answering model (`modelOnly` token update), and the
  council controller stored it as the lane's `responseModel`. Now an event that
  carries `error` publishes no model, and the string "unknown" is never a
  model (`isReportedModelId` in `chat/domain/modelSelection.js`, used by the
  parser and by `resolveResponseModelName`). A concrete routed id on a role-only
  event is still published as before.
- **A lane that failed before showing anything** now drops any `responseModel`
  it had picked up on the way to the error (`markLaneFailed`): the header is the
  model that was asked for. A lane that answered partially and then failed
  keeps the model that answered.
- **Conversations saved by earlier builds** may hold `responseModel: "unknown"`
  on a failed lane; the template (`councilLaneResponseModel`) skips it and shows
  the requested model, so those turns render correctly without a migration.
- **The router's numeric error code is named — as the provider's.** The lane
  text kept only string codes, so a mid-stream `code: 502` was dropped and the
  lane could not say more than "Request failed." On this line that is the
  provider-diagnostic code of the entry below ("Haiku failure and provider
  diagnostic codes"): `Request failed. (PROVIDER_CODE_502)`, read as "Bad
  gateway. Provider error 502" with Try again. It is kept apart from the
  response status — `HTTP nnn` / "Error nnn" is only ever the HTTP response —
  so an HTTP 200 stream carrying a provider 504 event never reads as an HTTP
  504. (The first cut of this fix, `111864ec` on the prod pin, counted a
  numeric code as the status; this integration keeps the distinction.)

Tests: `application/councilLaneFailedLabel` (5), `components/councilLaneFailedRender`
(3), `zkapi/stream-error-model` (3).

## October 14, 2026 — every Parallel lane renders its math (local)

A Parallel turn whose second lane (Claude Haiku) answered with \(…\) math
showed the delimiters as text once the turn finished, although the lane had
rendered them while streaming. The finished message is painted whole by
`ChatArea.appendMessage`, and all three of its paths rendered math in only the
first `.message-content` — the first lane. They now render every content
element of the message (`renderMessageMath`). Single chats were unaffected
(one content element), as was a reload (which renders every element).
## October 14, 2026 — already-used tickets are swept, not counted to ten (local)

A wallet whose tickets had been spent from another device (or left behind by
a lost sync) stopped after `ticketsRequired + 10` refusals with "All available
tickets were already spent" — a 477-ticket wallet checked 13 — and raised a
toast per refusal. Key acquisition now sets each refused ticket aside and tries
the next for as long as the wallet lasts; Stop cancels, and a wallet that runs
out is the ordinary shortage (reload or offers), never that message. A refusal
that does not shrink the wallet (a store that cannot write, an org refusing
everything) stops the sweep with `TICKET_SWEEP_STALLED` instead of looping.
The pending reply shows one state, "Skipping already-used tickets · N", with
the count ticking in place (tabular digits); one toast at the end says how
many left the wallet. The Activity Timeline names a refused ticket as skipped.

Underneath: the org checks a multi-ticket request in order, stops at the first
ticket it has already seen and rolls the earlier ones back, reporting
`failed_ticket.index`. The client archived the whole selection, so on a
three-ticket model every stale ticket silently cost two good ones. Only the
named ticket is set aside now; an org that names none still sets the selection
aside as before — and the count shown (the ticking label and the closing toast)
is what the wallet lost, not the number of refusals. A sweep is still one org
round trip per stale ticket — a batch "which of these are spent" check would
let the org link the unspent tickets' future requests to one wallet, which the
privacy model forbids.

Review correction (same day): a `TICKET_KEY_INVALIDATED` refusal retires one
old signing-key generation; the loop continues while the wallet still covers
the model and shrank on the refusal, bounded by the wallet and by Stop, never
by a count. (The first cut capped it at three, so a wallet holding four old
generations ahead of its current tickets stopped with "4 valid tickets remain,
but this model needs 1"; the previous code reached the fifth request.) An
invalidation that does not shrink the wallet stops with `TICKET_SWEEP_STALLED`.

## October 14, 2026 — Haiku failure and provider diagnostic codes (local)

Staging serves commercial d3764d08 / client f55fdb2b, built at 18:44:40 UTC.
A new-send Parallel lane completion failed at 18:48:35–36 UTC, immediately
before the user's Haiku screenshot. The tab's sanitized Activity Timeline and
Sentry OA-CHAT-4 both recorded the failure; deployed stack locations map to
sendCapturedMessage → runMultiModelTurn → streamed lane completion. The recorded
category was unexpected and no underlying error detail survived. Both inspected
staging chats later showed completed lanes. Neither that recovery nor this
diagnostic repair establishes the original failure's cause.

Provider SSE errors already retain numeric code on the operational error, but
lane/log formatting accepted only string codes and Sentry ignored provider
codes. New diagnostic-only normalization keeps a finite provider-code allowlist
or generic provider-stream category. Lane UI distinguishes provider codes from
actual HTTP status; Sentry uses provider_code_NNN / provider_error. Raw provider
messages, bodies and arbitrary provider codes remain excluded. HTTP status,
credit recovery, retries, cancellation and ticket spending are unchanged.
Details: [Parallel/Council](PARALLEL_COUNCIL.md) and [Sentry](SENTRY.md).
This local update has not been deployed; upstream failure remains unresolved.

## October 14, 2026 — staging relay lifecycle and phone facade repair (local)

The live staging run exposed repeated libcurl WASM errors. Closing a vendored
session left its polling interval alive; shutdown also skipped handles while
mutating its request list and could double-free a queued removal. These paths
are repaired, including late cancellation and repeated close. The built lazy
vendor URL now carries its content hash. Stream error/cancel tracking releases
active request counts using pipe settlement on browsers ignoring the newer
transformer.cancel callback, while retaining that callback where supported.
RightPanel no longer auto-disables a failed relay (OA-CHAT-2), and its
facade now exposes hideSidebar for phone handoff (OA-CHAT-3).

Correction to the live report: 360px desktop Chrome does not activate phone
mode; two rails there are expected. The missing facade method is a separately
confirmed phone bug, now covered by twenty fixture handoffs. Real phone testing
is still required. Upstream Gemini abort and the original 520 remain unresolved;
these client repairs do not establish their cause. Hosted Sentry geography needs
an admin-owned server scrub rule. See [repair details](RELAY_LIFECYCLE.md) and
[Sentry privacy](SENTRY.md). Nothing has been deployed by this repair task.

## October 14, 2026 — updated ownership staging integration

The supplied staging merge 07310783 was based on c468c3cc, before the deployed
Council correction 1b096668. It is merged onto that newer client plus the local
rendering/Sentry fixes, preserving the latest prompt, first-send and edit-model
changes. Review caught two original gaps: loadInitialSessions still cleared the
carried session map, and exclusive ifAvailable ownership silently lost second
writers or writers colliding with a probe. The real loader now preserves the map
when called by reload; writers use shared ownership and observers probe/wait
exclusively. Acquisition never blocks the request pipeline. All writers remain
represented until the last releases, including when a transient probe held the
lock. Release watchers are cancelled at render entry, including empty chats.
Regression tests exercise the real paged/fallback loaders, overlapping writers,
probe contention and switching to an empty chat.

## October 14, 2026 — long equations and handled request diagnostics (local)

Display math now scrolls within its response instead of overflowing into the
clipped chat/lane container. Its content gets max-content width with a 100%
minimum, so both ends of long equations are reachable and short math remains
centered. Display blocks have keyboard focus and an Equation region label.

Sentry-enabled builds now receive synthetic handled request errors from the
inference service access, verification and completion boundaries, including
HTTP 520. Only finite categories/statuses and generated stack locations survive
sanitization; original errors, prompts, models, keys, URLs and account data do
not enter the report. Per-page category deduplication and a 20-event cap bound
volume; no persistent identifier is added. Cancellation and expected 402 credit
recovery are excluded. This adds diagnosis, not a 520 retry or backend fix.
Verifier refusals can remain generic where its adapter drops HTTP metadata;
tolerated verifier outages are outside this boundary. Browser checks at 360,
680 and 1050 px response widths reached both equation ends without page overflow
or math errors. The actual SDK bridge emitted one sanitized handled 520 envelope
to an intercepted local transport; a repeat was deduplicated. Independent review
approved the changes. Full verification: 1,581 core and 889 payment tests pass
(2 payment skips), and a Sentry-enabled build passes. The initial full run caught
a redundant equation focus ring; it was removed to use the existing global
keyboard-navigation focus treatment, and the full rerun passed.
The existing relay-failure candidate is still separate
and undeployed.

## October 14, 2026 — Sentry and Council 520 investigation

Production Sentry's unresolved 14-day view shows OA-CHAT-2 (102 matching
events) and OA-CHAT-3 (2). Sampled deployed bundle stacks map the first to
RightPanel.handleProxyChange auto-disabling a failed relay during an active
request: updateSettings rejects and the caller does not catch it. Existing
uncommitted oa-chat-proxy-failure-20261013 addresses this; it is undeployed.
The second stack maps to updatePanelVisibility calling hideSidebar when a
phone sidebar is visible. COMPONENT_APP_KEYS does not expose hideSidebar,
so the facade supplies undefined. This newly diagnosed bug is not yet fixed.

The Council screenshot's shared `Model request failed.` banner and identical
pending-lane 520 errors match the outer setup catch, making key acquisition
the leading hypothesis, not a confirmed endpoint. fetchRetry.js does not
retry 520; requestApiKey preserves it as a redemption error. Sentry only
captures unhandled runtime failures, so it cannot rule out handled 520s.
Current staging verifier/station checks are healthy; original failure
evidence is unavailable and promotion remains on hold. Full sanitized notes:
deployment/council-ui-eval-20261014/sentry-520-triage.md in the family workspace.

## October 14, 2026 — price ratings and detached link previews

Production client `d5e8ddd1` visibly corrupted a restaurant Markdown table:
the broad `$$...$$` extraction paired parts of `**$$$**` / `**$$$$**` across
rows, replacing table syntax with math placeholders. The shared display-dollar
scanner now accepts exact unescaped two-dollar delimiters, leaves emphasized
price ratings and bare rating cells literal, and prevents cross-row pairing.
DOM math normalization uses the same scanner before KaTeX, rather than letting
KaTeX independently interpret every dollar run. Real display/inline math,
multiline absolute values, aligned equations, escaped dollars and code retain
coverage. Unformatted `$$` in arbitrary prose remains ambiguous with math.

The body-level link preview had no cleanup when its anchor disappeared. A
pending hover callback or visible card could outlive a message rerender or New
Chat. Preview callbacks now check anchor ownership; hiding cancels pending work;
transcript mutations, New Chat, full renders, window blur and scrolling dismiss
the card. This handles the stale-card path; the exact reported new-window
startup sequence has not been reproduced (a fresh production page loaded).

Browser fixture verification: all five table rows and three equations render
with zero KaTeX errors; replacing the transcript with an empty chat removes the
visible preview. The same fixture using production code retains only two
rows, emits two math errors and leaves the detached preview visible. All 179
relevant tests pass and independent review approved the code diff. Regression
tests fail on the base and pass with these fixes. No inference, ticket,
account, storage or provider request behavior changes. These local rendering
fixes do not resolve the separately reported staging Council HTTP 520. A live
staging two-Haiku/Grok Council new send and Retry both completed without a
520 during follow-up; the original failure remains unexplained.

## October 14, 2026 — a reply painted from storage says who is writing it

A reply saved mid-stream is painted from storage by any tab showing the chat,
and by this tab whenever it re-reads the chat. Until now the only thing such a
paint could say was "This tab is no longer connected to the response. Check any
other open tab before retrying", with a Retry button — shown while another tab
was still streaming the answer, and shown by the writing tab itself whenever a
re-read landed in a moment it did not count as its own reply.

- **Turn ownership (`chat/services/turnOwnership.js`).** The tab writing a
  reply holds a shared origin-wide Web Lock `oa-turn:<sessionId>` from the moment
  the turn streams (`setSessionStreamingState(true)` in `sendCapturedMessage`
  and `regenerateCapturedResponse`) until the row is settled on disk (released
  in `finally`, before the streaming state clears). Writers share the lock; acquisition is scheduled without blocking the turn
  and queues behind short observer probes rather than losing ownership; the browser releases it
  when the page reloads, closes or crashes. When `ChatArea.render` paints a
  chat it is not streaming and a row still carries streaming flags
  (`wasReplyStreaming`), it probes the lock once (an exclusive `ifAvailable`
  request): held → the row shows what has arrived so far with the pending-line
  shimmer "Answering in another tab", no error, no actions, and the area waits
  (an exclusive request, abortable, dropped at the start of the next render) for the release to
  re-read the chat; free → the chat is read once more (the lock is let go only
  after the settled row is on disk, so a snapshot taken while the turn was
  finishing never paints a completed reply as interrupted) and a row still
  carrying the flags is an interrupted turn with Retry that says so: "The
  connection to this reply was lost before it finished. Retry sends a new
  request." (a pending turn: "…this request was lost before a reply
  arrived…"). Without Web Locks the cautious "check any other open tab" copy
  stays. Chats whose rows are all settled never touch the lock.
- **The chat list reload no longer disowns the reply being written.**
  `reloadSessions` (every cross-tab `sessions-updated`, and after a turn that
  deferred one) emptied `state.sessionsById` for the duration of the reload, so
  `getCurrentSession()` was undefined and `isCurrentSessionStreaming()` false
  while a reply streamed: a re-read in that window painted the reply as
  interrupted, a cross-tab event in it wiped the chat to the empty state, and a
  send or retry entering in it hit the `if (!session) return` safety check and
  was silently dropped. The chats this tab is showing or writing in
  (`liveSessionIds`: selected, streaming, send in flight, retry in flight) are
  carried into the new map and replaced by their fresh copies as the pages
  load; a carried chat storage no longer has is dropped as before unless this
  tab is still writing in it. `isCurrentSessionStreaming()` now answers by
  `state.currentSessionId` rather than through the cached session object.
- **A regeneration's placeholder is a pending turn.** `regenerateCapturedResponse`
  saved its placeholder with streaming flags but neither `isLocalOnly` nor
  `pendingTurn`, so a reload before the first chunk showed the "no longer
  connected to the response" copy with an empty row, and the empty row was
  eligible for model context. It is now persisted like a send's pending turn
  (local-only, `pendingTurn: true`, `persistPendingTurn`), cleared by
  `markPendingTurnStarted` at the first chunk and at completion.

Tests: `services/turnOwnership` (hold/probe/wait/abort, no Web Locks),
`components/messageTemplates` (+2: answering elsewhere; the lock-aware copy),
`components/chatAreaRestoredOwnership` (render with a held / free lock, the
release repaint, dropped waits, the re-read on a free lock, no probe while
streaming or for settled chats),
`application/restoredResponseOwnership` (the send holds and releases the lock,
the regeneration placeholder, the reload window, id-based streaming check).

## October 14, 2026 — an edited prompt goes to the model on its edit card

Editing a prompt and resubmitting it after switching the model picker still
answered with the model the prompt was first sent to. `confirmEditPrompt`
committed the new text and attachments but left the prompt's stored `model`
as it was, and the regeneration that follows an edit reads that stored model
(Retry's contract: a regenerated turn reuses the accepted model, search,
Memory and reasoning settings). The edit card's model chip mirrors the
session model, so the edit now records the session's current model on the
prompt as part of the committed edit; the regeneration, its typing header,
the ticket preflight and the reply's attribution then follow the chip. Retry
on an assistant message is unchanged and still reuses the accepted model.
Parallel/Council edits were already resolved from the live session config.
Test: `application/chatRuntimeOwnership` ("an edited prompt is resubmitted to
the model on the edit card").

## 2026-10-14: Preserve Council's brief review followed by a final answer

- User comparison of production and staging showed that the summary-only
  rewrite lost the useful answer structure and produced long recaps of each
  draft. Restored the production prompt verbatim except for one rule: replace
  "If one response is clearly stronger, say so and explain why" with "Focus on
  specific differences, useful contributions, and limitations; avoid declaring
  an overall winner."
- Keep the brief material comparison, concrete errors and caveats, synthesis,
  and concise final answer. Do not impose equal attention or praise, or remove
  the final answer when tuning the reviewer. Existing anonymity, partial-draft,
  context, and fallback behavior remain unchanged.
- Evaluation should preserve this output structure as well as check for
  gratuitous winner declarations. Compare the same fixed draft pair under both
  prompts; screenshots with different draft inputs do not isolate prompt impact.
  Construction/controller tests do not establish live model adherence.

## October 13, 2026 — the first send on a fresh page is never dropped or restarted by start-up

On the web build (sign-in required) the send preflight checked the shared
account before the budget. On a freshly loaded page that check ran while this
tab was still verifying the saved session, activating the wallet scope and
running the first encrypted sync, and it did two harmful things: the stable-
account fast path required the scope and sync flags, so the check fell through
to the serialized handoff — which waited for the origin-wide `oa-sync` lock
(held across the sync's network round trips, by this tab or any other tab) and
then, seeing the same account with its scope not yet active, locked the account
and restored it from the key bundle (session check, scope activation and sync
all over again) — and when it returned with `ticketSyncReady` still false the
send was dropped with "Your inference tickets are still loading." The Stop
button is shown for the whole pending send, so the user saw Stop, the prompt
still in the composer, and then a notice. The desktop build does not require
sign-in and never ran this block.

- `accountService.sharedAccountBindingIsCurrent()` treats this tab's own
  start-up as current: the session check still pending
  (`authBootstrapComplete` false), the scope activation in flight
  (`syncInitializationInFlight`, published by `initializeSync`) or the first
  sync not yet done are not a change made in another window. A changed
  binding, a pending login marker, a different live scope, missing keys or a
  handoff still take the serialized path, and a scope that is neither active
  nor activating is still retried there.
- `preflightTurnTicketBudget` waits for the auth bootstrap before judging the
  account, then waits (spinner showing; Stop cancels; `ACCOUNT_SCOPE_WAIT_MS`
  10 s) for the scope instead of dropping the send; a shortage waits
  (`TICKET_SYNC_WAIT_MS` 15 s) for the first sync, which can cover the turn
  without a purchase, and rechecks the wallet. A wallet that already covers the
  turn never waits for the sync. The notices after a wait that runs out, the
  Log in dialog for a signed-out page, the held-ticket branch, the shortage
  dialog and automatic reload are unchanged.
- `verifySessionInBackground` starts `initializeSync` as soon as the session is
  confirmed, before the identity refresh and its one-second burst-protection
  delay, which had been holding the wallet scope and sync behind it.
- `chatDB.backfillMissingUpdatedAt()` compares the session count with the
  `updatedAt` index count and walks the store only when a session is missing
  the field. The readwrite walk over every session record had run on every
  page load; a user message written while it ran queued behind it (0.4 s at
  3,000 sessions, 0.9 s at 8,000 in headless Chromium).

Not changed: the sync service still holds `oa-sync` across its network calls,
so a second tab's start-up sync can still delay this tab's scope activation and
the ticket redemption after the prompt is accepted. Tests:
`application/sendPreflightStartup` (+6), `services/usernameSwitch` (+4),
`services/startupSyncOrder` (new), `services/updatedAtBackfill` (new).

## October 13, 2026 — consistent response model names

Parallel lane and Council synthesis model names use the single-response header's
0.7rem size, 500 weight and 1rem line height. The change is scoped to
`.council-response-model-name`; provider icons, role badges and response text
retain their existing styles.

## 2026-10-13: Quiet reasoning headers

- Removed the “not shared by the provider” suffix from completed reasoning with
  no visible reasoning text. The existing non-expandable “Thought”/timing header
  remains; actual reasoning still expands normally. The same phrase is removed
  from the zkAPI thinking description. No hidden text is invented.
- Positive sub-second durations show “Thought for less than 1s” in both initial
  rendering and live updates, instead of rounding down to “Thought for 0s”.
- Ticket-sync and reasoning changes are now based on the live staging client
  `44001ac4`, preserving the recent stream-settlement and independent-send fixes.
  Staging and production still lack this local ticket-sync patch as of the
  manifest check on October 13. The installed development phone targets staging;
  the user confirmed testing the staging web origin too. Account identity/unlock
  and live convergence still need verification after deployment.

## 2026-10-13: Cross-device spent-ticket reconciliation

- Google/username redemption intentionally avoids an immediate authenticated
  sync. The previous status-only poll could not upload these local changes and
  the full-sync fallback waited 30 minutes. Visible, unlocked clients now run a
  full pull/merge/push every 30 seconds, regardless of spending, and on initial
  polling/resume. Healthy foreground devices normally converge within two ticks
  (about a minute plus request time). Offline, hidden, locked-account, throttled,
  or older clients can take longer. This is eventual consistency, not a global
  reservation: simultaneous redemptions still rely on server double-spend checks.
- Shared archive/deletion blobs use server last-write-wins. Two devices pulling
  before either pushes could overwrite disjoint removals. Each account's local
  installation now retains a random `sync-wallet-writer-id` and publishes its
  encrypted archive and transfer tombstones under its own HMAC-derived address.
  All devices union these records using the existing consumed/deleted-wins rules.
  The writer ID is local account-scoped metadata, never synced as a preference
  or sent in plaintext. No per-ticket plaintext identifiers or new API required.
- Aggregate records remain for compatibility. Schema 3 forces a one-time full
  pull to recover dynamic records an older client skipped. Both clients need
  the update for full concurrent-write protection. Existing lost server records
  can only be recovered from a device that still retains the consumption state.
- Background requests allow one attempt with a five-second header/body deadline,
  retrying on the next tick rather than holding the wallet lock through network
  retries. Explicit account sync retains its normal retry policy.
- Sync still holds the account-data lock; ticket listeners finish hydration
  before sync completion. Hidden clients do no periodic work; foreground resume
  reconciles local deferred changes even if server status has not advanced.
- Cost/tradeoff: frequent full sync uploads the wallet even when unchanged,
  including one extra removal snapshot per installation. The combined snapshot
  shares the server's 10 MiB blob limit; very large archives plus tombstones may
  reach it sooner than the separate legacy records. Compaction/chunking remains
  follow-up work. Stable opaque writer
  records and more frequent ciphertext-size observations add metadata/bandwidth;
  see [Privacy Model](PRIVACY_MODEL.md#5-optional-account-sign-in-and-encrypted-sync).
- Synthetic tests cover disjoint simultaneous spends/transfers, both blob orders,
  stale active replay, clean-device restore, original-device convergence, writer
  persistence, encrypted address validation, awaited wallet notifications,
  schema upgrade, fixed foreground scheduling and a stalled-body lock-release
  regression. No live tickets were spent. The earlier origin/main candidate
  passed 1,103 core and 742 payment tests (2 skipped), production build and
  adversarial review. The staging-based candidate passed 1,556 core and 889
  payment tests (2 environment-dependent skips), production build, and a fresh
  adversarial review. Two time-sensitive stream checks failed during the first
  run alongside a build, then passed in isolation and in the complete serial
  rerun. The release gate reproduced the rearmed-tail test failure: its 70 ms
  idle deadline left only 25 ms beyond the intentional pause. The test now uses
  a 100 ms tail, a 150 ms pause (still longer than the tail), and a 1 s idle
  budget. Runtime streaming behavior is unchanged. This fix is not deployed yet.

## October 13, 2026 — a finished reply settles promptly; Stop stops every update

Three ways a single chat could stay busy or keep changing after it should have
settled (reproduced in `deployment/stalled-followup-investigation-20261013`).
The Requesting / Waiting / Thinking / Stop presentation is unchanged.

- **Confirmed finish, open connection.** The stream parser ended a read only on
  `[DONE]`, `response.completed` or EOF; a `finish_reason` was recorded and the
  reader kept waiting, with heartbeat comments resetting the idle deadline, until
  the ten-minute output deadline failed a complete answer. Now a finish reason
  arms a bounded tail in the watchdog (`tailMs`, 5 s; heartbeats do not extend
  it) during which `[DONE]`, final usage and citations are still consumed; when
  it lapses the reader is cancelled and the stream finalizes as complete. Output
  after a finish reason disarms the tail until completion is confirmed again.
  Error and incomplete events in the tail still fail the stream. `[DONE]` still
  ends the read at once.
- **Deliveries after Stop.** A reasoning flush queued behind a delivery still
  running when Stop landed was delivered after the cancellation; a chunk or
  reasoning callback resuming from its own awaited IndexedDB write repainted the
  stopped row and could re-save it as still thinking. The queued flush is now
  dropped once the request is aborted or settled, and the chunk/reasoning
  callbacks in `sendCapturedMessage` and `regenerateCapturedResponse` return at
  entry and after each await when the turn's signal is aborted (`turnStopped`).
  The first delivery's `appendMessage` still runs after its write so a partial
  row is never missing; it shows the settled record. Parallel lanes have
  synchronous callbacks and are covered by the API-side fence.
- **Bookkeeping on the acceptance path.** The conversation search-index refresh
  ran, awaited, between the final save and the render, inside the turn that
  holds `sendSubmissionsInFlight`; a slow or failing index write kept the
  composer busy or turned a finished reply into an error row. It now runs in the
  background (`refreshSessionSearchTextInBackground`) once the reply is on disk.
  Usage recording (zkAPI ledger), the final message save, pending-row cleanup
  and the final render remain awaited before the composer is released — a
  follow-up still waits for the reply to be written.

Tests: `test/zkapi/inference-reliability.test.cjs` (tail, usage in the tail,
re-armed finish, error in the tail, dropped queued reasoning) and
`test/application/streamSettle.test.js` (held writes at Stop, late deliveries,
background indexing, the required save). The investigation's diagnostic
fixtures invert on this change except the injected usage-hook stall, which is
accounting and stays protected.

## October 12, 2026 — preserve the original answer during regeneration

Regenerate keeps the original answer and later turns on disk until a completed
replacement commits in one IndexedDB transaction. Stop, provider failure, or a
failed write restores the saved transcript with a neutral status and Retry
response. Existing Requesting/Waiting/Thinking/Stop presentation and all ticket
and acquisition paths are unchanged. This ports the private desktop fix to web.

- Draft replies remain in memory; reload during a retry leaves the original
  persisted transcript intact. Search metadata and memory extraction wait for
  commit. Commit compares the saved baseline and refuses to overwrite another
  tab's edit, append or deletion. Late enrichment cannot resurrect a discarded
  draft or the replaced answer.
- Full-turn Parallel/Council regeneration commits only after all requested
  stages complete; per-lane regeneration retains its existing behavior.
- Unit regressions cover the non-destructive action boundary, commit/rollback
  choice, rollback metadata failures and rendering. Open
  `test-browser/message-replacement.html` on a loopback static server for real
  IndexedDB commit, cancellation, reopen, conflict, aborted-transaction and
  30-retry checks. This fixture uses separate synthetic databases, blocks
  external connections, and does not boot accounts or spend tickets.
- Discarded-message IDs are retained only in memory until page reload to reject
  late enrichment writes. Active drafts are released after each attempt. This
  targeted fixture is not the complete release soak/latency protocol.

## October 12, 2026 — keep background work off the Send acceptance path

A prompt could remain in the composer while two unrelated background jobs ran:
the foreground/periodic pricing refresh, and encrypted account sync. Deterministic
regressions reproduced both waits on `7ec64afa`; two live 0.1.34 sends accepted
promptly, so the live intermittent incident itself was not captured.

Single-model budget previews now reuse a map validated earlier in this page even
while a refresh is pending or has failed. A persisted cache alone is insufficient
on startup. Acquisition still forces a live price refresh and fails closed; an
apparent preview shortage is freshly priced before offers/automatic reload so a
price reduction cannot cause an unnecessary purchase. Council's aggregate live
budget check is unchanged. Initial catalog/pricing loads and genuine shortages
can still require a wait.

Stable account reconciliation reads the account binding, pending-login marker
and active scope in one readonly IndexedDB transaction, then rechecks the local
login generation/readiness. It need not acquire `oa-sync`, whose encrypted
network pull/push can be slow. Changed bindings still follow the serialized
handoff path. Wallet mutation, redemption, scope checks and sync retain their
existing locks; no account/ticket migration or credential telemetry is added.

Coverage: modelTiersReady, usernameSwitch, settingsSnapshot and
sendPreflightStartup; retain explicit account-change and failed-refresh cases.
This entry describes a local candidate, not a deployed web/desktop version.

Follow-up screenshot: the submitted draft remained in the composer while the
red Stop button was visible. Streaming ownership begins after preflight but
before the user-message transaction finishes. For a text-only submission with
an unchanged draft, this narrows the wait to the local save/acceptance boundary,
not the provider's response. It does not prove the cause on the user's device.
Two regression tests found that a throwing cross-tab notification could leave
the save promise unresolved even after the IndexedDB transaction committed.
Those notifications are now best effort; actual storage failures still reject,
and the draft is still cleared only after a successful durable commit. No
account/ticket writes, migrations or spend rules change.
The notification transport also catches late failures from its debounce timer;
a real closed BroadcastChannel regression covers both immediate and delayed
delivery, alongside normal coalescing behavior.

User constraint: preserve the existing Requesting / Waiting / Thinking UI,
labels, indicators and Stop behavior. The illustrative demo is not a proposed
replacement. These Send fixes do not edit the presentation or status components.

## October 12, 2026 — accept sends promptly, validate before spending

Single-model courtesy preflight reuses the successfully loaded pricing map,
removing the forced price fetch before the prompt appears. Acquisition still
refreshes immediately before spending and retries one explicit rejected-count
response. Council keeps its aggregate preflight refresh and per-lane spending
check. Never remove the final refresh based on `TICKET_PRICE_CHANGED`: deployed
org `920ece8` selects a credit tier by ticket count, not the requested model.
An old price may still be a valid tier and would not be rejected (including a
higher old price after a reduction). No model IDs or identities were added to
anonymous redemption, and no backend change is required.

Acquisition shortages share the existing host reload/offers path, including a
wallet emptied by another tab. Recovery is bounded to one reload attempt and
one locked-selection retry. Held previous-version tickets stay held and do
not trigger purchases. TicketStore reports only counts on selection failure;
its selection, persistence, tombstones and archive behavior are unchanged.
Rejected prices and failed refreshes do not consume tickets.

The single-model pending reply can show “Reloading tickets…” when the host starts a reload. Council retains its existing reload toast.
An uncovered single-model turn keeps its prompt and a Retry reply. Council
lanes share the shortage handler and retain keys already acquired by other
lanes. Stop ends the caller's wait promptly and suppresses late reload/offers
UI. Billing checks the send's cancellation before submitting a new charge;
a payment already submitted continues the existing idempotent preparation
path so paid tickets are not abandoned. Existing reload references and
account-generation checks remain in force.

Regression coverage: accessController, councilController, sendPreflightStartup,
modelTiersReady, ticketStoreLegacyHold, and commercial billingClient suites.
No account, wallet, sync, issuer, database-schema or storage-origin migration.

## October 11, 2026 — the first send no longer queues behind start-up work

Between the send click and the prompt appearing, the ticket preflight waited on
two start-up jobs that could not change its answer. Both waits are gone:

- The move of previous-version tickets starts on every page load of a signed-in
  wallet (status request, cross-tab lock, several reads). The preflight awaited it
  unconditionally, so the first send of every visit queued behind it. It now
  waits only when the wallet does not already cover the turn — the one case
  where the move can turn a shortage into a sufficient balance — and rechecks the
  balance afterwards. The held-ticket notice, the automatic reload and the
  shortage dialog are unchanged.
- A send before the model catalog had arrived started a second download of the
  same catalog (`fetchModels`) and waited for it. `loadModels()` now publishes its
  in-flight download (`modelsLoadPromise`, cleared when it settles) and the
  preflight waits for that download instead; the fallback fetch remains for a
  catalog that is empty with no download in flight.

Pricing is untouched: the preflight still refreshes the live price map, and key
acquisition still obtains the authoritative price before redemption.
Tests: `test/application/sendPreflightStartup.test.js`.

## October 10, 2026 — opening Sources reveals the cards in the chat viewport

Opening a Sources chip now scrolls the transcript only enough to show its cards,
accounting for the toolbar, composer and phone visual viewport. Already visible
cards do not scroll; tall lists retain their trigger below the toolbar. This uses
a 250 ms eased scroll (instant for reduced motion), yields to wheel/touch/
pointer/keyboard input, and cancels on collapse or panel/session replacement.
`ui/sourceReveal.js` owns the animation frames, avoiding a browser-native scroll
that can continue a frame after cancellation. Normal streaming
bottom-follow pauses while it is active. Explicit scroll-to-bottom takes over.
Closing does not request another reveal. The shared handler also covers Parallel
lane source chips. Existing inline-citation navigation cancels any chip reveal
before it takes over. No extra network requests or persisted state are added.
Tests: `test/ui/sourceReveal.test.js`, `test/components/citationDisclosure.test.js`.

## October 10, 2026 — Sources chevrons use the shared accordion motion

The Sources chip keeps its site icons and now uses the existing Transitions.dev
`.t-acc-chevron` flip (250 ms, reduced-motion aware). Both clicking Sources and
opening from an inline citation update the trigger's `data-open` and
`aria-expanded`; `aria-controls` names the existing carousel. No inline rotation
competes with the CSS transition. Fast repeated clicks reverse the transition.
Source links, icon requests, carousel layout and inference behavior are unchanged.
Controller regressions: `test/components/citationDisclosure.test.js`.

## October 9, 2026 — the settings panel hangs above the composer on every layout

On laptops the gear's panel was hung from the gear button, so its bottom edge
sat inside the composer card, over the text box. It now hangs 8px above the
card's top edge on every layout (`ChatInput`: `anchorTop` is the card's top
whenever the card is measurable), still centred on the gear and clamped to the
viewport on laptops; phones keep the card's edges and the 70% cap. The fold /
re-anchor logic is unchanged (it reads the resting `bottom`). Test:
`test/components/phoneOverlays.test.js`.

## October 9, 2026 — release test browser fixtures must stay local

The unit-test runner uses `--test-isolation=none`. A module-level `document`/
`window` fixture in `councilLaneStoppedRender.test.js` was overwritten before
its rendering assertions ran. The rendering tests now install their browser
fixtures inside each test's render call, import the template there, and restore
the previous globals in `finally`.

Separately, shared browser fixtures caused `passkeyRelay.test.js` to initialize
a nonexistent relay page at import time. Its pure-helper tests now import the
module with `document` temporarily absent, then restore the original property
descriptor in `finally`. Keep both files in the full suite: isolated runs miss
these interactions. The subsequent zkAPI suite also needed its credit-recovery
logger mock to supply the new `keyRefForHeaders` method; otherwise the mock's
TypeError hid the provider error being asserted. It now restores the previous
logger after the test, including on failure. No application rendering, passkey
behavior, test assertions, or release gate is changed.

## October 9, 2026 — the activity timeline names the key each entry ran under

A separator in the System Panel timeline used to label every session with the
current conversation's key: `getSessionKey` read that session's live token,
and `maskApiKey` formatted it with the *current* session's ephemeral key id. So
older activity carried the current conversation's label (a display defect only;
requests always used their own session's key). Entries from `api.js` also fell
back to `networkLogger.currentSessionId`, so a stream or title request that
finished after a conversation switch was filed under the new conversation.

Now `networkLogger.logRequest` records `keyRef` (the last four characters of the
Authorization bearer, captured before redaction; never the key), `api.js` passes
the request's own `sessionId` and `keyRef`, and `RightPanel.getLogKeyLabel(log)`
names the entry's key for the entry's own session: the ephemeral key id that
session assigned to that key (`inferenceService.findEphemeralKeyId`, formatted by
`formatEphemeralKeyId`), the session's current key for entries without a
reference, or `...<ref>` when the session no longer knows the key. A session
that moved to a new key gets a new separator. Tests:
`test/components/rightPanelTimelineKeys.test.js`.

## October 9, 2026 — site icons are back in sources and inline links

The sources chip stack, the source cards and inline links show each site's
icon from DuckDuckGo's icon service again (`chat/services/citationIcons.js`,
`citationIconUrl`), as before 2026-08-21; the providers OA ships with keep
their bundled icons and a local website symbol appears when the service has no
icon or fails. Loading an icon tells icons.duckduckgo.com the cited hostname
and the browser's IP (hostname only, no referrer; see PRIVACY_MODEL.md).
Preview proxies and any fetch of the cited page stay out; the privacy test now
pins exactly that.

## October 9, 2026 — Stop keeps partial Parallel output; a stopped lane closes its turn

Round-2 robustness checks found two Parallel cancellation defects. Both are in
`application/councilController.js` and `components/MessageTemplates.js`.

1. Stop no longer erases what was on screen. `runMultiModelTurn` deleted the
   assistant row whenever the request was cancelled and no lane had *completed*,
   ignoring partial text. Now a cancelled lane that had shown anything (text,
   an image, or reasoning; `hasLanePartialOutput`) keeps it: the row stays,
   each such lane is `cancelled` with its partial `response`/`reasoning`, the
   lane with the most text becomes the message's canonical content (as a
   stopped single chat keeps its partial), and the status line reads "Stopped
   before any model finished." Only a turn in which no lane had shown anything
   is still removed. In the template a cancelled lane with output renders like a
   complete one plus a "Stopped here." line and its copy/regenerate actions; a
   cancelled lane with nothing says "Stopped before this model answered." with
   Try again.

2. A stopped lane's history no longer leaves old requests open. For its own
   lane, `buildLaneConversationMessages` dropped the assistant turn of any lane
   that had not completed, so after one-lane or all-lane stops the lane saw
   user, user, user and treated every earlier task as still pending (Gemini
   spent ~85 s reworking cancelled tasks on a two-line prompt). Now a cancelled
   lane that spoke answers with its partial text, and a cancelled or failed
   lane that never spoke gets a one-line closing turn ("[This reply was stopped
   by the user before it began. That request is no longer open.]" / "[This
   reply failed before it began. …]"), so roles alternate and only the latest
   prompt is open.

Tests: `test/application/councilStopKeepsPartial.test.js`,
`test/components/councilLaneStoppedRender.test.js`. Not changed: a single chat
stopped before its first chunk still deletes the pending row, which leaves
user, user in that history too; same fix, separate change.

## October 12, 2026 — restore model-specific input limits

Removed the fixed 64,000 estimated text-input token cap introduced on October 9.
Long conversations can again use the selected model's advertised context window;
when metadata is absent, the provider decides its context limit. This is not an
unlimited-input promise. The local estimate remains characters / 4 plus message
framing, with the same system instructions counted in composer and API preflights.
Final prepared request validation, 32 MB aggregate request size, 32-image limit,
and provider/output/credit controls remain unchanged. Unknown metadata does not
bypass the byte/image checks. No storage, wallet, ticket, or server changes occur.
Existing draft/history preservation and no-spend rejection tests now exercise an
actual model-context limit rather than the removed OA-wide cutoff.


## October 6, 2026 — OA/zkAPI selection analytics

The optional commercial reporter counts successful explicit payment-mode changes
inside `changeMode`, after the backend update and before optional zkAPI funding
checks. The toolbar and explicit “Use zkAPI instead” entry pass `userAction: true`; automatic billing-return
switches remain uncounted. Capture the previous mode from the owning conversation, not just the
new-chat default. Restores, navigation, same-choice and failed switches do not
count. Only fixed OA/zkAPI labels leave this hook. See
[FEATURE_ANALYTICS.md](FEATURE_ANALYTICS.md) for interpretation and privacy limits.

## October 5, 2026 — settings summary events

Added aggregate `Default changed` for away-from-built-in-default actions. It
shares the existing successful explicit-setting hook, so hydration, same-choice
clicks and dependent automatic changes remain excluded. `App active` is a fixed
code for the commercial host's daily interaction denominator; no standalone
network or storage behavior is added. See [FEATURE_ANALYTICS.md](FEATURE_ANALYTICS.md).
The commercial local report uses daily visitor estimates and labels multi-day
counts as visitor-days. Deploy the client and commercial event adapter together.

## 2026-10-05: Optional commercial feature usage counts

## October 5, 2026 — settings-change analytics

Added optional fixed events for eight deliberate setting changes, comparing the
previous and next states with built-in defaults. One total and one direction event
per change; no values or identifiers leave the client. Restores, same-choice
clicks and coupled automatic changes are excluded. See [FEATURE_ANALYTICS.md](FEATURE_ANALYTICS.md)
for coverage, overlap with existing Memory events and interpretation limits.

[Feature analytics](FEATURE_ANALYTICS.md) defines the fixed event vocabulary and
exact counting points for Memory, Tab Tab, Parallel and Council. The public app
has no reporter by default. Commercial startup opts into its existing Fathom
loader, which enforces host and browser privacy checks. No dynamic event fields
or persistent telemetry state are added; completion counts exclude aborted work.

## 2026-10-04: Structured send errors

Send and Retry now extract text from error `message`, `detail`, `error` and `msg`
fields, including nested objects and validation arrays. The terminal send
handler previously called `includes` directly on `error.message`; a structured
message could crash error reporting, lose the local error row or leave a partial
reply without its interruption notice. Missing or non-Error throws use a readable
fallback. Provider HTTP/stream and ticket parsing use the same helper so useful
text survives instead of becoming `[object Object]`. Unknown objects are never
serialized into chat history: request input, tickets and response metadata are
not message fields. Traversal is cycle/depth bounded.

Error codes, HTTP statuses, legacy-ticket recovery, wallet mutation, verifier
policy and automatic retry rules are unchanged. Regression tests cover Send,
Retry, partial replies, access acquisition, failed credit refresh, null/string
throws, nested provider errors and structured legacy-ticket metadata. The
reported real-user trigger is unconfirmed; this fixes reproduced error handling
failures without claiming every underlying server rejection is repaired.

Keep display text separate from policy input: `classificationMessage` preserves
the string-only ticket heuristic and `creditRecoveryMessage` preserves provider
credit-refresh decisions. Newly extracted nested text must not mark a ticket
spent (for example `Authentication refused` contains `used`) or buy another key
for a structured credit error. Tests cover both cases, including positive output
affordability and the existing explicit `openrouter_key_limit` recovery signal.

## 2026-10-03: Group repeated verifier-unavailable timeline rows

The System Panel groups consecutive unavailable retries for the same key digest,
station, verifier and chat into one row. Its first timestamp and expansion ID stay
stable; expanded details show the check count and latest check time. A collapsed
retry does not scroll the panel or notify the floating panel. Other activity,
new keys and verifier verdicts start separate rows. Raw logs stay memory-only
and unchanged; the existing 200-entry cap also bounds the displayed history.
The added key digest is non-secret and stays in the existing local log. No retry,
trust policy, grace clock, account, ticket or wallet behavior changes.

## 2026-10-03: Pending Google passkey setup on a later visit

An ordinary visit or Account reopen no longer automatically starts WebAuthn when
Google session restoration finds unfinished encryption-passkey setup. The card
shows **Create passkey** and waits for the user's click. A fresh Google sign-in
or its one-use landing handoff retains the single automatic setup attempt.
The permission is modal-local UI state, not a persisted account preference.
Existing keyring unlock and preview-domain recovery remain explicit choices;
username sign-in, key ownership checks, encrypted storage and wallet scopes are
unchanged. OAuth completion does not itself establish encrypted-data unlock.

## 2026-10-03: iPhone attachment persistence and preview ownership

Picked attachments are stored as bytes plus metadata before message acceptance,
because iPhone Safari may reject picked File objects in IndexedDB. Retry revives
the bytes as Files and still accepts older stored File records. Composer images
use small thumbnails. Full-image blob URLs have explicit composer/viewer owners:
removal or Send releases them, obsolete renders cannot recreate them, and an
already-open expanded image retains its URL until all viewers close.

Keep model selection applied before closing the picker. Closing before the
database-backed action resolves exposes Send while the previous model is still
selected, potentially selecting a different ticket tier. No authentication,
ticket-wallet, database schema, zkAPI or deployment settings change here.

## 2026-10-02: Fixed OpenRouter app attribution

## 2026-10-02: Separate zkAPI deployment verifier from ticket verifier

Staging deliberately hosts Mainnet zkAPI while tickets use the staging org and
verifier2. The host adapter incorrectly compared both against the ticket
verifier, rejecting valid Mainnet leases as a different trusted verifier.
Builds now compile `ZKAPI_VERIFIER_URL` from the reviewed SDK deployment profile.
The payment adapter uses a separate StationVerifier when that differs from the
ticket origin; payment broadcasts/bans use an origin-scoped cache. The ticket
verifier retains its existing cache key and behavior. Wallets are untouched.
The separate instance has no cross-origin advisory station pins: approval must
come from its pinned verifier. SDK lease/cap/signature/origin validation remains.
Payment verifier initialization is lazy and awaits shared DB readiness before
loading cached bans and accepting a key. The attestation dialog receives the
verifier for the selected payment mode, keeping its evidence and command aligned.
Production currently uses the same verifier for both and reuses one instance.
See [deployment notes](ZKAPI_FRESH_DEPLOYMENT_20260930.md#host-verifier-routing-2026-10-02).


Ticket-mode web completions, streaming, title requests and the provider key
check send `HTTP-Referer: https://chat.openanonymity.ai` and `X-Title: OA Chat`.
`chat/services/inference/appAttribution.js` owns these fixed values across
production, staging and previews. They label the app/cohort without adding an
account, device or conversation identifier or copying the current page URL.
The existing proxy, ephemeral credentials and retry paths are unchanged.

Composed providers keep their own request headers; this does not change zkAPI
SDK attribution or native iOS/chatbar clients. Tests exercise actual completion,
title, stream and key-check dispatch, and guard the composed-provider boundary.
The earlier removal (`ebec52a`) gave no reason in its commit message; the user
requested restoring fixed attribution on staging. Production promotion remains
a separate review, including the collaborator's requested discussion with Erik.
See [metadata considerations](PRIVACY_MODEL.md#metadata-considerations).

## 2026-10-01: Restore Mainnet verifier pin in the production source line

Production Commercial `a8325ba` selected core `549c138`, which omitted the
earlier Mainnet verifier-pin fix. Its SDK browser profile still trusted
`verifier2`, while the live manifest named the production verifier, causing
initialization to fail closed. Restore the reviewed production verifier in
the `fresh-20260930` Mainnet profile and retain tests of the SDK's actual
manifest trust check. Sepolia and wallet/deployment identity remain unchanged.
Commercial also needs an independent production artifact assertion so a
reverted source pin cannot satisfy its own expected-profile comparison.
See [the deployment notes](ZKAPI_FRESH_DEPLOYMENT_20260930.md#mainnet-production-verifier-pin-regression-2026-10-01).

## 2026-10-01: Deposit wallet labels

The funding selector reads **Ethereum wallet** / **Send to address**. The
initial wallet deposit view uses Ethereum wallet in its network-fee row,
source-account row and Continue button. The transfer rows are literal HTML
and need their own copy changes; `walletMethodText` does not rewrite them.

## 2026-10-01: Mainnet endpoint hostname

The `fresh-20260930` Mainnet profile now uses
`https://zkapi-mainnet.openanonymity.ai` for its manifest, protocol and indexer.
The former `mainnet.100.21.48.23.sslip.io` hostname fails TLS and causes the
Commercial `/zkapi-deployment/config.json` rewrite to return 502, blocking
previous-key settlement during SDK initialization. Both emitted browser pins
and generated Vercel rewrites must be rebuilt together. This is a hostname
change only: deployment ID, contract, signing keys, proof hashes and the
`zkapi-browser-wallet-fresh-20260930-mainnet-v1` database stay unchanged.
Do not reset browser recovery records or switch deployments to repair it.

## 2026-10-01: Choose Google unlock before opening native passkey prompts

Returning Google keyrings now show **Use saved passkey** explicitly, plus
**Move passkey to this site** immediately when preview recovery is eligible.
Do not automatically open a current-domain assertion: the keyring does not
identify the credential's original RP, so that can strand preview users behind
a phone picker before they see recovery. New Google setup still prompts once;
username flows and cryptographic ownership checks are unchanged. See
[Encryption Passkeys](ENCRYPTION_PASSKEYS.md).

## 2026-10-01: Move preview Google passkeys onto the final domain

The explicit recovery button now says **Move passkey to this site**. It unlocks
the preview credential once, then **Save passkey for this site** starts the
current-origin prompt directly from a fresh click, wrapping the same master key.
The org appends it with an account-binding check; old wrappers
and tickets remain intact. An account-owned encrypted-wrapper journal makes lost
replies and reloads retryable without creating another passkey. Closing the
dialog or changing accounts aborts native prompts and rejects late results.
See [Encryption Passkeys](ENCRYPTION_PASSKEYS.md). Deploy the backend capability
before the client. Username credentials are not migrated by this Google flow.

## 2026-10-01: Google account switch from remembered sign-in

Browser Google sign-in now supports an account different from the remembered
username/Google account. The OAuth cookie exchange uses the same shared lock
and durable pending marker as username login. Old tickets stay in their account
scope, and mismatched encryption keys are removed atomically with the new saved
identity. Failed/uncertain exchanges remain locked until another sign-in.
Generation and account-binding checks reject late writes after a cross-tab
switch. See [Encryption Passkeys](ENCRYPTION_PASSKEYS.md).

New usernames already use the current-domain passkey flow; do not force a
platform-only authenticator to compensate for old temporary-domain credentials.
The earlier explicit Google pre-launch passkey recovery remains available.

## 2026-10-01: Explicit recovery for pre-launch Google passkeys

The final production hostname can offer a pre-launch passkey retry after a
Google encryption unlock fails. It uses only the fixed preview RP through
browser-validated Related Origin Requests and preserves the original keyring,
master key and wallet. New passkey creation and normal unlock are unchanged.
The matching production build serves the exact final-origin allowlist at
`/.well-known/webauthn`; keep the preview hostname under OA control. Account and
login-generation checks prevent late keyring reads/passkey results from
restoring an old key into a replacement account. See ENCRYPTION_PASSKEYS.md.

## 2026-10-04: Production verifier outage continuity

- Production now pins `oa-production-station` to its existing Ed25519 public
  identity and `https://verifier-production-20260917.openanonymity.ai`. The pin
  was checked independently against the TLS-protected verifier broadcast and
  production org cache. It grants outage continuity, never fresh verification.
- The production pin is `outageOnly`: explicit refusals, failed ownership,
  bans and signature errors block even under an advisory build and even inside
  5xx/pending/success envelopes. The documented 503 `ownership_check_error`
  remains temporary only when it contains no explicit negative result.
- Every outage key still needs a locally valid Ed25519 signature, exact station
  and verifier origin, and unexpired lifetime. Cached bans remain binding.
  No wallet data, login flow, contract, SDK pin or storage namespace changes.
- Proof policy revisions include only pins for their verifier origin, preserving
  existing staging fallback proofs when the production pin is added. Staging's
  separate Mainnet zkAPI verifier still has no outage pins; production OA and
  zkAPI share the production verifier and the same constrained fallback.
- Recovery uses the existing unverified warning and bounded retry behavior;
  zkAPI does not copy its private lease key into OA's retry queue. Org grace and
  encrypted verifier persistence are separate server rollout steps.

## 2026-10-01: Trusted-station fallback and stale proving-key cache repair

- The user's staging response exposes `Invalid org signature`. OA's former
  advisory policy admitted non-banned stations without an explicit trust pin;
  the requested restriction now requires pinned `oa-station` identity and a
  valid local Ed25519 signature over the exact provider key and expiry for
  every unverified continuation. Ordinary matching verifier approvals remain
  available for other stations. See [privacy boundaries](PRIVACY_MODEL.md).
- zkAPI now calls the shared host verifier through a hash-checked SDK callback
  patch after its original lease/cap/origin checks. Its System Panel receives
  the actual approval status; cached credential checkout rechecks bans and
  the current trust policy. No fallback is labeled verified. SDK keys remain
  in memory and are not queued in OA's ticket retry service. Legacy saved
  advisory proofs without the current trust binding are discarded on use.
- Staging's actual browser cache contained a 5,654,800-byte old request proving
  file with SHA `faa0e68954ade5e9709fa74baca3380cf0ff0d325ff06742385f33036123928e`.
  A cookie-free reload returned the expected 5,935,783-byte file with SHA
  `c894b261a13f571d0df36be29734aabf2a8cd7162baddc5e08a50341aa076584`.
  Sepolia's checked cached copy already matched. Both sites serve correct
  request/withdrawal files. The SDK now versions proof URLs by their expected
  hash and retries a mismatched cached response once with `cache: reload`;
  the same digest is still mandatory before decoding. Wallet state is untouched.
- SDK compatibility patches compose in order with per-file intermediate/final
  hashes; installation validates the full plan before writing and build
  provenance records all three patches. Never update the pinned SDK or bypass
  a hash check without reviewing the complete patch chain.

## 2026-10-01: Sepolia generic 401 comes from lease verification

- Live build `UAG7TFYT` failed in SDK `remoteJson → verifyLease`, before
  provider inference. The separate Sepolia password failure uses different
  copy. The SDK ignores the verifier's `detail` field, masking several possible
  rejections as `HTTP 401`; the subsequent staging screenshot supplies
  `Invalid org signature`. Error parsing now retains `detail`.
- Fresh read-only diagnostics found running verifier containers but do not
  distinguish the signature/ownership rejection paths. See the
  [investigation record](SEPOLIA_VERIFIER_401_20261001.md). Preserve the wallet
  journal and fail-closed verification while diagnosing; public station health
  does not establish verification of a particular key.

## 2026-10-15: Two versions can share one hostname (a path prefix on the newer one)

A new version no longer needs a new hostname. The deployment's service URL
(`protocol_server_url`, shared by the indexer) may be an origin **or an origin
plus a plain path prefix**, so the older deployment stays at the root of its
hostname and the newer one is served under a prefix of the same hostname named
after its protocol version: `/v0.2`, then `/v0.3`, `/v1.0` for later upgrades. The guide's [section "One hostname for several deployments"](ZKAPI_VERSIONING.md#one-hostname-for-several-deployments)
is the full record; this entry is the handoff.

- **Why a path.** Both generations answer on the same route names (`/v2/...`,
  `/v1/tree/snapshot`, `/config.json`) and the browser can vary nothing but the
  path: the SDK's fetches carry no custom header and the Vercel rewrite cannot
  add one. A per-version `Host` or header was not an option.
- **What changed.** `versioning/serviceBase.mjs` (new, pure): `parseServiceBase`,
  `pathPrefix`, `servicesOverlap`, `proxyRewrite`. `validateBaseProfile`
  (`adapters/noteBoundV1.mjs`, shared by both families) accepts the prefix for the
  protocol and indexer base and for `<base>/config.json`; `rpc_url` and
  `verifier_url` stay origins. The registry's `identity_collision` is on the
  base URL (same base, or one prefix inside another), not the origin. The route
  generator scopes each rewrite to the service's subtree
  (`/zkapi-deployment-v2c/v0.2/:path*` to `https://<host>/v0.2/:path*`); a root
  deployment's rewrite is byte-for-byte what it was.
- **Non-obvious.**
  - The prefix lives **in the pin and in the manifest the service publishes**
    (the SDK compares them). The alternative of keeping the pin at the bare
    origin and letting the rewrite add the prefix was rejected: the pinned URL
    would not be where the service is, and the exit kit and `zkapi-clientd`
    (which use the profile URL directly) would hit the root deployment.
  - The SDK carries the prefix through the proxy by itself: it forwards
    `<proxyPath><pathname of the target URL>`, so the rewrite must carry the
    prefix on both sides and must **not** be a broad `<proxyPath>:path*` (that
    would let a version's proxy path reach the other deployment's routes).
  - Reserved first segments: `v1`, `v2`, `config.json`, `_bundler`. A prefix
    named like a protocol route would shadow the root deployment's API, which is
    why the registry row ids themselves (`v1`, `v2`) cannot be the prefix while a
    version number such as `v0.2` can: the dot makes it another segment.
  - A trailing slash is refused for a prefixed pin: the SDK appends
    `/v2/...` to the string it is given.
  - The operator's ingress must route the prefix, and the service's own
    manifest must say the prefixed URL; the host cannot check either.
- **Evidence.** `test/zkapi/service-base.test.mjs` (the rules, the rewrite, and
  the real `deploymentProxyUrl` of both the installed legacy SDK and a successor
  SDK), additions to `zkapi-registry-model.test.mjs`,
  `zkapi-snapshot-adapters.test.mjs` and `zkapiVersionedBuild.test.js`.
- **Not done.** Nothing about a live operator stack was exercised, and the
  registry's rows are unchanged (version 2 is still `pending` with null pins).

## 2026-10-14: Sponsored (gasless) withdrawals built into the host (dormant)

A person can now choose "Paid from this withdrawal" under "Network fee" in the
withdrawal form, and the network fee comes out of the payout through the SDK's
ERC-4337 path (`fees: 'payout'`). It exists in code, tests and docs; **no shipped
build offers it**, because no reviewed profile pins a `gasless` object (the
`0.2.0` profiles carry `gasless: null`) and version 2 is still `pending`.
The guide's [11.7](ZKAPI_VERSIONING.md#117-sponsored-withdrawals-the-network-fee-paid-from-the-withdrawal)
is the full record; the trust model is in
[PRIVACY_MODEL.md](PRIVACY_MODEL.md#sponsored-withdrawals-the-network-fee-paid-from-the-withdrawal);
this entry is the handoff.

- **What was built.**
  - `chat/zkapi/versioning/sponsored.mjs` (route rules, profile check, the
    signer's refusal words), `versioning/sponsoredFees.mjs` (offer test, quote,
    plan, refusal copy; reached as `facade.sponsored`), `components/SponsoredFee.js`
    (the choice, via `ui.sponsoredFee`), `services/sponsoredOperation.mjs` (the
    independent verifier) and the signer changes in
    `services/addressFundingProvider.mjs` / `addressFunding.js`.
  - The route: `<proxyPath>_bundler` to the profile's pinned `bundler_url`, an
    exact-path rewrite generated *before* the version's `:path*` rewrite. The
    page never contacts the relay directly and not before the choice is made.
  - Rows: "Payout waiting" (Collect payout, free; Collect with my wallet),
    "Payout held" (Claim payout), fee lines; holdings treat a pending sponsored
    payout as a credit; the other-versions reader reads the six new fields.
  - No new `requiredWiring` name: the feature is optional, so `WIRED` is
    unchanged and version 2's row demands nothing new.
- **Non-obvious things to know.**
  - **The key signs a hash blind.** `personal_sign` receives only 32 bytes, so
    the Send Ethereum signer cannot judge the operation when it signs. It
    judges at `eth_sendUserOperation`, the only exit, against the running
    action's authorization. A signature that is never sent is inert. Do not
    "improve" this by judging inside `personal_sign`: it cannot see the operation.
  - **A send without a running action is refused on purpose.** The SDK re-sends
    journaled operations from background checks; those are not something the
    person confirmed. The wording is `SPONSORED_NOT_CONFIRMED_REFUSAL`.
  - **MetaMask mode is not verified before signing.** The wallet shows an opaque
    hash (as upstream does) and exposes no `zkapiBundler`, so the SDK uses its
    own transport against the app's route. The host can only pass the shown fee
    cap and `allowExpensiveGas: false`. An upstream hook (`zkapiOperation`
    beside `personal_sign`) is the proposed fix; it is not implemented.
  - **Address mode has no wallet-paid transit recovery.** Collect (the service
    pays) is offered; "Collect with my wallet" and "Claim payout" are drawn for
    the MetaMask method only, because the signer has no authorization kind for
    them. A held credit of an address-mode withdrawal needs MetaMask to claim.
  - **A quote is for one balance, mode and receiving address**
    (`sponsoredKeyFor`). Changing the mode with the choice on asks again; a start
    without a quote for exactly this form is refused and the quote is requested.
  - **`maxCostWei` has 50% headroom** over the quoted reservation; fees move
    between a quote and a send. The pinned policy bounds it too.
  - **`callProfile.sponsored` is the switch.** Remove the key from the adapter
    and the facade, signer and rows all fall back to the wallet-paid path.
  - The dialog's `Object.create(AccountModal.prototype)` test fixtures have no
    constructor state; `sponsoredSeq` is read as `(Number(this.sponsoredSeq)||0)+1`.
- **Tests.** `sponsored-operation` (Foundry vectors in
  `test/fixtures/zkapi-sponsored-vectors.json`), `address-funding-sponsored`,
  `sponsored-fees`, `sponsored-withdrawal-real-sdk` (needs a successor SDK) and
  additions to the error-copy, record-extras, holdings, other-version-history and
  version-ui-render tests. Whole suite (after rebasing onto the Sepolia-token removal and adding the
  shared-hostname work below): 2373 pass, 0 fail, 18 skipped without a
  successor SDK; with one, 2440 of 2443 payment tests pass and the one failure is
  the by-design SDK half of the recheck.
- **A real build was rehearsed** with a synthetic deployed profile that pins a
  `gasless` object: the registry check and both networks pass, the object reaches
  `browser-config.json` unchanged, and the generated rewrites list
  `/zkapi-deployment-v2c/_bundler` before `/zkapi-deployment-v2c/:path*`.
- **Not proven:** a real paymaster, factory or relay (the tests use the SDK's own
  scripted chain and bundler), the MetaMask path against a real wallet, and the
  operator's profile.
- **Open, unchanged:** a published revision, a deployed profile with a paymaster
  per network, the SDK half of the recheck, the operator's manifest. Nothing
  here is committed or pushed.

## 2026-10-14: The version 2 reference moves to the `v0.2` branch (`4b955d9`)

The successor SDK this work targets is no longer the `82c8504` archive: it is
`v0.2` of the local zkapi repository at `4b955d9`, fourteen commits later and
still unpublished. The guide's [11.6](ZKAPI_VERSIONING.md#116-the-reference-revision-82c8504-to-4b955d9)
is the full record; this is the handoff.

- **Nothing in the registry moved.** Version 2 is still `pending` with `null`
  pins: the commit is not on GitHub, and a git dependency that cannot be
  fetched fails `npm install` for everyone. The app a person gets is the app
  they got before. What changed is the reference: fixtures, test expectations,
  words and docs.
- **What `4b955d9` changes for this host.**
  - A `dev` bundle builds for mainnet (the SDK build's chain 1 clause is gone;
    upstream's deploy script, operator images and companion build take
    `ALLOW_DEV_SETUP=1`). The host's handling of the old refusal stays, for a
    pin of an older revision, and a test variant re-inserts the clause
    (`insertPreRelaxationMainnetRefusal`) so that path is still exercised.
  - Gasless withdrawals over ERC-4337 exist in the SDK (`fees: 'payout'`, a
    `gasless` profile object, `./gasless`). **This entry first left them
    unused; the entry above it (same day) built them into the host**, dormant
    until a deployed profile pins a paymaster. The SDK default is still
    `fees: 'wallet'`, and the shipped profile pins none.
  - The only non-gasless SDK change is an idempotent deposit confirmation
    (`da9a642`): a deposit confirmed by the background reconcile no longer
    fails the foreground `deposit()`. **It needed a host change:** it added two
    deposit-named runtime methods, `confirmedDepositFor` and
    `completeConfirmedDeposit`, which `confirmDeposit` calls. Unclassified,
    deny by default wraps a `/deposit/i` method, so a closed (exit-only)
    version would have refused them and a deposit that was already sent could
    not have been completed there. They are in `recoveryEntryPoints.runtime` of
    the concession adapter now, and `zkapi-deposit-guard-successor.test.mjs`
    reads the real singletons so the next new name is found before activation.
    The fixture alone could not find it: it only has the names someone copied
    into it.
  - Store: database name, version, object stores, lock and channel unchanged;
    slot keys unchanged (the upstream store snapshot file is byte-identical);
    `storeSha256` to pin is `f42a9ff0f793ce6c509797f02afb6d268f496162f76b168919ef2cd092038cce`.
  - Snapshots and records only gained keys (`gasless`, `fee_payer`, `payout`,
    `transit`, `user_op_hash`, `user_op_phase`).
  - The SDK half of `withdrawal-operation-recheck` is still missing and the
    same 9 of 25 hunks of `wallet-recovery-v1` match; the rehearsal's first
    test still fails by design.
- **What the repository now holds.**
  - `test/fixtures/zkapi-sdk-v2-fixture/`: the fixture follows `4b955d9`
    (its build has no chain 1 clause, profiles carry `gasless: null`, the
    `./gasless` subpath and the new members exist, 26 name lists match the real
    package). Its pins in the README and `real-sdk-exports.json` moved.
  - `test/fixtures/zkapi-v2-real-shapes/`: regenerated from `4b955d9`.
  - `zkapiVersionedBuild.test.js` covers mainnet on `dev` end to end with the
    accepting SDK and the older refusal with the variant;
    `zkapi-sdk-v2-fixture.test.mjs` pins the new behavior.
- **A real build was rehearsed** in a scratch copy with a synthetic deployed
  profile (details and limits in 11.6): the registry check passes with the two
  `dev` warnings and no refusal line, and both networks build. It is evidence
  about this host and the package's own build, not about a deployment.
- **To read the reference without switching a checkout:**
  `git -C <zkapi checkout> archive v0.2 | tar -x -C <empty dir>` and point
  `ZKAPI_V2_SDK_DIR` at that directory.
- **Open, unchanged:** a published revision, a deployed profile per network, the
  SDK half of the recheck as a patch bound to the commit that is published, the
  recovery review redone against it, the operator's manifest. Do not write the
  patch against the moving branch.

## 2026-10-13: Single-party `dev` proof setup accepted on both networks (limitation noted)

The owner decided that the host accepts the single-party development proof setup
`dev` for a `concession-v1` deployment on Sepolia and on mainnet, by the same
rule as `mpc-1`. Earlier drafts of this work required `mpc-1` on every network;
nothing in the repository does now. The limitation is noted, not blocked. The guide's
[section on it](ZKAPI_VERSIONING.md#single-party-development-proof-setup-known-limitation)
is the full description, including the upstream sources and line numbers; the
trust model is in [PRIVACY_MODEL.md](PRIVACY_MODEL.md#proof-setup-trust-single-party-development-setup);
this entry is the handoff.

- **State.**
  - The rule has no network in it. `trusted_deployment.setup_id` must be `mpc-1`
    or `dev`; the bundle's manifest `setupId` must be one of them and equal the
    profile's. The profile's `allow_dev_setup` is ignored (no SDK file reads
    it, it is a deploy-time record) and an `allowDevSetup` key on a network
    entry is an unknown field, so there is no second switch to find.
  - It is reported where an operator looks: one `[build] WARNING:` per live
    version on `dev` (exit-only included, once per build, before anything is
    emitted), `setupId` and `proofSetup` on every `zkapi.versions[]` entry of
    `build.json` (`null` for version 1), and the registry check's stderr
    warnings, which do not change its exit code. The app itself says nothing.
  - The `82c8504` snapshot's own SDK build refused a `dev` bundle for chain 1
    (`development_setup_on_mainnet`); `4b955d9` (branch `v0.2`) dropped that
    clause (see the [2026-10-14 entry](#2026-10-14-the-version-2-reference-moves-to-the-v02-branch-4b955d9)).
    The host passes a pin that still has it on with its own words and the SDK's
    error as `cause` and never bypasses it, so a mainnet build of a `dev` row
    on such a pin stops in `verifyPlanOnDisk` before `dist/` is touched (a
    package that exports no `assertDeployableProfile` is refused by its own
    build at emission instead). The registry check probes the installed package
    and warns about it (`--package-root` names where to look).
  - The forward-only check now holds the proof setup and key pins of a live row
    (`identity_changed`): a vault on `dev` keys is not re-pinned to `mpc-1` by
    editing its profile. The way out is a further row.
  - Still refused outside this repository: the SDK build above, the vault
    deployment script (`demo/contracts/script/SetupPolicy.sol` requires
    `chainId != 1` and, off local chains, `ALLOW_DEV_SETUP=1`, and calls the
    result a drill vault), and every release build of the proof library, the
    operator image and the exit-kit companion (the `dev-setup` feature, kept out
    of production builds by `release_policy_check`). A vault on `dev` keys cannot
    be switched to `mpc-1` (its adapter and key hashes are immutable), so moving
    later is a new vault and a user migration.
- **Verification.** `node scripts/run-unit-tests.mjs`. The files that pin it are
  `test/zkapi/zkapi-registry-model.test.mjs` (the profile rule on both networks,
  identity continuity of the proof pins), `test/zkapi/zkapi-snapshot-adapters.test.mjs`
  (the adapter rule and `proofSetupKind`) and
  `test/architecture/zkapiVersionedBuild.test.js` (the pairing with the bundle,
  the warning, the provenance fields, the SDK refusal's words and the registry
  check). The `dev` bundle in those tests is a temporary copy of the fixture SDK
  rebuilt for `dev` (`makeDevelopmentBundle`); the committed fixture stays
  `mpc-1`. There is no app-side behavior to check by hand: nothing in the UI
  changes.

**What is easy to get wrong**

- **Accepted is not buildable on mainnet.** The host's rule says yes and the
  SDK's build says no, so a registry with a `dev` row on mainnet passes
  `validateRegistry` and the registry check and still fails to build. That is
  deliberate (the SDK's rule is not the host's to override), and the check says
  so only when the package is installed.
- **One bundle is one setup.** The profile of each network must pin the setup
  of the row's bundle, so a registry with `dev` on one network and `mpc-1` on
  the other passes the profile rule and fails the pairing check against any one
  bundle.
- **The proof pins are identity.** Editing `setup_id` or a key hash of a live
  profile, in the registry or in `mainnet.json` or `sepolia.json`, is
  `identity_changed`; a correction needs `--allow-identity-change`, and a
  different key set is a new version.
- **Do not add a second switch** for the setup beside `setup_id`
  (`allow_dev_setup`, a per-entry flag, a constant such as the old
  `REQUIRED_SETUP_ID`). A scratch rehearsal of the `0.2.0` snapshot needs no
  host change for the setup any more; what it still has to supply is a deployed
  profile and a covering patch.
- **The warning's words are pinned**, including that they say the choice is
  accepted by owner decision and contain no refusal wording. Keep it a warning.

**Not done / next**

- **No in-app disclosure.** A person using a version on `dev` is not told. A
  disclosure would be a product change with copy on every surface that names a
  version.
- **Upstream steps a mainnet `dev` vault needs** are listed in the guide's
  table. Since `4b955d9` they are explicit opt-ins (`ALLOW_DEV_SETUP=1` for the
  vault script, the operator images and the companion build) and not refusals;
  none is made in this repository. The ceremony has not produced keys
  (`CEREMONY_VK_KECCAK256` is `None`), so there is no `mpc-1` bundle to pin
  either; both options wait on upstream for different things.

## 2026-10-13: A balance the page holds and cannot read

When a version's SDK does not start while this browser's wallet holds a note of
that version, the page used to read the SDK's empty snapshot as an empty
balance: "$0.00", "Add funds", "Deposits moved to version 2", and the SDK's own
error (which names the operator's address) in the chat bar and toasts. The
version state now names the fact instead. In practice it is a version 1 balance
whose operator is down: the legacy SDK loads the operator's manifest before it
opens the wallet and rejects its start when it cannot, while the successor SDK
starts without its operator and reports a paused service. The guide's
[section 5.10](ZKAPI_VERSIONING.md#510-a-balance-the-page-holds-and-cannot-read)
is the full description; this entry is the handoff. A dormant build is
unchanged: its facade is inert (no state, so no `held`), and it shows the SDK's
words and an empty balance, as before.

- **State.**
  - `VersionState.held` is `{unreachable: true}` and the phase is
    `balance-unreachable` (placed right after `reload-required`) only when the
    host's own read says the slot holds a note of the loaded deployment (boot
    selection or a fresher readable preview: `runtime_holds_note`, that owner,
    slot kind `note`), the version's SDK client is not initialized and has
    reported an error, and the snapshot has no note and no deadline.
  - Nothing that needs the started SDK is offered: `upgrade.blockedBy` and
    `abandon.blockedBy` are `service_unreachable`, the stage is `idle`,
    `abandonPreview()` is null and `giveUpBalance` answers `unavailable`
    without calling the service. On an exit-only version the gate keeps
    `deposits_closed`; on the deposit target it closes with
    `holdings_unreadable` (restrict-only, after `previous_withdrawal_open` and
    before `reload_required`), whose copy and Reload offer already existed on
    every surface, so no vm-evaluated source needed a change for it.
  - Words: `held.label` ("Saved in this browser"), `held.unreachable` (the
    whole explanation, with the sentence about using the newer version only
    when there is one) and `held.summary` (one sentence for the chat bar, the
    welcome's payment-service line, toasts and transition messages). One
    action, Reload.
  - Surfaces: the panel label, quiet "unavailable" pill, "Balance details" and
    the `held` notice; one dialog view (`ui.heldBalance`) for the balance, the
    closed-deposits view, the Withdraw view and the upgrade view; the welcome
    view; the chat bar and balance control (`deriveZkapiUxState` keys on the
    held fact, not only on `lastError`); the chat runtime's start
    (`plainStartFailure`) and `explainZkapiError` for the SDK's start error.
    The ticket surface carries nothing.
- **Verification.** `node scripts/run-unit-tests.mjs`; the two files that pin
  it are `test/zkapi/zkapi-held-balance.test.mjs` (state, words, facade over a
  wallet written by the real legacy store and read by the real boot probe,
  error words) and `test/zkapi/zkapi-held-balance-render.test.mjs` (the real
  panel, dialog and welcome); the recorded client is
  `test/fixtures/zkapi-legacy-start-failed/client.json`. There is no UI harness,
  so by hand: seed a version 1 note, serve the build with the operator's route
  (`/zkapi-deployment/*`) answering 503, and check the panel, the dialog's
  three views, the welcome, a send and that Reload is the only button; then let
  the operator answer and Reload, which must show the ordinary balance.

**What is easy to get wrong**

- **The error is not the memory.** The legacy client attempts its start once
  and replays the rejection, and a later quiet refresh that the host answers
  with its own page (the production host serves its page for unknown paths)
  "succeeds", clears `lastError` and leaves the client not started. The facade's
  failed-start fact is therefore latched (set when the client reports an error
  while not initialized, held until it reports `initialized`, forgotten on
  `attach`). Every error object the client held meanwhile is remembered
  (`startErrors`, memory only) so the one that replaced the start error is told
  in plain words too. Any surface that keys on `lastError` alone will fall
  back to "Add funds" after such a refresh; `deriveZkapiUxState` and the panel
  pill were fixed for exactly this.
- **Do not promise a return, and do not name a cause.** Nothing on the page
  retries the start, so the words say Reload and never "when the service is
  back". The `service.paused.*` words are not reused: every one of them ends
  "You can still withdraw your balance", which is false while the SDK is not
  running, and the legacy SDK's only code for a failed start is
  `incompatible_proof_circuit`, which carries no status or exits and which
  `readServiceRefusal` does not read. "Not available" is true for no answer, an
  untrusted answer and another protocol alike. A copy test pins it.
- **The reword is scoped.** `plainStartFailure` in the chat runtime core
  rewords in place only an error `isStartFailure` says is the client's, so an
  unrelated error from the same start keeps the SDK's text (running the whole
  `explainZkapiError` over every start error would also reword indexer-lag
  errors and version refusals that a start never reworded before).
  `attach()` keeps its direct `initializeClient()`: its result is swallowed and
  an extra microtask tick broke a timing test.
- **A slow start is not a failure.** A client that has reported no error is a
  start in progress, so a hung request reads as one (the same words a healthy
  exit-only load shows at that moment). A timer would call a slow start a
  failure; a "checking your balance" reading needs a new `held` variant and
  its words on every surface. Left for a product decision.
- **The `held` of the state and the held refusals of the facade are different
  things.** The refusals (`noteRefusal`, the service latch) are what an attempt
  was refused for; `held` is a balance the page cannot read.
- **`service_unreachable` is the state's own word.** The give-up service's
  reasons are the service's; the facade answers `unavailable` for it.

**Not done / next**

- **Retirement precondition: a browser that holds a note of a retired version,
  or of one whose operator does not come back, has no way out in the app.**
  The legacy SDK needs its operator's manifest to initialize, so such a note
  cannot be withdrawn, given up or archived, expiry does not release the slot
  (only a started SDK clears it, through "Start a new balance" after a
  verified expiry payment or a confirmed give-up), and the successor's SDK
  refuses the wallet. The person is stuck until the note has expired and an
  in-app archive action exists that works without the service. It does not
  exist (it would be the host's third write to the wallet slot and needs its
  own recovery review). Until it does, do not retire a version while such
  holders may exist; the registry check and the build cannot see it. It is in
  the guide's [Retire a version](ZKAPI_VERSIONING.md#retire-a-version) and
  [Roll back](ZKAPI_VERSIONING.md#roll-back) runbooks.
- A lone live exit-only version has no host probe (decision-table row 1 opens
  no database), so its failed start still reads as an empty balance with the
  SDK's own words. Covering it means probing when the lone live row is not the
  deposit target, which changes row 1 and `selectZkapiVersion`'s "not even
  opened" and the reason (`no_runtime_note` or `runtime_holds_note` instead of
  `single_version`).
- No deadline is shown for a held balance (the page cannot read the expiry),
  so there are no withdraw-by reminders for it.

## 2026-10-13: Version 2 protocol wiring, history and give-up (still dormant)

The ten host behaviors of the `concession-v1` family are implemented, the other
versions' payment history is shown, and a zero or dust balance on an exit-only
version can be given up. Version 2 is **still a `pending` row** and a build with
one `active` version is still today's app in behavior (same emitted SDK assets
except `zkapi.css`, same request path: a dormant withdrawal makes its settle and
withdraw calls and nothing else; the JavaScript is not the same bytes and there
is more of it, see the payment JavaScript bullet below). The guide
([ZKAPI_VERSIONING.md](ZKAPI_VERSIONING.md), sections 5.4, 5.5, 5.9, 7.5 to 7.9
and 11) says what each behavior is; this entry is the handoff.

- **State.**
  - `WIRED` lists all ten names. [zkapi-wiring.test.mjs](../test/zkapi/zkapi-wiring.test.mjs)
    is the evidence table: every name needs a runnable `wiring:<name>` test in
    a file that imports a named production symbol (read with a parser), and an
    SDK-half behavior is bound to its real-SDK test.
  - `withdrawal-operation-recheck` is complete only with an SDK patch for the
    revision: `PATCH_COVERAGE` names it, and the registry CLI check and
    `planFromRegistry` (so the build and the Vercel generator) refuse a live row
    without it (`recovery_patch_coverage`). A `not_required` verdict is not
    coverage.
  - One proof-setup rule on both networks: `mpc-1` and the single-party `dev`
    are accepted alike (an owner decision; see the
    [2026-10-13 entry on the `dev` setup](#2026-10-13-single-party-dev-proof-setup-accepted-on-both-networks-limitation-noted)),
    `allowDevSetup` is an unknown field, and the bundle's manifest `setupId` is
    checked and must equal the profile's. The `0.2.0` snapshot ships `dev` and
    placeholder profiles, so v2 still needs a revision with a deployed profile.
  - The other versions' history reader and the give-up service live behind
    boot seams that a dormant build never imports or calls. The exit-kit and
    give-up dialogs and the notice builder are not: they are statically in the
    payment graph (the weight is measured below) and nothing renders them in a
    dormant build.
- **Verification.** `node scripts/run-unit-tests.mjs`; the registry check
  `node scripts/zkapi-registry-cli.mjs check --base origin/main` (it also
  applies the coverage rule). A dormant build of each network against the
  parent commit's build: every file under `dist/zkapi/` is byte-identical
  except `zkapi.css`; outside it `index.html`, `startup.js`, `build.json` (three
  added `zkapi` fields, new file hashes) and every bundled file under
  `dist/assets/` differ, and the payment code is larger (next bullet). The
  guide's [Dormant means identical](ZKAPI_VERSIONING.md#dormant-means-identical)
  lists both halves. With `ZKAPI_V2_SDK_DIR=<unpacked zkapi repository>` (or
  the snapshot installed under `node_modules/zkapi-sdk-v2c` with the registry
  still dormant) the real-SDK tests run and exactly one fails, by design: the
  SDK half of the recheck on the unpatched `0.2.0` snapshot.
  `test/fixtures/zkapi-v2-real-shapes/regenerate.mjs <repository> --check` says
  whether the real-shape fixtures are current.
- **A dormant page now fetches more payment JavaScript.** Measured on the
  mainnet build as the static closure of the boot, SDK client, SDK runtime,
  SDK store and integration chunks beyond the app entry (gzip level 9): the
  single chunk of 768,788 bytes (214 KB gzipped) became 17 chunks of 993,858
  bytes (290 KB gzipped), +225 KB (29%) raw and +76 KB (35%) gzipped, behind a
  deeper request chain (boot chunk and its imports, then SDK and integration
  chunks and theirs). The app entry's own closure grew by 2 KB. Of it, a 52 KB
  chunk is the exit-kit and give-up dialogs, which `RightPanel` reaches through
  a static import of `VersionNotices.js`. The `versioning/ui.js` module is not
  in the figure: only a versioning-active build loads it (counting it gives 19
  files and about 1,046,000 bytes). It is a load-time cost only; no request,
  DOM or storage changed. The fix, not made, is to import the notice and
  dialog components lazily and only where a facade exists (`RightPanel.js`,
  `PaymentModeRightPanel.js`).

**What is easy to get wrong**

- **Units.** The SDK mixes milliseconds (`config.exit.*`, `withdrawals[]
  .expiry`, `request_settlement_pending.data`) and seconds
  (`exit_release_pending`, `exit_locked`, `ownership_proof_wait.retry_after`,
  `note.expiry_ts`). Every instant is checked into a believable window or it is
  null; a unit slip must never print a 1970 date or arm a year 58000 timer.
- **A service pause is not a deposit gate.** The SDK clears its manifest
  problem only inside `assertServiceAvailable()` on an attempt, so a host
  pre-block could strand a person. `native_vault_unverified` is an error-only
  fact (the snapshot says available). `lastError` is not set by chat attempts,
  so `api.js` has one presentation-only seam. A granted chat does not clear the
  pause latch: the SDK reuses an active key without a service check.
- **An error carries no balance.** Callers say what an attempt was about
  (`{slot}`, `{noteId}`, `{recordId}`); an unattributed refusal is held 60 s
  and never becomes a standing fact, so a set-aside record's refused action
  cannot mark the live balance "used on another device". Note ids repeat across
  vaults, so record actions pass `{recordId}`, checked against the loaded
  deployment. `explainZkapiError` forwards only `{noteId, recordId}`; the chat
  seam passes `{slot: true}`.
- **Near expiry** is the SDK's flag (`config.exit.near_expiry`), possibly stale
  by one reconcile; `sendGate` reads only that flag, never a held refusal.
- **Settlement.** At or after the settlement time T the SDK makes every request
  an escape that concedes the whole bound, and an emergency exit never waits.
  The Withdraw view therefore depends on the kind of withdrawal and on T, T is
  carried in the markup (a held wait disappears from the state when it runs
  out), and a pick is spent per attempt. A settlement refusal can arrive before
  the snapshot catches up, and the real `exit_release_pending` has no usable
  instant.
- **The signer never reads the SDK's saved plan to learn what was agreed.** It
  records what the SDK proved, not what anyone confirmed. A repeat that names no
  concession is held, as a cap, to what the signer itself accepted (its journal,
  then page memory); nothing is persisted. The refusal words name no button,
  because the SDK clears an unreserved escape plan before the words are
  restored. Journal entries keep the mode signed and the exact amount so an
  older build can still read them.
- **`runtime.init()` takes the wallet lock** and Web Locks are not re-entrant:
  await it before any host lock, and reload only inside it. The recheck and the
  give-up both do. `preemptForExit` exists only in the `0.2.0` runtime.
- **The kit.** The SDK sets `exported_seq` before the file is delivered, so
  "exported" proves nothing. The download must run synchronously inside the
  Save click, from inside the modal; the kit text is kept until the dialog
  closes (Save again), the passphrase is dropped at creation. A static import of
  the SDK's `exit-kit` subpath fails the name-parity gate; use the client
  method behind a `typeof` guard. The exit RPC address is SDK-owned
  (`zkapi-exit-rpc-url`) and bypasses the app's proxy; the host never touches
  it.
- **Credited payouts.** A credited, unclaimed record has `payoutVerified:
  false`; it becomes true only through a proven claim (`claim_receipt`) or a
  cleared credit (`credit_cleared`). One claim pays every credit of that
  address, so `payoutClaimedAmount` is the total, and a credit made in the
  claim's own block or later keeps its credit for a later claim.
  `creditedAmount` and `finalBalance` are JS numbers, `stateBalance` and
  `boundAtState` strings. `recordWithdrawalOutcome` branches on `payoutCredited`
  before it says "Funds sent". A claim from the browser funding address needs
  gas (`address_insufficient_eth`).
- **Device flags.** The runtime derives `challengeObserved` for every published
  record, while `deviceNotNewest` is written only together with
  `challengeEvidence`, on restored and parked records; both are read as
  booleans and the evidence never. The SDK writes "restore the newest backup or
  exit kit" into such a record's `error`, so the row hides that sentence (this
  app has no restore) and its own buttons, including "Check status".
- **History** reads only the deposits and withdrawals stores (never the slot or
  archives), is memory-only and has no actions on a foreign row (another vault's
  note id would reach the loaded vault). It reads each store with a cursor and
  projects every record as it arrives: `getAll` would hold every note state,
  plan and proof of every other version in memory at once. A foreign status is
  the last value the other build wrote. The legacy SDK's expiry rule lacks the
  credited-payout clause; the host port follows the newer rule.
- **The exit kit never reaches a clipboard.** There is no Copy button and no
  clipboard call (a test traps `navigator.clipboard`, `execCommand` and the
  source text): clipboards are synced and kept by managers. The passphrase is
  selectable text, written down and retyped.
- **A previous bundle has no watcher.** At a first activation the tabs still
  open on today's dormant build have no watcher and no `stale_build` latch (the
  app's own update toast only invites a reload). The SDK's foreign-wallet
  refusal protects the note; a legacy deposit can still be started there until
  the tab reloads, and only the operator's closure of the legacy routes stops
  it. The rehearsal must not expect `stale_build` from that tab.
- **The give-up bound is a min of a max.** `limit = min(ceiling, max(charge
  cap, threshold at the quote))`: the ceiling binds below about $200 per ETH,
  the threshold between $200 and $20,000, the cap above. "Dust is under a
  dollar" is true only while one dollar is worth more than the cap.
- **Amount normalizers differ on purpose.** The facade's `amountText` and
  `ExitChoice.js` refuse `'007'` (the facade compares exact digits with the
  balance a give-up was confirmed for); `versionState.mjs`, `copy.mjs`,
  `exitRefusal.mjs`, `concessionV1.mjs` and `RecordExtras.js` canonicalize it
  and take up to 30 digits, because they only print. All agree on every value
  the SDK emits, and each copy's contract is pinned. Do not unify them without
  that comparison in mind (the comment above `amountText` lists them).
- **Give-up.** `archiveBrowserWallet` drops `journal`, `lease`,
  `preparedWithdrawal`, `pendingDeposit`, `depositQuote` and `exitLock` and
  keeps unfinished late attempts, which is why the verdict requires them
  absent. `concession-v1` is `abandon.supported: false` until it has its own
  review. The ETH ceiling exists because the SDK accepts any quote answer in
  `(0, 1e18]`.
- **The watcher must not wake on per-chat facts.** The facade fingerprints
  `adapter.watchFacts(reading)`, which names (and removes) the facts that move
  with every settled chat; a fact is dropped only by being named.
- **Panel words.** A frozen balance says "frozen" (not "ready to finish"), and
  a frozen balance another device used says the device words in the panel,
  composer and toolbar chip as well as the dialog.
- **Test traps.** `zkapi-ux-render.test.mjs` reads the LAST reduced-motion block
  of `zkapi.css`, so a rule that needs one goes inside the existing block.
  `blockSignature` keeps its `|+` marker and the digest of host markup is a
  separate attribute. The vm sources have a free-identifier allowlist, so
  `Blob`, `URL`, `navigator` and `crypto` live in dialog components. A page that
  builds two test dialogs must not rely on `t.after` order for the clock. The
  dialog's `explainZkapiError` uses the page singleton facade, so a test must
  install the active version and attach that singleton. The payment group runs
  one process per file, so `api.js` shims are safe in their own file.
  - *Time bombs.* A test that seeds a fixture instant (the history fixtures sit
    at 2026-11-15 and expire 30 days later) and reads it through code that uses
    the real clock goes red on a date with no code change, and this repository
    has no CI to say so. Pin `Date.now` (the boot test and `historyModal` in
    the render test do) and check with a shifted clock.
  - *Order and isolation.* Run each file alone, and shuffled
    (`--test-randomize`), after adding a test: assigning a fake that carries
    `dispatchEvent` or `now` onto a singleton such as `zkapiClient` replaces
    the singleton's own for every later test (restore each on its owner),
    `t.after` hooks run first in, first out, and a funding flow re-arms its own
    timer unless the test stops it.
    `zkapi-boot.test.mjs` drives timers and `performance.now` from a manual
    clock (the origin must be a whole number) instead of sleeping.
  - `acorn` is a pinned `devDependency` now: four tests parse sources with it
    (`zkapi-wiring`, `zkapiVmSources`, `zkapiVmSourceCopies`,
    `zkapiVersioningUiGraph`); it used to be a transitive one of `terser`.

**Not done / next**

- **Open item of `ownership-proof-wait`.** The dialog's continuing withdrawal
  call sites (retry unknown, retry dropped, replace background, withdraw
  set-aside) name no concession bound, so the signer refuses a conceding escape
  there (Send Ethereum on a concession family only). It fails closed. It is
  pinned by `wiring:ownership-proof-wait ... exactly the documented set`, a
  passing test that lists the four call sites and fails when one is added or
  the gap is closed; it is not a gate, so nothing refuses activation over it.
  The recovery (start again from the Withdraw form, reached through "Use this
  balance" for a set-aside balance, which is disabled while another balance
  holds the wallet) is not always available. Closing it needs a product
  decision about which bound applies to a balance the form is not showing.
- A prepared emergency exit continued after a reload, once the state's bound has
  dropped to 0, has no cap to show: cancel and start again.
- No in-app claim for a payout of a version the app cannot open; support sends
  `claimEscapePayout(destination)` to that vault.
- Reviewing `concession-v1` for the give-up, a persisted "kit saved" mark (needs
  a new key), an in-app decrypt check of a kit (needs a WebCrypto port of a
  revision 3-only module) and deposit back-fill for foreign history are all
  declined or deferred, with reasons in the guide.
- The real-SDK rehearsal needs a published revision with a deployed profile for
  the chosen proof setup (the host accepts the snapshot's `dev` bundle on
  Sepolia; its profiles are placeholders); the recovery patch
  (`wallet-recovery-v2c`) cannot be authored against unpublished bytes.
- `chat/zkapi/versioning/index.js` is one large closure; splitting it needs the
  shared state passed explicitly.
- A balance of a retired version, or of one whose operator does not return, has
  no in-app way out. This is a retirement precondition and a blocker: see the
  [entry above](#2026-10-13-a-balance-the-page-holds-and-cannot-read) and the
  guide's [Retire a version](ZKAPI_VERSIONING.md#retire-a-version).

## 2026-10-10: Multi-version zkAPI support (dormant until activation)

The guide is [ZKAPI_VERSIONING.md](ZKAPI_VERSIONING.md): concepts, registry,
build, runtime, runbooks and a test map. This entry is the handoff: the current
state and what is easy to get wrong. Build details are in
[ZKAPI_PAYMENTS.md](ZKAPI_PAYMENTS.md#version-registry-and-lineage), privacy in
[PRIVACY_MODEL.md](PRIVACY_MODEL.md#multi-version-zkapi-payments), and the one
host write to the wallet slot in
[ZKAPI_RECOVERY_REVIEW.md](ZKAPI_RECOVERY_REVIEW.md#boot-time-draft-discard-2026-10-10).

- **State.** The versioning machinery is implemented; version 2 (circuit
  `zkapi-v2-concession-v1`, SDK `0.2.0`, reference revision `4b955d9` on the
  local zkapi `v0.2` branch, unpublished) is `pending`
  on both networks and cannot be activated by a data edit (its host behaviors
  are implemented since the
  [2026-10-13 entry](#2026-10-13-version-2-protocol-wiring-history-and-give-up-still-dormant);
  what holds it back is outside this repository). With one `active`
  row per network the app is dormant: no probe, deposit guard, watcher or
  version UI. The emitted SDK assets, rewrites, wallet database and
  operator/RPC requests are unchanged; `zkapi.css`, `build.json` and the
  JavaScript chunks are not, and a payment boot that cannot start now degrades
  to ticket-only with one toast instead of rejecting `startChatApp` (see
  [Dormant means identical](ZKAPI_VERSIONING.md#dormant-means-identical)).
- **Activation is a data change plus an SDK pin and a recovery patch.** The
  validator refuses a `concession-v1` row until `WIRED` lists its ten
  `requiredWiring` names; since 2026-10-13 it lists all ten
  (`service-message`, `credited-payouts`, `payout-alert`, `device-not-newest`,
  `near-expiry`, `ownership-proof-wait`, `exit-kit`,
  `withdrawal-operation-recheck`, `other-deployment-withdrawals`,
  `other-deployment-credits`). The row still needs an SDK commit with deployed
  profiles for the chosen proof setup (`mpc-1` or `dev`, both accepted; the
  `0.2.0` package ships a `dev` bundle and placeholder profiles), a recovery
  patch that provides the SDK half of the
  withdrawal recheck (`PATCH_COVERAGE`; the registry check and the build refuse
  the row without it), the operator's finalized manifest and schedule, and
  updates to the tests that hard-code the dormant registry (the runner hides
  the payment group until the architecture group passes). Runbook: [Activate a
  new version](ZKAPI_VERSIONING.md#activate-a-new-version).
- **Nothing is automated.** There is no CI configuration. `npm test`, the
  registry check (`node scripts/zkapi-registry-cli.mjs check --base
  origin/main`) and the builds are run by a person; the build accepts any
  registry that validates on its own, including one that reverts an activation.

**What is easy to get wrong**

- **`3342c95` ignores `trusted_deployment.deposits`**, so "no new deposits on
  this version" is entirely a host rule (four layers). The guard is
  deny-by-default: a `/deposit/i` method no adapter list names is refused on a
  closed version, so a read-only one must be listed as recovery. A lone
  `exit-only` version is guarded too (`isVersioningActive` is false only for an
  empty table or one `active` row); a tab told to reload takes no deposit
  (`reload_required`).
- **Both SDKs publish the same package name**; only the npm alias tells them
  apart, class names are minified (never assert identity by `.name`), and
  provenance keys on `circuitId`, `revision` and `deploymentId`.
- **The shared slot is protected by the wallet lock plus `reload()`, not by the
  store**: `writeBrowserWallet` is an unconditional full-slot `put`. Never bump
  `DB_VERSION` (3) or rename the lock and channel; the build asserts them.
- **A draft or unsent plan pins the wallet** (the SDK counts `depositQuote` and
  `pendingDeposit` as durable state), and a closed version cannot discard its
  own. `discardDepositDraft` is the host's automatic slot write, under the SDK's
  lock; the other is the confirmed give-up of a zero or dust balance (through
  the SDK's own archive transaction). An unsent plan is never "resumable".
- **The holdings probe is version-less and read-only** (`indexedDB.open(name)`
  never upgrades or creates). The SDK's own snapshot read writes, so it cannot
  be used before the build is chosen. Unknown truthy slot keys count as held;
  `knownSlotKeys()` and the drift guard must be re-run against each new store.
- **The switch hint (`oa-zkapi-version-switch`) is deleted on consume; the
  loop-guard log is a separate key** so a reload loop cannot reset its own
  guard. Boot charges the guard only for a discard that happened.
- **Boot budgets bind versioning-active builds only.** A dormant boot waits for
  its code without a limit, as startup always did. The selection budget is
  `probeMs * 3 + 250`: probe, discard and re-probe are one budget.
- **Dormant pages keep the SDK's words**: the four protocol-version error
  rewrites and the Welcome dialog's service line apply only when versioning is
  active, because they name a version the dormant app never shows.
- **The near-expiry cutoff applies to a send that would open a new key**, never
  to a follow-up that reuses the session's live key.
- **The forward-only check holds identity** (`identity_changed`,
  `--allow-identity-change` for one reviewed change; `tombstone_mismatch` is
  never overridable). Reopening version 1 while version 2 is `pending` fails
  it; rollback preconditions (legacy admission and challenger still running,
  before `X`) are the operator's and cannot be enforced here.
- **`withdrawalConfirmed` and the `withdrawn` upgrade stage need proof**: a
  record this tab saw close with `payoutVerified === true`. Empty holdings alone
  prove nothing (an expired, claimed or archived balance also leaves the wallet
  empty). Surfaces read `facade.flags()`, never storage.
- **The four vm-evaluated sources** (`AccountModal.js`, `WelcomePanel.js`,
  `WalletMethodControls.js`, `walletMethod.mjs`) are evaluated in a `vm` by
  tests with imports stripped: they gain no import and no free identifier and
  reach versions only through `zkapiClient.oaVersioning?.`
  ([`zkapiVmSources.test.js`](../test/architecture/zkapiVmSources.test.js) pins
  both). A new helper goes on `facade.ui`.
- **`zkapi-ux-render.test.mjs` reads the LAST `prefers-reduced-motion` block of
  `zkapi.css`.** The appended version styles have none; adding one after the
  existing block breaks it. No new Tailwind utility was needed.
- **Funding tests must stop their flows**: a flow re-arms its own status timer,
  and `--test-force-exit` hides a leak that makes raw `node --test` hang.
- **Main guards of modules that are also bundled** need a basename plus
  realpath check (`patch-zkapi-sdk.mjs` and `zkapi-registry-cli.mjs` have one).
  `generate-zkapi-vercel-config.mjs` still has the old comparison and does
  nothing under a symlinked checkout: run it by its real path.
- **Build pitfalls**: esbuild reports real paths (compare with `realpath`); a
  side-effect-only import of the variant loader is tree-shaken with every
  variant (boot must call `loadVariant`); the SDK `./build` "must not overwrite
  its package" guard is bypassed by a non-realpath temp dir; the name-parity
  scan reads esbuild's message wording, so an esbuild update that changes it
  fails the parity tests. `parseTokenAmount` is host-owned
  ([`tokenAmount.mjs`](../chat/zkapi/services/tokenAmount.mjs)) because `0.2.0`
  does not export it.
- **Retiring v1** removes its alias from `package.json` only once it is retired
  on every network; a network where it is still live fails to build without it.
  Retiring it at all strands every browser that still holds one of its notes
  (no withdrawal, give-up or archive without its operator's manifest): the
  precondition is in the
  [2026-10-13 entry on a balance the page cannot read](#2026-10-13-a-balance-the-page-holds-and-cannot-read).
- **Fixture upkeep**: after any SDK snapshot change run `verify-exports.mjs`
  and `refresh-assets.mjs` in `test/fixtures/zkapi-sdk-v2-fixture/`; its
  digests are tied to `4b955d9` (re-recorded on 2026-10-14; it was `82c8504`).
- **Sweep-only funding scopes** release another build's saved non-sweep
  transaction only on a finalized receipt or a finalized sender nonce past it;
  the `replaced` rule needs an RPC that accepts the `finalized` tag for
  `eth_getTransactionCount` (otherwise it fails closed). Retired-scope balance
  reads are user gestures because each links the address to the RPC provider.

**Not done / next**

- **Activation** (runbook above): the v2 SDK pinned (`npm i
  zkapi-sdk-v2c@github:...#<sha>`) with `sdk.source`, `revision`,
  `storeSha256` and `gate.manifestSha256`; a recovery review with its own
  `SDK_PATCHES` entry, `PATCH_COVERAGE` line and `.vercelignore` line; the
  dormant-state tests; the registry check; the real-SDK rehearsal; a Sepolia
  rehearsal; a composing host's routing, allowlist and artifact gates. The ten
  wiring behaviors are done; the one open item of `ownership-proof-wait` is
  recorded in the 2026-10-13 entry.
- **Unverified against the real v2 SDK**: `runtime.manifest.deployment_id` and
  `config.funding.contract_address` for the post-init identity check, the store
  hash, and the deposit-guard drift test (it runs against the fixture package,
  not the real one: the classification itself, run against the real `0.2.0`
  client and runtime, reports no unlisted name, but nothing in the suite pins
  it until the activation change points the test at the installed alias).
  Snapshot shapes and several behaviors are now exercised against data and
  code from the real `0.2.0` modules (see the 2026-10-13 entry), though not
  against a deployed service.
- **No real-browser run** of Web Locks, BroadcastChannel, the version-less open,
  multi-tab races or the new UI; everything is spec-faithful fakes, element
  mocks and bundled code in Node.
- **Defaults to confirm**: legacy pin `3342c95` versus the unpublished re-cut
  `9e1f3cd`; cookie and cohort exposure of `/zkapi/**` asset fetches. (The
  other three that were open here are decided: other versions' history is
  shown, a zero or dust balance can be given up, and the proof-setup rule is
  one for both networks, accepting `mpc-1` and the single-party `dev`. See the
  2026-10-13 entries.)
- **Known gaps**: pre-rollout tabs can still start a legacy deposit until they
  reload; a password-locked legacy funding row can be listed but not swept
  (`address_locked`); a dropped non-sweep transaction on a retired scope has no
  automatic release; `AccountModal` and `WelcomePanel` have no teardown.
- **Small cleanups**: move `isVersioningActive` out of `versioning/index.js` so
  `zkapiErrorCopy.mjs` need not import the facade (it also removes Node's
  `MODULE_TYPELESS` warning from pure-`.mjs` tests); give
  `scripts/generate-zkapi-vercel-config.mjs` the basename plus realpath guard.

## 2026-10-12: Remove Sepolia test tokens and the ERC-20 funding path

- Sepolia is a native-ETH deployment identical to Mainnet except for the chain,
  so the demo-token path and the legacy ERC-20 (USDC) path were dead code (the
  build already rejects any pin with a billing token). Both are removed.
- Removed: the "Get 10 test ZKAPI" button and `mintDemoTokens` call; the `token`
  wallet-action kind; the "Get test billing tokens" and "Approve USDC" journey
  steps; the USD "Starting balance" / deposit-amount inputs of the token UI;
  "Send USDC" returns and `transferTokens`; ERC-20 balance reads, approve/mint
  call authorization and the six-send deposit allowance in the address provider;
  the testnet demo-token and USDC setup-guide copy.
- The address funding provider now requires `billing_asset: native_eth`
  (gwei, 1e9 wei/unit) or throws `address_native_config`. Its storage scope is
  still `${chainId}:${vault}:native-eth`, so existing encrypted addresses and
  journals are unaffected. Only the vault `deposit`, withdrawal, finalization
  and ETH-sweep calls are authorized; any call to another contract is denied.
- UI call sites no longer branch on `isNativeEthFunding`; a saved deposit in
  MetaMask mode now shows a "Saved deposit" amount row beside its resume note.
- Left alone: SDK plan fields such as `approvals` (still checked so an old
  plan blocks a new one), and the SDK's own mint/approve code, which the app no
  longer calls. The Sepolia shared-password gate is unrelated and unchanged.
- Tests: the provider harness now defaults to a native vault with a payable
  deposit fixture; ERC-20-only tests were deleted or converted. Full `npm test`
  passes (742 pass, 2 skipped). The Anvil EVM test was converted but is skipped
  without `anvil`, so it was not executed here.

## 2026-10-01: Stable zkAPI deployment configuration paths

- Public network pins now live directly at `deployments/zkapi/mainnet.json` and
  `deployments/zkapi/sepolia.json`, without a dated rollout subdirectory. Build
  imports and the Vercel upload allowlist use these paths. See
  [payment build configuration](ZKAPI_PAYMENTS.md#build) for their purpose.
- The JSON contents, `OA_ZKAPI_DEPLOYMENT=fresh-20260930` selector, deployment
  IDs and wallet database names are unchanged. The selector also determines
  wallet storage, so a cosmetic path cleanup must not rename it and hide
  existing notes or transaction journals. Emitted browser configuration and
  service routes retain their existing locations.

## 2026-10-01: Retire legacy zkAPI origins

- Only the canonical September 30 profiles remain selectable. The retired
  September 28 selector fails before generated assets or routes can change;
  its old pins are retained in Git history, never rebound to a different vault.
- Current public docs and build profiles omit retired API addresses and personal
  package-test hostnames. Build examples use the canonical deployment.
- This build configuration cleanup changes no application bundle, wallet
  namespace, key, contract, or SDK revision. Existing browser storage is retained.
- Server alias removal and verification are recorded in the
  [deployment record](ZKAPI_FRESH_DEPLOYMENT_20260930.md).

## 2026-09-30: Canonical zkAPI service origins

- The September 30 profiles now select
  `https://zkapi-mainnet.openanonymity.ai` and
  `https://zkapi-sepolia.openanonymity.ai` for manifest/protocol/indexer URLs.
  Vaults, deployment IDs, signing/proof pins, wallet databases and funding signer
  scopes are unchanged. Generated proxy routes select the same profile.
- This Commercial rollout preserves the existing `8074795` frontend and SDK
  patch. The frontend origin stays the same so browser wallets and history
  persist. Earlier funded acceptance remains tied to its recorded build.

## 2026-09-30: Withdrawal reveal and modal motion

- Add ETH softly reveals its stacked details, then scrolls only the dialog and
  only enough to show them after the height transition finishes. Taller sections
  align at the amount. Copy receives keyboard focus without jumping the scroll.
- The reveal is an explicit, scoped, one-shot intent. Background renders can
  carry it forward; later fee polls never replay it. Wheel, touch, key or pointer
  interaction interrupts the pending scroll, and close/scope changes cancel it.
- Modal resize uses the shared motion duration, cancels interrupted animations,
  and restores overflow on finish/cancel. Withdrawal form, confirmation, progress
  and escape waiting are separate page transitions; fee refreshes are not.
- Reduced motion skips the reveal/resize/page movement and uses instant minimal
  scrolling. Existing shared modal entry/exit and inert close behavior remain.


## 2026-10-01: Prefer the current device in passkey prompts

Username signup/login, the signup PRF follow-up, and Google encrypted-data
setup/unlock request the WebAuthn `client-device` UI hint. This asks supporting
browsers to prefer a local passkey provider (for example Touch ID on a Mac)
without restricting authenticator attachment or excluding phone/security-key
fallbacks. Existing server-provided username hints are preserved. Required user
verification, PRF encryption, credential allowlists, and RP validation are
unchanged. The browser/OS still selects available providers and may display a QR
code when a local credential/provider is unavailable; this cannot make a passkey
created for the temporary Vercel origin valid for the public domain.

## 2026-10-01: Adversarial signup and ticket recovery hardening

- Before registering a username, persist and read back the exact public credential and encrypted key wrapper in tab storage. Block registration if this fails. An uncertain response is retried with the same request, or signs into the account already created; it never creates a replacement passkey for that reservation. Regression tests decrypt the original wrapper after offline retry.
- Restoration journals are browser-local, account-owned, and survive reloads and wallet snapshot changes. Each retains the uncertain batch and its owned remainder. Another account can restore unrelated tickets; only overlapping tickets wait for the original account. Read/write failures retain recovery state.
- Persist refused ticket IDs before clearing a journal. Refused tickets stay outside the usable/loading count and are retried only when the server's transfer policy changes. Fresh saved codes carry legacy-transfer provenance; unrelated trial codes cannot block completion. Older untagged codes are retried separately without assuming provenance.
- Partial recovery displays actual wallet tickets plus remaining saved credit, including after spending/reload. Success notices describe each newly issued batch, not a cumulative total across reloads. A stale tab that loses old-account cleanup refreshes its local account scope.
- Proxy settings reject disabling during active requests before changing or persisting the setting. This does not resolve the separate RPC TLS handshake failure observed in production rehearsal.
- Operational gates: keep transfer batch size at 500 throughout migration; cached replies do not extend redeem-code expiry. Public migration remains off pending cap approval and cutover checks. Old production accounts are not imported.

## 2026-10-01: Production rehearsal follow-up fixes

- Closed transfer windows still replay an account-owned durable attempt and redeem saved credit; they never select fresh wallet batches. A closed replay refusal retains the journal and remains retryable.
- Signup keeps one abort controller through credential creation and its optional PRF assertion, so dismissing either prompt frees the browser for retry.
- Production builds can set OA_PROXY_URL to an exact root WSS origin without verifier bypass. Demo relay restrictions remain unchanged; staging builds strip the production override.
- The built-in `oa-1.refraction.network` Wisp URL carries a shared access token and must end with `/` after the token query value. The Wisp client requires a trailing slash, and the relay strips that slash before comparing the token. A bare `?secret=<token>` URL fails to establish the Wisp stream. The token is already public in the browser bundle; it is an access token, not a per-user secret. Console connection diagnostics and the TLS dialog show only the relay hostname so they do not duplicate the token in routine UI/log output.
- Commercial trial redemption clears account-specific code state immediately during handoff and gates later results by owner and generation. Late failures/successes cannot write into the next account's row or notifications.
- New-org account-binding and mandatory global transfer-cap validation were deployed with production overlays retained. The final-domain login configuration remains staged while the Vercel-origin rehearsal runs; its RP ID cannot serve the unrelated Vercel origin.

## 2026-09-30: Fix stale cleanup, partial recovery and account-owned progress

The three findings below are now fixed locally (not deployed). Old-account
cleanup runs under the account-data lock and atomically compares account-settings,
key bundle, data scope and pending-login marker before deleting only the old
account/key settings. Tickets/chats are not deletion targets. Transaction aborts
reject; ownership changes skip cleanup without resetting the newer login.
LegacyTicketTransfer verifies that durable pending redemptions are empty before
reporting completion. Partial recovery remains a retryable failure; fresh
controllers recover the saved remainder after reload without duplicate issuance.
Display baselines and loading notices carry an account owner; deferred success
counts use a per-account map. Account handoff hides the old loading toast and
late completion cannot change the replacement account's stranded state or toast.
The watcher does not mark a signed-out attempt completed. The caller's account is
also bound at transfer admission, before an async info fetch can switch owners.
New tests include real Chromium IndexedDB concurrent-writer/abort tests in the
commercial test-robustness/migration-storage.test.mjs, plus deterministic account,
partial-reload and display regressions. Earlier review text below is historical.

## 2026-09-30: Fresh adversarial review — further release work

The prior account-binding/journal fixes pass their tests, but full migration
readiness is not approved. Additional scratch reproductions show: (1) old-account
cleanup can erase a newer tab's account-settings after its guarded key cleanup
correctly declines to delete the newer key bundle; (2) partial saved-code
redemption returns pendingCount but LegacyTicketTransfer ignores it and marks
completion; (3) legacyMove/unannouncedLegacyMove have no account owner and can
show A's restoration count in B. No fixes were applied in this review. Details
and repro paths are in the commercial docs/RETURNING_USER_RELEASE_GATES_2026-09-30.md.

## 2026-09-30: Bind legacy ticket moves to their original account

Transfer batches send `expected_account_id`; org must advertise and enforce
`account_binding: true` before this client consumes any old tickets. The backend
check is required because shared cookies can change after a client scope check.
Stop on account changes during reads, submits, saves, removals and redemption.
Late replies save credit under the original scope before stopping; parked removal
checks the expected account inside `oa-sync`. Redemption startup also accepts an
expected account so an async scope lookup cannot choose the replacement wallet.
A transaction-committed browser-local `legacy-transfer-pending-attempt` records
an exact batch and its owner before sending. Keep the last batch journal until
the whole run settles: a new run under B must not consume A's remainder after a
lost response or account switch. Replay this exact request under A before new
batches, even if login replaced the parked snapshot. This journal is not synced.
A parked storage read error fails the run for retry instead of silently skipping
saved tickets. Companion org work is in `oa-org-transfer-account-binding`; deploy
org before client. Neither is deployed by this local integration work.

## 2026-09-30: Isolated signup/migration gate candidate

- Combined the signup robustness branch, feature/switch-day and reviewed Google startup fix in a separate worktree for testing; no deployment or release pin change.
- Commercial test-robustness/migration-safety.test.mjs now exposes two release-blocking defects: account switch between parked batches submits under a different account, and a failed parked-wallet read is swallowed. These are intentionally red gates, not accepted failures.
- The strengthened signup browser harness distinguishes current-issuer restored tickets from untouched old tickets; it validates durable recovery credit and explicit outcomes. Incomplete automatic coverage is marked REVIEW rather than passing.
- The returning-user toast proposal is an isolated preview only. Old production accounts are not imported; tickets remain local and need a new-system account. Do not describe restoration as running before sign-in/scope setup.

## 2026-09-30: Sign-up robustness (stress-tested against a stateful org fake)

Found with oa-commercial `test-robustness/signup.mjs`; report in oa-commercial
`docs/SIGNUP_STRESS_2026-09-30.md`.

- **Focus during a passkey wait.** The untitled card is invisible
  (`data-waiting="true"`), but `focusModal()` used to put focus on its Close,
  so a second Enter closed the dialog and abandoned the sign-up. Focus now
  stays on the dialog, and `getModalFocusable()` skips the hidden card's
  controls.
- **Saved account, new name.** `prepareUsernameContinuation` used to send
  every name to login when an account was saved (a signed-out or expired
  one included): "Authentication failed", forever. The saved name is still a
  login with no request, and another existing name is still a login. A new
  name throws `SAVED_ACCOUNT_MISMATCH` ("This browser remembers "x". Forget
  it to create a new account."), and the form then shows Forget saved account
  (`savedAccountMismatch`). Forget keeps the typed name.
- **Reservation across a reload.** `prepareAccount` also writes
  `oa-held-username-registration-v1` to sessionStorage (name, account number,
  init options, `at`; no key material). `takeHeldRegistration` falls back to
  `resumeHeldRegistration()` (fresh master key, same challenge) for 55 s.
  `/auth/register` clears it, because it spends the challenge whatever it
  answers. Holds now count from `getPendingReservedAt()`, not from the
  dismissal.
- **Unconfirmed finish.** A register failure without an answer
  (`isAmbiguousAccountFailure`: abort/timeout, fetch TypeError, 5xx), or
  `SESSION_NOT_ESTABLISHED` (the account was made but no session was kept),
  sets `registrationUnconfirmed`. Try again then looks the name up and runs
  the username unlock if it exists.
- **Errors.** `chat/domain/accountErrors.js` (pure, re-exported by
  accountService) turns browser, proxy and WebAuthn text into plain lines.
  The org's own sentences pass through.
- **Sheets.** A refusal under `SHEET_REFUSED_MS` right after a click on
  Create passkey (`sheetFromClick`) now says the browser didn't open the
  prompt. Registration asks once for PRF when the credential reports
  `prf.enabled` without a value. Closing the dialog calls
  `abortPasskeyCeremony()`.
- **Ticket move.** When the move's redeem fails, `legacyMove` is kept with
  `awaitingRedeem`, so the visible count holds until a retry redeems the saved
  code. A run that only redeems does not dispatch `move-settled` again.
- **Toasts** above the composer move above a full-width bottom sheet
  (`[aria-modal]` spanning ≥ 90% of the width and reaching the bottom). The
  loading toast has `role="status"`.
## 2026-09-30: Compact withdrawal review

- Withdrawal review uses smaller type and spacing, a compact receipt, and ETH
  beside the fiat withdrawal amount. On desktop the form keeps a stable 36rem
  width. Inline top-up details open below the receipt at full width, as in the
  original selected Inline design. The compact form stays unchanged until Add ETH
  is opened; expanded details and small screens retain accessible scrolling.
- Escape-hatch copy reads: “If the server isn’t responding, you can withdraw
  yourself. It takes 1 day to finish.” The duration still comes from the network
  configuration. Address validation, fee readiness and confirmation are unchanged.

## 2026-09-30: Inline withdrawal top-up matches the app theme

- The selected Inline details show the amount, network, full address with the
  existing copy/check icon treatment, and a status row with Check now. All
  colors, fonts and controls use existing OA/zkAPI theme styles.
- The transfer details stay open when funds arrive: the figure changes to
  Available for network fees and the status confirms sufficient ETH only when
  the fresh scoped quote passes readiness. Failed or pending reads retain their
  actual status. The top-up never sends or starts a withdrawal automatically.
- Copy uses the exact address captured at click and reports clipboard failure
  beside the selectable address rather than stretching the icon button.

## 2026-09-30: Withdrawal fees use the selected Receipt layout

- Send ETH withdrawal fees show Needed to start (both steps for escape), minus
  Already available, then a prominent You need to add amount and full-width
  Add [amount] ETH action. The paid-separately/allowance paragraph is removed.
- Loading, funded and error states retain three rows and an action slot. Add ETH
  expands the existing real address/copy/check controls; it never starts a withdrawal.
  Once opened, the address stays visible without a Hide address button.
- Receipt formatting rounds reserve up and balance down to six decimals, then
  derives the displayed top-up from those displayed operands (less than two
  extra micro-ETH). At a fully funded rounding boundary it increases precision
  to avoid showing a false shortfall. Raw quote readiness and authorization are
  unchanged; the transfer instructions use the same amount as the button.

## 2026-09-30: Deposit checks do not imply submission

- The SDK checks the private-vault note even for an unsubmitted quote. That
  status keeps the current preparation step; it must not complete Send the
  deposit. The live modal supplies `pending_deposit.phase` so submitted or
  uncertain recovery stays on the chain step, including during wallet reconnects.
- Submission matching excludes incidental words such as “account that submitted”
  and “No ... was submitted”. A live preflight does not inherit the paused
  deposit step from its prepared quote. Saved, idle recovery still does.
- Address fee failures say “Deposit not sent”, explain the next action, and
  retain the explanation and SDK plan. Their activity is Review deposit funding,
  not Review withdrawal funding. No signing, fee-cap, or retry behavior changes.
- The reported first attempt returning to Deposit has no captured error or
  transaction evidence. The premature chain step is reproduced; the specific
  interruption that required another click remains unconfirmed.

## 2026-09-30: A deposit keeps one page; Send ETH holds its layout while the quote loads

- **One page for a deposit in motion.** `depositInMotion()` (busy, journey
  `deposit`, no note) makes `buildDialogMarkup` render only
  `renderDepositInMotion()`: "Deposit $X", the steps, one action row, and
  the address as a receipt (`renderFundingAccount(owner, { receipt: true })`).
  It is the same page as a saved submitted/awaiting deposit, so when the SDK
  persists `pending_deposit` nothing rearranges; `pageKey()` treats both as
  `deposit-progress`. Before, the Send ETH run showed its status as a loose
  line under the funding rows (the address branch rendered `renderProgress`
  below everything), then jumped to the pending page. A real page change
  fades in (`fadeInPage`) under the height glide.
- **Send ETH steps say what the browser does.** `walletJourney` takes
  `addressFunding`: deposit steps "Prepare funding address" → "Send the
  deposit" → "Waiting for Ethereum confirmation", withdraw "Send your
  withdrawal"; with Send ETH nothing is `waiting` on the person (the browser
  signs), so "confirm in your funding account" is gone. First steps now have
  a detail line too, so the list keeps its height as the current step moves.
  The busy label for a deposit is "Depositing…" unless MetaMask is waiting.
- **Nothing moves while the quote loads.** While a transfer is expected, the
  QR keeps its footprint (`QR_PLACEHOLDER`), Deposit its place
  (`DEPOSIT_PLACEHOLDER`, never `data-funding-next`) and the breakdown its
  row (`BREAKDOWN_PLACEHOLDER`, not a `[data-funding-help]` row). The text
  beside the QR has `min-height: 9.5rem` (8.5rem stacked on phones). The QR
  fades in once when it replaces the placeholder (`revealFundingQr`).
- The return explanation is back inside the row: the header is one line.

## 2026-09-30: Dialog height glides; buffer info; return cue in the header; reload keeps open rows

- **Card resize.** `AccountModal.render()` reads the dialog's height before
  the innerHTML swap and `glideDialogHeight` animates the new dialog from it
  (WAAPI height, 320 ms, the Transitions.dev ease; the scroll area is held at
  `overflow-y: hidden` until it lands). MetaMask ↔ Send ETH, a quote arriving
  or a view change no longer jumps and re-centres the dialog under the pill's
  slide. A render mid-glide starts from the current height. Skipped for the
  first render, equal heights and reduced motion.
- **Optional buffer** has the Settings info button (`settings-info-button`,
  `data-info-toggle`, `data-info-tooltip`) served by the shared
  `setupInfoTooltips` (ChatInput installs it app-wide; the harness/demo call it
  themselves). Escape closes the tooltip before the row and the dialog.
- **Return cue.** `fundingHelp` takes a `description` that stays visible under
  the row header (`aria-describedby` on the toggle). The return row uses it for
  the "This ETH isn't in your private balance…" text only when ETH is at the
  address; with none, the text stays inside the row.
- **Reload.** `returnOpen` joins `help` in the running-modal markers
  (AccountModal and WelcomePanel). `attachFundingHelp` no longer clears a saved
  open row when another kind renders first: after a reload the first render
  shows the address receipt before the quote, which used to drop an open
  breakdown. Open state is by kind, so it can only open its own row;
  `stopFundingFlow` still clears it on close or method change.

## 2026-09-30: Send ETH motion — sliding signer pill, accordion rows, swap icon

- **MetaMask / Send ETH slides.** `.zkapi-segmented` uses the toolbar's
  Transitions.dev "Tabs sliding" timing (`--tabs-dur`, `--tabs-ease`), but the
  pill is a `::before` placed by `data-active`: two equal segments, so nothing
  is measured (the toolbar's `slideTabs` measures offsets, which are 0 while
  the dialog is hidden). The dialog re-renders with innerHTML, so the click
  records `owner.walletMethodSlideFrom`; `playWalletMethodSwitch` draws the new
  control once with `data-from` (no transition), forces style, and removes it
  so the pill travels. It holds background renders for `--tabs-dur` through
  `handleDisclosureMotion`, because address hydration re-renders immediately
  and a fresh control would cut the slide short. The content after the control
  fades in (WAAPI, 240 ms).
- **Transaction breakdown and Return leftover ETH are the `t-acc` accordion**
  (grid rows 0fr → 1fr, blur-fade, chevron flip), like Payment history.
  `fundingHelp` renders both; a closed panel is `inert` (tests use that, not
  `hidden`). Rows open independently: `owner.fundingHelpOpen` (quote/receipt,
  persisted for reload) and `owner.fundingReturnOpen`. Escape closes the row
  holding focus, else the last opened, and only then the dialog. The panel
  has `margin-inline: -4px` with matching body padding so focus rings survive
  the inner `overflow: hidden`; at rest the inner has `filter: none` for crisp
  text. The native `<details>` return (and its capture/restore) is gone.
- **Return ETH to your wallet** (was "Return leftover ETH"). Before a deposit
  the ETH at the address is what was just sent, not leftover, so the row is
  named for what it does, shows "X ETH at this address", says it isn't in the
  private balance (sent but not deposited, or fee left over) and that the
  browser holds it, labels "Your wallet address"
  and "Amount (ETH)" (blank = all), and its button says "Return ETH" — "Send
  ETH" already names the funding method in the switch above.
- **Currency toggle.** Roomier swap arrows (14 px, 6.5 units apart); on a
  person's switch (`owner.currencySwitching`) the arrows make a half turn
  (the icon lands on itself) and the unit blurs in.
- **Copy.** The breakdown has no notes; the rows say it. The custody line
  moved into the return row. The address caption is one sentence, "Send from
  your wallet to this address on <network>" (no separate network tag: the same
  address exists on every EVM network and the app only watches this one); the
  amount label is "Send" again.

## 2026-09-30: Send ETH — copy on the button, one instruction, a short breakdown

- **Copy answers on the button.** The copy control is an icon button whose two
  faces (copy, check) share one grid cell and cross-fade, so its width never
  changes; a visually hidden `role="status"` says "Address copied" and it
  resets after 1.8 s (`owner.addressCopied` keeps the check through a
  re-render). The old "Receiving address copied." line under the field made
  the page jump; only a blocked clipboard still adds a line, and then the
  whole address is selected (`selectAddress`, a DOM Range).
- **The address is never cut off.** It is a read-only `role="textbox"` div
  that wraps on a narrow screen instead of an `<input>` whose tail was hidden
  by an ellipsis at 375 px. People verify the start and the end.
- **One instruction without a paragraph.** The heading label is "Send from
  your wallet", the amount under it, and the caption over the address "To this
  address on <network>". The old "Send ETH on <network> from any wallet; it
  charges its own transfer fee…" note is gone. The wait line adds "Usually
  arrives within a minute of sending." (balance polled at `latest` every 5 s).
- **Transaction breakdown.** `renderFundingProgress` is a thin bar plus a short
  list: Deposit, Network fee (with "about X expected"), Optional buffer, and
  "Already at this address −X". Values are dollars when the price is known,
  with the exact ETH in `title`; exact ETH otherwise. Then one "Amount to
  send" total (ETH rounded up to 1e-6, ≈ USD) and two short notes. The exact
  story stays in the progressbar's `aria-valuetext`. `availableWei: null`
  means an unknown balance: no bar and no credit row, instead of an empty bar.
  The summary line's "Fee allowance" is Network fee + Optional buffer.
- **Return leftover ETH** shows "X ETH here" in its summary, one line of
  context, and "To your wallet" / "ETH" (placeholder "All") side by side
  (stacked under 420 px). Notices now carry `fundingNoticeScope`
  (`address`, `pending`, `return`) so a return or recovery result appears next
  to the control that caused it, not under the address.

## 2026-09-30: Ticket move after login, and tickets that cannot move

- A person who logs in to an existing account (made on another device first) on a browser that still holds old tickets used to leave them behind: `activateAccountScope` parks this browser's wallet in `sync-unclaimed-data` and the move read only the live wallet. `LegacyTicketTransfer` now also moves old-key tickets from that set-aside wallet (`syncService.readUnclaimedTickets()` / `removeUnclaimedTickets()`), after the live ones, with the same order: code saved first, then the tickets dropped from the set-aside wallet. Nothing else in it changes, and logging out brings back what is left.
- Over the allowance, the org answers 409 `LEGACY_TRANSFER_LIMIT` with `remaining`; the client resends the part that fits (`error.remaining`, parsed in `ticketClient`) and reports the rest as `stranded`, with the tickets the org calls `invalid`. `ticketStore.setStrandedTickets()` keeps them held (never spent) but out of `getHeldCount()` and out of `ticketClient.getTicketCount()` / the visible count, so the send preflight no longer says "still being moved" forever and a real shortage reaches the reload path again. One line says it once (`legacy-tickets-stranded`, or appended to the "Moved N tickets" toast; remembered in `localStorage` `oa-legacy-stranded-said` by count). The set is rebuilt by each run (in memory), so a raised allowance moves them on a later page load.
- A code the recovery store already holds is not saved again, so a repeat answer (lost reply, recovered code) never replaces a record that has redemption progress in it.

## 2026-09-30: Switch-day staging preflight

- The staged release combines the ticket-move/free-trial client with the current deployed Private balance UI and upstream deployment documentation. The legacy move event tests install and restore their window dispatcher per test so the shared bundled test runner cannot silently replace the listener.
- Production follow-up: the org can replay a completed transfer after the migration deadline, but the browser currently exits when transfer info reports `enabled: false`. Before closing a production window, add recovery of the exact outstanding transfer request before releasing held old tickets. Do not reopen new transfers merely to recover a lost response. This does not block testing an open future-dated window on staging.

## 2026-09-30: Reload brings the dialog back at once; a click during startup is kept

- After a reload the Private balance dialog waited for `initWalletClient()`,
  i.e. the whole of `zkapiClient.init()` including
  `reconcileBrowserWithdrawalsOnLoad` (late attempts, submission claims,
  `syncWithdrawal`, background withdrawals, expiry history — chain reads
  through MetaMask). With a saved withdrawal that can take many seconds, so
  the dialog looked like it never came back. Restoration now needs only the
  saved wallet: the signer choice (`initWalletMethod`) and the SDK's local
  snapshot (`zkapiClient.config` set by its first refresh, which is
  published before reconciliation). Nothing is sent by restoring.
- `run()` used to return silently while `walletMethodReady === false`, so a
  Continue during startup did nothing and had to be clicked again (once the
  dialog restores early, that window is exactly when people click). The click
  is now kept: the primary shows "Getting ready…" and the action runs once
  `walletReady` resolves. Further clicks are ignored; closing the dialog
  meanwhile abandons it.
- Harness (`?slow=8000`): before, the dialog appeared at 8.2 s and a click at
  0.6 s never ran; after, it appears at ~0.25 s and the one click runs when
  startup ends. `wallet-modal-restore` tests now start from an empty SDK
  (`config: null`), as a fresh page does.

## 2026-09-30: Private balance dialog — one page for work in motion, theme-aligned funding

- **Lost clicks after a reload ("click Continue twice").** Every SDK change
  (price every 60 s, reconcile on focus, withdrawal sync after a reload)
  rebuilt the whole dialog with `innerHTML`. A button replaced between
  pointerdown and pointerup gets no click in Chromium, so the first click after
  a reload was usually eaten. `AccountModal.render()` now (1) skips a render
  whose markup is identical to what is on screen (`renderedMarkup`), keeping
  focus, hover and typed text, and (2) defers any render while a pointer is
  pressed inside the overlay, flushing it after the click. The same rebuild
  also unchecked "I understand…" on the withdraw form; that choice is now
  model state (`withdrawConfirmed`).
- **Same page before and after a reload.** A started withdrawal (busy, or any
  saved `prepared_withdrawal`) renders one layout: amount, "To <destination> ·
  <method>", the steps, one action row, recovery choices under "Other options".
  Only the current step differs: running while busy, `paused` after a reload
  (`positionForPersistedPhase` maps reserving/prepared/retry_exact to a new
  `paused` state, drawn as a marked-but-still step). The action row is the
  primary (Continue in MetaMask, or the phase's check), phase recovery
  (Recover withdrawal / Resubmit / Try again) and **Cancel**: a plan nothing
  has been sent for and that holds no clearance is dropped
  (`cancelPreparedWithdrawal`); anything else only closes the dialog — the
  mutual-close clearance is irreversible, so the saved withdrawal stays and
  this page returns with the dialog. After a submission the button reads
  Close. Escape hatch and Set aside live in the "Other options" disclosure.
  Pending deposits follow the same shape. The visible steps title is gone
  (the dialog title names the work); the list keeps it as its aria-label.
- **Funding UI in the dialog's vocabulary.** The signer choice is a
  two-segment control (the toolbar's OA | zkAPI switch), shown only while
  choosing how to deposit or starting a new withdrawal. The deposit amount is
  the figure (`$ 5.00  USD ⇄`). Send ETH puts the QR beside the amount to send
  (rounded **up** to 0.000001 ETH for typing; the QR and breakdown stay exact
  wei), then the address, then Deposit. Transaction breakdown, Funding address
  and Return leftover ETH are disclosure rows like Payment history — no card
  inside the card. View bodies pass through `walletMethodText`; the method
  control and funding section are inserted afterwards via `literal()` so the
  "MetaMask" segment is never rewritten.
- **No yellow for normal states.** A paused/actionable withdrawal is a quiet
  status line in the System Panel ("Withdrawal paused"), and a neutral pill /
  one line in the balance view with a Continue withdrawal action. Payment
  history records are hairline-separated rows.
- Harness: the dialog renders standalone with mocked SDK modules through an
  import map (no build step), which is how every state above was screenshot
  and click-tested in Chromium, light and night, desktop and 375 px.

## 2026-09-30: Release previous-version accounts and a steady count during the ticket move

- Browsers that used the previous production client keep `account-settings` = `{accountId, credentialId, recoveryConfirmed, updatedAt}` plus the master key. Old accounts are not imported into the new org (different passkey RP ID), so that record stranded people: every username was treated as a login, the org answered 401/404, and the passkey prompt failed before anyone found "start a new account". With the host policy `signIn.releasePreviousVersionAccounts` (commercial sets it), `accountService.init()` forgets such a record before binding it: `isPreviousVersionAccountRecord()` (none of the current-client fields) and no `account-key-bundle-v1`, `sync-account-scope`, or `account-login-pending`. The cleanup is `clearLocalAccount` without the server logout (`resetSavedAccountState()` was extracted for it). Tested against a browser profile written by old prod: all 541 tickets stayed and sign-up then worked normally. The wallet stays unscoped, so the new account adopts it and the move runs.
- Scope order matters. `bootstrapLocalAccountScope()` picks the data scope from `account-settings`; for an old-prod record that is the old account while the persisted sync scope is null, so `assertAccountDataAccess()` fails and the ticket store opens EMPTY for the whole page (IndexedDB still holds the tickets). The release therefore runs before any scope is chosen: `accountService.configure()` installs `syncService.setLocalScopeGate()`, and every bootstrap awaits the once-per-page `releasePreviousVersionAccountIfNeeded()`. A preference read at startup runs before the host configures the gate, so when the release finds the scope already set to the released account it clears it and fires `account_scope_changed(null)` (not awaited: listeners may bootstrap, which waits on the release) so stores reopen under the anonymous scope. A read error on the key bundle / sync scope / pending-login markers keeps the account (never releases on a guess).
- The ticket move now reports its start (`onStart({ tickets })`, count only) and `redeemed`. `ticketClient` dispatches `legacy-tickets-moving`, `legacy-tickets-move-settled`, and `legacy-tickets-moved`; `app.js` shows a loading toast "Moving your N tickets from the previous version…" and then the success toast. A failed redeem settles quietly and the success toast is carried (`unannouncedLegacyMove`) until a later run reports `redeemed`.
- Display only: `getVisibleTicketCount()` holds at `max(count, baseline)` while a move runs, because the old tickets leave before the code is redeemed. Spending, preflight, and the empty-wallet logic still read `getTicketCount()`. The right panel reads the visible count. `movingTickets` in the extension snapshot is the move's count, or the held (previous-key) ticket count before it starts; `primeLegacyTransfer()` fetches the transfer status once per page at startup when the wallet has tickets, so the held count is known before sign-in finishes.

## 2026-09-30: Move tickets from the previous production org

- Tickets signed by the previous org's key are moved once, automatically, after sign-in (`application/legacyTicketTransfer.js`, started by `ticketClient.startLegacyTransferWatcher()` from app init). The org checks them against the previous org's public key and answers with a redeem code; the code is saved to the durable code-recovery store before the old tickets are removed (with tombstones), then redeemed through the normal `TicketCodeRedeemer`. A crash leaves either the old tickets or a saved code, never neither. `recovered_codes` returns codes the same account already received for tickets another tab or device moved.
- While the org advertises the transfer (`GET /api/billing/legacy-transfer`), those tickets are held: they stay in the wallet and count, but `consumeTickets`/`peekTickets` never select them. Send preflight waits (bounded) for a running move and never treats held tickets as a shortage, so no automatic reload can be triggered by them. The org answers a legacy ticket on any spend path with 409 `TICKET_KEY_LEGACY` (never `TICKET_KEY_INVALIDATED`, which would delete them); the client then holds the key and starts the move.
- The POST uses the account-session transport, which only allows `/auth` and `/api/billing`, hence the `/api/billing/...` path. While a move runs, the extension ticket snapshot reports `busy`, so commercial empty-wallet logic does not read the wallet as empty.

## 2026-09-30: Canonical zkAPI domain configuration

- Completed rollout: Sepolia serves core `9452a75` in deployment
  `dpl_F576xsZknHfB3K8ro57ErAQBPgDb`; Mainnet staging serves Commercial
  `0023cd2` / core `04bc8ca` in `dpl_HG2ubVXGmyMQfzuZcc8AU9Vmvkrz`.
  Each preserves its existing UI revision. Both exact application bundle hashes
  and SDK patches are unchanged; only backend configuration and source metadata
  differ. Canonical website acceptance passes 24 Sepolia and 20 Mainnet checks.
- Both new TLS hosts and both legacy hosts pass direct acceptance. Only the
  shared TLS container restarted; all ten network containers and their runtime
  environment hashes remain unchanged. No keys, contracts or database changed.
- Reloading the existing Sepolia browser restored its private balance and
  prepared withdrawal. No signing, withdrawal submission or new inference was
  performed during this hostname migration.
- zkAPI source PR #4, merged at `66874f1`, updates the CLI and default SDK
  profiles too. Saved September 30 Sepolia CLI manifests migrate only from an
  exact prior manifest with the three approved URLs changed; different trust
  pins remain rejected. New Mainnet CLI/SDK defaults also select the fresh
  September 30 vault. Old-deployment wallets remain preserved and rejected,
  requiring their matching historical client/configuration for recovery.

- The `fresh-20260930` profiles now select
  `https://zkapi-mainnet.openanonymity.ai` and
  `https://zkapi-sepolia.openanonymity.ai` for manifest, protocol and indexer
  requests. Generated Vercel rewrites use the same selected profile.
- This is an origin change within the existing September 30 deployments:
  contract addresses, deployment IDs, signing/proof pins and wallet databases
  are unchanged. The funding signer scope remains chain/vault/asset, while
  private-note history remains scoped by deployment ID. Keep the frontend
  hostnames unchanged to retain their IndexedDB state.
- Server TLS and frontend promotion are separate operational steps. The
  [deployment record](ZKAPI_FRESH_DEPLOYMENT_20260930.md) records rollout status;
  the original funded acceptance below remains tied to its tested build.

## 2026-09-30: Repeatable complete local v2 lifecycle acceptance passed

- Run `npm run test:e2e:v2` in `/Users/mingyech/repo/zkapi`. The
  [process guide](https://github.com/OpenAnonymity/zkapi/blob/e8fd95f47a0fc13e86076fb00e6a0ae13bd03ca2/docs/v2-acceptance.md) records the
  successful wrapper run at 18:47 MDT and its 15.355-second runtime scenario.
  It builds actual service binaries/contracts and exercises real server HTTP
  routes, SQLite evidence, indexer, challenger and browser-wallet cryptography.
- The user explicitly requested a mocked provider. The local provider meters
  actual HTTP calls using issued keys; its usage feeds real signed settlement.
  The oracle is also mocked. No live server, existing credentials, public RPC,
  testnet funding or one-day wait is required. Direct local transports bypass
  inherited environment proxies, with a regression covering that boundary.
- The primary note is a real genesis deposit. Two verified settlements create
  the intermediate signed state used for a stale escape; the real daemon
  challenges it, then the latest state receives clearance and closes. Exact
  payout is 999,200 gwei to the user plus 800 gwei to the treasury from a
  1,000,000-gwei deposit. The challenge succeeds before the unchanged 24h deadline.
- Active-lease replay cannot mint another key; corrupted settlement signatures
  fail without losing the pending journal. Recorded receipts, SQLite data and
  hashes support the result. The separately deposited 10,000-gwei tree-change
  fixture remains only on the disposable chain. Test processes are cleaned up.
- This replaces the synthetic prior-state/HTTP-routing limits for this new full
  local run, while the earlier standalone challenger test still covers its
  separate active-unsettled-lease/restart scenarios. Actual provider, deployed
  signer, browser/CLI host persistence and live Sepolia coverage remain separate.
  The reviewer handoff retained locally in Downloads includes the new result.

## 2026-09-30: Clarify Groth16 setup terminology

- The local reviewer handoff and related setup/payment docs describe the repaired
  Groth16 setup as single-party, with no multi-party ceremony. Setup provenance,
  trust assumptions and independent review status are separate from deployment
  use; the wording no longer classifies the setup as restricted to development.
- The reviewer handoff is retained only in Downloads, outside Git, and contains
  only the three crypto sections. This documentation correction changes no keys,
  circuit, deployment, audit status or recorded test result.

## 2026-09-30: Local challenger daemon end-to-end test passed

- [The challenger verification record](ZKAPI_CHALLENGER_CHECK_20260930.md) now
  includes a passing entirely local Anvil run of unmodified `zkapi-challenged`
  and `zkapi-indexerd` from `95b022f`, with real contracts and fresh Groth16 proofs.
  The production processor creates durable SQLite evidence for finalized and
  active-unsettled leases. Both daemon-submitted challenges passed after 2/4
  chain seconds without shortening or waiting out the 24-hour challenge period.
- The active case injects an RPC error before broadcast, restarts the process,
  and checks nonce/calldata preservation. Both cases verify restoration, no
  payout, confirmation-aware checkpoint cleanup and no duplicate attempt after
  completed restart. Provider/oracle responses are local mocks, the earlier
  signed balance is synthetic, and the AWS signer/server HTTP routes are outside
  scope. This does not close live Sepolia challenge acceptance.
- Tests and evidence live under
  `/Users/mingyech/.codex/local-tests/zkapi-challenger-20260930/`; the guide and
  passing result locations are recorded in the verification record. The compiler issue
  below was resolved with the standalone CLT/macOS 15.4 SDK. A cloned dependency
  cache and reduced debug output overcame the host's low disk space. Production
  code and live deployment files remain unchanged.
- The reviewer handoff retained locally in Downloads includes this local
  evidence while preserving the independent crypto/setup and live-test limits.

## 2026-09-30: Challenger timing verified locally and live acceptance still open

- [The challenger check](ZKAPI_CHALLENGER_CHECK_20260930.md) records live Sepolia
  read-only checks and two passing three-test real-Groth16 contract runs. The
  isolated variant challenges immediately with the normal 24-hour deadline;
  only unchallenged finalization needs that wait. This is not a live daemon or
  Sepolia-fork acceptance result.
- Live test preparation stopped when automatic safety review rejected the
  funding-helper subagent. No wallet was created, lease issued, funds transferred
  or transaction submitted. Focused Rust daemon tests did not compile because
  the configured Xcode license remains unaccepted.
- Preflight temporarily returned `native_quote_expired`: the finalized oracle
  round exceeded the 4,500-second age limit while a newer head round awaited
  finality. The quote endpoint recovered to HTTP 200 at 22:58:40 UTC without
  changing settings. The full preflight was not rerun; live challenge coverage
  remains open.

## 2026-09-30: Reviewer update against Rasul's September 22 findings

- The reviewer handoff retained locally in Downloads covers only the three
  main protocol/integration findings, as requested: note binding, historical-root
  challenges and v2 challenge planning/submission. It retains source links,
  recorded regression evidence and design/setup/live-challenge limits. Application
  observations and optional execution modes are omitted. It does not claim a new
  test-suite or funded acceptance run.
- Read-only live checks found Sepolia still on core `856a714` / `IMQNU4JR`, while
  Mainnet staging had advanced to Commercial `497df9b` / core `3e311d5` /
  `PWTAHQVJ`. Both select `fresh-20260930`, SDK `3342c958` and the same note-bound
  circuit. Keep the recorded funded Sepolia acceptance tied to its tested build.
- Current server source removes ordinary inference proxy mode; the September 27
  matrix's proxy repair is historical. Fresh operational/signing keys are not a
  new Groth16 setup. Independent design/setup review, fresh-vault live challenge
  acceptance, Google OAuth retesting and the MetaMask warning remain open.

## 2026-09-30: Fresh zkAPI deployment live with clean browser wallets

- Both canonical sites now use the new Oregon VM with separate fresh Mainnet
  and Sepolia signing keys, finalized vaults, data directories and challengers.
  See the [deployment record](ZKAPI_FRESH_DEPLOYMENT_20260930.md) for exact
  contracts, transaction receipts, image hashes, source revisions and evidence.
- `fresh-20260930` is deployed at `oa-wallet-eth-sepolia.vercel.app` and
  `staging.openanonymity.ai`. Public implementation `856a714` remains the
  Commercial core pin. Commercial main includes the profile and all concurrent
  landing updates through `1d7f850`; normal Git release gates remain enabled.
  Build and proxy generation select the same explicit profile and network.
- Direct checks pass on both services; canonical proxy checks pass 24 Sepolia
  and 20 Mainnet cases. Eight healthchecks pass, and both funded challengers
  advance with no pending work. Existing Sepolia password gating is preserved;
  Mainnet remains ungated. Subsequent funded browser acceptance on Sepolia passed
  deposit, verified GPT-4o-mini inference, settlement, mutual withdrawal and
  reload persistence using the user's existing MetaMask test ETH. The remaining
  balance returned to that account; the browser shows zero private balance and no
  active key. Both transactions and the Closed note/nullifier state are verified
  at a finalized Ethereum checkpoint.
  See the [acceptance record](ZKAPI_FRESH_DEPLOYMENT_20260930.md#funded-sepolia-browser-acceptance)
  for protected evidence and test scope. Mainnet funded activity, escape
  challenges and the encrypted relay were not exercised.
- MetaMask can wrap a vault call through its DelegationManager: inspect the exact
  inner execution and pinned-vault events before treating the outer target as a
  vault mismatch. The SDK confirmed this wrapped deposit successfully; optional
  direct-call fee metadata can be absent. Both wallet confirmations displayed a
  malicious-site warning that the user handled personally; its cause remains
  unresolved, and successful transactions do not establish a false positive.
- Additional acceptance passed **Send Ethereum** with a browser-held signer
  and the relocated CLI with an isolated profile, including finalized refunds,
  public ETH returns, reload/restart recovery and final cleanup. See the
  [extended acceptance record](ZKAPI_FRESH_DEPLOYMENT_20260930.md#additional-send-ethereum-and-cli-acceptance)
  for current completion status and evidence. Browser direct-call receipts
  expose the deposit fee metadata that can be absent for MetaMask's wrapper.
  Public funding return has its own signed journal and waits for finality;
  reload preserves that journal and the browser address. The shared Sepolia
  password must be entered again after reload. A delegated MetaMask recipient
  has account code, so the public-return form requires an exact ETH amount.
- The relocated CLI's embedded Sepolia manifest still selected the September 28
  vault at the tested source revision. The isolated acceptance build replaces
  the Sepolia pins with this deployment; it is not the unchanged installed
  release. [zkapi PR #3](https://github.com/OpenAnonymity/zkapi/pull/3) contains
  the reviewed fix. Existing profiles with different pins must remain rejected and
  available for their original recovery flow, never silently repointed.
- Startup/update commands must use `sudo zkapi-compose mainnet|sepolia ...` on
  the host so the separate project and read-only nginx privacy override are
  always selected. Caddy request objects and nginx request-bearing error logs
  are suppressed; isolated synthetic failures verified no credential/query leak.
- Publicnode stopped serving the original verifier's historical state through
  its free endpoint before both deployment stages completed. Reviewed read-only
  archive wrappers completed exact historical
  receipt-block verification without changing signed transactions or runtime RPC
  pins. Sepolia archive reads require pacing/backoff; retain the operator evidence.
- The user approved a clean reset without old-balance recovery UI. This profile
  bundles the existing SDK with a new network-specific wallet database,
  `zkapi-browser-wallet-fresh-20260930-{network}-v1`. The build verifies the exact
  pinned SDK storage source before changing only its database-name declaration,
  and records the namespace in `build.json`. Installed SDK files stay unchanged.
- Old notes, leases and pending transaction journals remain in their original
  database. They are neither imported nor deleted. The separate funding-address
  store remains keyed by chain, vault and asset, so the fresh vault gets a new
  address scope while old encrypted signer records remain stored. Existing
  origins therefore start fresh without discarding their old local data.
- The previous profile and default SDK builds retain their original storage.
  No recovery route or automatic conversion is added. Restoring an old browser
  wallet would require its matching configuration on the original browser origin;
  a different hostname cannot access that origin's IndexedDB.
- Focused validation passes all 12 build/profile tests, including execution of
  the actual bundled SDK stores to verify independent Mainnet/Sepolia writes and
  preservation of the old note, lease, journal and funding-address record.
  The full local suite passes 1,098 core and 752 payment tests. Independent live
  contract/server/frontend acceptance is recorded in the deployment record. See
  [the profile and storage details](ZKAPI_PAYMENTS.md#september-30-clean-reset-profile).

## 2026-09-30: Command-line daemon moved to zkapi

- The daemon source, installer, packages and client workflows now live under
  [OpenAnonymity/zkapi/zkapi-clientd](https://github.com/OpenAnonymity/zkapi/tree/main/zkapi-clientd). The executables are
  `zkapi-clientd` and its private `zkapi-walletd` helper. The public commands
  remain `config` and `serve`; ticket wallet/import/redemption/inference and
  mode-selection prompts are removed from the moved client.
- Web ticket flows remain unchanged. Live mainnet/Sepolia manifests, contracts,
  org/verifier services, provider URLs and wallet recovery semantics are retained.
  The pinned historical Rust helper is prepared separately; current operator
  source and proving keys are not modified by the move.
- The new subdirectory README contains the mainnet install/config/serve quick
  start. Packaging and privacy detail live in its docs. Existing funded zkAPI
  profiles are reused safely; no wallet is migrated or spent by this change.
- The prior daemon history below and its linked validation records refer to
  the final pre-migration OA Chat commit, rather than claiming old acceptance
  results for the renamed client. Old release assets remain available for recovery.
- Migration validation in the destination passes the full Go race suite, vet,
  Linux cross-build, native Darwin Go/Rust bundle build and isolated native
  install/reinstall, plus installer/package/source-preparation regressions and
  fresh adversarial review. User wallet state and running processes are untouched.

## 2026-09-30: Guided withdrawal with automatic gas funding

- `config --menu` now shows a compact network banner; `config --status` keeps
  the full saved settings. Withdrawal hides temporary-runtime startup chatter
  and uses a dedicated guided flow instead of chaining verbose legacy commands.
- A new withdrawal asks for the destination once. A saved reservation keeps its
  destination. The concise summary shows the full private payout and destination;
  when gas is insufficient, the deposit-style local terminal QR shows only the
  ETH fee top-up to the local signing address. It waits automatically, updates
  receiving balance/shortfall, and asks Enter to withdraw once funded. It
  refreshes quotes after Enter. Normal fee changes within the displayed buffer
  do not repeat the QR or full quote dump; partial incoming funds update the
  QR's remaining payment so scanning it does not ask for the original top-up.
- Quote refresh keeps chain/deployment/contract/address/note/destination/amount/
  clearance binding/nonce/retry hash fixed. The amount is frozen at the first
  successful quote, after any preceding inference settlement. Fee ceilings and
  balance are checked again after terminal input; an increase beyond consent
  or renewed funding shortage requires another Enter. The optional buffer never
  blocks a sufficiently funded withdrawal.
- Signed pending withdrawals resume the existing hash without another approval;
  ambiguous approval replies inspect durable state before recovery. A revert
  never automatically authorizes another transaction. Explicit recovery can
  select a fresh reviewed retry of the exact failed hash or confirm a matching
  independently submitted payout. Public ETH return is unchanged.
- Shared payment QR validation now accepts native withdrawals with zero public
  principal (including closing a zero-balance private note) and fee-only totals.
  It still validates the pinned deployment, recipient, exact quantities, and
  fee/shortfall arithmetic before showing payment instructions. Neither private
  note binding nor withdrawal destination enters the fee QR.
- Validation: full daemon race tests, `go vet ./...`, Linux amd64 build, and
  focused guided-withdrawal race tests passed. Fresh adversarial review approved
  the final diff, including partial-payment QR updates and recovery boundaries.
  No live wallet transaction is part of this UX change.

## 2026-09-30: CLI inference and settled-session activity

- Current source hides routine zkAPI companion startup, readiness, retry, and
  pending-settlement chatter during `serve`. HTTP activity logs are limited to
  `/v1/models` and `/v1/chat/completions`; health and admin requests stay quiet.
  Configuration errors, fatal process failures, and verification warnings stay
  visible. Status/recovery retries do not imply automatic process restart: if
  the companion exits, the daemon still fails, and any restart belongs to an
  external service manager.
- Normal zkAPI activity shows a locally numbered OpenRouter key session starting
  and ending. The end comes from a verified, applied signed settlement and
  includes its actual charge and resulting private balance, converted from
  integer gwei to exact ETH text. Cost applies to the whole key session, which
  may include several requests. The configured reuse deadline (60 seconds by
  default) does not end the protocol lease or settle its cost; an end report
  can arrive minutes after the final response. No usage estimate or spending
  cap substitutes for a settled charge.
- The matching updated Rust companion exposes authenticated loopback
  `/oa/v1/session-events` (`version: 1`, status capability
  `session_events_version: 1`) with at most 128 typed events in memory. Go polls
  every five seconds with a three-second timeout. Raw keys,
  remote identifiers, wallet secrets, proofs, prompts, and responses stay out
  of terminal reports. This feed is not a durable ledger: restart clears its
  history, although recovery can emit an end for a session begun before that
  restart; an unmatched end is labeled `Previous zkAPI OpenRouter key session`.
  Buffer gaps produce a fixed warning before showing retained events. Twelve
  consecutive failed polls (about a minute) produce one fixed reporting warning
  directing the user to `oa-chat config` and matched binaries; a successful read
  resets that count. No cost is fabricated. Ship both binaries together for the
  new output.
- User authorization explicitly includes showing cost and private balance.
  Those financial amounts may consequently persist in redirected stdout,
  Homebrew logs, or systemd journals; the daemon itself creates no log files.
  The [privacy model](PRIVACY_MODEL.md#local-api-clients),
  [CLI activity guide](https://github.com/OpenAnonymity/oa-chat/blob/de53408c20b101d1c1597730a3f065980b3e9c37/daemon/README.md#foreground-activity-and-logs), and
  [zkAPI details](https://github.com/OpenAnonymity/oa-chat/blob/de53408c20b101d1c1597730a3f065980b3e9c37/daemon/docs/CLI_ZKAPI.md#terminal-session-activity) describe
  these boundaries. No public release is implied; published `0.4.2` and earlier
  local builds do not include the updated session-event companion.
- Validation: full daemon `go test -race ./...`, `go vet ./...`, Linux amd64
  cross-build, all 51 companion library tests, and native companion release
  build pass. Tests cover real signed wallet recovery (zero/nonzero charges,
  invalid signature/hash/identity rejection, concurrent exactly-once events),
  authentication/Origin rejection, exact amount formatting, retained-history
  gaps, restart recovery, silent transient failures, sustained reporting errors,
  and inference-only HTTP logging with streaming preserved. Native companion
  smoke checks in isolated empty state verify the feed and new process IDs
  across restarts. Exact pinned-source/patch verification and a fresh adversarial
  review pass. No live inference, external services, or funds were used.

## 2026-09-30: Bounded CLI key reuse for nearby inference requests

- User-approved source behavior now reuses an acquired anonymous OpenRouter key
  for a fixed 60-second window in both ticket and zkAPI modes. The top-level
  `config.json` field `key_reuse_window_seconds` accepts integers from 0 to 300;
  omission defaults to 60 for existing profiles too, and 0 restores fresh access
  for every call. Stop and restart the service after changing it.
  `config --key-reuse-window-seconds N` also saves it, and `config --status` shows
  the active saved setting without another setup question. The window starts on credential acquisition, never
  slides, and ends at earlier credential expiry. Eligibility is checked at use,
  so queued time counts against the deadline.
- Each request still loads current model policy. Reuse requires the same exact
  ticket-price tier for tickets, or the same reviewed coarse USD bucket for
  zkAPI. One key's original aggregate cap is shared across all reused calls; it
  is not a new per-call allowance. Tickets can use a key concurrently, while
  zkAPI keeps the full-response serial queue. Expiry, changed tier/bucket, or a
  discarded key requires fresh access; zkAPI still waits for prior settlement,
  potentially minutes. Reuse does not change deployed protocol accounting.
- The provider can link all requests using a key, including unrelated chats and
  local clients because the OpenAI API has no trusted conversation boundary.
  This explicitly supersedes the older per-call fresh-key guarantee in the
  earlier queueing entry below. Set the value to 0 for separate keys per call;
  direct HTTPS still exposes source IP. Prompts remain outside OA infrastructure.
- Cache and verification result stay in Go memory only. The companion still
  durably hands each lease to Go once, and restarting cannot recover/rehand a
  cached key. Provider HTTP errors, transport/read errors, cancellation, and
  prematurely closed responses invalidate the key for future requests without
  automatically replaying inference. Successful HTTP-200 bodies/SSE are opaque
  passthrough; embedded application-error events are not parsed for invalidation.
  Refused verification never becomes reusable access.
- These source changes postdate published `0.4.2` and the earlier local
  `0.4.3-dev.c7a51a2` build. They require an updated binary; no published release
  is implied. Historical release/live-run evidence below remains unchanged.
  See [key reuse configuration](https://github.com/OpenAnonymity/oa-chat/blob/de53408c20b101d1c1597730a3f065980b3e9c37/daemon/README.md#ephemeral-key-reuse) and
  [privacy boundaries](PRIVACY_MODEL.md#local-api-clients).
- Validation: the full daemon `go test -race ./...` suite, `go vet ./...`,
  and Linux amd64 cross-build pass. Focused race checks also pass after the
  final config-null rejection and response-close cleanup changes. A real
  loopback HTTP fixture verifies overlapping streamed chat/title requests
  share one key when enabled, and still queue through fresh-key settlement
  when disabled. Other regressions cover fixed expiry, live policy/tier
  changes, concurrent ticket acquisition, cancellation, failed responses,
  restart isolation, and missing/zero/invalid configuration values. Fresh
  adversarial review approved the final diff. No live inference or wallet
  transaction was performed for this change.

## 2026-09-30: Simplify local CLI access and queue zkAPI requests

- Current source uses `oa-chat` in runtime instructions and hides actual binary,
  configuration, and companion paths from normal status/readiness output.
  Profile selection still honors the existing environment/global directory
  setting; hiding paths does not move files or create a new wallet.
- Inference defaults to no API key on the existing loopback-only listener
  (`127.0.0.1:8787`). Missing `require_api_key` also means false for older
  profiles. `config --require-api-key` opts in and
  `config --require-api-key=false` disables it. Clients can leave the key blank;
  a placeholder works when their UI requires a value. The generated local key
  remains available through `config --api-key` and still authenticates admin
  status; wallet management requires the separate owner credential as well.
  Origin/Host guards and the numeric loopback listener restriction remain.
- Concurrent zkAPI inference requests wait one at a time. Known pending lease
  settlement delays the next key acquisition instead of rejecting routine
  overlap, including Open WebUI title and other background tasks. Each request
  still receives a fresh, single-use provider key; no inference is replayed or
  shared across calls. Cancellation stops a queued wait. The queue does not
  change signed settlement, actual-usage accounting, or protocol lease lifetime.
  The 30-minute request context includes queueing and settlement; HTTP admission
  permits configured concurrency plus 64 pending requests, then rejects overload.
  `serve` accepts an existing note awaiting inference settlement even if the
  available balance is temporarily zero, announcing that new requests will wait.
  Missing notes and withdrawal reservations still block startup.
- Open WebUI's official FAQ confirms one message can produce extra task calls.
  Its current total client timeout defaults to no limit and streaming idle cap
  is unset. Configured limits must allow for queueing plus inference, possibly
  minutes per earlier lease. Optional background-task disabling or a separate
  local task model reduces delay and spending; it is not required to handle
  concurrent calls. See the [connection guide](https://github.com/OpenAnonymity/oa-chat/blob/de53408c20b101d1c1597730a3f065980b3e9c37/daemon/README.md#connect-open-webui)
  for source links and container reachability constraints.
- These source changes postdate published `0.4.2`; no prerelease is part of this
  change. Earlier release and live-test entries remain evidence of their named
  versions. No live Mainnet inference or wallet transaction is needed for this
  change.
- Validation: the full daemon `go test -race ./...` suite and `go vet ./...`
  pass, as does the Linux amd64 cross-build. A real loopback HTTP integration
  test sends a streamed chat and overlapping title request without real API
  credentials, waits through a fixture `lease_pending` response, and verifies
  fresh keys and successful responses. Other regressions cover concurrent
  bursts, stream lifetime, queued disconnects, settlement cancellation, changed
  model policy, non-retryable failures, admin auth, loopback/Host guards, and
  hidden paths. All services in these tests are fixtures; no live funds were used.

## 2026-09-30: Wait for CLI funding before asking to deposit

- Current source replaces the initial automatic-deposit yes/no question with
  immediate polling. After the USD amount prompt ($20 on Enter), configuration
  displays the fixed ETH principal, fee quote, receiving address and balance,
  and terminal payment QR. It checks every five seconds and shows balance and
  shortfall updates as funds arrive. Changed payment amounts refresh the payment
  instructions and QR; the saved deposit's fixed principal is preserved.
- Once the receiving address has enough ETH for the principal and required fees,
  configuration shows the current principal and maximum fee, then asks the user
  to press Enter to continue with the deposit. `cancel` or Ctrl+C stops without
  discarding progress. Waiting and amount entry do not authorize a transaction;
  Enter authorizes only the displayed operation and fee ceiling. The optional
  recommended fee buffer does not prevent continuation when required funds are
  already present.
- The CLI requotes after Enter and before signing. If funds become insufficient,
  it resumes waiting and requires Enter again after funding. A higher fee ceiling
  requires fresh consent only when sufficiently funded. Unsigned restarts follow
  this same flow; signed recovery retains the original transaction and nonce.
  Confirmation reads the controlling terminal, never piped installer text.
- Mainnet/direct defaults, model-independent wallet checks, network separation,
  Sepolia authentication, and `serve` readiness behavior are unchanged. These
  source changes postdate published `0.4.2`; no release is part of this change.
  Earlier entries below remain historical validation for their named versions.
  See the [current funding walkthrough](https://github.com/OpenAnonymity/oa-chat/blob/de53408c20b101d1c1597730a3f065980b3e9c37/daemon/docs/CLI_ZKAPI.md#guided-first-time-setup).
- Validation: the complete daemon `go test -race ./...` suite and `go vet ./...`
  pass. Funding regressions cover partial transfers, balance/QR updates without
  consent, fresh quotes after Enter, fee increases, insufficient balances after
  Enter, cancellation, and saved transaction recovery. Real PTY tests verify
  that piped or queued Enter cannot authorize a deposit, while fresh Enter,
  cancellation, EOF, Ctrl+C, and timeout behave correctly. Linux amd64
  cross-build passes. All funding tests use fixtures; no funds were spent.

## 2026-09-30: CLI deposits and startup are independent of models

- Current source removes model discovery, model-specific balance messages, and
  the lowest-model-cap prerequisite from zkAPI configuration and `serve`
  startup. Configuration checks the companion, wallet presence, private ETH
  balance, pending settlement, and withdrawal state. A positive available
  private balance is sufficient to finish setup; it does not promise that every
  model can be used. Each inference request still checks the selected model's
  current cap before acquiring access.
- A new deposit asks for a positive USD amount, with $20 on Enter, without a
  model-specific minimum. The payment quote, terminal QR, explicit principal and
  fee consent, and existing signed/unsigned deposit recovery bounds are unchanged.
  Saved deposits retain their fixed ETH principal. An active note still cannot
  be topped up in place.
- Model-policy availability can no longer prevent depositing or starting an
  otherwise configured wallet. Model metadata and budget checks remain in model
  listing and inference, where they apply to the user's actual selection. Setup
  does not acquire a key or send a test inference.
- The hidden legacy `start --model` option remains accepted for compatibility
  but prints that it does not affect funding. Public `config` has no model option.
- Full Go race tests and vet passed, including per-request budget enforcement.
  Regression tests accept small positive deposits/balances, reject empty wallets,
  assert reservation-specific recovery errors, and exclude model affordability
  messages from deposit setup. Focused race tests passed after review tightened
  the reservation fixtures; fresh adversarial review approved the final diff.
- This source adjustment postdates published `0.4.2`; no new release is part of
  this change. The release and validation entries below remain evidence of those
  earlier versions. See the [CLI guide](https://github.com/OpenAnonymity/oa-chat/blob/de53408c20b101d1c1597730a3f065980b3e9c37/daemon/README.md#configure-or-edit-a-profile)
  and [funding walkthrough](https://github.com/OpenAnonymity/oa-chat/blob/de53408c20b101d1c1597730a3f065980b3e9c37/daemon/docs/CLI_ZKAPI.md#guided-first-time-setup).

## 2026-09-30: CLI 0.4.2 prerelease published

- [0.4.2 is published](https://github.com/OpenAnonymity/oa-chat/releases/tag/daemon-v0.4.2)
  from main commit `df49050cad09185b4c8e0a508f2cb35da53629e2`. The one-command
  install/update instructions now target it. It includes Mainnet/direct defaults,
  the USD deposit prompt with $20 on Enter, local terminal payment QR codes,
  and `config --edit` / `config --menu`. Sepolia password support remains included.
- All four native builds, assembly, and four package jobs passed in
  [the release workflow](https://github.com/OpenAnonymity/oa-chat/actions/runs/36667288953).
  All 21 assembled checksums and all 12 public downloads were verified. Every
  native archive has the clean tagged source, matching companion/protocol pins
  and patches, and the new QR dependency's license. The installer matches its
  version-pinned source; publication is a prerelease, without the latest flag.
- The native macOS ARM64 bundle passed install, upgrade from 0.4.1, and reinstall.
  The public HTTPS installer repeated that upgrade/reinstall while preserving
  private configuration bytes, permissions, and previous bundles. The default
  user installation was not changed.
- The release binary passed live Mainnet quote checks for Enter selecting $20
  and a custom $12.50. Independent QR decoding recovered each exact live payment
  URI. Both consent prompts were declined; no funds were spent or inference
  sent. All owned services stopped, and isolated private profiles were retained.
  See the [sanitized release evidence](https://github.com/OpenAnonymity/oa-chat/blob/de53408c20b101d1c1597730a3f065980b3e9c37/daemon/packaging/validation/daemon-0.4.2-release-20260930.json).

## 2026-09-29: Ask for the CLI deposit amount with a $20 default

- Plain `oa-chat config` now asks how much to deposit in USD before preparing a
  new deposit. Pressing Enter selects $20. It then shows the ETH payment address,
  amount, and locally generated terminal QR before the separate transaction
  consent prompt. New profiles still default to zkAPI on Mainnet with direct HTTPS.
- `config --usd AMOUNT` skips the amount prompt for a new deposit. Existing
  unsigned deposits resume their saved fixed ETH principal without asking for
  another amount or repricing it; signed deposits recover the original transaction.
  Ready wallets are only checked for readiness. This supersedes the automatic
  amount selection described in the earlier entry below; its validation records
  remain evidence for that earlier revision.
- Validation: CLI command-package race tests and vet passed. Prompt tests cover
  Enter accepting $20, custom amounts, invalid and below-cap input retries,
  ended input before quoting, and payment display after amount selection.
  Existing consent and recovery tests passed; fresh adversarial review approved.
- No release was published at the time of this adjustment; it is included in
  the 0.4.2 release above. See the [current CLI guide](https://github.com/OpenAnonymity/oa-chat/blob/de53408c20b101d1c1597730a3f065980b3e9c37/daemon/README.md#configure-or-edit-a-profile)
  and [funding walkthrough](https://github.com/OpenAnonymity/oa-chat/blob/de53408c20b101d1c1597730a3f065980b3e9c37/daemon/docs/CLI_ZKAPI.md#guided-first-time-setup).

## 2026-09-29: CLI defaults go directly to a $20 ETH payment

- In current source, plain `oa-chat config` shows status and immediately checks
  setup. Missing profiles use zkAPI, Mainnet, and direct HTTPS without initial
  mode/network questions. Existing profiles retain their saved mode, network,
  relay, listener, credentials, and wallet files. They no longer require a menu
  answer to check readiness. A ready private note is checked without preparing
  another deposit.
- `config --edit` opens the settings editor; `config --menu` opens the existing
  setup/tickets/withdraw/return/api-key menu, with a password action for Sepolia.
  `--backend`, `--network`, and the other settings flags remain available.
  `config --usd AMOUNT` chooses a USD
  principal for a new deposit only. Its default is $20 and it is not persisted
  as configuration. Saved unsigned deposits retain their fixed ETH principal;
  signed deposits recover the original transaction. Rerunning with `--usd`
  cannot reprice either kind of saved deposit.
- When funding is needed, setup obtains the default quote and displays the
  funding address, ETH payment amount, fees, and terminal QR before its first
  deposit-consent question. The recommended top-up covers the principal, fee
  allowance, and fee buffer after subtracting existing address ETH. The QR uses
  an Ethereum payment URI containing only the public address, chain ID, and
  exact recommended top-up in wei. It is encoded locally, with no external QR
  service or private wallet material. No QR is needed when existing ETH covers
  the payment. Text payment instructions remain available.
- Automatic quoting does not authorize a transaction. Setup still requires
  explicit approval of the fixed principal and maximum fee, then waits for
  funds and finalized activation under the existing consent/recovery bounds.
  Sepolia still validates its password before companion startup or funding;
  a missing/rejected password prompts with input hidden. The password menu
  action remains available without starting funding.
  `serve` remains noninteractive and directs missing prerequisites to `config`.
- Validation before integrating the 0.4.1 authentication update: full Go race
  tests, vet, and focused configuration/QR race tests passed. An independent QR
  decoder recovered the exact Mainnet and Sepolia payment URIs from rendered
  terminal half blocks. A source-built CLI
  with the unchanged 0.4.0 companion created a private Mainnet/direct profile
  and displayed a live $20 quote and QR without setup questions before consent.
  The test used isolated ports after finding another service on the default
  API port. Consent was canceled, no transaction was signed or broadcast, and
  owned processes stopped. Independent adversarial review approved the diff.
- After integration with the 0.4.1 authentication update, the full race suite,
  vet, and independent integration review passed again. The source-built CLI
  with the verified public 0.4.1 companion displayed a refreshed quote and QR
  for the same saved $20 Mainnet deposit, preserving its fixed principal.
  Consent was again canceled and owned services stopped. Password-menu tests
  cover the production dispatch path; the password refusal test uses an
  ephemeral test port so another local daemon cannot mask its assertion.
- These changes originally postdated published 0.4.1 and are included in the
  0.4.2 release above. Sepolia password support is preserved.
  The 0.4.0 and 0.4.1 release evidence
  below remains historical evidence for those bundles. See the [current CLI guide](https://github.com/OpenAnonymity/oa-chat/blob/de53408c20b101d1c1597730a3f065980b3e9c37/daemon/README.md#configure-or-edit-a-profile)
  and [funding details](https://github.com/OpenAnonymity/oa-chat/blob/de53408c20b101d1c1597730a3f065980b3e9c37/daemon/docs/CLI_ZKAPI.md#guided-first-time-setup).

## 2026-09-29: Sepolia password focus after wallet rerenders

- The wallet's busy and completion renders replace its Enter/Change Sepolia
  password button. The password action now restores keyboard focus to the
  current replacement button after completion or dismissal; capturing the old
  node inside the password dialog left focus on the page after Escape. Closing
  the underlying wallet view suppresses that restoration. Regression tests
  replace both trigger nodes and cover accepted, canceled and closed outcomes.
- Later fee/balance callbacks also replace the button. Wallet view capture now
  preserves a focused password trigger through those renders. It does not
  reclaim focus after the user moves elsewhere, retain password input data, or
  focus a closed view. Tests cover multiple later refreshes and nested dialogs.

## 2026-09-29: Shared-password access for Sepolia

- Sepolia can require a single shared service password in the ZKAPI server's
  private `ZKAPI_TESTNET_PASSWORD` environment. The server checks it before
  parsing service requests, proofs, recovery reads, or lease issuance; valid
  note proofs are still required afterward. Public health advertises the gate;
  `GET /v2/auth` validates it without requesting a key or spending funds.
- The browser prompts before Send/funding and keeps the password only in memory.
  Wallet controls allow entering/changing it. Canceled authentication cannot
  trigger a funding or inference operation. A rejected service request clears
  access and is never replayed automatically. The password is excluded from
  storage, account sync, wallet snapshots, and activity logs.
- CLI configuration asks through a hidden controlling-terminal prompt before
  funding. `sepolia-password` is an owner-only file alongside private config;
  `OA_ZKAPI_TESTNET_PASSWORD` / `OA_ZKAPI_TESTNET_PASSWORD_FILE` override it.
  The Sepolia `config --menu` password action validates and saves a replacement
  without starting a daemon or entering funding; `config --status` stays offline.
  `serve` never prompts and rejects missing/invalid access before companion or
  funding work. Restart after changing a credential. Native bridge version 4
  requires the matching binary pair so an older companion cannot omit auth.
- The browser SDK sends the header only to its configured Sepolia `/v2/` API;
  the native companion scopes it to the pinned Sepolia protocol server.
  Neither sends it to RPC, indexer, provider, org or verifier. Redirects are
  disabled on authenticated requests. Mainnet ignores client password settings
  and the server refuses an accidentally configured Mainnet testnet password.
- Deployment preserves the native vault, note database, signing keys and proof
  assets. This gate does not restrict public Ethereum contracts or revoke a
  previously issued provider key. See [the privacy model](PRIVACY_MODEL.md)
  [browser access details](SEPOLIA_AUTH.md), and
  [CLI access instructions](https://github.com/OpenAnonymity/oa-chat/blob/de53408c20b101d1c1597730a3f065980b3e9c37/daemon/docs/CLI_ZKAPI.md).
- Browser SDK auth is backported onto the deployed `cf56d67` SDK, now pinned
  at `3342c95` (including the password-dialog note-identity guard).
  The current backend also includes the auth implementation. The host does not
  adopt the backend main branch's unrelated native-only SDK interface removals.
  The later browser recovery patch is retargeted to that exact auth revision
  and retains its source-hash checks. Its withdrawal replacement preserves the
  mutual-only auth preflight while binding the expected recovery operation;
  unilateral escape does not acquire an extra credential prerequisite.
  Both SDK source branches reject a note changed, removed or created during
  password entry before withdrawal preparation begins. The locked recovery
  check protects the later wallet/settlement waits as well.
- Validation: 1,097 core + 752 payment tests, 318 patched stable-SDK tests, the full
  Rust backend workspace, Go race/vet, native auth/companion tests, both network
  production builds and a macOS ARM64 install/reinstall passed. A browser
  fixture verified wrong-password feedback, successful submit, Escape and focus
  restoration. Fresh adversarial review fixed independent waiter cancellation,
  password recovery during pending transactions, unilateral escape access, and
  note replacement during the password dialog.
- The existing Sepolia server and web deployment now enforce the password.
  Both direct-origin and same-origin proxy acceptance passed all 16 checks;
  real CLI/native-companion authentication and a read-only quote also passed.
  Only server/gateway containers were replaced, preserving the custom database
  filename and all native deployment pins. Mainnet is unchanged. See the
  [rollout and rollback record](SEPOLIA_AUTH_DEPLOYMENT_20260929.md).
- [CLI 0.4.1 is published](https://github.com/OpenAnonymity/oa-chat/releases/tag/daemon-v0.4.1)
  from `96c08c6e6ed68adac250c68048e86b985e2c4020`. All four native builds,
  release assembly and all four package checks passed. All twelve public assets
  match the verified CI bytes; the public macOS ARM64 installer and reinstall
  preserved private state, modes and the previous bundle. See the
  [release record](https://github.com/OpenAnonymity/oa-chat/blob/de53408c20b101d1c1597730a3f065980b3e9c37/daemon/packaging/validation/daemon-0.4.1-release-20260929.json).

## 2026-09-29: CLI configuration and serving are separate commands

- The public command surface is `oa-chat config` and `oa-chat serve`. Configuration
  shows a credential-free summary and either creates a missing private profile or
  offers check/edit/tickets/withdraw/return/api-key/quit for an existing profile.
  New configuration prompts for ticket or zkAPI; only zkAPI asks for a network,
  defaulting to Mainnet with Sepolia available. `config --status` shows saved
  settings without network requests; `config --api-key` explicitly prints the
  local inference credential. Older command entry points remain hidden for
  compatibility; current help and setup guidance advertise the two commands.
- Editing changes the saved mode, network, listener, and optional relay. Flags
  also select companion/proof paths. Updates retain all credentials and wallet
  files, use an owner-only daemon lock and atomic synced replacement, and reject
  concurrent editors or edits while serving. Startup rechecks the complete saved
  snapshot after locking, independently of an explicit runtime backend override.
  Mainnet/Sepolia funding and note directories were already separate; switching
  networks selects that network's existing state and never migrates funds.
- Config uses a temporary authenticated API/companion for guided funding and
  recovery, then stops only the processes it owns before returning. It may attach
  to a matching running daemon without stopping it. Ticket additions can be made
  even with a nonempty wallet, and ticket readiness under a saved zkAPI default
  prints `serve --backend ticket` rather than claiming the saved mode is ready.
- Serve performs noninteractive readiness checks and directs missing setup to
  `oa-chat config`. It never prompts, imports tickets, prepares a payment, or
  authorizes one. Readiness uses the lowest available model cap; inference still
  enforces each request's selected model cap. Setup reads the controlling terminal
  for consent and preserves fixed-deposit/fee ceilings and signed recovery.
  Withdrawal and public ETH return are menu actions, with quote review and
  explicit consent; signed recovery retains the saved transaction. Public payment
  prompts do not expose legacy command syntax.
- Installer `--setup` now runs config and exits after readiness. Normal installation
  remains separate, followed by config and then serve. At this stage the
  instructions targeted 0.4.1, including Sepolia password support. Package tests check the public
  empty-wallet refusal and service stop behavior without funding fixtures or
  requiring production network access.
- [0.4.0 is published](https://github.com/OpenAnonymity/oa-chat/releases/tag/daemon-v0.4.0)
  from `d89ecf8d160cb2c5f234254280df6d3c1d64134f`. All ten release CI jobs passed;
  the four native bundles and all twelve uploaded assets were verified. The public
  installer upgraded 0.3.2 while preserving configuration bytes, private modes,
  and the previous bundle. Native create/edit/cancel checks passed. Separately
  invoked public config selected Mainnet by default and displayed a live funding
  quote; approval was canceled. Unfunded serve then exited with config guidance.
- Live Sepolia inference is **not** a 0.4.0 validation claim. The protocol deployment
  enabled a password gate during testing; public `/v2/billing/quote` returned
  HTTP 401 `testnet_password_required`. This companion predates that authentication
  support. Its generic invalid/stale/finalized-oracle quote error masks upstream
  non-2xx responses and does not establish oracle staleness. A matched auth-capable
  client/companion update is required; waiting for finality alone cannot fix 401.
  No new transaction or inference was sent. See the
  [release record](https://github.com/OpenAnonymity/oa-chat/blob/de53408c20b101d1c1597730a3f065980b3e9c37/daemon/packaging/validation/daemon-0.4.0-release-20260929.json)
  and [validation details](https://github.com/OpenAnonymity/oa-chat/blob/de53408c20b101d1c1597730a3f065980b3e9c37/daemon/docs/CLI_PACKAGING.md#published-040-configserve-validation-2026-09-29).

## 2026-09-29: Browser funding and withdrawal recovery audit

- [Recovery review](ZKAPI_RECOVERY_REVIEW.md) records the interruption matrix,
  fixes and remaining limits for MetaMask, Send Ethereum and withdrawals.
- SDK compatibility patch `wallet-recovery-v1` preserves the exact private-note
  operation after uncertain MetaMask submission and canceled retries, including
  already-saved affected records. Interrupted replacement prompts retain their
  original hash/nonce and can recover for another explicit same-nonce attempt.
  Withdrawal preparation checks its original note under the SDK lock before
  reservation so a newer note cannot inherit an old delayed wallet callback.
  Installation, development, tests and enabled builds verify exact source hashes;
  `build.json` records the patch digest alongside the pinned SDK revision. Review
  or remove the patch when changing that revision.
- Withdrawal startup restores `reserving`, unknown background outcomes and
  unresolved background claims even without sessionStorage. A stale Welcome
  marker cannot mask them. Prepared mutual withdrawal can explicitly select
  escape only when the exact local journal has never entered submission; the
  choice stays bound to its operation/destination and is revalidated under
  the SDK lock during preparation and submission claim. Cancellation also
  preserves any earlier ambiguous escape attempt. Changed-root proof regeneration
  retains recovery history in both reservation and completed-plan writes, while
  discarding stale proof inputs. Reload defaults to the durable mode. Escape
  still needs valid proof/tree/RPC services and the contract's challenge window.
- Confirmed address deposits stop their quote controller and clear the optional
  host amount intent in the background with compare-and-swap. Cleanup failure
  cannot change the confirmed outcome or erase another tab's newer draft.
- Public ETH returns now save their canonical confirmed/reverted outcome in the
  same encrypted journal transaction that releases the pending slot. The Return
  leftover ETH disclosure retains it after reload. Post-transaction display
  refresh failure does not report payment failure. Another return is disabled
  while a signed transaction remains pending.
- Signed address recovery still replays identical bytes. There is no fee bump or
  cancel path; high fees can require waiting, now stated in the UI. Clearing site
  data or losing the browser profile still loses local custody; account sync
  does not restore it. These are accepted scope limits, not solved by reload.
- Validation: 1,096 core and 736 payment tests pass; all 305 patched SDK
  tests pass, including local EVM transaction tests. Mainnet and Sepolia
  production builds succeed. Local browser verification covers MetaMask amount
  restoration and Send Ethereum address/amount/disclosure restoration after
  reload. A failed network read withheld Deposit with an unavailable estimate;
  the 390px layout had no horizontal overflow or page errors. No live funded
  MetaMask transaction, public-chain transfer or deployment was performed.
  Fresh independent final-diff review approved after its cross-tab and proof
  regeneration findings were fixed. That review passed 333 focused tests and
  verified installed SDK hashes against the patch and reconstructed pristine
  sources. Regressions for the last finding were also verified to fail when
  only that fix was reversed.

## 2026-09-29: Separate CLI installation and guided first-time setup

- The recommended flow is installation/update first, then `oa-chat start` for
  setup and readiness. The optional installer `--setup` flag remains available.
- New guided setup now offers Mainnet as the default, matching `init` and the
  shared configuration default; Sepolia is an option in the prompt or through
  `--network sepolia`. Existing profiles keep their saved network. The prior
  Sepolia default was a testing convenience, not the intended product default.
- Setup still creates missing configuration in the default private directory,
  checks the wallet, asks for funding when needed, displays the address, waits
  for ETH, deposits within the approved fee ceiling, and waits for finality.
  Separating installation does not add manual funding or initialization steps.
- Current instructions target `daemon-v0.3.2`. The earlier release validation
  records remain historical evidence. The installation command selects no
  network and creates no configuration.
- [0.3.2 is published](https://github.com/OpenAnonymity/oa-chat/releases/tag/daemon-v0.3.2)
  from main commit `bee44cfb9b347812499da0cba22c8e04c944909d`. All ten release
  jobs and all 12 uploaded asset comparisons passed. The public installer
  upgraded 0.3.1 while preserving existing configuration and the prior bundle;
  it created no fresh configuration or daemon. Separately invoked setup selected
  Mainnet on an empty answer, created private configuration, and reached a live
  funding quote. Cancellation preserved unsigned progress and stopped both services.
  No Mainnet transaction was authorized. The original CI pair also reused the
  saved Sepolia network and funded balance for attached and owned readiness.
- Two initial Sepolia readiness attempts returned `companion_request_failed`.
  Subsequent read-only wallet, withdrawal, and quote requests returned HTTP 200,
  and both start modes passed. The exact initial cause remains unconfirmed; this
  release does not claim to fix intermittent upstream availability. Deposit,
  inference, and settlement evidence remains scoped to 0.3.0/0.3.1; the companion
  is byte-identical. See the [0.3.2 release record](https://github.com/OpenAnonymity/oa-chat/blob/de53408c20b101d1c1597730a3f065980b3e9c37/daemon/packaging/validation/daemon-0.3.2-release-20260929.json)
  and [validation details](https://github.com/OpenAnonymity/oa-chat/blob/de53408c20b101d1c1597730a3f065980b3e9c37/daemon/docs/CLI_PACKAGING.md#published-032-separate-setup-validation-2026-09-29).

## 2026-09-29: Combined release review follow-up

- Access overwrite diagnostics enqueue the read before the write in one IDB transaction, but enqueue `put` synchronously so IndexedDB preserves the caller's save-time snapshot. A regression mutates the caller's session while the read is pending.
- Selecting a share-expiry preset or restoring Custom clears the previous validation error.
- The known cross-tab stale-save key overwrite remains diagnosed, not repaired by this release.

## 2026-09-29: Release browser audit fixes

Fixes for `oa-commercial/docs/audits/RELEASE_BROWSER_AUDIT_2026-09-29.md` (staging build ac3aa13 / 63162d3).

- Share expiry (finding 2): a custom expiry is validated, never repaired. `0 days`, an empty field, a fraction or a value outside 1 minute–30 days is an error shown under the field (`aria-invalid`, `role="alert"`), and Share does not submit until it is fixed. Previously `parseInt(...) || 1` turned `0` into a one-day share. See `chat/domain/shareExpiry.js` and `test/domain/shareExpiry.test.js`.
- Wallet quote failure (finding 3): the amount flow's error is shown once. After a failed Deposit the dialog's outcome carries it (and the input's `aria-describedby`), so the flow's own copy yields; the Send Ethereum heading reads "Estimate unavailable" instead of "Updating the ETH amount…" while a quote has failed, with a note that the estimate is retried automatically and that changing the amount or switching USD/ETH starts a new one. The address flow's poll now re-runs a failed amount quote after an edit (before, `check()` skipped a dirty flow and a failed edit stayed dirty for good). Error text uses a new `--color-destructive-text` token (light `0 72% 42%`, dark `0 91% 71%`; ≥ 5.3:1 on every theme's background and card; the old `--color-destructive` fill measured 1.5:1 as text on the dark grounds). The token is also used by the share-expiry error. Fills and rings keep `--color-destructive`.
- Stream error copy (finding 5): an error event inside the SSE stream is reported as "The provider stopped the reply with an error (…detail…). Any partial answer has been kept. Retry sends a new request." The raw message stays on the error object for credit-exhaustion detection. The audit's "JSON error injected into SSE stream" text is not in this repo; it was a provider-side event.
- Billing copy and focus (finding 4, oa-commercial): the reload-card notice no longer says "latest saved payment method" next to "No saved card" (it says reloads still use a previously saved card); a rejected ticket code returns focus to the code field instead of Close.
- Accessible names (finding 6): the icon-only answer and prompt action buttons (copy, regenerate, fork, scrubber toggle, attach) carry `aria-label`s matching their tooltips.
- Diagnostics for the lost key (finding 1): every path that drops or replaces a ticket-bought session key now records a local Activity Timeline event (`access-discard` / `access-replace`) with its reason (`backend-change`, `verification-declined`, `credits-exhausted`, `station-banned`, `verifier-rejected`, `verifier-retry-rejected`, `persisted-unverified`, `council-lane`; a replacement says `expired`, `not-usable` or `unspecified`), the ephemeral key id, station and verification status, never the key, plus an `[access]` console line. A key can also vanish with no discard at all: `chatDB.saveSession` / `saveSessionWithMessages` read the stored row (same transaction, only when the incoming copy has no key) and log `access-overwrite` when a save without a key lands on a stored, unexpired key; the loading side (`cacheSessions`, `insertSessionIntoList`, across `reloadSessions` and, through a per-tab sessionStorage record of the held key, across a navigation) logs `access-missing`. Nothing about what is written or loaded changes. See `chat/services/inference/accessDiscardLog.js` and `test/services/accessDiscardLog.test.js`.
- What the harness found (oa-commercial `test-robustness/`, group I): the checkout returns keep the key with a second tab open (`I1a`, `I1b`), a return that lands in a new tab lands on no chat, so a message typed there starts a new chat and spends a ticket on that chat's own key while the earlier chat's key is intact (`I1c`), and an ordinary reload keeps the key (`I1d`). `I1e` reproduces a loss: a second tab holding a copy of the chat from before the key was granted, and not applying storage events at that moment (as a streaming tab does not), saves that copy; the stored key is erased, the first tab reloads on the storage event, loses it, and the next turn spends another ticket. Both new events name it. A save should not erase a newer stored key; that persistence change is proposed, not made.

## 2026-09-29: CLI terminal cancellation patch

- [daemon-v0.3.1](https://github.com/OpenAnonymity/oa-chat/releases/tag/daemon-v0.3.1)
  is published from `dba6cefd8fd60e235c0a9fc0283d1f05ab491778`, the latest
  main when tagged.
  All ten release jobs and all 12 uploaded asset comparisons passed. The original
  macOS ARM64 pair passed live funded readiness, prompt cancellation, streamed
  inference, and automatic 4-gwei settlement. An attached start waited until
  settlement and returned ready. No new deposit was needed; the companion is
  byte-identical to 0.3.0. Test processes stopped and wallet backups stayed private.
  The public one-command 0.3.0 → 0.3.1 upgrade preserved config bytes, modes,
  and the previous bundle, opened the live funding prompt, and canceled on Ctrl+C
  without another keystroke. Its outer interrupted shell pipeline returned 1;
  direct CLI cancellation returned 0. No transaction was signed by that check.
  See [patch evidence](https://github.com/OpenAnonymity/oa-chat/blob/de53408c20b101d1c1597730a3f065980b3e9c37/daemon/packaging/validation/daemon-0.3.1-release-20260929.json)
  and [release validation](https://github.com/OpenAnonymity/oa-chat/blob/de53408c20b101d1c1597730a3f065980b3e9c37/daemon/docs/CLI_PACKAGING.md#published-031-prompt-cancellation-validation-2026-09-29).

- The final public 0.3.0 acceptance check exposed a macOS terminal edge case:
  Ctrl+C at an unanswered confirmation stopped the companion, but the CLI's
  buffered terminal read waited for Enter before returning. Funding state stayed
  intact and no transaction was authorized after cancellation.
- Guided prompts now read `/dev/tty` through a nonblocking descriptor, so
  cancellation can interrupt empty or partially typed prompts without another
  keystroke. There is no input goroutine and no stdin fallback. Piped installer
  text still cannot grant consent. macOS terminal poll events can arrive without
  readable canonical input; a cancellation-aware backoff prevents idle spinning.
  A real PTY regression covers cancellation, consent, refusal, and EOF separately
  from in-memory prompt fixtures.
- At this release, installation instructions targeted `daemon-v0.3.1`. For subsequent
  starts, the one-line PATH assignment selects both the installed daemon and
  companion, even when an older binary shadows them on the parent shell's PATH.
  The 0.3.0 tag and assets remain immutable; its successful build, funding,
  stream, and settlement evidence is retained below.

## 2026-09-29: Ask source links and malformed math labels

- Ask answers now use the same inline-link chip renderer as full replies, including streaming updates. Only links present in the answer are enhanced; plain domain names are not assigned guessed URLs. Structured sources still use the existing Ask sources footer. The screenshot alone cannot establish whether the original model returned linked or bare source names.
- Shared KaTeX rendering escapes otherwise-invalid ampersands inside balanced, plain `\text{...}` groups. Groups containing commands or embedded math, and expressions containing verbatim commands, are left untouched. Matrix alignment ampersands outside text groups and already escaped characters remain intact. The reported Gemini flow is covered with the actual bundled KaTeX parser; this is narrow recovery for malformed model output, not support for arbitrary invalid LaTeX. Trusted HTML remains disabled.
- The proxy retry control uses the same two-arrow SVG as Regenerate response. Its larger hit area is centered under the globe; the status text aligns with Network Proxy. Existing retry transitions and reduced-motion support remain, as does the orange unavailable globe. No proxy routing or fallback policy changed in this UI work.

## 2026-09-29: Verifier outage policy and send-path recovery

- Integration review: ban-shaped responses are rejected before all HTTP-status and advisory recovery paths, including HTTP 200. Page navigation preserves pending rows on `pagehide`; `pageshow` clears that state on Back/Forward restoration. A canceled `beforeunload` does not disable future error handling.

- `OA_VERIFIER_OUTAGE_POLICY` (build-time; `strict`, `tolerant`, `advisory`; the build default is `advisory`, unbuilt sources and tests default to `strict`) decides what happens when the verifier cannot approve a freshly issued key. `strict` is the previous behavior. `tolerant` continues on any outage (unreachable, timeout, 5xx, 429, pending or malformed reply) whatever the org's recently-attested flag, with the same bounded background re-verification; an explicit `unverified` verdict from a reachable verifier still blocks. `advisory` also continues on an explicit `unverified` verdict, without a retry queue (the verdict is final); the Activity Timeline says "Station not verified" and the key details say the verifier did not approve the key. A banned station (verdict or cached ban list), an expired key and a station/key mismatch block under every policy. Keys admitted this way are still never shared. Set `OA_VERIFIER_OUTAGE_POLICY=strict` on a deployment to restore blocking without a code change. See `chat/config.js` and `test/services/verifierOutagePolicy.test.js`.
- `fetchRetryJson` and the account JSON helper now keep the request deadline armed until the body has been read. A server that sends headers and then stalls fails with a `TimeoutError` (`isBodyTimeout`) at the configured timeout instead of holding the caller, and the ticket lock, indefinitely; a stalled `request_key` is not retried because the org may already have acted. Raw `fetchRetry` (streams) is unchanged. A stalled key request now reads "The key request timed out before the org finished replying. Please try again."
- A plain Enter while a send is in flight is ignored unless the composer holds text that differs from the submission in flight; an empty composer, or one still showing the just-sent text, never stops the request. Stop stays on the button and Escape. `chat/domain/composerKeys.js` holds the rule; `getPendingSend` is on the component facade for it.
- The relay `HTTPSession` is shared by every proxied request. A request's own abort (a fetch timeout, Stop, a session switch) no longer closes it while another relayed request is in flight, and no longer marks the relay as failed; a guard timeout (`PROXY_TIMEOUT`) still recycles the session. Before this, any aborted relayed request ended a concurrent completion stream with "The operation was aborted" and flipped the System Panel to "Unavailable". An interrupted stream that nobody stopped now reads "The request was interrupted before the model replied: the connection to the relay or the provider closed. Retry sends a new request."
- The assistant row for a turn is persisted (local-only, `pendingTurn: true`) before key acquisition and reused by the streaming placeholder. A reload before the first chunk therefore shows an interrupted reply with Retry rather than an unanswered user message; the row never enters model context, shares, memory or search. The first chunk clears the marker; an error, cancel or a turn that ends without a chunk removes the row (except during page unload, which keeps it for the next load). Retry sends a new request and may spend a new ticket.

## 2026-09-29: Guided CLI setup and automatic funding

- `oa-chat start` creates a missing configuration in the normal private OS
  directory and keeps existing valid configuration and wallet state. New
  guided configurations use zkAPI and ask for the network, defaulting to Mainnet
  since `0.3.2` and offering Sepolia as an option;
  advanced `init` still defaults to Mainnet. Explicit network flags must match
  an existing profile. Invalid or orphaned wallet state is never overwritten.
- `install.sh --setup --network sepolia` installs/updates the native pair and
  then runs the installed absolute CLI with its companion directory first on
  PATH. It needs no separate PATH/init/serve/funding terminal for the first run.
  Ordinary installation remains install-only. This flow shipped in
  `daemon-v0.3.0`; current instructions use its `0.3.1` cancellation patch.
- Setup authenticates an existing daemon or starts and owns a foreground
  daemon. It never stops a foreign process. Without an explicit backend flag,
  an authenticated compatible running mode wins; otherwise the saved default
  is used. `--backend` selects a mode without rewriting the saved configuration.
  Startup waits through slow proof-file verification before declaring failure.
- Funding asks for a USD principal and one interactive authorization for the
  displayed fixed ETH amount and maximum fee. The terminal prompt reads
  `/dev/tty`; piped scripts, EOF, and blank confirmation cannot approve spending.
  Exact-amount quote refreshes retain wallet/network/deployment/commitment/nonce
  bindings. Setup checks for arriving ETH, approves a fresh quote only within
  the accepted fee ceiling, and waits for finalized activation. A fee increase
  requires renewed consent. Unsigned restarts ask again; signed restarts only
  recover the saved transaction. Lost responses require a successful journal
  read before any further recovery call; reverts never trigger a new deposit.
- Readiness checks model availability and its current native spending bound,
  settlement, and both local and companion-only withdrawal reservations. An
  existing note below the selected cap cannot be topped up in place. Setup
  prefers `openai/gpt-4.1-mini`, then the cheapest available model; `--model`
  overrides the readiness target. No test inference is sent or charged during
  setup. Ticket mode guides private-file import/redemption and checks models.
- The ready screen prints the API URL and an absolute, shell-quoted command
  to retrieve the local API key, without printing the credential. Owned services
  remain in the terminal; attaching to an existing service returns after checks.
  See [the guided walkthrough](https://github.com/OpenAnonymity/oa-chat/blob/de53408c20b101d1c1597730a3f065980b3e9c37/daemon/docs/CLI_ZKAPI.md#sepolia-from-installation-to-inference).
- Validation: full Go race suite/vet, Linux command cross-compilation, 26
  installer regressions, and fresh adversarial review pass. Review fixes cover
  companion PATH selection, slow-start readiness, and ambiguous recovery.
  All four native/package gates and public 0.2.0 → 0.3.0 guided upgrade passed.
  The real Sepolia deposit finalized and the CI pair streamed and settled an
  inference. A final macOS prompt-cancellation check found that Ctrl+C could
  require Enter to exit the terminal read; a patch release addresses it. See
  [release evidence](https://github.com/OpenAnonymity/oa-chat/blob/de53408c20b101d1c1597730a3f065980b3e9c37/daemon/packaging/validation/daemon-0.3.0-release-20260929.json)
  and [validation details](https://github.com/OpenAnonymity/oa-chat/blob/de53408c20b101d1c1597730a3f065980b3e9c37/daemon/docs/CLI_PACKAGING.md#published-030-guided-setup-validation-2026-09-29).

## 2026-09-29: CLI 0.2.0 prerelease published

- [daemon-v0.2.0](https://github.com/OpenAnonymity/oa-chat/releases/tag/daemon-v0.2.0)
  was published at 14:58 UTC as a prerelease with 12 assets. Its source is
  `ef888242c36860ccf8ec176b2b1eb724cee77456`, the latest main when tagged.
  Subsequent main changes correct packaging validation and record evidence;
  the tag and original native artifacts were not moved or rebuilt.
- Original native builds and assembly passed; corrected package revalidation
  `36585685844` passed Nix on all four platforms, both macOS Homebrew services,
  Linux AMD64 Homebrew installation, and Arch makepkg. Every uploaded asset's
  digest matches the assembled artifact. The exact-tag one-command installer
  is now public and the active documentation points to it.
- Public HTTPS installation on macOS ARM64 passed real 0.1.0 → 0.2.0 → 0.2.0
  upgrade/reinstallation, preserving private configuration bytes/permissions
  and all prior bundles. Fresh Sepolia startup used the packaged companion and
  proofs without source-build overrides; 393 budgeted models, authentication
  boundaries, and a live $2 deposit quote passed. No additional funds were sent.
  The funded acceptance earlier today uses the unchanged runtime/patches.
- [Release evidence](https://github.com/OpenAnonymity/oa-chat/blob/de53408c20b101d1c1597730a3f065980b3e9c37/daemon/packaging/validation/daemon-0.2.0-release-20260929.json)
  distinguishes published-binary checks from the funded acceptance and links
  both CI runs. All temporary test services stopped cleanly.

## 2026-09-29: Release package revalidation

- The `daemon-v0.2.0` tag at `ef888242c36860ccf8ec176b2b1eb724cee77456`
  remains immutable. Its original release run `36582999421` passed all four
  native builds/installations and release assembly, but all package jobs hit
  a Nix 2.35 test-harness assumption: flake metadata can name a source path
  before materializing it. The harness now explicitly archives the flake
  before comparing its files; lock and payload checks remain intact.
- The read-only package revalidation workflow checks the original run/tag,
  successful build jobs, complete checksums, and all native source commits,
  then repeats the original four-runner Nix/Homebrew/Arch checks. It never
  builds, retags, or publishes. Publication remains gated on those checks.
  See [packaging](https://github.com/OpenAnonymity/oa-chat/blob/de53408c20b101d1c1597730a3f065980b3e9c37/daemon/docs/CLI_PACKAGING.md#building-a-release).

## 2026-09-29: CLI 0.2.0 prerelease preparation

- Selected `daemon-v0.2.0` for the native CLI prerelease. Current install links
  use its exact-tag `install.sh`; GitHub prerelease status is release metadata,
  while the binary and installer version remain plain `0.2.0`. Publication and
  public-download validation are pending at this checkpoint.
- The same one-command installer updates a prior managed installation under
  the same prefix, atomically switches the checked binary/proof bundle, and
  retains the prior release and separate private state. Stop the daemon before
  upgrading and restart it afterward. Existing compatible configs need no
  reinitialization. An old ERC-20 note cannot be migrated to the native vault;
  retain its matching client/recovery state separately.
- [The Sepolia walkthrough](https://github.com/OpenAnonymity/oa-chat/blob/de53408c20b101d1c1597730a3f065980b3e9c37/daemon/docs/CLI_ZKAPI.md#sepolia-from-installation-to-inference)
  now covers install/PATH/version, explicit Sepolia initialization, consistent
  `OA_CHAT_CONFIG_DIR` across terminals, quote/send/refresh/approve/finality,
  status, model budget discovery, and streaming inference. API credentials go
  to curl through stdin, and the guide distinguishes public ETH from private
  credit and documents the settlement wait before another independent request.
- Removed stale source-build-only guidance for the capabilities included in
  this release; earlier validation records remain historical. Release evidence
  must be added after the new native matrix and public installation checks.

## 2026-09-29: Compact Send Ethereum funding view

- Restored the compact deposit layout: Send total, address, QR, short funding
  status and Deposit button. A numeric Deposit / Fee allowance line uses USD
  estimates with exact ETH fallback. Fee allowance is the full `feeReserveWei`,
  including the optional buffer; it does not claim an actual fee was charged.
- The inline Transaction breakdown chevron replaces the deposit question mark.
  It starts closed and contains the transfer instructions, network, saved-deposit
  explanation, full balance progress bar and exact costs. The bar retains its
  continuous balance fill, required-total marker and optional-buffer hatch.
  Quote details keep their existing state across refresh/reload and remain open
  on outside clicks; withdrawal receipt question-mark help keeps its own behavior.
- The QR caption is Scan to pay. Waiting for ETH, the exact required shortfall,
  and Funds received provide compact status. Existing fresh-quote checks,
  optional-buffer readiness, cancellation reset and reload restoration remain
  intact. See [funding presentation](ZKAPI_PAYMENTS.md#payment-flow-feedback-2026-09-28).
- Validation: 162 focused tests and independent final-diff review pass. A 375px
  browser preview with a live Sepolia quote confirmed the compact closed view
  and the restored bar, required marker and optional-buffer hatch when expanded.

## 2026-09-29: Shared CLI setup, automatic budgets, and terminal funding

- One `oa-chat init` configures ticket and zkAPI capability. `serve --backend
  ticket|zkapi` selects the running mode without rewriting the saved default or
  touching the other wallet. Ticket commands remain usable in either mode.
  CLI status and wallet commands discover the authenticated running mode,
  including its network; an old saved default cannot redirect funding.
- zkAPI chooses the same reviewed coarse model buckets as the web: ticket tiers
  1/2 → $1, 3/8 → $2, 5 → $3, 25 → $4.50, 100 → $6. It requires the anonymous
  live model map and excludes disabled/unreviewed tiers. Untiered models in the
  public provider catalog use the web's fallback: opus/image names receive $2;
  thinking/instant/default/reasoning fallbacks all map to $1. Exact live
  assignments always win. Only the budget
  crosses companion bridge v3, never a model ID or prompt. An existing pending
  proof retains its original frozen quote and cap; switching models cannot
  reinterpret it. Legacy configured global caps are ignored.
- Funding is terminal-only; browser assets, capability routes, `--browser`, and
  `--no-open` are removed. `fund --amount ETH` or `fund --usd USD` prepares a
  durable fixed-principal quote. `fund --approve ID` authorizes that displayed
  quote; `fund --resume` recovers saved signed bytes. A USD refresh retains the
  original principal until the input is edited. ETH deposits use nine decimal
  places; public returns can use all 18.
- Low EIP-1559 fees match the web: pinned recent block/fee-history data, exact
  payable simulation with a balance override, required allowance, optional
  buffer, and exact remaining top-up after existing funds. Approval rechecks
  the operation, balance, and fees against its displayed ceiling. There is no
  fixed 0.02 ETH fee reserve. Optional buffer does not prevent proceeding when
  the actual required allowance fits. Quoting never signs or broadcasts.
  Withdrawal simulation must reserve headroom for the payout when the receiving
  address is the local signer: overriding it with the maximum uint256 balance
  makes the vault transfer overflow. Approval and signing use the real balance.
- `withdraw --to ADDRESS` prepares a full private-balance quote;
  `withdraw --approve ID` signs it. `fund return --to ADDRESS [--amount ETH]`
  prepares a public ETH return; omit amount only for an EOA sweep. Private notes
  and unsettled transactions must be resolved before returning their gas funds.
  Management operations require the owner credential, separate from the API key
  shared with inference clients. Back up the whole private config directory.
- See [CLI zkAPI](https://github.com/OpenAnonymity/oa-chat/blob/de53408c20b101d1c1597730a3f065980b3e9c37/daemon/docs/CLI_ZKAPI.md) for current commands and
  recovery. Earlier sections below describe historical implementations and
  acceptance runs; the previous native-flow result does not itself validate the
  new fee-quote flow.
- The new quoted flow passed live Sepolia acceptance: $2 fixed-principal deposit,
  runtime mode switching and signed-transaction recovery, a blocked $6 model,
  $1 model streaming during the verifier outage, signed 28-gwei settlement,
  and finalized 731555-gwei withdrawal. Restart/resume retained completion with
  no new nonce or active private note. Both actual fees fit the approved limits.
  The full Go race suite/vet, Rust checks, native installation and Linux/macOS
  installer CI passed. Public ETH return has automated coverage but was not
  broadcast in this run. See the [sanitized evidence](https://github.com/OpenAnonymity/oa-chat/blob/de53408c20b101d1c1597730a3f065980b3e9c37/daemon/packaging/validation/sepolia-cli-quotes-20260929.json).

## 2026-09-29: Payment feedback published to staging and Sepolia

- Both public apps now include the reviewed payment fixes from core
  `0e99a12e45aeac73539a335f9fb7a30f1f009bc2`.
- [Staging](https://staging.openanonymity.ai) uses Commercial
  `a84fb399ec3bfbc62644b902a0e28837382df0f2`, build `UVQ2UL6V`, deployment
  `dpl_7UaSuvpWUfhHsd7LS5ZN5bjoQuYa`. Its Git release and live verification
  workflows passed, including all nine public route/provenance checks.
- [Sepolia](https://oa-wallet-eth-sepolia.vercel.app) uses build `3V62H6JR`,
  deployment `dpl_4KV5LypB3hT63yjXBZbtxXzswiMC`. The Node 24 Vercel prebuilt
  output matched all 489 manifest hashes. An independent authenticated check
  matched ten deployed assets, including both proving keys and WASM, before
  promotion. The canonical URL then reported the same build and healthy API.
  An unfunded browser smoke test showed the new instructions, live fee/QR,
  disabled Deposit, and the restored address, open details and scrolled view
  after reload.
- Both retain `fresh-20260928`, their respective Mainnet/Sepolia vaults, the
  existing staging organization routes, and the pinned SDK/verifier policy.
  Sepolia's deployment error-log scan was empty. Release verification did not
  perform funded wallet transactions.


## 2026-09-29: CLI native ETH deployment and verifier outage parity

- The CLI source now embeds the fresh Mainnet/Sepolia manifests used by staging
  and the Sepolia wallet frontend. Companion source is `20aa542`, protocol
  `8b2d4e3`, and the circuit is `zkapi-v2-note-bound-v1`. Native principal and
  private balances are integer gwei; public ETH remains exact wei. Local
  funding submits one payable deposit, with no token approval.
- Companion state includes deployment ID; funding journals bind vault, asset,
  unit and scale. Legacy private notes are not migrated. Preserve old config
  directories and use their matching release. Prepared requests preserve the
  frozen quote and original cap across restart; settlement checks the same
  quote. That revision defaulted new requests to a $1 cap; the automatic
  model policy above now selects $1/$2/$3/$4.50/$6. Full details: [CLI zkAPI](https://github.com/OpenAnonymity/oa-chat/blob/de53408c20b101d1c1597730a3f065980b3e9c37/daemon/docs/CLI_ZKAPI.md).
- Both CLI backends support the browser's eligible verifier outage behavior.
  Recent attestation permits transport/gateway outage continuation; 429 and
  exact ownership-check errors follow the existing browser exception. Explicit
  refusal, bad bindings/signatures/origins and malformed responses fail closed.
  Outage keys remain unverified and produce fixed response headers and a safe
  foreground warning. Single-use CLI keys have no retained-session retry queue.
- Native macOS build/install/reinstall and independent source review passed.
  Live Sepolia finalized deposit, real SSE (40 content events), actual
  `verifier-unavailable` continuation, 409 key-reuse prevention, and signed
  28-gwei settlement passed. The 749972-gwei withdrawal mined with exact payout,
  treasury share, closed note and consumed nullifier. Withdrawal finalized at
  checkpoint 11805799; restart/repeat retained completion with no new transaction
  (chain nonce 2). No private note or pending settlement remains. Exact evidence:
  [native CLI validation](https://github.com/OpenAnonymity/oa-chat/blob/de53408c20b101d1c1597730a3f065980b3e9c37/daemon/packaging/validation/sepolia-native-cli-20260929.json).
  Deposit/withdrawal restart checks preserve signed bytes and nonce. Mainnet
  passed read-only startup/catalog checks; no Mainnet transaction was sent.
- Sepolia briefly returned `native_quote_expired` while a newer oracle round
  awaited finality. It recovered naturally without changing the 4500-second
  limit. A briefly underpriced saved withdrawal also mined without replacing
  its bytes. Preserve pending journals through both timing conditions.

## 2026-09-28: Payment feedback and reload continuity

- Funding choices are MetaMask / Send Ethereum. Manual funding gives explicit
  external-wallet send instructions, identifies this browser’s receiving address,
  explains fees above the deposit amount, and replaces Next with Deposit. Missing
  or insufficient ETH has visible status; cost details are shorter. Public
  leftover ETH returns stay distinct from private-balance withdrawal.
- Fee refresh retains the last estimate/QR and open help until a replacement is
  ready. The display snapshot never authorizes signing; expiry disables Deposit,
  errors suppress QR, edits discard it, and submission still validates a fresh
  quote. See [payment feedback](ZKAPI_PAYMENTS.md#payment-flow-feedback-2026-09-28).
- Both balance and first-time Welcome dialogs keep tab-local view/method/
  disclosure/scroll and safe amount-draft
  metadata until dismissed. Address amounts restore the existing durable ETH
  intent. Wait for the full address/fee layout before consuming restored scroll;
  a temporary loading screen can clamp it to zero. User interaction cancels
  deferred restoration. No restore submits a transaction or opens a wallet prompt.
- MetaMask cancellation clears only a provably unsubmitted matching SDK draft
  under its wallet lock; approvals, submitted/uncertain work and other-tab changes
  retain recovery. A seven-second notice returns to a fresh deposit form.
- Withdrawal labels no longer imply completion before the payout. Verified
  completion opens Payment history with brief confirmation; prepared withdrawals
  keep their destination across method switches. Missing USD uses exact ETH.
  Method switching clears transient feedback, never transaction journals.
- Validation: 1,024 core and 660 zkAPI tests pass; fresh Sepolia production
  build succeeds; independent final diff review approved. An unfunded local
  browser displayed live Sepolia fees/QR, preserved fee help across refresh/reload,
  and had no horizontal overflow at 375px. The final scroll recheck hit preview
  networking failures (RPC connection errors and missing same-origin proxy routes
  on the static preview server); browser-clamping regressions cover the fix in
  both dialogs. No funded wallet transaction or deployment was performed.

## 2026-09-28: Restore switched accounts in existing windows

- A completed username sign-in announces that its saved account is ready. Other windows discard old in-memory credentials and load the new account's non-extractable key bundle, verify the shared session, and activate its scoped ticket wallet without reloading or asking for a second passkey. Focus, visibility, and send preflight also reconcile the saved binding when a notification was missed.
- The existing “Restoring your account…” surface covers the handoff and closes automatically when restoration succeeds. Failed exchanges retain the pending-login security marker but return to manual sign-in, rather than leaving a permanent spinner. No prompt, response, or key material is broadcast.
- Ticket-mode send preflight now requires a verified, unlocked account and both scope and initial ticket-sync readiness, even if cached ticket counts look sufficient. Restoration never adopts the previous account's tickets.
- Staging's public manifest on September 28 reported chat `52b065b`, which predates the committed `f200994` banner removal. Its visible “Verification incomplete” warning is old deployed UI, not a new warning path in this checkout.

## 2026-09-28: Safe username switching and stale login windows

- Username sign-in now authenticates the requested account instead of rejecting it against the locally remembered username. Landing handoffs retain the old account until the native prompt succeeds and suppress that account's Google/legacy auto-unlock surface.
- Canceling the native prompt preserves the original session, keys, tickets and settings. Successful login publishes the new binding and non-extractable keys atomically, then activates the account's own ticket/preferences snapshot without adopting the old wallet.
- Shared-cookie exchanges hold the same origin-wide lock as encrypted sync. A persisted pending-login marker prevents old-account sync and key restoration after an uncertain response; a later successful authentication clears it. Other windows lock memory only and restore the new saved account automatically (see the follow-up above). See [username switching](USERNAME_PASSKEYS.md#switching-accounts-across-windows-2026-09-28).

## 2026-09-28: Verification outage notice placement

- The unavailable-verification timeline icon now places a small orange dot inside a neutral shield. Successful verification retains its checkmark; pending, interrupted, and rejected states do not acquire the outage dot. Typed verification events use the shield with custom verifier hosts as well as the default host.
- Removed the duplicate outage banner from single-model and Council key cards. The Activity Timeline heading is now "Verification not available"; its expanded explanation still identifies the key as unverified. Security Details retains verification status. Issuance, retry and rejection behavior are unchanged. This supersedes the key-card warning presentation described in the September 27 outage notes below.

## 2026-09-28: Compact funding instructions and clearer existing balance

- The funding screen leads with "Send" and the remaining amount including the
  optional buffer, after subtracting ETH already at the address. The entire
  balance bar and fee breakdown live in the question-mark panel, closed by
  default. The extra minimum-shortfall sentence is removed.
- The bar uses one continuous blue fill for the current address balance,
  including leftovers from earlier deposits. It no longer colors that balance
  as separate deposit/fee buckets. A required-total marker and hatched optional
  range explain the target; exact ETH/USD amounts and the cost breakdown remain
  available in the panel. Opening the panel persists through read-only refreshes.
- Readiness still requires principal plus the required fee allowance; incomplete
  optional buffer never blocks Next. See [funding behavior](ZKAPI_PAYMENTS.md#wallet-methods-metamask-and-send-to-an-address).

## 2026-09-28: Sepolia chat startup blocked by verifier TLS outage

- Around 21:15 UTC, investigation of a reported "Failed to fetch" on private
  chat startup identified a verifier outage that blocks new keys. Deployment
  health, manifest, tree snapshot, billing quote and public RPC checks passed.
  Browser requests to `verifier2.openanonymity.ai` failed, while independent
  workstation and Sepolia EC2 probes timed out during the TLS handshake.
  This failure precedes CORS checks; a frontend origin allowlist does not fix it.
- Fresh Azure diagnostics at 21:18 UTC reported both `oa-verifier` and
  `skr-sidecar` in `Waiting` with no start time, despite the container group
  reporting `Running`. A group `DeploymentTimeout` event occurred at 19:53 UTC.
  See [diagnostic run 36485142008](https://github.com/OpenAnonymity/oa-verifier/actions/runs/36485142008).
- The SDK verifies each newly issued key before allowing inference. A failed
  verification retains the prepared-request journal; preserve site storage and
  use the existing recovery path after service restoration. Do not bypass key
  verification. Mainnet shares this verifier and may also be affected; a funded
  Mainnet chat was not tested. Recovery was not confirmed at investigation time.
- Public deployment and asset-integrity checks alone do not establish live
  verifier or inference readiness. See [runtime troubleshooting](ZKAPI_PAYMENTS.md#private-chat-startup-troubleshooting).

## 2026-09-28: Optional funding buffer and address progress

- Send to an address separates the required transaction allowance from an
  optional fee buffer. Next requires the fixed principal plus the required
  allowance, not the entire recommended buffer. A rising recommendation can
  consume the already-shown budget without blocking or increasing authorization.
- The visible funding bar shows the public address balance against Deposit,
  Network fee and Optional buffer, with required and recommended totals. Once
  required funds are present, the QR and suggested top-up disappear even if the
  optional buffer is incomplete. Fee errors retain an independently checked
  address balance while suppressing stale payment instructions.
- The required fee allowance still covers the padded gas limit at a viable
  next-block fee rate, as required for upfront affordability; it differs from
  the estimated fee actually spent. See [funding behavior](ZKAPI_PAYMENTS.md#wallet-methods-metamask-and-send-to-an-address).

## 2026-09-28: ETH in balance details

- Native balance details show exact ETH beneath the existing USD available
  balance. The SDK's integer-gwei formatter preserves all nine ETH decimals,
  independently of the USD oracle; stale pricing leaves USD unavailable while
  ETH remains visible. Claimed balances use zero for both amount calculations.
- This is display-only, with no new price requests or wallet operations. See
  [native balance details](ZKAPI_PAYMENTS.md#native-balance-details).

## 2026-09-28: Actual historical Mainnet USDC fees verified

- The user supplied old Mainnet vault `0xef88012d1A7F9d44e5f5afB8bC5e611Dc3283709`.
  Etherscan shows 31 successful deposits: 6,769,348–6,798,742 gas each,
  effective prices 0.032632814–0.218146265 gwei, and approximately $0.42–$3.67
  per deposit using each transaction date's ETH/USD closing reference.
- The September 22 deposit of 2 USDC used 6,769,771 gas at 0.144245936 gwei:
  0.000976511954400656 ETH, about $2.69. The later native quote's sampled
  5.388380983-gwei effective rate is 37.36 times higher. Repricing that exact
  old deposit at the quote's rate/reference gives $98.29. The user's memory of
  much cheaper deposits is correct; network gas pricing explains the increase.
- Both exact Mainnet deployments link the same Poseidon library and have
  identical hashing source. These actual Mainnet transactions supersede the
  earlier reliance on Sepolia/mock-token comparisons for historical costs.
  See [Mainnet receipt comparison](ZKAPI_PAYMENTS.md#historical-mainnet-usdc-receipts-2026-09-28).

## 2026-09-28: Nearly $100 Mainnet deposit quote

- A later MetaMask screenshot still has a 6,759,269 gas limit, with 6.8453-gwei
  max base fee and a 0.1-gwei tip. At Mainnet block 26078062's 5.288380983-gwei
  base fee and the app's valid $2,694.5224 ETH/USD reference, using that full gas
  limit would cost about $98.14. This is an estimate, not a completed receipt.
- Prior controlled comparisons and archived Sepolia token/native receipts show
  slightly lower native gas consumption. Historical Mainnet USDC receipts were
  subsequently checked above. The expensive shared tree update and gas pricing
  explain the quote; changing the deposit asset does not remove the hashing cost.
- See the [quote investigation](ZKAPI_PAYMENTS.md#mainnet-metamask-nearly-100-fee-quote-2026-09-28).

## 2026-09-28: Immediate payment method selection and user-approved fees

- Payment method selection is local presentation state, independent of SDK
  provider activation. Read-only fee/price RPCs must not block switching between
  MetaMask and Send to an address. Explicit wallet actions and saved signed
  transactions retain serialization; stale reads cannot restore old UI state.
  Address quote preparation must activate and invoke the SDK in one synchronous
  turn: the SDK reads the chain/root through its captured provider even when an
  explicit sender is supplied. Stopped flow generations cancel delayed activation.
- Removed the address signer's fixed 0.02 ETH total-fee and 300-gwei price caps.
  They originated in the September 27 address-provider implementation, not an
  Ethereum rule. Keep validated fee data, protocol gas bounds, sufficient funds,
  and the user's exact approved quote allowance. Higher fees require a current
  quote and user action; they do not justify an arbitrary market-price block.
- Deposit screens omit repeated Mainnet/Sepolia labels and the network caption
  under MetaMask. QR payloads retain their chain ID; withdrawal/return destination
  labels still provide the network context needed for those actions.
- See [wallet methods](ZKAPI_PAYMENTS.md#wallet-methods-metamask-and-send-to-an-address)
  for provider activation, current fee policy and quote approval boundaries.
- Independent review passed 276 focused tests, including a real local-EVM
  high-fee deposit. A fresh browser without MetaMask displayed a live Mainnet
  quote/QR above the former fee cap and preserved the amount during rapid
  method switches. No funds or external wallet signatures were used in that
  browser check.

## 2026-09-28: Tinfoil DeepSeek V4.1 Flash catalog update

- Memory and Tab-Tab now offer `deepseek-v4-1-flash` instead of the stale `deepseek-v4-flash`, matching Tinfoil's public catalog. Tinfoil marks V4.1 Flash experimental; live inference quality has not been validated here.
- Existing unavailable-selection handling restores the feature default for saved V4 Flash selections (Gemma 4 31B for Memory, GPT-OSS 120B for Tab-Tab). Issuance, transport, and defaults are unchanged. See [Tinfoil configuration](local_inference.md#65-tinfoil-hosted-openai-compatible).

## 2026-09-28: Shared deposit amount and payment QR

- Balance and welcome funding screens put one USD/ETH amount control before
  the payment method choice. Method changes retain the exact integer-gwei
  principal or current edited draft; switching the display currency never
  reprices an already resolved principal. MetaMask amount entry does not create
  a local funding address. Saved SDK deposits remain authoritative.
- Address instructions render a local QR with the configured chain and exact
  remaining ETH transfer, including fees and subtracting the current address
  balance. Hide it with stale payment instructions on edits, quote failures,
  expiration or a fully funded address. The encoder is bundled; no remote QR
  service or private data is used. Its caption is simply "Scan to pay"; the
  redundant amount explanation underneath was removed. Decoder tests cover both networks.
- See [wallet methods](ZKAPI_PAYMENTS.md#wallet-methods-metamask-and-send-to-an-address)
  for amount persistence, quote boundaries and QR semantics.
- Regression coverage includes locking both dialogs before asynchronous price
  resolution, correcting field errors without stale accessibility attributes,
  retrying an initial price failure, and expiring the QR even while a balance
  read stalls. Independent review passed 168 targeted checks. Local browser
  checks confirmed exact amount/method/currency continuity, restored address
  intent, QR rendering, and no horizontal overflow at 375px. These checks did
  not connect an external wallet or submit a payment.

## 2026-09-28: Staging cutover to the fresh Mainnet deployment

- `OA_ZKAPI_DEPLOYMENT=fresh-20260928` selects reviewed public pins for either
  explicit network. The builder verifies the proof artifacts, replaces the
  public browser config, and updates SDK/outer integrity manifests together.
  The Vercel route generator resolves the same profile. Unset preserves the
  SDK defaults; no dependency, protocol or wallet-storage migration is added.
- Staging is deployed from `OpenAnonymity-FPL/oa-commercial`, not this repo
  directly. Its release updates the core gitlink and source-snapshot pin and
  selects fresh Mainnet in both Git and fallback build paths. The existing
  staging org, passkey relay and verifier policy continue to be used.
- The user explicitly requested a direct switch from old USDC staging without
  backward compatibility. No legacy route or automatic note conversion is
  introduced. Mainnet challenger funding remains deferred as previously agreed.
- See [fresh deployment details](ZKAPI_FRESH_DEPLOYMENT_20260928.md) and
  [build configuration](ZKAPI_PAYMENTS.md#build).
- Vercel evaluates a relocated bundle of `vercel.mjs` before installing the
  submodule's SDK dependency. Fresh profiles are static JSON imports so this
  phase needs neither SDK resolution nor source-relative filesystem paths.
  Proof/circuit checks still run against the actual emitted SDK assets before
  publication. Regressions execute relocated bundles without SDK access.

## 2026-09-28: Fresh Mainnet and Sepolia infrastructure

- User requested fresh latest-main zkAPI deployments with new Ethereum
  addresses on both networks. Two new isolated EC2 instances are provisioned.
  Both networks' contracts are finalized and HTTPS read-only acceptance passed.
  Mainnet deployment cost 0.009639044233442061 ETH of the funded 0.02 ETH.
  Sepolia's funded real-SDK normal-flow test passed deposit, issuance,
  verification, inference, settlement and finalized mutual withdrawal with the
  exact refund and treasury payout. This was a headless acceptance test, not a
  browser UI test or frontend cutover. Existing services and wallet recovery
  origins are preserved.
- The user explicitly deferred Mainnet challenger funding. Ordinary issuance,
  settlement and cooperative withdrawal do not require challenger gas; stale
  escapes cannot be contested until it is funded. Mainnet deployment completed
  within its funded 0.02 ETH balance, retaining 0.010360955766557939 ETH.
- Each network has separate owner/deployer, earnings treasury, challenger and
  protocol signing material. Only the treasury credential belongs in an
  earnings-only operator handoff; note closure pays earnings automatically.
- In the dynamic lease path, the legacy `request_charge_cap` value (50,000
  gwei here) is a minimum proof solvency. The actual lease ceiling is bound by
  `public.solvency_bound` and may exceed that value. Do not describe the legacy
  configuration field as a universal maximum request budget.
- See [fresh deployment record](ZKAPI_FRESH_DEPLOYMENT_20260928.md) for resource
  identities, credential locations, operational status and handoff details.

## 2026-09-28: Current Linux package runtime trials

- A remote Docker host built daemon source `d22c80d` into a fresh
  Linux AMD64 `0.0.0` validation bundle. Fresh source preparation reproduced
  Git 2.43 replacing the index during `git apply --intent-to-add`; applying
  both patches with `--index` fixes it while retaining exact full-source
  verification. The regression preserves unchanged tracked paths and passed
  Git 2.43/2.55; fresh build and Linux Go race passed.
- Actual Arch/pacman, Linux Homebrew, Nix profile, and real-HTTPS one-command
  installation trials passed. Arch and Homebrew managed user-service startup/
  shutdown passed, as did unmodified NixOS/Home Manager generated units in a
  minimal systemd container. Arch reinstall/removal, Nix generation refresh/
  removal, and installer reinstall preserved private state. Homebrew reinstall
  was not tested. Every route also passed automatic companion/proof discovery,
  unfunded Sepolia startup, private permissions, and joint shutdown.
- Native coverage is Linux AMD64 only. Nonhost archive slots used for manifest
  generation are explicit fixtures/cached artifacts; they do not certify
  macOS/ARM64 builds. Nix generated-unit checks do not certify a complete NixOS
  boot. No funded inference, transactions, or package publication occurred.
  Trial containers/images were removed and unrelated Docker workloads retained.


## 2026-09-28: Daemon distribution preparation

- Arch/AUR preserves the reviewed executable payloads (`!strip`), declares
  OpenSSL 3, and validates generated `.SRCINFO` against native makepkg output.
  Homebrew checks the companion/proof assets and adds the brewed OpenSSL
  library path to the Linux companion's RUNPATH. Both remain generated from
  actual native archive hashes; public tap/AUR publication is separate.
- Release assembly now emits a locked four-system Nix binary package, overlay,
  NixOS/Home Manager user-service modules, and standalone `oa-chat-nix.tar.gz`.
  Linux ELF paths are fixed with autoPatchelf. The daemon wrapper puts the
  bundled companion first on PATH; the companion stays unwrapped for its
  resolved `../share/oa-chat/proof-setup` lookup. Only public package assets
  enter the Nix store. Services require separately initialized private state,
  selected non-root users, and explicit login-start opt-in.
- The shell installer rejects NixOS with Nix-package guidance, rejects
  duplicate/noncanonical archive paths, preserves the service metadata, and
  prints restart guidance on upgrades. It still never initializes/funds a
  wallet, modifies shell profiles, or starts a service.
- Fresh companion preparation previously left the patch-added withdrawal
  source untracked, causing exact-source verification to reject every new
  release build. `git apply --index` now stages the complete patches, includes
  new files, and preserves unchanged index entries on Git 2.43. Preparation
  verifies both complete patches before returning.
  An offline regression exercises added files in the parent and submodule
  and rejects unexpected source changes.
- Release CI gates draft creation on native piped installation/reinstallation,
  manifest/payload checks, Homebrew validation, native Arch makepkg, and Nix
  package/module checks. Manual dispatch requires an explicit version and
  creates no release. See [release preparation](https://github.com/OpenAnonymity/oa-chat/blob/de53408c20b101d1c1597730a3f065980b3e9c37/daemon/docs/CLI_PACKAGING.md#building-a-release).
- These source changes do not replace the published `daemon-v0.1.0` binaries.
  A new reviewed tag/build and publication are still needed to distribute
  current funding/withdrawal, direct-network defaults, and logging behavior.
- Validation passed: 21 installer regressions on macOS/Ubuntu, 11 package
  regressions, preparation regression, Go race/vet, Bash/ShellCheck, workflow
  lint, and fresh review. Current macOS ARM64 source passed native build,
  piped install/reinstall, and Homebrew service lifecycle. New Arch, Linux
  Homebrew, and Nix packaging passed with real published Linux AMD64 archives;
  those mechanics checks do not certify current-source Linux behavior. The
  new four-platform CI matrix, actual Linux service boot, and funded inference
  remain separate. See [dated validation](https://github.com/OpenAnonymity/oa-chat/blob/de53408c20b101d1c1597730a3f065980b3e9c37/daemon/docs/CLI_PACKAGING.md#distribution-preparation-validation-2026-09-28).

## 2026-09-27: CLI package distribution status

- Homebrew and Arch/AUR manifests are generated from the native release
  archives with actual checksums. Public GitHub/AUR checks still found only
  the `daemon-v0.1.0` daemon prerelease, no official Homebrew tap, and no
  `oa-chat` or `oa-chat-bin` AUR entry. Publishing those package repositories
  remains separate from the draft-release workflow.
- The recorded macOS ARM64 Homebrew install/test/service lifecycle passed;
  Arch installation and Linux service boot remain unverified. Nix packaging
  is absent: no derivation, flake, service module, or Nix CI. See
  [packaging status](https://github.com/OpenAnonymity/oa-chat/blob/de53408c20b101d1c1597730a3f065980b3e9c37/daemon/docs/CLI_PACKAGING.md#nix--nixos).
- The published prerelease predates address-based funding/withdrawal,
  opt-in CLI relay defaults, and foreground status/logging. Package manifest
  generation does not publish newer source changes.

## 2026-09-28: Merge native ETH work into main

- User authorized merging the completed branches into each repository's `main`
  without PRs. OA Chat combines feature `dc25950` with main `fcf9ef8`, retaining
  main's CLI, account, verifier, wallet-entry and reload improvements. The
  source conflicts were in AccountModal, WelcomePanel, FundingSetupGuide and
  walletJourney; both branches' handoff history is retained below.
- Deposit validation still runs before wallet work. New native deposits convert
  USD to ETH; saved deposits use their exact persisted billing amount even when
  their approximate USD display is zero or unavailable. Confirmed deposits wait
  for the exact note's balance projection before exposing another funding form.
- Address subscriptions, balance polls and quote updates share main's disclosure
  animation queue. They retain new data while coalescing background renders;
  explicit amount edits still hide stale instructions immediately, and currency
  switches remain immediate. Regression tests cover the combined behavior.
- The SDK/backend main fast-forwarded to `20aa542`; protocol main merged at
  `f87d3c8`. Immutable SDK `cf56d67` and protocol `8b2d4e3` pins remain unchanged
  and reachable. The protocol merge changes only its README relative to the
  reviewed feature code, preserving native asset and historical-root challenge
  semantics alongside main's v2 overview.
- Post-resolution verification passed 1,549 OA Chat tests (1,001 application and
  548 payment), production builds for Sepolia and Mainnet, 305 SDK tests and
  asset verification, and 82 Rust plus 27 Solidity protocol tests. Independent
  adversarial reviews approved the app resolution and protocol merge. These
  checks do not constitute new funded browser or live challenge acceptance.
- This source merge uses the existing `[preserve-deployments]` commit marker
  to skip Vercel Git deployments. It does not perform a new infrastructure,
  contract or wallet transaction rollout. Existing Mainnet funding and live
  acceptance limitations in the preceding work remain applicable.

## 2026-09-28: Mainnet high-fee investigation

- User's pending MetaMask Slow quote was $26.45, with gas limit 6,759,269,
  max base fee 1.6097 gwei and tip 0.0001 gwei. At 14:22 UTC Mainnet base fee
  was 1.347259214 gwei and the finalized ETH/USD quote $2,682.88: the reported
  gas limit would cost about $24.43 if fully consumed at base plus that tip.
  The tip contributes only $0.0018. Base fee was 5.32× the prepublication
  gas-price sample, so the earlier assumption that expensive fees were
  Sepolia-only was too broad.
- No native-asset gas regression or new MetaMask fee override was found. The
  actual legacy Mainnet SDK uses the same gas-estimate padding and leaves all
  fee rates to MetaMask. Native skips ERC20 approval/transfer; old and new
  contracts share the same expensive Poseidon/Merkle code and linked library.
- Ten controlled same-environment tests found 6,090,717 gas for legacy mock
  token deposit versus 6,063,084 for native, with no extra deposit gas from the
  note-binding repair. Approximately 96% was root hashing in this fixture.
  These are not live USDC/receipt measurements or exact live opcode shares.
- Equivalent hashing optimization needs differential proof-format tests and a
  new vault rollout; reducing a wallet gas limit does not reduce contract work.
  No runtime, fee setting, contract or wallet was changed by the investigation.
- At 14:29 UTC the same gas-price rise put the challenger's 0.005 ETH below
  the installation readiness allowance: 10M gas at 1.565704917 gwei requires
  0.01565704917 ETH. The daemon sets its transaction gas limit to the estimate
  plus 20%, so this is a reserve gap, not proof every challenge would fail.
  The vault had zero balance/notes and no pending challenges; checkpoints advanced. Readiness
  funding is checked at installation, not continuously by service health.
- Full timestamped arithmetic, source provenance and measurement limitations:
  [Mainnet fee investigation](ZKAPI_PAYMENTS.md#mainnet-metamask-2645-fee-investigation-2026-09-28).

## 2026-09-28: Native ETH Mainnet public deployment

- User explicitly authorized public Mainnet deposits after funding 0.005 ETH
  each to the deployer and dedicated challenger. This supersedes the earlier
  deferral; do not ask for activation approval again. No PRs are requested.
- Native vault `0x9e5570ae0F1FCB087c2dD0eac521aC067a6b6F42` (block 26074671)
  and adapter `0x7C530D1eeab639FB78DAefCEdb4E0AA046727898` (block 26074584)
  are finalized. Exact runtime, constructors and public signing identities
  match. Total receipt fees were 0.001069970517280939 ETH; finalized deployer
  balance was 0.003930029482719061 ETH, nonce 2. The two CREATE transactions
  completed the authorized contract work; do not replay their signed journals.
- Mainnet backend is live at `https://d3hmaz52qw22t.cloudfront.net`, using
  backend source `2e9647c`, protocol `8b2d4e3` and immutable image `d833ea7c…`.
  Deployment ID is `zkapi-native-eth-mainnet-note-bound-v1-20260928`, with
  independent keys, data and challenger state. Its native ETH manifest, server,
  indexer root, proof hashes and finalized ETH/USD quote passed live checks.
- Dedicated challenger `0x667F2BB2aC6f56516B2e064B8be91526E86A6fF3` retains
  0.005 ETH. Startup checkpoint advanced to 26074834 with no pending obligations;
  the startup 10M-gas fee liability was 0.00183578607 ETH. Before publication,
  checkpoint reached 26074894, still with zero pending obligations and the full
  reserve; the refreshed maximum fee liability was 0.00253192496 ETH. Health alone does
  not establish funding adequacy; monitor fees, obligations and reserves.
- Mainnet CloudFront `E301WJL60HXXBI` now uses authenticated HTTPS through
  `/mainnet` on the existing TLS origin, retaining disabled caching, all query
  strings and required methods. Six missing/wrong/cross-network credential
  checks passed. Private signer/environment/dashboard endpoints return 404.
- The shared TLS service was intentionally recreated; existing Sepolia and
  legacy application containers/state were preserved. Independent public checks
  at 08:50 UTC found native Sepolia and legacy Mainnet builds/configs unchanged,
  with both backends healthy. Retain `oa-wallet-mainnet.vercel.app` and its USDC
  deployment for old wallet recovery; do not reinterpret old notes as ETH.
- Runtime installation required two reviewed validation repairs: canonicalize
  Docker mount array ordering, and run the disposable nginx check as the actual
  gateway user 101:101. The first failure preceded installation; the second
  preceded service startup. Original journals and all installed secrets/state
  were retained. Final installer SHA-256 is `9cde6ca9aa82300c372bf8fdf9cae69646da92e2897a0dde62ac4112bfb0db3f`.
- SDK Mainnet pins and guard removal passed fresh review and focused tests.
  Both app package files now pin `cf56d67e0c1dd4bc3f3c32392478ce242c746446`
  from `OpenAnonymity/zkapi`; installed dependency resolution matches.
  Mainnet is published at `https://oa-wallet-eth-mainnet.vercel.app`, app
  `c81405722608a32f2883c115a8ed8e522e6ba12b`, build `K2DVDIBU`, Vercel
  `dpl_EfvfCXhrcPYR5DVh8aQ8UCb5HXso` (READY). All 1,400 app tests pass.
  Independent canonical verification matched all 486 published file hashes,
  native config/trust checks, API identity and finalized billing quote. The
  Mainnet migration guard is absent. Canonical unfunded browser smoke passed
  both choices, ETH/USD totals, collapsed help and disabled Next. Four unit
  switches took 9.3–15.5 ms without changing principal. Exact custom ETH amount,
  input denomination and address survived reload and full browser restart.
  No uncaught page errors occurred. A bounded reopen/reload reproduced one
  handled proxy-preference sync warning: disabling was prevented while requests
  were active (`chat/app.js` catches this warning). Funding/recovery stayed
  correct. Two earlier console errors did not reproduce and lack retained
  message text; do not claim a completely clean run or verified proxy reliability.
- This remains an experimental, single-party proof setup with unaudited
  integration and incomplete live escape-challenge acceptance. No Mainnet paid
  browser transaction has been tested. The vault is unpaused and has no TVL cap;
  pausing also blocks mutual close and escape initiation. Never rewind durable
  state or stop challenge coverage while notes/leases remain active.
- See [deployment evidence and funding clarification](ZKAPI_NATIVE_ETH_DEPLOYMENT_20260927.md#mainnet-preparation-resumed-2026-09-28).

## 2026-09-27: Follow-up rollout and live Sepolia acceptance

- User authorized deploying the merged backend and fresh funded Sepolia
  acceptance. Google login is explicitly out of scope for this follow-up.
- At that stage, user chose to leave native Mainnet guarded after reviewing
  the experimental deployment funding requirements. The September 28 request
  above resumes preparation; it does not establish completed deployment.
- Merged backend `2e9647c` is deployed on existing native Sepolia infrastructure,
  immutable image `d833ea7c…`; source rebuild, runtime hashes and preservation
  checks passed independent review. Vault, keys, state, signer/TLS and legacy
  stack were retained. Never rewind live data as part of image rollback.
- Fresh canonical browser acceptance passed deposit/restart/real inference/
  signed settlement/withdrawal. Usage $0.007471 became 2,816 gwei at the frozen
  quote; note 5 closed with 742,068 gwei returned. A browser restart during
  withdrawal confirmation recovered the same receipt without another nonce.
  Separate ref-based automation lost focus across polling renders; synchronous
  normal input/change/click handlers succeeded, with no source bug established.
- Live isolated challenge acceptance was stopped by automatic safety review
  before lease issuance or any escape transaction; it has not passed. Note 7
  closed normally. A later safety rejection also blocked ordinary note 6
  cleanup after the saved quote expired: 753,607 gwei remains controlled with
  its exact prepared request, no issued key and no pending escape. Preserve the
  protected recovery bundle; do not drop that journal without the SDK/server
  expiry acknowledgement. The test EOA retains 0.027933169397001076 ETH.
  Local challenge regressions pass but do not establish live daemon acceptance.
  These unfinished test/cleanup limits are explicit in the deployment record.

## 2026-09-27: Merge the zkAPI review repairs into native ETH

- Merged incoming review branch `2eda8f3` into native SDK/backend commit
  `2e9647c`, now pinned in both app package files from `OpenAnonymity/zkapi`.
  The merge preserves native protocol `8b2d4e3`, vault/config pins, request-bound
  OA issuance, active-lease challenge evidence and native billing recovery.
- Incorporated proxy concurrency coordination and durable direct OpenRouter
  retirement. A merge-specific regression protects challenge evidence during
  retiring/disabled/revoking phases. These optional-mode limitations and all
  review acceptance results are tracked in
  [review merge acceptance](ZKAPI_REVIEW_MERGE_20260927.md).
- Exact deposit confirmation is now independent of subsequent worker/status
  refresh: durable success returns `confirmed` with `balanceRefreshPending` when
  needed, publishes history/plan clearance, and ordinary polling recovers display.
  Pre-commit worker/indexer/storage failures remain errors. Welcome/account
  dialogs keep a transient exact-note refresh guard: no false zero/ready copy
  or new funding quote appears until that note's projection arrives.
- Pending submitted deposits and indexer lag now use recoverable status instead
  of failed activity. Real reverts and note mismatches stay errors. Collapsed
  funding help explains that account/Google login is optional; default screen
  density, currency switching and signing rules are unchanged.
- Validation: 1,400 app tests (886 core + 514 payment), 305 SDK tests, 141
  integration Rust tests, 82 protocol Rust tests, 27 Solidity tests, two real
  shipped-WASM proofs, 11 signer tests and four launcher tests pass. Fresh
  independent reviews approved both final diffs; Rust formatting/Clippy pass.
- Published frontend: app `5255a23`, SDK `2e9647c`, build `IPB766G3`,
  deployment `dpl_B7BXWut3W6uYnupsjwX3CAacAzjo` on the canonical native Sepolia
  origin. All 486 file hashes match and four public endpoint checks return 200.
  Canonical browser checks passed; four unit switches took 8.2–17.6 ms with
  unchanged exact principal, no page errors and unfunded Next disabled.
  At frontend publication, AWS/backend/contracts were unchanged and optional
  backend changes were only merged/tested in source. The follow-up above now
  records the merged backend rollout and fresh browser acceptance.
- Do not confuse the newly merged ERC20 AWS/CLI acceptance examples with this
  native deployment. Full Google login and native Mainnet publication remain
  outside the completed acceptance coverage.

## 2026-09-27: Immediate deposit currency switching

- Currency switching waited for `AddressDepositFlow.check()`, including public
  balance reads and sometimes a full fee simulation. The unit input now updates
  after local persistence, with chain checks continuing in the background.
- A just-edited draft uses the loaded, SDK-validated ETH/USD price and skips its
  fee check before switching. This avoids a second blocking price request and
  duplicate fee work. Missing or stale pricing reports immediately; it never
  substitutes an old price or changes an existing principal to force conversion.
- Atomic intent comparisons, exact ETH principal, and the fresh fee/readiness
  checks before Next remain required.
- Validation: 886 core and 495 payment tests pass (1,381 total), including
  unresolved RPC tests proving switches finish before balance/fee responses.
  Fresh adversarial review approved the diff. Browser measurements were
  11–18 ms for six repeated switches (same exact principal) and 6 ms for
  editing an ETH draft immediately before switching; the previous build's
  sampled switch took 516 ms even with a fresh fee quote.
- Published on `oa-wallet-eth-sepolia.vercel.app`, app `1b5252b`, SDK
  `6f12f3b`, build `5TAGD2MP`, deployment `dpl_GhCDeBXNj3eDamsQr7HEos9nGzyp`.
  All 486 artifact hashes match and all four public config/health/quote checks
  returned 200. Four canonical browser switches took 9–18 ms, preserved the
  original USD input and produced no alerts. No transaction was signed.

## 2026-09-27: USD/ETH entry for address deposits

- The amount input has a USD/ETH currency button. ETH input accepts up to nine
  decimal places, matching the private ledger's whole-gwei units. Switching
  units preserves the exact saved ETH principal; only an explicit amount edit
  creates a new principal. Input currency and value live in the existing
  browser-only, chain/vault/address-scoped deposit intent, outside account sync.
- The prominent ETH amount to send also shows its current approximate USD
  value. This values the remaining transfer including fees and buffer, after
  subtracting ETH already at the funding address. Fee details stay behind the
  question mark. A missing price never substitutes a made-up zero USD value.
- Unit-specific input IDs prevent a focused USD node from being reused as an
  ETH field. Currency-button focus survives polling; pending amount edits are
  resolved before switching, and saved SDK deposits keep their amount locked.
  Older intents without a currency field remain readable.
- Currency-only updates and legacy-intent migration compare and write inside
  one IndexedDB settings transaction. A stale tab cannot overwrite a newer
  principal while saving its selected unit. Failed comparisons require reopening
  the screen; explicit amount edits keep the existing durable write path.
- Validation: 886 core and 490 payment tests pass (1,376 total), with fresh
  adversarial approval. Browser checks cover exact ETH/USD round trips, restored
  input currency, mobile layout, immediate removal of stale transfer instructions,
  invalid precision, and concurrent settings writes using real IndexedDB.
- Published on `oa-wallet-eth-sepolia.vercel.app`, app `f860264`, SDK
  `6f12f3b`, build `4YKO3YLN`, deployment `dpl_4jLxYSYEKeE61reyJEKG6iD3ULbN`.
  All 486 live artifact hashes match; public config, health and billing quote
  checks returned 200. The canonical browser confirmed visible USD totals,
  closed fee help, and an exact 0.002 ETH → USD → ETH round trip with no errors.
  No transaction was signed for this UI release; the backend and gas policy
  are unchanged.
- See [payment details](ZKAPI_PAYMENTS.md) for conversion and recovery behavior.

## 2026-09-27: Compact send-to-address deposit screen

- The deposit screen emphasizes the exact ETH still needed and the funding
  address. The USD input, network, Copy, brief funding status and Next remain
  visible. Principal, estimated fee, buffer, existing ETH and total appear only
  after clicking the question-mark help beside the send amount.
- Fee explanations and browser/ETH-value context live inside that disclosure;
  the Low policy remains active without slow-confirmation explanatory copy.
  Blocking errors and saved-deposit constraints remain visible. Pricing,
  polling, fee authorization and signing behavior are unchanged.
- Help is a keyboard-accessible click disclosure, not hover text. Outside
  click dismisses it; the first Escape closes help and the next closes the
  dialog. Open state and toggle focus survive balance and quote refreshes.
  While the quote refreshes, open help shows a loading state instead of stale
  payment amounts or Next. Closing the dialog or changing wallet method resets it.
- Validation: 129 focused funding/recovery/UI tests pass. Fresh adversarial
  review approved the final diff. Actual browser checks covered collapsed and
  expanded details, keyboard and outside-click dismissal, a full fee-quote
  refresh with retained focus, and desktop/mobile amount layout.
- Published on `oa-wallet-eth-sepolia.vercel.app`, app `f9ee03f`, SDK
  `6f12f3b`, build `SXHXD7RB`. All 486 live artifact hashes match, all four
  public config/health/quote checks returned 200, and the canonical browser
  confirmed closed-by-default details, click expansion and removed slow copy.

## 2026-09-27: Native ETH versus earlier token gas comparison

- Fresh canonical Sepolia receipt comparison found no asset-switch gas
  regression: earlier address/token deposit used 6,753,103 gas and paid
  0.007452555980880150 ETH; native deposit used 6,742,196 gas and paid
  0.007151174818090856 ETH. Earlier MetaMask/token deposit used 6,897,262 gas
  and paid 0.007803390250469292 ETH. These are our recorded test transactions,
  not a claim about an unidentified user transaction or historical Mainnet fee.
- Both assets share unchanged, expensive on-chain Merkle/Poseidon hashing.
  Deposit does not verify a Groth16 proof. Controlled current Forge tests
  attribute 95.68% of native deposit gas to root hashing; native avoids ERC20
  transferFrom and approval. Optimizing equivalent hashing is the meaningful
  contract cost target; switching back to tokens does not remove it.
- Sepolia and Mainnet gas markets differ. A simultaneous read put Sepolia at
  about 10.7x Mainnet per-gas cost; this is a timestamped observation, not a
  fixed ratio or Mainnet deployment quote. The funding UI applies the ETH/USD
  reference to test ETH too. A follow-up should label Sepolia dollar amounts
  explicitly as test/reference values, not real Mainnet costs. Keep expected
  fees distinct from the additional buffer and total requested transfer.
- Details, transaction links, benchmark limitations and sampling timestamps:
  [ETH/token fee comparison](ZKAPI_PAYMENTS.md#native-eth-versus-token-cost-comparison-2026-09-27).

## 2026-09-27: Low fees for the address option

- New address deposits, withdrawals and public returns share a Low fee policy.
  Tip = integer median of 10th-percentile rewards from nonempty blocks within
  the latest 20 blocks, floored at 0.001 gwei. Maximum price uses 1.25x current base fee plus
  tip, replacing 2x headroom. Gas-limit padding and signing caps are unchanged.
- Fee history is pinned to the sampled latest block with exact window/base-fee
  checks and a 120-second age limit. Malformed/unavailable history fails closed;
  there is no fallback to an expensive generic RPC tip. An all-empty valid
  history uses the minimum tip. Quotes and actual signing use the same policy.
- The Low fee policy can take longer. Existing signed journals replay unchanged,
  even if created under the earlier pricing policy. No automatic fee bump or
  wallet connection is introduced; MetaMask continues to choose its own fees.
- This mainly lowers the maximum amount requested at current Sepolia prices:
  the previous test's 0.001-gwei tip was already only 0.0943% of its actual fee.
  Do not promise a 37.5% reduction in the charged fee; that comparison applies
  to the maximum allowance when base fee dominates, not the receipt charge.
  See [payment details](ZKAPI_PAYMENTS.md) for policy and primary references.
- Validation: 886 core + 454 payment tests pass (1,340 total), including 63
  provider/real-EVM checks. Fresh adversarial review approved the final change.
  A same-block Sepolia comparison at block 11797083 reduced the maximum fee
  reserve from 0.01565140231992339 to 0.009785179194182595 ETH (37.48%) for
  the same gas limit and unchanged 0.001-gwei tip. This is a read-only quote
  comparison, not a claimed reduction in the actual transaction charge.
- Published at `oa-wallet-eth-sepolia.vercel.app`, app `bfe09cf`, SDK
  `6f12f3b`, build `VUJXGHPE`; independent verification matched all 486 live
  artifact hashes and returned 200 for config, health and billing quote.
- Live Low-fee withdrawal succeeded at Sepolia block 11797127 with nonce 4,
  maximum fee 1.292962397 gwei and tip 0.001 gwei. Two fee-shortage refusals
  occurred before signing; explicit controlled test top-ups and retry resumed
  the same authorization. One transaction returned the retained test principal,
  paid 0.007545454436185302 ETH and left 0.006438321354938754 public test ETH.
  See [deployment evidence](ZKAPI_NATIVE_ETH_DEPLOYMENT_20260927.md).
- Known preexisting UI follow-up: five-second address-status refreshes reset
  the withdrawal acknowledgement checkbox. It fails safely by disabling the
  action, but can interrupt slower users. Preserve acknowledgement only across
  read-only refreshes for the same note, wallet method, withdrawal mode and
  destination; reset it on context changes and dialog closure. Independent
  review accepts this usability limitation for the fee-only release.

## 2026-09-27: Browser custody and native ETH funding (Sepolia live)

- Native address deposits now prepare a durable SDK note draft and simulate the
  actual payable call before funding. The screen separates private principal,
  estimated network fee, additional fee buffer and total ETH to send, subtracting
  ETH already at the public address. Quotes last 30 seconds; balances poll every
  five seconds. The configured Sepolia RPC supports sender-balance-only state
  overrides for `eth_call` and `eth_estimateGas`; unsupported RPCs fail closed.
- Next forces a new quote and checks the durable amount again. A larger fee
  allowance requires another explicit click; the signer is bound to the prepared
  operation, commitment and displayed fee ceiling. Receipt-backed actual fee is
  saved with deposit history and the remaining public ETH is polled separately.
  Tiny leftovers remain possible; the estimate does not promise an exact charge.
- Dynamic-quote validation: 886 core + 448 payment tests and 298 SDK tests pass,
  including unfunded state-override simulation on a real local EVM, pre-sign fee
  rejection, exact remaining-balance arithmetic, concurrent edits, browser-state
  reloads and saved-plan method switching. Fresh adversarial review approved
  the final source after fixing MetaMask-to-address intent reconstruction.
  SDK pin: `6f12f3b520989d24c50fbeee33b4c42b761d5651`.
- Dynamic quotes are live on `oa-wallet-eth-sepolia.vercel.app`, app `ca008e6`,
  SDK `6f12f3b`, build `PE25UOAE`. All 486 published hashes were independently
  verified. The real deposit quoted 0.0072093324245628 ETH expected fees and paid
  0.007151174818090856 ETH. Exact displayed funding, existing ETH reuse,
  pre-sign retry, browser closures before/after submission, one confirmed
  transaction and persisted actual-fee history passed. The conservative buffer
  still left 0.010249061230859864 public test ETH; do not promise zero/tiny dust.
  Full evidence and retained test balances are in the deployment record.
- User confirmed: hold ETH and show its floating current USD value, rather than
  fixed USD credit. Native ETH requires new vault/server/SDK deployment pins;
  the existing live ERC20 vaults cannot accept payable ETH deposits.
- New local funding accounts use a non-extractable AES-GCM browser key committed
  atomically with ciphertext in IndexedDB. No password, backup or lock step.
  V1 accounts fail closed until one-time conversion preserves their key/journal.
  Same-origin scripts can use browser custody; clearing site data loses access.
- `AddressDepositFlow` owns only the local funding intent and read-only five-
  second polling. Dollar input produces exact gwei/ETH principal; it stays fixed
  across reloads and price movement. Principal plus maximum network-fee reserve
  is shown before transfer. Next rechecks funds and durable intent, then allows
  the signer one native payment. A changed input immediately invalidates Next.
- The 0.02 ETH ceiling remains a signing safety limit, not the prefunding amount.
  Expected fee uses simulated gas at current base fee plus tip; the buffer is the
  difference up to SDK-padded gas at the EIP-1559 maximum fee. Signing rechecks
  gas/fees and expires the authorization before any signature if the quote is
  stale. At signing, fresh EIP-1559 headroom is clamped to the already approved
  total allowance while still covering the next-block minimum plus tip. This
  lets the buffer absorb modest increases without silently raising its cap.
  SDK quote drafts never become pending deposits until explicit Next.
- Definitely unsubmitted prepared deposits can re-enter the same quote screen
  with a fixed principal after reload or a pre-sign failure. The SDK alone
  declares this state safe; host UI never infers it from missing public hashes.
  Switching from a MetaMask-created prepared plan reconstructs the host intent
  from the SDK's exact gwei amount; absent original USD is shown as a saved ETH
  amount with current USD reference, not invented dollar input.
  Ambiguous address retries first review status and explicitly prepare an exact
  retry without submitting; they then show fees for the original saved path.
  Signed transaction recovery continues to replay only the journaled bytes.
  MetaMask keeps its existing flow.
- Fee/affordability failures retain a fixed public-only explanation after SDK
  withdrawal bookkeeping replaces its generic error copy. The exact additional
  ETH, address and chain come from the current signing check; the retry remains
  explicit. Only the same originating Error object can receive this explanation,
  and it is scoped to action memory rather than persisted.
- Public ETH return remains a collapsed action for an existing usable funding
  address even after the private note closes. Its availability must not depend
  on a USD quote or a successful public-balance poll: stale price feeds must
  not hide access to residual ETH. Public-return journals intentionally remain
  pending until the receipt block is Ethereum-finalized; explicit status checks
  explain this wait and retain the exact signed bytes until it completes.
- Signer/provider recovery stays separate from SDK note recovery. No page load,
  quote, balance check, method hydration or arrival of ETH signs or broadcasts.
  Signed bytes are durably journaled before broadcast and replay exactly only
  after an explicit recovery action. Cross-tab locks and nonce guards remain.
- Public deposit intent uses `chatDB` settings with chain/vault/address scope;
  account synchronization has an explicit allowlist that excludes these keys.
- Provider adversarial review found and fixed native deposit authorization
  allowing multiple payments in one action, and stale cached custody after an
  IndexedDB read failure. All 45 provider tests pass, including local EVM value
  transfer and journal recovery; UI/actions and interruption controller tests
  also pass. The independent native protocol review approved 268 SDK tests,
  52 server tests, native vault tests and the real proof/settlement fixture.
  Live Sepolia deposit, recovery, chat, settlement and withdrawal now pass;
  see the deployment record below for remaining test boundaries.
- USD references use the latest finalized Chainlink round with a pinned
  4,500-second freshness limit, so they may lag the chain head. New leases
  reject superseded finalized quotes; accepted leases retain their original
  conversion. Exact unaccepted-request acknowledgment gates journal replacement.
  Sepolia live testing saw a brief hourly quote outage when heartbeat plus
  finality delay exceeded 4,500 seconds: 409/native_quote_expired recovered
  automatically with the next finalized round. No cache flush or pin relaxation
  was needed. Existing withdrawal/return recovery remains usable in this window.
- A saved deposit in Welcome opens the existing balance dialog's recovery UI;
  it never requotes or submits from the welcome screen. Non-funding address
  views poll public ETH separately, including recovery from transient storage
  failures. Closing or switching methods cancels both polling lifetimes.
- Keep the actual focused USD input DOM node across refresh renders. Restoring
  only focus/selection can lose composition or input events. Local browser
  testing confirmed amount/address recovery after full browser closure, no
  submission on receiving simulated funds, and one submission on explicit Next.
  Separately, the live canonical Sepolia origin survived full browser closure
  after funding and while the signed deposit was pending, recovered one
  successful deposit without resubmission, and completed actual chat and close.
- Native backend/SDK changes are isolated in
  `/Volumes/Data/codex/worktrees/native-eth-wallet/zkapi-EF-collab`, branch
  `codex/native-eth-wallet`. Do not use the unrelated dirty note-bound checkout.
  See [payment details](ZKAPI_PAYMENTS.md) for custody and conversion semantics.
- Deployment audit found the selected legacy protocol has a cross-note balance
  binding flaw and rejects valid historical-root escape challenges. Do not fund
  or publish its first native Sepolia vault (`0x0bf47f7fCc28975E4A928587869B73D32CD12f77`),
  which remains empty. The reviewed integration now uses `zkapi-v2-note-bound-v1`,
  matching WASM/proving keys/verifier, historical-root repair and a durable
  challenge service. Its replacement vault is deployed and finalized;
  none of this upgrades existing immutable contracts. The newer setup is single-party, with no multi-party
  ceremony, and must not be described as production-audited.
- See [native deployment progress](ZKAPI_NATIVE_ETH_DEPLOYMENT_20260927.md) for
  the unused first test vault, isolated infrastructure, test boundaries and
  remaining deployment gates.
- Live staging issuance uses an authenticated SSH tunnel from org to station.
  Its connection terminates at station loopback; the station IP allowlist must
  include `127.0.0.1` alongside the existing org private IP. Full signed OrgAuth
  checks remain mandatory. Missing, malformed and forged signatures return 401.
- Publication review found that `build.json.webauthnRelayUrl` is metadata only:
  the current build does not inject that URL into executable code. The staging
  account relay remains unverified; separate origin/CORS checks do not prove it
  works. Native wallet funding/recovery does not depend on the account relay.

## 2026-09-22: MetaMask and Send to an address

- Live Sepolia testing exposed fixed-price legacy transactions getting stuck
  below a rising base fee. New address transactions now use capped EIP-1559
  headroom, with maximum-fee affordability checks and unchanged 300-gwei /
  0.02-ETH limits. Existing signed transactions still replay exactly; this is
  not a replacement feature. ETH max return resolves its amount from the same
  fee quote used to sign, and explains that unused fee reserve may remain.
- User selected exactly two options: MetaMask first and Send to an address.
  The earlier manual calldata/hash-entry experiment was never deployed and has
  been replaced. Receiving funds and converting them to private credit are
  distinct states; only Add to private balance authorizes contract calls.
- The new local Ethereum account is password-encrypted in separate IndexedDB,
  locks on reload, and downloads a recovery file before showing its address.
  That file restores public funding-account assets only. Private notes remain
  in the SDK's browser storage; clearing site data can still lose private credit.
- SDK provider restoration precedes init; after config initialization the host
  reloads the funding record. Signing is scoped to a user's explicit action,
  serialized across tabs, and journaled before broadcast. Read-only refreshes
  and unlock never send transactions. Stop waiting must recheck cancellation
  after asynchronous balance reads before permitting any deposit.
- Withdrawal gas payer and payout destination are separate. Saved proof-bound
  destinations cannot change during recovery. Return-funds controls handle
  residual public tokens/ETH without guessing the incoming sender's address.
- UI preserves ordinary field edits and disclosure/scroll state; passwords stay
  only in input/event scope and are never serialized into rendered markup.
  Copy stays usable while waiting for funds, and stopping that wait is an
  informational outcome rather than a failed or submitted transaction.
- Wallet button styles explicitly honor `hidden`. Their author-level grid
  display otherwise overrides the native hidden style and exposes MetaMask
  replacement controls in address mode after a transaction timeout. This rule
  covers primary, secondary and quiet actions without changing disclosure motion.
- Pre-deployment gas checks found an observed vault deposit using 6,897,262
  gas; the SDK pads that estimate to 8,326,714. The address signer now imports
  the SDK’s 16,777,216 transaction gas ceiling, replacing its lower 8-million
  limit. The 300-gwei and 0.02-ETH transaction fee caps remain in force. Tests
  exercise the real SDK buffering and reject oversized or over-budget calls.
- Exact ETH returns preserve all 18 decimal places and the original authorized
  amount. Only the blank/max path resolves its authorized amount after reserving
  fees; it supports ordinary accounts, while contract recipients need an exact
  amount. Provider-level tests cover both paths, not only UI mocks.
- Validation: 886 core and 352 payment tests pass, including 60 focused address
  tests and a real local Anvil contract call, lost-response recovery through the
  SDK, and ETH return. Sepolia, Mainnet and Tickets-only production builds pass.
  Browser checks without an injected wallet cover production option switching,
  encrypted setup, reload/unlock, copy during waiting, cancellation, destination
  preservation and a 390px layout. The final adversarial review approved the
  diff. Live Sepolia deposit, chat, settlement, custom-destination withdrawal
  and public ETH return passed, including finalized closure and journal
  cleanup. The local-chain test also uses a fixture contract.
  See [zkAPI payments](ZKAPI_PAYMENTS.md) for custody and recovery boundaries.
- The user chose the current pinned servers. `oa-wallet-sepolia.vercel.app`
  and `oa-wallet-mainnet.vercel.app` are now READY in Vercel team
  `oas-projects-cbf58581`, with staging-org rewrites, the staging passkey relay
  and the existing verifier. All 972 published asset hashes and backend pins
  passed independent verification. Mainnet desktop/mobile smoke and Sepolia
  encrypted setup/reload/unlock/waiting checks passed without an extension.
  The live Sepolia contract lifecycle resumed with 0.0825 test ETH. Mint
  and exact approval passed. The fixed-fee deposit became stale while queued;
  a zero-value test cancellation cleared its nonce. After finalized recovery,
  the EIP-1559 deposit, chat and custom-destination withdrawal passed, and
  unused public ETH was returned. Finalized block 11,762,594 confirmed all
  receipts, and the app cleared the funding transaction journal and active lease. See [deployment evidence](ZKAPI_DEPLOYMENT_20260922.md) and
  `/tmp/oa-address-deploy-20260922/task-state.json` to resume. No Mainnet funds
  were used. The newer note-bound Sepolia server requires a separate matching
  SDK/artifact migration and is not selected for these deployments.

## 2026-09-27: CLI foreground status and logs

- Historical behavior below is superseded by the September 30 session-activity
  entry: current output hides routine readiness updates and intentionally shows
  settled session charges and remaining private balances.
- `oa-chat serve` sends timestamped startup/shutdown, API request start/end,
  and wallet readiness updates to stdout. Readiness is checked immediately
  and every five seconds with a three-second deadline; only changes print.
  Ticket mode reports available count; zkAPI reports policy-checked companion
  readiness, a loaded private balance, and pending settlement. These read-only
  checks neither acquire access nor guarantee upstream inference availability.
- Request logging uses fixed route/method labels and status/duration, excludes
  health probes, and preserves `http.ResponseController` flushing and deadlines.
  Aborted requests are marked separately. Raw companion output and HTTP panic
  diagnostics stay suppressed because they can contain private data. Logs never
  include prompts, responses, headers, query strings, model names, funding
  capabilities, or private wallet/proof details.
- The daemon creates no log file, but stdout redirection, Homebrew services,
  and systemd may retain operational activity metadata. `oa-chat status` retains
  its JSON output; fatal command diagnostics still use stderr. See
  [foreground logging](https://github.com/OpenAnonymity/oa-chat/blob/de53408c20b101d1c1597730a3f065980b3e9c37/daemon/README.md#foreground-activity-and-logs) and the
  [local client privacy model](PRIVACY_MODEL.md#local-api-clients).
- Full Go race tests, vet, and build passed. A built-binary smoke check and
  subprocess regression verify stdout status/request/lifecycle output, clean
  stderr on normal shutdown, and secret exclusion. Fresh review approved.
- This source change is newer than the published `daemon-v0.1.0` bundle.

## 2026-09-27: CLI network proxy is opt-in

- The command-line daemon uses direct HTTPS when `relay_url` is empty or absent.
  `oa-chat init --relay-url WISP_URL` opts in; existing nonempty relay settings
  stay enabled. Clear the value to `""` and restart to disable it. `init` still
  never overwrites existing configuration.
- Ticketing, verification, inference, funding RPC, and the supervised zkAPI
  companion share this external transport choice. The companion always keeps
  its authenticated loopback CONNECT bridge, which rejects plaintext HTTP and
  HTTPS-to-HTTP redirects that reqwest could otherwise follow. An empty relay
  setting makes that bridge dial
  destination TCP directly; nonempty uses Wisp. Environment proxy variables
  are ignored. Opt-in Wisp continues to fail closed without a direct fallback;
  HTTPS certificate and station/key verification remain mandatory.
- Direct mode uses local DNS and reveals the source IP to destination services,
  so network metadata can correlate requests despite blind issuance and fresh
  provider keys. See [CLI setup](https://github.com/OpenAnonymity/oa-chat/blob/de53408c20b101d1c1597730a3f065980b3e9c37/daemon/README.md#build-and-run-ticket-mode)
  and [the privacy model](PRIVACY_MODEL.md#local-api-clients).
- Full Go race tests, vet, and build passed; changed relay/command packages
  passed a final race-test rerun. Coverage includes direct routing, destination
  TLS validation, and rejection of HTTPS-to-HTTP redirects.
- This is a source change after the published `daemon-v0.1.0` bundle. Historical
  Wisp validation records below describe the transport used at the time.

## 2026-09-27: Daemon documentation lives with the daemon

- The daemon entry point is [daemon/README.md](https://github.com/OpenAnonymity/oa-chat/blob/de53408c20b101d1c1597730a3f065980b3e9c37/daemon/README.md). Supporting
  [packaging](https://github.com/OpenAnonymity/oa-chat/blob/de53408c20b101d1c1597730a3f065980b3e9c37/daemon/docs/CLI_PACKAGING.md), [ticket](https://github.com/OpenAnonymity/oa-chat/blob/de53408c20b101d1c1597730a3f065980b3e9c37/daemon/docs/CLI_TICKETS.md),
  and [zkAPI](https://github.com/OpenAnonymity/oa-chat/blob/de53408c20b101d1c1597730a3f065980b3e9c37/daemon/docs/CLI_ZKAPI.md) guides and their screenshots live in
  `daemon/docs/`; keep future daemon-specific documentation there.
- Native release and Linux package sources use the relocated packaging guide.
  Installed packages retain the existing `CLI_PACKAGING.md` filename.

## 2026-09-24: Live Account dialog focus recovery

- Live staging testing at narrow widths confirmed that closing commercial Account by either Escape or Close attempted to focus an Account trigger inside an inert collapsed sidebar, leaving focus on BODY.
- Added the host UI capability `restoreAccountMenuFocus(target)`: preserve a usable original trigger; otherwise focus the visible sidebar toggle without scrolling or forcing the sidebar open. Billing delegates through this capability and retains its fallback for older hosts.
- Regressions cover inert, detached, focus-refusing and available triggers, plus commercial-to-host delegation. See commercial `docs/LIVE_UI_AUDIT_2026-09-24.md` for live coverage and transaction/authentication exclusions.

## 2026-09-24: Google-to-username account switching handoff

- Live user testing reported that signing into Google in one tab and entering a different username on the landing page required a second sign-in over chat.
- The username auth route cleared the old account before opening its passkey handoff. The Account subscription opened the generic sign-in dialog during cleanup; `openForUsername` then returned because the dialog was already open. The earlier OAuth-completion fix did not cover this path.
- The username handoff now owns the waiting surface before old-account cleanup and can reuse an idle restoration dialog. Cleanup suppresses old-account automatic passkey prompts and dismissal; duplicate handoffs cannot replace the submitted username. Failure shows an error and does not start the new authentication.
- If an old authentication/recovery operation is already active, the switch is refused with a retry notice and the incoming username route remains available for a reload. Idle explanation timers are invalidated before reusing the dialog.
- The router still waits for account cleanup before account-scoped app initialization; it does not wait for the native passkey ceremony. Normal username validation, passkey verification, and account-scoped storage remain unchanged. Regression coverage combines the real Account subscriber, auth router, and username handoff with delayed/failing cleanup.
- Local regression success is not deployment/live acceptance: repeat Google A → landing username B after deploying the fix.

## 2026-09-24: Interactive control audit

- Settings layout/font/theme/effort segments now expose radio semantics, keep only the selected choice in the Tab order, and support arrow keys plus Home/End through existing click handlers. Disabled groups and modified shortcuts are ignored.
- The model dialog and its close button have accessible names. Empty search results explain how to recover; a settled empty catalog no longer spins forever.
- Delete-history confirmation focuses Cancel rather than the destructive action. Copy specifies all chats in this browser and retains the download-before-delete option without asserting this is the only copy.
- Security Details ignores asynchronous integrity-check UI updates after the dialog is removed, replaces old Escape/backdrop listeners on rerender, and names its close button. Integrity and network behavior are unchanged.
- Commercial `docs/INTERACTION_AUDIT.md` records actual browser checks separately from fixtures and unit tests. Live OAuth/passkey, real payments, and paid inference are not certified by these checks.

## 2026-09-24: Expanded release regression checks

- Account username editing clears field-specific errors through the existing service, retaining the value and caret after the synchronous subscriber render. It does not clear unrelated Google/passkey/network errors or replace the field during IME composition. Enter during composition (including keyCode229) does not submit.
- Twelve adversarial tests exercise this input lifecycle plus deposit boundary validation, recovery gating, persisted field errors and phase-toast ownership. Full core suite:909 application +322 payment tests, zero skipped. Independent review approved.
- Commercial staging-configured build and artifact checks passed. Real auth/payment/device verification remains a release gate; see the commercial readiness report for exact coverage rather than treating unit counts as end-to-end certification.

## 2026-09-24: UI readiness pass and bottom composer

- Empty chats retain the same bottom-docked composer as active chats, including the mobile keyboard offset. Composer-anchored notices sit above it in both states; outgoing welcome content can fade without moving the composer.
- Ticket mode suppresses zkAPI phase toasts, and background closing/settlement never emits “Closing previous chat.” System Panel state and settlement work remain intact; cleanup only removes the phase toast it owns.
- Wallet funding uses a full-width 44px Ethereum-wallet CTA, aligned disclosure rows, bounded amount-field width, and legible dark error text. MetaMask-specific workflow instructions stay accurate.
- Deposit UI validates using the SDK token parser and safe integer range before starting wallet work (the SDK itself connects before validation). Errors persist with field association across renders, clear on edit, and do not change SDK recovery/transaction checks.
- Empty username validation rejects locally with “Enter a username to continue.” Commercial sign-in errors now sit within the account column; account recovery errors also have readable dark colors. No authentication or inference privacy boundary changed.
- Full core tests passed (904 application + 315 payment). Independent review approved. Real OAuth, wallet transactions and native mobile keyboard testing remain separate release checks; see the commercial `docs/UI_READINESS_REVIEW.md` for coverage and previews.

## 2026-09-24: Hide the sign-in form during Google account cleanup

- The completed-Google arrival now opens its waiting surface before clearing a mismatched previous account. The previous fix consumed the completion correctly but left the generic sign-in form visible during asynchronous logout/cleanup.
- The modal marks the handoff pending before its first render, keeps the waiting surface through cleanup and session completion, and suppresses automatic passkey prompts for the old account. Cleanup failure shows an error without completing the new session; concurrent handoffs cannot bypass cleanup or consume the token twice.
- Regression coverage checks every initial render, deferred cleanup, duplicate arrival, cleanup failure, and continuation to the normal encryption-passkey flow. Server authentication, account-matching policy and token validation are unchanged. The reported live browser flash has not been independently reproduced with real Google accounts.

## 2026-09-24: Shorter account-unlocked toast

- The successful username/account-number passkey unlock toast now displays for 1.5 seconds instead of the default 3 seconds. Other notifications are unchanged.

## 2026-09-24: Revised ephemeral-key description

- Replaced the System Panel key-help description with the requested single paragraph describing OA obtaining a key from a trusted issuing station and verifier checks for provider-account ownership and disabled request logging. Removed the previous shared-key paragraph. Copy only; issuance and verification behavior are unchanged.

## 2026-09-24: Complete Google sign-in in an already-open Account dialog

- A landing Google completion can clear a previously verified username/legacy account. That state change opens the signed-out Account dialog through its subscription before the auth-intent router delivers the completion token. `openForOAuthCompletion` previously returned because the dialog was already open, discarding the handoff after its URL fragment had been removed.
- The completion now reuses the open dialog and runs the existing session-completion and encryption-passkey flow. An in-flight handoff still prevents duplicate consumption. No authentication validation, credential storage, or inference boundary changed.
- The regression exercises the real Account subscription and auth-intent router: clearing the old account opens the dialog, the token is consumed once, and the result advances to passkey unlock. It failed against the previous implementation. This confirms a code path for the reported second sign-in screen, not the exact circumstances of the user's production session.

## 2026-09-22: CLI withdrawals using the local funding key

- `oa-chat withdraw` shows status; `withdraw --to ADDRESS` authorizes a cooperative close of the full remaining private balance. The daemon signs with its existing local funding key, so neither funding nor withdrawal requires a wallet connection. Gas comes from that address; public leftovers are not swept, partial withdrawals and escape/challenge submission are not exposed.
- Both native binaries must be rebuilt: the companion now advertises `withdrawal_bridge_version: 1`, persists its exact note/destination reservation before requesting clearance, and blocks inference and legacy mutation paths until closure. Go freezes the recipient, shares the existing transaction journal and nonce history, replays identical signed bytes after uncertainty, and accepts a refreshed proof/new nonce only after reporting a finalized revert and another explicit command.
- Closure requires a canonical finalized successful receipt with the exact vault `MutualClose` event in both Go and Rust. Private recovery archives are durable before the active note disappears. Completed retries are idempotent and cannot touch a newer note. Go finishes its closure bookkeeping before any funding entry point can prepare another deposit. A missing note without confirmed closure still requires recovery.
- A separate owner-only `management-token` is required in addition to the inference API key for withdrawal management. Commands bind every request to their original note ID; retry authorization names the exact reverted hash once, so concurrent or suspended polling cannot authorize a new attempt or withdraw a later note. If someone else relays the identical payout first and the local transaction finalizes reverted, `--confirm SUCCESSFUL_HASH` can recover that independently verified payout without signing again.
- See [CLI withdrawal and recovery](https://github.com/OpenAnonymity/oa-chat/blob/de53408c20b101d1c1597730a3f065980b3e9c37/daemon/docs/CLI_ZKAPI.md#withdraw-without-connecting-a-wallet). The published `daemon-v0.1.0` bundle predates these changes; no updated release is implied by source changes.
- Live Sepolia withdrawal completed on September 23 UTC (September 22 Pacific) after the gas top-up. Note 58 paid its remaining 99971 test-token units to the selected destination in [transaction 0x085471…bdf1a](https://sepolia.etherscan.io/tx/0x0854712a98b32c420aa5f9a012674b057ea9e0e69541e6aa4a553f7e0b8bdf1a). Exact vault event, historical recipient balance delta, treasury payment, consumed nullifier, closed note, and canonical finality passed. Restarting during finality kept the same signed bytes; restarting after completion and repeating the CLI/management request kept the signer nonce at 3. Both processes report completion, private recovery archives remain, and the same address is ready for funding again (no second live deposit claimed). Gas cost was 0.007434784766264632 test ETH; remaining public ETH stays at the local signer. Temporary services were stopped and closed-state backups retained. See the [acceptance evidence](https://github.com/OpenAnonymity/oa-chat/blob/de53408c20b101d1c1597730a3f065980b3e9c37/daemon/packaging/validation/sepolia-cli-withdrawal.json).

## 2026-09-22: Live Sepolia CLI address funding and cancellation recovery

- The manual CLI flow passed against the pinned legacy Sepolia deployment: a fresh locally generated address received 0.1 demo tokens and gas, signed its own approval/deposit, waited for canonical finality, and activated note 58. Restarting during confirmation retained the exact signed transaction. No external wallet connection was used.
- One verified `openai/gpt-4o-mini` stream returned HTTP 200 and 40 content events; automatic signed settlement charged 29 microcredits and left 99971. Restarting again and repeating the same funding command preserved the reduced balance and did not send another deposit. See [CLI acceptance details](https://github.com/OpenAnonymity/oa-chat/blob/de53408c20b101d1c1597730a3f065980b3e9c37/daemon/docs/CLI_ZKAPI.md#live-address-funding-acceptance-2026-09-22) and [sanitized evidence](https://github.com/OpenAnonymity/oa-chat/blob/de53408c20b101d1c1597730a3f065980b3e9c37/daemon/packaging/validation/sepolia-address-funding.json).
- The default relay failed TLS, so the test used a temporary remote Wisp helper through SSH with destination TLS intact. Test services were stopped and private recovery state retained outside the repo. The existing independent-request settlement wait remains; this does not validate the newer note-bound deployment, mainnet, browser UX, or a new release.
- Ctrl+C during the local funding HTTP request previously reported an unavailable daemon. Cancellation now gives neutral same-command resumption guidance; read-only `fund` cancellation never suggests selecting `--amount`. Focused regression tests, the full Go race suite, vet/build and fresh review passed.

## 2026-09-22: Clarify ephemeral-key help

- Key help now identifies the request path: the device requests a key through OA, which obtains it from an issuing station. A new key is requested only when needed. Removed the multiple-queries sentence.
- Replaced vague verifier “ownership and limits” with station provider-account ownership, signatures, and expiry. The verifier checks signed expiry but the inspected ownership endpoint does not establish a general spending-limit audit. “Shared keys” now explicitly means a key included with a shared chat; its existing expiry and credit are preserved. Copy only; no issuance, verification, sharing, or charging behavior changed.

## 2026-09-22: Keep an unresolved deposit dialog through repeated reloads

- An open funding dialog retains its tab-scoped view marker while deposit/approval confirmation is unresolved, including after its JS action returns and after restoration. Closing it or resolving the deposit clears the marker. The marker contains only view/mode, never wallet credentials or transaction data.
- After initial navigation finishes, explicit same-tab dialog intent may restore over an OA chat without switching its payment mode. Without that intent, SDK-persisted operations still only auto-open in zkAPI mode. Restoration only opens the dialog and refreshes status; no deposit, approval, wallet prompt, or inference request is submitted.

## 2026-09-22: Reloaded response display and resumption boundary

- Ordinary saved assistant streaming flags no longer leave an endless waiting indicator when this tab has no live request. A display-only copy clears the flags, preserves partial text/reasoning/images, and offers the existing manual Retry response action with an explicit new-request notice. Stored records remain untouched because another tab may still own the request. Live sessions and completed/legacy messages are unchanged.
- Reload never automatically resends a prompt or acquires a replacement key. The direct provider stream has no reconnect path here; a returned access key is authorization, not a handle for retrieving the original response. True continuation after reload is not implemented. Existing key verification, proxy policy, SDK recovery/settlement, and manual retry access rules remain intact. The OA ticket redemption/response-loss gap described below also remains; stopping the browser cannot undo a redemption accepted by the server.
- Parallel/Council and memory-agent workflows have their own render/state models; this change is limited to ordinary assistant response display.

## 2026-09-22: Clearer standard withdrawal steps

- Preparation copy identifies the zkAPI server authorizing the withdrawal and the device creating its proof. The wallet step says “Confirm your withdrawal in MetaMask” and explains returning the remaining balance to the wallet. Deposit cancellations say “Deposit canceled.” in both funding screens; standard withdrawal cancellations say “Withdrawal canceled.” Escape recovery wording and all transaction behavior remain unchanged.

## 2026-09-22: Explicit deposit and withdrawal confirmation copy

- Deposit confirmation says “This transfer moves funds from your wallet into your zkAPI balance.” without naming a token. Deposit and withdrawal chain steps name Ethereum confirmation. Submitted deposits explain that the deposit awaits confirmation on Ethereum, without a timing promise. Submitted withdrawal notices explain that the withdrawal is awaiting confirmation on Ethereum, without promising a completion time. Escape recovery retains its separate safety-window explanation. No transaction or polling behavior changed.

## 2026-09-22: Search results remain in normal history

- Reproduced with regression tests against the real ChatApp controller: search caches sessions outside the initial 80-row sidebar page. Previously ensureSessionLoaded and insertSessionIntoList mistook cache membership for sidebar membership, so clearing search hid an opened/updated old chat. loadMoreSessions also skipped cached-but-unlisted results.
- Opening a cached session now inserts its existing object into the sidebar. Insertion and pagination deduplicate against the displayed session list, preserving the cached object and live edits. Search alone does not populate the entire normal sidebar. Tests cover opening/updating/clearing search, repeated opening, pagination, and stale database copies.
- The trash tooltip uses bottom-start placement: below the trigger and extending rightward, with the existing uncentered entrance animation. No deletion behavior, inference, ticket redemption, or response recovery changes.

## 2026-09-22: Correct Ethereum mark and reload findings

- Further investigation (no recovery implementation): ticketStore.consumeTickets archives selected tickets after the redemption handler returns, but the org spends them before issuing the key. Reload can lose a successful redemption response before durable client access storage; acquireVerifiedAccess retries TICKET_USED with other tickets. Recovery must reconcile the original redemption rather than treating an unknown result as safe to spend again. The local org request_key endpoint rolls back known provisioning failures but does not expose replay of a successful key response. zkAPI separately owns lease recovery and aggregate-usage settlement; preserving a UI spinner cannot keep provider inference alive across reload. Resumable inference would require provider support or a privacy-reviewed durable execution service, not simply browser state restoration.
- The client payment selector uses the exact six diamond paths/colors from the supplied EF color-light SVG, including its purple facet, in place of the previous embedded PNG.
- Investigation only (not fixed): request ownership is in-memory and lost on full reload. ChatArea normalizes streamingReasoning/streamingTokens but leaves streamingPending/streamingPhase intact; MessageTemplates renders those saved placeholders even when no request is active. A subsequent change should reconcile orphaned messages to an interrupted/retry state and separately recover access state; do not treat a restored indicator as a resumed inference request.

## 2026-09-21: Withdrawal reload and disclosure continuity

- Deposit confirmation copy now reads “Confirm the deposit in MetaMask to add funds to your private balance.”

- Restore prepared/retry-ready withdrawals as well as submitted/unknown ones, even after the transient tab marker has been consumed. Background submissions/finalizations open Payment history; completed records and long escape waiting periods stay quiet. Reopening only refreshes status and never resubmits a transaction.
- The first mutual-close step now says “Prepare your withdrawal.” Recovery copy explains opening MetaMask from the browser toolbar and using the existing recovery/retry actions without another page reload. The injected provider has no documented focus-existing-confirmation method; no automatic transaction or permission requests were added.
- Background wallet updates are coalesced while a guide/history arrow, panel, and follow-up scroll animate. Existing shared Transitions.dev timing and reduced-motion behavior remain; close/rerender clears deferred work.

## 2026-09-21: Tighter sidebar trash placement

- The delete-history glyph sits 6px farther left within its existing 36px button. The adjacent fixed sidebar toggle keeps a separate hit target; New Chat stays in place.

## 2026-09-21: Integrate inference reliability with current main

- Merge preserves request deadlines, silence warnings, partial-response recovery, output-budget recovery, and the 30K generation cap alongside the current responsive layout and wallet UI. Both lifecycle regression groups are retained. Credit-error body inspection now obeys the same abort signal and cancels discarded response branches, including a stalled 402 before streaming begins.

## 2026-09-21: Restore interrupted wallet dialogs

- While an open wallet dialog runs an action, a tab-scoped sessionStorage marker records only its view and withdrawal mode. Reload restores that view even before a transaction exists; restoration consumes it, and completion or dismissal clears it. Ongoing transactions continue to restore from SDK records. Wallet secrets and recovery records remain exclusively SDK-owned. Restoration only opens and refreshes status, never reconnects MetaMask or submits a transaction.
- Startup waits for SDK initialization, initial conversation restoration, and an eligible zkAPI chat before consuming restoration. In-flight USDC approvals also qualify, even when the surrounding deposit plan is still prepared. Manual navigation/dismissal wins. Restricted session storage falls back to SDK-persisted transaction restoration.
- Funding copy says “Your deposit progress is saved in this browser.” Sidebar trash moves 4px closer to the fixed toggle without overlapping either 36px hit target.

## 2026-09-21: Named payment selector

- The chat toolbar now shows OA and zkAPI beside their existing marks, with larger 32px-high targets. Labels remain visible on phones. Existing hover explanations, keyboard focus, sliding selection, and locked-mode behavior are retained.

## 2026-09-21: Wallet recovery controls and sidebar order

- MetaMask waiting, submitted deposits, and active wallet work use a neutral spinner with visible status text in the System Panel. Unknown deposits use the same neutral row with a static dot, since no check is running. Error/expiry attention styling is retained.
- Deposit recovery uses “Check payment status” as the main action and “Try again in MetaMask” as a secondary text button. The existing retry confirmation and SDK recovery/submission methods are unchanged; help toggles never submit wallet actions.
- Journey labels distinguish submitted confirmation, an active deposit check, and an unknown result. The unknown state explains checking before retrying.
- Funding accordions now share a gentler ease-in/out and matching 420ms opening/closing durations; the stable scroll gutter avoids text reflow when overflow appears. Existing deferred scrolling, cancellation, inert/ARIA state, and reduced-motion behavior are retained.
- Sidebar order is fixed toggle, Delete history, New Chat. DOM order matches visual/tab order; the fixed toggle and existing delete confirmation remain unchanged.

## 2026-09-21: Approved zkAPI wallet walkthrough

- Funding uses the approved single-dropdown numbered guide, full-row dividers,
  shorter mainnet/resume copy, and a flowing private-billing explanation. The
  mainnet and free Sepolia setup paths remain separate.
- Shared `FundingDisclosures` keeps setup/billing/history mutually exclusive,
  updates ARIA/inert state in place, and retains payment-history action bindings.
  History content is rendered up front, inert when closed. Opening help never
  triggers a wallet request or service refresh.
- Reuses installed Transitions.dev accordion/modal CSS. Local accordion timing
  is 420ms open/320ms close, followed by up to 320ms scrolling after final layout
  is known. Manual input, close, or rerender disposes timers/listeners/frames.
- Modal placement anchors the title near the top instead of recentering it as
  the guide grows. Wallet refresh preserves guide expansion, focus and scroll.
- See [zkAPI payments](ZKAPI_PAYMENTS.md) for flow and recovery boundaries.

## 2026-09-21: System-panel tooltip clears payment controls

- The fixed right-panel toggle now uses the existing below/right-aligned tooltip placement, for both Open panel and Close panel. The former left-of-button placement overlapped the adjacent OA/zkAPI payment controls.

## 2026-09-21: Panel reflow and anchored sidebar tooltip

- Desktop sidebar and system-panel visibility changes now capture the transcript bottom before changing layout, using the same cancellable anchor as widen/narrow. Overlay panels do not change transcript width and do not start anchoring.
- Anchoring includes both panel transition durations and rechecks destination styles on the first animation frame. Combined panel/width changes keep the bottom visible through the longest animation; manual scroll and session changes still release the anchor.
- The fixed left toggle uses the uncentered tooltip entrance animation. Its previous centered keyframes briefly put the tooltip off-screen before snapping to its left-aligned resting position.
- New Chat remains before Delete history, keeping the frequent action first.

## 2026-09-21: Keep the transcript bottom visible through width changes

- Widen/narrow captures whether the chat scroller is within 8px of the bottom
  before reflow. It follows the bottom throughout the computed CSS transition,
  preventing widening's scrollTop clamp from leaving the view higher up after
  narrowing. Includes the collapsed Council/Parallel transcript width toggle.
- Readers above the bottom are not moved to the end. Wheel, touch, pointer, or
  scrolling keys immediately release the temporary anchor. Session changes and
  rapid reversals cancel stale work; original scroll behavior is restored.
- This is a brief layout adjustment, not a change to streaming auto-scroll,
  persisted positions, messages, or inference. Zero-duration/reduced-motion
  layouts settle without relying on a transitionend event.

## 2026-09-21: Stable left sidebar toggle and stateful widen control

- Left sidebar has one viewport-anchored button at the top-left, outside the
  moving/inert sidebar. The header reserves its space; when collapsed or in
  overlay mode the toolbar reserves the same target. Both directions use the
  same button, preserving pointer position and keyboard focus during reversal.
- Collapse/expand tooltip uses the shared tooltip typography/skin, retains the
  shortcut, and opens toward the viewport interior. Labels and aria-expanded
  update immediately for button, keyboard, programmatic and responsive changes.
- Widen/narrow labels and pressed state now update directly when the preference
  changes. Outward/inward chevrons crossfade with the existing Transitions.dev
  icon swap; hover movement follows the action, with reduced-motion support.
- At 768–1099px, sidebar contents match the 280px overlay instead of retaining
  the narrower desktop width. Desktop resize preferences and phone widths stay
  unchanged. No inference, storage, account or payment behavior changes.

## 2026-09-21: Preserve distinct formulas in long responses

- Markdown math placeholders now terminate their numeric IDs, so restoring token
  1 cannot consume tokens 10–19 (and similarly at higher counts). Previously a
  long response could repeat an earlier formula with trailing index digits.
- Applies to dollar and backslash inline/block math and escaped currency dollars.
  The shared renderer fixes existing stored responses on rerender; message source,
  inference, storage, and network behavior are unchanged.
- Regression coverage exercises 25 expressions per delimiter family and 25
  escaped dollars through the production Markdown processing method.

## 2026-11-30: Unread dot for responses that finished in the background

- When a chat's response finishes (success, failure or stop) while that chat is
  not open, its sidebar row shows a 6px accent dot centred where the row's
  ⋯ button appears (`.session-unread-dot`, `data-unread` on `.chat-session`).
  The dot gives way to the star/⋯ actions on hover, focus, open menu and
  rename. Opening the chat clears it; a new stream in that chat clears it too.
- `Sidebar.recordResponseActivity` runs inside `updateSessionActivity`, which
  `setSessionStreamingState` calls with the session id on every start/stop and
  conversation switches call without one. Only a stream the sidebar saw start
  and then end while unopened marks a row, so reloads and old chats never do.
- Memory-only, per tab, like the glimmer: not persisted, not synced across tabs
  or devices, and lost on reload. Fields are lazy (`??=`) because tests build
  sidebars without the constructor.
- Screen readers: the title input gets `aria-description="New response"`.
- With reduced motion enabled, all unread-dot states change immediately.
- Tests cover session lifecycle in `test/components/sidebarResponseActivity.test.js`.
  Run `node test-faults/sidebar-unread.mjs` to exercise a background completion,
  hover, keyboard focus and opening the chat in Chromium with a local mock provider.

## 2026-11-30: "Add to chat" annotations beside Ask on selected response text

- The selection popover (`ChatArea.ensureQuickAskPopover`) is one text-only
  toolbar for dragged text, a double-clicked word or a selected paragraph.
  A browser-generated trailing newline can put the DOM endpoint outside the
  final reply. The toolbar clips it to the reply when the visible text agrees.
  Each half ("Add to chat" or "Ask") fills edge to edge on hover (no
  inset; the pill's `overflow: hidden` rounds the outer corners) with a
  full-height hairline divider. Ask is unchanged (`.quick-ask-ask-btn`).
- "Add to chat" (`ChatArea.addSelectionToChat` → `components/selectionAnnotations.js`)
  opens a multiline comment card anchored to the selection. The selection toolbar
  follows its passage on scroll and reappears when the passage scrolls back into
  view. The card wraps and grows with its text and is clamped inside the chat
  area (never over the header) when its passage scrolls away. The source remains
  highlighted while the card is open. Browsers without CSS Custom Highlights paint
  the visible selection rectangles separately so typing keeps its caret.
  Shift+Enter adds a line. Enter or the checkmark saves the annotation, with or
  without a comment. Esc discards it; a click elsewhere saves what was typed
  (in edit mode, a cleared comment too) and dismisses only an empty new card.
  If Send is already enabled, clicking it saves the open comment and includes it
  in the message. When a new annotation is the only draft content, save it with
  the checkmark or Enter to enable Send. A full `ChatArea.render` keeps the card:
  `beforeRender` stores the mode, note and typed text, and `render()` (a
  wrapper around `renderTranscript`) calls `resumeField` once in a `finally`,
  for its own generation only, so early returns and errors never leave a stored
  card to reopen later. It reopens on the re-found passage (capped quotes are
  found by their selected text via `draftRange`), or saves the typing as a note
  if the passage is gone or another chat is open. Only edit mode falls back to
  the chip as its anchor. The card stays between the header and the composer
  and inside the chat area horizontally. Edit mode labels the dialog "Edit
  annotation". Nothing is sent yet.
- Saved passages are unmarked. Opening a chip (draft or sent, any count) only
  shows its list and never moves the chat. Hovering over the draft chip previews
  its list without moving focus. Moving into the list keeps it open, and clicking
  the chip pins it open. Keyboard activation and touch open the same list.
  Selecting a note's quote glides to
  its source (`highlight(…, { glide: true })`; instant under reduced motion and for
  every programmatic scroll, such as reopening an editor) and highlights it for three seconds;
  if the passage is gone, drafts and sent notes both toast "The original passage
  is no longer available." A single draft reveals a small × on chip hover or
  keyboard focus for direct removal. The chip reserves room for the × and keeps the same background
  and width. Touch users can open the chip and remove the draft with the trash
  button. In the list, the quote reveals its source, the pencil edits the comment,
  and the trash button removes only that entry. Removing the last entry returns
  focus to the composer and preserves the typed message.
- Draft and sent notes share one look: the chip is the same 32px, 10px-radius,
  13px tabular-number shape, and in both lists the quote is muted while the
  comment is full color. Clickable sent quotes darken and underline on hover;
  quotes without a saved locator stay plain.
- On a composer send, `ChatApp.sendMessage` builds the content with
  `composeAnnotatedMessage` (`domain/quickAsk.js`): each quote as a Markdown
  quote (`formatSelectionQuote`), its comment, then the typed text. Sends with
  explicit content (retry, edit) carry none. The accepted send clears only the
  annotations it carried (`submission.annotationIds`). The composer is still
  cleared by comparing it with the typed text (`submission.composerText`).
  Scrub includes every queued quote and comment. A successful scrub of the
  same draft moves the complete result into the textarea, with normal original
  and redacted previews. A failed or superseded scrub preserves the draft.
  A background send consumes only the annotation versions it captured.
- After sending, the user row shows a right-aligned, expandable annotation
  count and the separate typed prompt, if any. The model receives the selected quotes, comments and typed text.
  The sent chip opens the note list and each available source passage. Replies
  display as ordinary prose. Older model-written `[Annotation N]` marks are
  hidden in the displayed answer. Only section lengths are
  used to fold the prompt. New sends also retain the source message ID,
  optional Parallel lane, offset and selection length for navigation. A source
  must still match the saved quote before its text is highlighted. Older notes
  without a locator and truncated excerpts retain their disclosure for review. Earlier flattened messages and
  drafts converted to plain text by Scrub render as ordinary prompts.
- Unsent annotations are per conversation, in memory for the tab (lost on reload).
  After any `ChatArea.render` they are found again by text, nearest their old
  offset (`locateTextSpan`); a quote that is gone keeps its list entry and is
  still sent. Parallel quotes re-anchor within their original lane.
- The quote text comes from `chat/ui/selectionMarkdown.js` over a saved
  `range.cloneRange()`, built only when Add to chat is pressed
  (`ChatArea.buildSelectionMarkdown`), not `selection.toString()`. A range
  starting or ending inside a formula is widened to the whole `.katex` so its
  TeX annotation is included. Formulas become `$tex$` / `$$tex$$` once
  (hidden MathML and visible HTML would otherwise both appear); code-block
  headers are dropped; `<pre>` becomes a fenced block whose spaces and blank
  lines are kept exactly, with a fence longer than any backtick run inside;
  a selection inside one block is fenced, or inline backticks when one line.
  Inline `code` keeps backticks; links become `[text](url)` (http/https only;
  link chips use their `data-url`; spaces, parentheses and angle brackets in
  the URL are percent-encoded, brackets in the label escaped); headings keep
  `#`, blockquotes `> `, `<hr>` becomes `---`; tables become GFM tables with a
  separator after the first row and `|` escaped in cells; lists keep `- ` /
  `N. `, loose-list paragraphs stay on the marker line, nested lists indent 3
  spaces. Numbered items keep their live numbers: `buildSelectionMarkdown`
  passes `rootList` (selection inside one list, whose clone has bare `<li>`s)
  and `firstItemNumber` (live number of the first selected item). Known
  limits: code inside a list item becomes a top-level block; a selection
  starting in a nested numbered item may misnumber the outer item; rendered
  text that looks like Markdown is not escaped. A display formula is widened
  to its `.katex-display` so it stays `$$…$$`. `formatSelectionQuote` keeps fenced
  lines verbatim. Capped at 20,000 chars (an open fence is closed with the
  same fence). Falls back to the plain selection text if nothing is built.
- Focus rings come from the global keyboard-only rule; the new controls add
  none of their own. Marks, field, list and chip are hidden in print.
- Tests: `test/domain/quickAsk.test.js`, `test/ui/selectionMarkdown.test.js`,
  `test/components/selectionAnnotations.test.js`, `test/components/chatInputFeatures.test.js`,
  and the Chromium flow `node test-faults/selection-annotations.mjs`.

## 2026-09-21: Background response keeps its sidebar title glimmer

- The existing title-generation glimmer now also lasts while an unselected chat
  is responding. New Chat and conversation switches consult the same in-memory
  stream state used for Send/Stop, including access preparation, Parallel, and
  Council. Returning to the chat clears the background-response glimmer; any
  existing title-generation work keeps its original indicator.
- Start/finish/failure/cancellation update visible title classes in place,
  preserving inline renames and virtual-list position. Newly rendered rows read
  live state, so scrolling or filtering cannot revive a completed response.
- No timer extends or cancels inference, no state is persisted or broadcast to
  other browser tabs. Reduced motion uses a static emphasized title instead.

## 2026-09-20: Toolbar controls never float over transcript text

- The floating toolbar now measures both control groups against the transcript's
  inner edges, with 12px clearance. Share, payment-switch width, font changes,
  chat width mode, and side-panel size all contribute to the actual threshold;
  the old fixed 52px estimate missed the commercial controls.
- ResizeObserver watches the groups and chat column, and window resize checks
  immediately. Panel toggles cover the transcript before movement; observation
  follows the actual animation instead of retaining a prediction for 350ms.
- The opaque background applies immediately, including below 768px. Toolbar
  position and transcript top padding stay fixed, so switching does not shift
  the conversation. No inference, payment, or persisted preference changes.

## 2026-09-20: Ticket-code redemption survives leaving Billing or reloading

- `TicketCodeRedeemer` persists each code's exact blinded batch, issuer key, and
  serialized unblinding state in the browser-local `oa-ticket-code-recovery-v1`
  IndexedDB before `/api/alpha-register` can consume it. Signed responses are
  validated and saved before unblinding. Interrupted work replays the exact
  batch or finishes locally from saved signatures; it never generates replacement
  blinding secrets for a pending code.
- Recovery is isolated by wallet owner (including anonymous), serialized by an
  origin-wide Web Lock, and gated on verified/unlocked/synced account readiness.
  The final wallet write requires durable persistence and the original account.
  Successful recovery is deleted only after that commit. Definitively unusable
  codes are retired; transient failures remain saved and do not block other
  codes. Key rotation retains the bearer code while replacing stale blinding
  state. Reimports use identical token bytes and treat durably removed or
  invalidated tokens as settled without resurrecting them.
- The commercial extension receives only pending count, progress, and final
  wallet count. Opening Membership resumes saved work; a wallet-ready notification
  retries an earlier readiness check. Closing the view never cancels issuance.
  Reopening retains the same owner's progress/success. Account changes suppress
  stale UI completion and preserve the original owner's recovery record.
- Code and blinding secrets remain local bearer material; they are never synced
  or sent to billing/account APIs. Issuance explicitly omits account cookies.
  Clearing site data removes recovery. Existing codes lost before this journal
  existed cannot be reconstructed; this change protects new redemptions.
- The org's existing exact-batch replay implementation is required (present in
  `oa-org-staging-release`). No production redemption was performed for testing.

## 2026-09-19: Responsive landing and compact composer

- Welcome and composer share the available chat column (680px composer cap),
  with 24px desktop / 16px phone gutters and bounded space below the landing
  group to place it slightly above center. The same input node docks on first send.
- Both side panels overlay below 1100px. CSS, pre-hydration defaults, sidebar
  interaction logic, and RightPanel use that boundary. Sidebar resize clamps
  presentation while retaining the preferred desktop width; crossing the boundary
  restores the saved desktop visibility without overwriting it.
- A card ResizeObserver selects compact controls below 560px of actual composer
  width. The original mode and memory nodes move into the existing Settings
  popover (labelled More options); they retain their listeners/state. A Scrub
  prompt button calls the same capability-checked scrubber path. Parallel model
  selectors get a separate two-column row. Phone primary controls have 44px targets.
- VisualViewport shrink greater than 120px while editing, without pinch zoom,
  hides the empty welcome and docks the composer above the phone keyboard.
  Focus-out and viewport resize/scroll update that layout. Short settings menus
  can use the visible viewport rather than extending above it.
- Transcript padding now measures the input card itself, including the additional
  model row and draft growth; the fixed mobile card is outside its wrapper flow.
- Local demo files are outside the application repository in `oa-responsive-demos`.
  They exercise the actual chat modules but disable inference submission. The
  keyboard demo simulates visual-viewport shrink; physical iOS/Android keyboard
  behavior still needs a device check. Nothing has been pushed.

## 2026-09-17: System Panel icon buttons; submitted transactions resolve themselves

- The widen, collapse and clear-timeline controls share `.oa-panel-icon-btn`:
  a 16px glyph from the 24px outline set at a 1.5 stroke, muted until hovered,
  `--color-hover` tint behind it (150ms colour/background transitions), the
  same state on `:focus-visible`, and a 1px nudge that says which way the
  control acts (collapse leans toward the edge it leaves to, widen's arrows
  spread, or draw in when already wide). Clear is destructive and rare: red
  on hover only. Collapse is a 28px target centred on the header text line;
  clear is 28px inside the timeline row without growing it (`--tight`).
- Tooltips (12px, existing system) on all three, delayed 350ms so a pass of
  the pointer says nothing; labels follow state ("Open/Close panel",
  "Widen/Narrow chat"). New `data-tooltip-position="end"` (beside, to the
  right) for controls at the toolbar's left edge, which clips tooltips below.
- A submitted deposit or withdrawal needs nothing from the person: the step
  says "Waiting for confirmation. Usually under a minute; this updates on its
  own." and the check button is the quiet fallback ("Check now"). Other
  phases (dropped, awaiting wallet, ambiguous) keep the primary check. The
  SDK reconciles every 15 s and on focus; the dialog re-renders on change.

## 2026-09-17: Wallet progress survives a reload; System Panel inline from 768px

- Private balance dialog: after SDK initialization, a saved deposit or an
  unfinished withdrawal (prepared/submitted/pending, escape window, late
  attempt) reopens its own view once, on its steps. Opening only refreshes
  status; nothing is submitted or resumed without a click. A close, or any
  manual open during startup, wins and stays through background updates.
  The SDK was already reconciling the chain every 15 s; only the view was lost.
- The panel's Private balance status pill no longer truncates ("Withdrawal
  submi…"): the header row wraps and the pill keeps its whole label.
- Canceling the MetaMask prompt and finding a saved plan after a reload are two
  states with one line each, never both. Just canceled: "Canceled in MetaMask.
  Nothing moved." with "Try again with MetaMask"; the "Saved deposit" caption
  and "Saved in this browser…" note appear only when nothing was just canceled
  (a reload). MetaMask's own shortMessage is no longer shown for a rejection.
- System Panel: inline beside the chat from 768px (was 1024px), so a wallet
  side panel that narrows a laptop window no longer turns it into a fixed
  overlay covering the composer. Below 768px it is a sheet with a scrim that
  closes it on tap (`#right-panel-scrim`). Default-open stays at 1024px+
  (`DEFAULT_OPEN_MIN_WIDTH`), so tablets in the 768–1023 range keep their old
  default; with both sidebar and panel open there the chat column is narrow
  (≈260px at 768) — close one.

## 2026-09-17: Toast placement with the centered composer

- Logout keeps the normal dimmed backdrop and “Logging out…” indicator during
  cleanup, then shows the login modal (or returns to zkAPI). It no longer shows
  a success toast: the destination already confirms logout. The unused account
  toast anchor and its dialog height reservation have been removed.
- After the account modal closes, unlock confirmations use the composer position
  (below centered / above docked). A fixed top offset is not safe for account
  notices: a tall login dialog can occupy that same space.
- Ordinary and loading toasts sit 16px below a centered composer and 16px above
  a docked composer. Payment confirmations keep their existing top-center slot.
- A toast keeps its last position when the composer switches between those
  layouts. Later notifications choose the current layout. During first-send
  motion they use the composer's final destination, not a moving animation frame.
- Position remains responsive to draft resizing within the same layout and is
  clamped on window/visual-viewport resize and viewport scroll. Listeners are
  removed on replacement or dismissal; weak placement remains through the exit
  fade. Existing toast fades and reduced-motion rules remain in place.

## 2026-09-17: No empty-chat flash during conversation restoration

- The restoration flag must also be exposed by `COMPONENT_APP_KEYS`: ChatArea
  receives the restricted component facade, not the controller itself. Without
  that entry, renders see `undefined` and show the welcome while loading, and
  explicit New Chat throws when it tries to clear the flag. The regression test
  exercises the production `createVanillaUiInterface` for both directions.
- Prelude and app bootstrap use the same navigation predicate: explicit `?s`
  links and saved conversation selections keep the normal bottom composer while
  loading. The versioned navigation record wins over the legacy key, including
  explicit New Chat selections and interrupted legacy writes.
- Bootstrap no longer unconditionally renders the welcome. No-session renders
  stay blank until saved/local/shared navigation resolves; missing/failed links
  can then fall back to the normal empty state. Explicit New Chat resets the
  guard immediately.
- Prelude rechecks navigation, container contents, and app ownership after its
  asynchronous template import. A late import cannot insert a welcome into a
  mounted app or overwrite restored messages.

## 2026-09-17: Centered composer on empty chats

- Empty chats center the existing welcome/byline and composer with no prompt
  suggestions. CSS keys off the actual welcome node, including the prelude's
  first paint. Typing does not leave the centered state.
- Appending the first accepted user message animates the same input card to its
  normal bottom position over 500ms. The welcome fades away, and the transcript
  fades in without transforming its geometry (prompt scroll anchoring depends
  on that geometry). No draft, attachment, focus, or input event binding is cloned.
- Full session renders and new-chat resets cancel transient animations; viewport
  resizing cancels motion too. Reduced motion docks immediately. Existing/shared
  conversations render at the bottom without replaying arrival.
- Empty state overrides the mobile fixed-card/display-contents rules below 768px.
  Animate the input card itself, never its ancestor: transforming its wrapper
  would change the containing block of the mobile fixed-position card.
- Empty transcript padding overrides the input ResizeObserver's inline bottom
  padding; normal transcript padding resumes as soon as the welcome is removed.

## 2026-09-16: Proxy status and mutually exclusive panel help

- Network Proxy uses its globe for status: muted when off, pulsing while
  connecting, blue when ready but not verified, green after a verified proxied
  request, and amber after failure. Hover/focus exposes the exact status. Normal
  states have no status row; failures show a 12px amber status with a compact
  adjacent retry arrow. Retry has hover/press feedback, rotates while pending,
  and uses the shared Transitions.dev text/icon swap and success-check recipes.
  A completed retry shows Ready until a proxied request is verified; only verified
  connections say Connected and turn the globe green. Confirmation fades after
  1.5 seconds, leaving the globe. The retry row survives top-section refreshes;
  repeated activation is blocked and timers are cleared on failure or destruction. Retry
  respects active requests and reconnects without accidentally toggling off.
- The proxy question mark expands the same bordered, 12px explanation as tickets
  and ephemeral keys. Learn more opens the existing proxy modal; Security Details
  remains available while enabled. The switch uses the shared Transitions.dev
  toggle and connecting motion honors reduced-motion preferences.
- Only one of those three explanations may be open. Outside clicks dismiss it
  without consuming the action; inside clicks stay open. Escape closes focused
  panel help and returns focus from its content to its trigger, without taking
  Escape away from a foreground modal. Hidden explanations are inert.
- Explanation switches adjust the panel scroll position during the accordion
  transition to compensate for content collapsing above the selected question
  mark, within the scroller's bounds. At the top boundary movement remains a
  smooth collapse. Wheel/touch scrolling cancels this adjustment.

## 2026-09-15: Activity status lives on each event icon

Activity Timeline rows use one status-colored activity icon in the timeline rail,
replacing the separate dot and gray content icon. The shared dot status policy
still determines success, error, pending, interruption, and near-expiry colors.
Verifier shields retain their more specific validation warnings and hover check.

## 2026-09-15: Payment controls stay inside the toolbar

The persistent System Panel toggle now lives outside the app layout. Both the
combined Tickets/zkAPI switch and zkAPI-only Private balance control must insert
before `chat-toolbar-panel-space`, not before that floating toggle. Using the
old sibling anchor placed payment controls in normal body flow above `#app`,
pushing the entire shell down and misaligning the System Panel header. Keep the
explicit toolbar anchor in all shared HTML builds. Verify the composed payment
shell, not only isolated RightPanel previews, when changing header controls.

## 2026-09-15: Panel help, layout stability, and usage feedback

- The ephemeral key question mark expands an in-panel explanation. Learn more
  opens the existing attestation modal; parallel chats expose a link per issued
  lane. Expansion state survives top-section refreshes, and collapsed interactive
  content is inert. Key and ticket explanation text is consistently 12px.
- Key detail rows share a compact 42px minimum height, 12px horizontal padding,
  and 8px vertical padding; expiry and renew controls have a 12px gap. Row labels
  and masked keys stay on one line and ellipsize instead of increasing row height. The System Panel uses one fixed top-right toggle outside the
  resizing layout, preserving its position and focus when opening or closing.
  A closed panel is inert. Sidebar contents keep their final width while the
  outer rail clips, including saved widths and mobile overlays.
- Successful verifier activity uses a colored shield instead of a second green
  dot. Its check draws on hover using the Transitions.dev recipe; unsuccessful
  and pending verification never receive a success check. Reduced motion is kept.
- Tab-Tab no longer carries a decorative ticket icon. A toast reports one ticket
  only after new confidential access is issued; reusing a valid key produces no
  cost toast. UI callback failures cannot break key issuance or persistence.
- Widen uses a rectangle with outward chevrons and a lower divider, matching the user’s reference. Citation cards and their collapsed source
  stack use bundled website icons for supported domains and a local website
  symbol otherwise. Never add remote favicon fetching based on response URLs.
- Commercial welcome places the inference-ticket explanation below all payment
  and code options; it remains absent from zkAPI funding screens.

## 2026-09-15: Shared conversation entry and Memory wording

- A nonempty `?s=` conversation link skips only the automatic startup sign-in
  dialog. The normal URL-session importer can load the transcript without an
  account, including its existing password and expiry handling. Explicit auth
  handoffs retain priority; Tickets sending still runs the normal sign-in gate.
  Commercial routing must also exempt `s` from the first-visit landing redirect.
- Shared URLs use the active site origin and route root, including root-mounted
  builds. Staging shares therefore stay on staging; production shares stay on
  production instead of crossing into a different share backend. Native/opaque
  renderer origins retain the configured public URL fallback.
- Settings labels the existing global Memory feature switch “Save memories”,
  with “Save useful details from your chats.” The book tooltip says “Use memories
  in replies”. “Always attach retrieval” and its approval behavior are unchanged.
  Save memories still gates the feature as a whole: disabling it also disables
  live retrieval; book off alone leaves background saving enabled.
  Fresh/default preferences remain off, and explicit saved choices survive.

## 2026-09-14: Google passkey setup matches username entry

- New Google accounts now show the shared brief passkey explanation and open
  the native creation prompt automatically once, like new username accounts.
  The extra initial Create passkey card is skipped; cancelled or refused
  prompts retain an explicit retry action. Returning Google accounts retain
  automatic unlock, and legacy recovery/migration remains explicit.
- The setup timer is bound to the open login view and account. Closing,
  switching accounts, losing the verified session, or entering recovery cannot
  launch a delayed passkey ceremony. Key generation, wrapping, and persistence
  continue through the existing account service without changes.

## 2026-09-14: Checkout toast placement and username challenge errors

- Account-created success notifications use the top-center position, rather than
  anchoring to the chat composer behind the commercial welcome dialog. Both
  username/passkey and recovery-code registration use the same placement.
- Commercial checkout can request `showToast` with `{ position: 'top-center' }`.
  It sits below the header with a safe-area inset and a viewport width cap;
  ordinary notifications retain their position above the composer.
- Browser session interception excludes the exact `/auth/challenge` lookup.
  Its 401 is an authentication lookup outcome, not session expiry; preserving
  the response lets username continuation recognize `AUTHENTICATION_FAILED`
  without exhausting SuperTokens refresh retries. Other account and billing
  APIs retain automatic session refresh. Electron's separate bridge is unchanged.
- Creating an encryption passkey is still required for a new Google account
  (`PRF_PENDING`) or new username; existing PRF accounts should unlock instead.

## 2026-09-14: Toggle motion

- Settings and small switches use the Transitions.dev toggle recipe: 350ms thumb
  overshoot and settle, with travel matched to each existing control size.
- `ui/toggleMotion.js` initializes controls at their current checked state and
  enables motion after pointer/keyboard interaction changes that state. Newly
  rendered controls do not play an off animation. Reduced motion skips keyframes.
- Legacy transforms are excluded on animated small switches to avoid double
  movement. The commercial Billing toggle uses the same recipe and retains its
  two-step consent: revealing the explanation does not move the thumb.

## 2026-09-14: Ask chooses room for a readable answer

- Ask opens below a selection when at least 320px is available; otherwise it
  chooses above if that side has more room. Placement no longer depends on the
  height of the initial loading message.
- The edge beside the selected text stays anchored: an above panel grows upward,
  a below panel downward. Streaming never flips sides. Long answers retain their
  internal scrolling and reader-position behavior. Chat scroll and viewport resize
  re-fit the same side, preserving the selection gap where space permits.

## 2026-09-14: Consistent model waiting shimmer

- zkAPI now shows “Waiting for response” with the same text shimmer as OA tickets,
  without the additional animated dots. Access/proof preparation remains separate.
- Verified the existing shimmer CSS against production styles.css: the gradient,
  240% background and 1.9-second alternating animation match exactly. The original
  pending shimmer was introduced in commit 10b1ced. zkAPI’s smaller text and flex
  layout overrides now apply only to preparation details, leaving the waiting row
  at production’s 12px size and normal line layout.

## 2026-09-13: Inference Tickets explanation

- The commercial Inference Tickets question-mark panel leads with the 20-minute
  access window, reuse for multiple queries, and token-dependent usage, followed
  by the existing privacy explanation using The Open Anonymity Project's full name.
- Verified read-only against staging's active Redis tier configuration: all active
  ordinary-chat tiers currently have duration_minutes=20. Revisit this copy if tier
  durations change; it does not describe the separate 60-minute Tinfoil keys used
  by Tab-Tab and Memory. No issuance, pricing, or expiration logic changed.

## 2026-09-13: Ticket cues and Privacy/Memory explanations

- Tab-Tab keeps the existing shortcut layout with one adjacent decorative ticket
  icon, no hover or click behavior. Its existing visibility and input inset apply.
- Privacy and Memory headings use sentence case with compact, muted info icons
  and 24px click targets; this overrides the gear menu's old uppercase titles.
- Privacy and Memory use a 14px circled info icon with a filled dot and rounded
  stem, keeping it legible at Settings scale.
- Privacy and Memory have matching info buttons with the approved one-line cost
  descriptions. Hover/focus opens, click pins, outside click or Escape dismisses.
  Explanations render outside scrolling containers, have no shadow, and stay
  within the viewport. Both payment mode names open below the entire mode
  switch, with the tooltip’s right edge aligned to the switch’s right edge.
  The labels extend left into whitespace, keeping Share and the System Panel
  clear. Viewport clamping and an above fallback remain for limited space.
- Memory defaults off when no preference is saved, including imports without a
  feature preference. Explicit saved on/off choices and memory entries survive.
  Key issuance, cost/cap enforcement, and runtime availability gates are unchanged.
- This UI release starts at staging's b4bed57 and retains the published wallet
  SDK 06e3ee9; later wallet recovery commits remain on the feature branch.

## 2026-09-11: Disabled scrubber model explains its payment restriction

- The Settings scrubber model control shows the runtime's unavailable reason
  on hover and keyboard focus of its wrapper, including in zkAPI mode. The
  select remains disabled; returning to Tickets removes the wrapper's extra
  tab stop and explanation. Model preferences and capability gates are unchanged.

## 2026-09-10: Current Tinfoil chat models in Tab-Tab and Memory

- Added Kimi K3, GLM-5.3, GLM-5.3 Flash, DeepSeek V4 Flash, and Llama 3.3 70B
  to the shared confidential-model allowlist. Tinfoil's public model catalog
  confirms these IDs and tool-calling support. Gemma 4 31B and GPT-OSS 120B
  remain the Memory and Tab-Tab defaults respectively.
- Removed the unavailable Kimi K2.5 and GPT-OSS Safeguard entries. Saved
  selections of unavailable models fall back to each feature's default;
  Tab-Tab now validates stored and runtime choices as Memory already did.
- No key, provider, transport, or cap changes. The new choices are catalog
  verified, not live inference certified. GLM's always-on reasoning can consume
  request budgets before content appears; see [Local inference](local_inference.md).

## 2026-09-10: Tab-Tab preview hints keep their own space

- A pending scrub reserves 150px on the right of both the textarea and diff
  preview for the Control/Option shortcut hints. Hiding the initial Tab-Tab
  hint must not shrink that area while the preview/edit hint is visible.
- Changing pending state recalculates input height after applying the padding,
  so newly wrapped lines are visible immediately without another keystroke.
- The same inset keeps wrapped text aligned while holding Control or editing
  the preview. Clearing the pending scrub restores the existing input spacing.

## 2026-09-10: Saved deposits do not imply an empty wallet transaction queue

- A prepared deposit can coexist with a pending token-approval transaction if
  confirmation polling times out before the vault deposit starts. Its recovery
  notice now states only that the deposit did not finish and its amount/private
  note remain saved, and asks the user to check pending MetaMask transactions
  before resuming. It no longer claims that no transaction was sent or funds
  moved. This is a copy correction; submission and recovery behavior is unchanged.

## 2026-09-09: Read confirmed Sepolia balances after test-token minting

- The SDK dependency now includes the confirmed-block balance read. A successful
  Sepolia test-token mint could previously be followed by a cached `latest`
  balance, stopping funding with a false insufficient-balance error.
- Funding reads the balance at the mint receipt's block, verifies the canonical
  block hash and selected network before and after the read, and retries only
  reads for a bounded period. It never resends a mint during those retries.
- The change is confined to automatic test-token minting. Mainnet funding,
  withdrawal, private-note storage, and recovery journals keep their existing
  paths. An indexer that cannot catch up to the chain still blocks new proofs;
  a provider outage must be repaired without weakening that root check.
- A fresh Node 24 install of the pinned dependency passed 758 OA tests and
  180 native payment tests. The SDK's mint/read regression tests live with the
  SDK implementation; live transaction verification is recorded separately.

## 2026-09-09: Commercial payment modes retain ephemeral-key controls

- Commercial's ticket funding layout embeds the shared Ephemeral Access Key
  panel below its Membership launcher. Private-balance funding does not. The
  old top-section renderer inferred embedding solely from the host's ticket
  management action, so Commercial zkAPI hid the key, expiry, renewal, station,
  and attestation UI even though the runtime still loaded the active lease.
- `fundingSectionIncludesAccessKey()` now describes the selected funding
  renderer. Tickets retain their compact embedded layout when Membership is
  available; zkAPI always lets the shared top section render its key. Funding
  replacements must override this hook when they do not embed access controls.
- Render regressions cover standalone/Commercial, Tickets/zkAPI, pending/active
  keys, proxy and attestation controls, and switching back to Parallel Tickets
  during private settlement. The existing masking and lease ownership paths
  remain unchanged: a private chat binding is not a provider credential.

## 2026-09-09: Funding setup for first-time wallet users

- Removed the mainnet risk banner from both native funding entry points.
  The prerequisite sentence uses “Ethereum network” in the public UI.
  Mainnet now shows prerequisites and an optional guide to installing MetaMask,
  buying ETH for gas and USDC for chats, selecting Ethereum for both, and
  returning to confirm the deposit. Sepolia has its own free-test-token guide.
- `FundingSetupGuide.js` shares copy and restores the guide's expanded state,
  keyboard focus and scroll position when wallet refreshes rebuild a dialog.
  The deposit-focus guard now covers `fund` as well as `balance`. Welcome
  preserves the entered deposit amount after a canceled wallet attempt.
- See [Optional zkAPI payments](ZKAPI_PAYMENTS.md) for the official copy sources.
  No SDK, transaction, or transport behavior changed.
- Updated both stable trial deployments and checked the guides in Chrome.
  All 165 payment tests and deployed asset/provenance checks passed; see
  [SDK trial deployments](ZKAPI_SDK_TRIALS.md) for exact source and build IDs.

## 2026-09-09: OA owns optional zkAPI payments

- The dependency is now OA Chat → `@openanonymity/zkapi-browser-sdk`. The
  payment UI and chat adapter live in `chat/zkapi`; the SDK contains no OA UI.
- `startChatApp` preserves the synchronous `createChatApp` API and lazily loads
  the native payment adapter only when `OA_ZKAPI_NETWORK` selects a network.
  The build validates and emits pinned proof/config/worker assets and records
  immutable dependency provenance. Ticket-only builds keep their default path.
- Wallet storage/journals and chat storage remain unchanged and independent.
  Anonymous SDK protocol/manifest/config/daemon traffic now explicitly omits
  account cookies, including same-origin proxy requests.
- Plain Tickets deletion skips unrelated wallet state; private history stays
  recoverable, and delete-all checks even unloaded private owners.
- New deployments and verification results are recorded
  in [SDK trial deployments](ZKAPI_SDK_TRIALS.md).
- The new Sepolia origin completed a $5 deposit and live private-key/chat
  checks. Auto Router's returned DeepSeek V4 Flash 0731 model was displayed,
  and the $0.007184 private estimate matched settlement. Ticket continuation
  completed before private settlement, retaining history without adding the
  ticket response to private usage. A `≥ $6` model was blocked at a $4.99
  balance without losing the draft. A new $1-cap Luna chat worked across
  reload with its history and estimate retained. Withdrawal's automatic
  settlement brought total usage to $0.00746. After wallet confirmation, the
  UI reported $4.99 returned and payment history showed the completed mutual
  withdrawal and original $5 deposit. Successful public receipts reconcile
  $5.000000 deposited as $4.992540 returned to the same depositor plus
  $0.007460 paid to the server, excluding gas. Post-withdrawal reload retained
  both history entries, both Luna responses and their $0.000274 estimate,
  with the wallet correctly showing $0.00/not funded. Ticket continuation
  still recalled the conversation after the relay was explicitly re-enabled;
  its final response used TLS-over-WSS without new OA errors. The funded
  Sepolia flow is verified through mutual withdrawal and reload persistence.
  Switching the empty balance back to zkAPI automatically reopened funding;
  no further deposit was started, and both trial tabs were preserved.
- The funded browser run exposed inherited relay behavior: a verifier relay
  connection failure triggers immediate direct fallback, then RightPanel's
  error listener persists `enabled: false`. The resulting unavailable status
  and `Enable relay` action do not imply a user toggle, and later requests can
  remain direct across reloads. SDK extraction did not add this policy or a
  second proxy instance. Treat this as a transport-privacy limitation of the
  trial, not a verified relay-preserving recovery; the detailed source path
  and follow-up are recorded in the trial notes. Live Tinfoil and mainnet
  wallet transactions remain untested, as do balance expiry and escape-hatch
  withdrawal.
- See [Optional zkAPI payments](ZKAPI_PAYMENTS.md) for build, deployment,
  lifecycle, and origin/persistence details. Commercial composition is outside
  this change; account onboarding remains the host's policy.

# App State and Handoff

## 2026-11-17 — Longer ticket expiry notice (local, not deployed)

The confirmed ticket-invalidation toast now lasts 12 seconds instead of five.
Its positive-removal guard and copy are unchanged. This remains discovery-driven,
not a scheduled advance reminder or a change to expiry or automatic billing.

- 2026-10-12: Added opt-in, build-time Sentry browser error reporting. The SDK
  sends only fixed error categories and generated code locations; private scope,
  error text, request data, breadcrumbs and attachments are discarded. See
  [SENTRY.md](SENTRY.md) for setup, verification, coverage and network metadata
  tradeoffs. No deployment is enabled merely by adding this code.

## 2026-09-22: Recover zkAPI chats interrupted during key issuance

- A failed first Send can retain an ownerless SDK proof journal while the server
  lease remains `provisioning`. The pinned SDK's settlement does not advance
  this status, and scoped settlement may return without touching the journal.
  Do not use `activeLease === null` or a successful scoped call as proof that
  the wallet is clear.
- The host compatibility adapter replays only the original saved request under
  the SDK wallet lock, verifies the recovered key, retires it without exposing
  it to inference, and applies the SDK's signed receipt. Recovery preserves
  other-chat/other-tab ownership and retains the journal on all failures.
- New Chat, deletion, renewal and withdrawal share bounded settlement. Stop
  waiting releases UI waiters and aborts recovery where supported; it does not
  forget a still-running SDK mutation. Retry cannot overlap that work. Error
  status and recovery controls remain visible even if the SDK's last activity
  still says settling. Deletion now retries ownerless recovery too.
- An issuer outage can still block deletion/withdrawal until the reserved
  request is reconciled. Clearing browser storage or inventing zero usage would
  risk losing funds; neither is part of this fix. See
  [Interrupted temporary-key issuance](ZKAPI_PAYMENTS.md#interrupted-temporary-key-issuance).
- Validation after rebasing onto current main: 886 core and 292 native payment
  tests pass, including real pinned
  SDK methods with simulated network/storage/proof boundaries. The zkAPI Sepolia
  production build succeeds. Desktop/mobile browser checks exercise Stop waiting
  and Retry with simulated settlement state; no live funded outage transaction
  was performed. Adversarial review approved after bounding deletion discovery,
  preserving daemon settlement, and serializing concurrent deletion scopes.

This is the living handoff doc for the web app's current state. Use it to capture UI
behavior, coupled state, implementation gotchas, and lessons that are easy to miss when
reading code alone.

## 2026-09-22: CLI Ethereum funding without an external wallet

- `oa-chat fund` now prints a daemon-owned funding address and public balances;
  `fund --amount USDC` explicitly signs approval/deposit locally and waits for
  activation. Mainnet remains default, Sepolia explicit. `--browser` is an
  optional view of the same flow; `--no-open` retains the capability URL mode.
  Neither address reads, service startup, nor page reload authorizes spending.
- The local Ethereum key and signed-transaction journal belong under
  `funding/<network>/address-funding.json`, distinct from private note recovery
  in `pending-deposit.json` and companion state in `zkapi/<network>/`.
  Back up the whole private config directory. Ambiguous broadcasts replay exact
  signed bytes; a different amount or existing private note is never replaced.
- Funding RPC uses the existing mandatory anonymous Wisp transport. Public
  transfers/deposits remain public; no wallet/account identity, signing key,
  or note secret is introduced into inference or the browser page.
- Successful approvals may progress before finality, so history recovery must
  replay the exact prior approval even when a crash/fee failure happened before
  signing its successor. Failed receipts require finality before entering the
  explicit-retry state. Retired finalized failures stay in nonce history with
  a marker so they cannot be restored as unresolved approvals after restart.
  A missing companion note after activation blocks further funding; it is not
  proof that the old note was closed.
- The published `daemon-v0.1.0` installer still installs the earlier MetaMask
  implementation. Address funding needs a build of this revision and a future
  native release. Existing Sepolia live validation below belongs to the older
  implementation. See [CLI funding](https://github.com/OpenAnonymity/oa-chat/blob/de53408c20b101d1c1597730a3f065980b3e9c37/daemon/docs/CLI_ZKAPI.md) for recovery and limitations.

## 2026-09-22: First CLI prerelease published and installation verified

- [`daemon-v0.1.0`](https://github.com/OpenAnonymity/oa-chat/releases/tag/daemon-v0.1.0)
  was published at 14:41 UTC as a GitHub prerelease with 11 assets. The exact
  `releases/download/daemon-v0.1.0/install.sh` command and custom-prefix example
  are available. Homebrew tap and AUR publication remain separate, unfinished
  release steps.
- GitHub's repository-wide `latest/download` URL excludes prereleases. An
  exact-tag URL works for both stable releases and prereleases; no version
  suffix or installer change is needed for the GitHub prerelease flag. Keep
  `latest/download` as an optional future stable-release command.
- [Release CI](https://github.com/OpenAnonymity/oa-chat/actions/runs/35740027874)
  passed Go/installer tests, native builds, executable smoke checks on all four
  targets, and assembly. GitHub asset digests matched `SHA256SUMS`; native
  library dependencies matched the documented platform requirements.
- Public installation passed on macOS ARM64 with a custom prefix containing
  spaces and on clean Ubuntu 24.04 ARM64 as an unprivileged user with the
  default prefix. Both executables and all five proof assets passed. Linux
  reinstallation retained the previous release, activated a complete new one,
  and left no configuration or stale lock. See the
  [dated validation record](https://github.com/OpenAnonymity/oa-chat/blob/de53408c20b101d1c1597730a3f065980b3e9c37/daemon/docs/CLI_PACKAGING.md#published-prerelease-validation-2026-09-22).

## 2026-09-21: One-command CLI installer

- `daemon/install.sh` installs checksum-verified native macOS/Linux AMD64 or
  ARM64 bundles into a user-owned prefix, defaulting to `~/.local`. It checks
  the OS/runtime baseline and both executables before switching the active
  release. It never initializes configuration, funds a wallet, changes shell
  startup files, or starts a service. See [installation and upgrades](https://github.com/OpenAnonymity/oa-chat/blob/de53408c20b101d1c1597730a3f065980b3e9c37/daemon/docs/CLI_PACKAGING.md#one-command-installation).
- Release assembly fills the script's single `@@VERSION@@` placeholder,
  includes `install.sh` in `SHA256SUMS`, and attaches it to the draft daemon
  release. The published script downloads its own exact version; it does not
  resolve a second moving latest-release URL for the binaries. The source
  script requires `--version` until release assembly fills the placeholder.
- Launchers in `PREFIX/bin` point through `PREFIX/lib/oa-chat/current` to a
  complete release containing `bin` and `share`. This layout is required:
  `oa-zkapi` resolves symlinks before finding `../share/oa-chat/proof-setup`.
  Updating retains the previous release directory and refuses unrelated
  launchers. Stop/restart an active daemon around upgrades. Private config,
  tickets, and wallet state stay outside the installation tree.
- The package's systemd unit hardcodes `/usr/bin/oa-chat` and is not installed
  by the user-prefix script. Homebrew and distro packages retain their own
  service workflows. The standalone installer prints PATH/foreground setup
  guidance; it does not register a second managed service.
- CI exercises the installer with local release fixtures on Linux/macOS and
  before native release builds. The September 21 implementation did not publish
  a daemon release, tap, or AUR package; the September 22 release is recorded
  above. An exact `daemon-vVERSION/install.sh` URL stays version-pinned and
  supports prereleases. The latest-download URL is repository-wide and requires
  a stable daemon release marked as latest.
- Cleanup must inspect the committed `current` link before deleting a staged
  bundle: a signal can land between its atomic rename and the success flag.
  EXIT-trap state must outlive `main`'s locals, which Bash 5 unwinds on implicit
  command failure. Regression tests cover both boundaries on macOS and Linux.

## 2026-09-10: Funded Sepolia CLI streaming and settlement verified

- The live flow now passes: MetaMask test-token mint/approval/deposit → private
  note activation → local Groth16 proof → OA-verified provider key → streamed
  inference → automatic signed-state recovery. Open WebUI 0.11.3 used
  `oa-sepolia.openai/gpt-4o-mini`, starting at `2026-09-10T20:50:48.081Z`.
  First visible content arrived at 13.815 seconds, with eight partial-content
  frames before completion at 15.277 seconds. These timings include access
  preparation and browser rendering. See the
  [browser evidence](https://github.com/OpenAnonymity/oa-chat/blob/de53408c20b101d1c1597730a3f065980b3e9c37/daemon/packaging/validation/openwebui-sepolia-stream.json).
- Independent read-only settlement checks observed `finalized` at 20:56:01 UTC:
  actual usage/charge was 0.000723 USDC (723 microcredits), balance changed
  100000 → 99277, pending cleared, and exactly one durable key handoff existed.
  The 0.05-USDC lease limit is a cap, not the debit. The earlier rejected lease
  settled without reducing the balance. The undeployed early-settlement patch
  assumes full-cap billing and is unsuitable for this metered deployment;
  redesign and validation are required before using it. See [details](https://github.com/OpenAnonymity/oa-chat/blob/de53408c20b101d1c1597730a3f065980b3e9c37/daemon/docs/CLI_ZKAPI.md).
- After settlement, one new independent direct SSE request passed HTTP 200,
  delivered 100 content events, first content at 7.081 seconds and `[DONE]`
  at 7.843 seconds. Catalog and authentication checks passed. See the
  [API evidence](https://github.com/OpenAnonymity/oa-chat/blob/de53408c20b101d1c1597730a3f065980b3e9c37/daemon/packaging/validation/sepolia-direct-stream.json).
  Browser content frames are not SSE token counts; the API test verifies raw
  framing separately. Automatic Open WebUI background tasks were disabled.
  This second lease finalized at 21:03:36 UTC, charging 65 microcredits
  (0.000065 USDC), moving balance 99277 → 99212, clearing pending, and leaving
  two durable key handoffs. No extra request was made to observe settlement.
- Remaining limits: each provider key is handed out once, so independent API
  calls wait for the prior lease's settlement (about 4.5 minutes plus grace in
  this deployment). The Go CLI did not implement withdrawal at this September
  10 revision; the current [CLI withdrawal flow](https://github.com/OpenAnonymity/oa-chat/blob/de53408c20b101d1c1597730a3f065980b3e9c37/daemon/docs/CLI_ZKAPI.md#withdraw-without-connecting-a-wallet)
  is documented separately. Public Sepolia metadata does not disclose its
  OA-org issuer URL, so that issuer's staging
  status remains unknown. The live tests used the owned temporary Wisp helper
  through SSH after the public relay failed; its four-hour lifetime and local
  tunnel must both remain healthy. No direct-transport fallback was used.
- The first funded request proved and issued a lease, then failed the old
  native equality check on signed-key and lease expiry. The deployed server
  shortens the usable lease by 30 seconds; the browser permits a signed expiry
  covering it by 0–60 seconds. The fixed companion uses checked subtraction,
  preserves the original signed expiry in verifier submissions, and returns
  the shorter lease expiry to Go. Active boundary and HTTP/bridge tests pass.
- The successful deposit was wrapped by MetaMask: its outer recipient was an
  execution contract while the configured vault emitted `NoteDeposited`.
  Receipt status plus the exact vault event/commitment/amount/note/expiry bind
  the deposit; requiring `receipt.to == vault` incorrectly rejected it.
  Recovery activated the original 0.100000-token note without another deposit.
- Wallet handoffs require a persistent daemon. A foreground tool session
  stopped after a successful mint, causing the next local path request to fail.
  The test service now uses launchd job
  `ai.openanonymity.cli-sepolia-e2e-20260910`, configured by
  `/tmp/oa-cli-sepolia-e2e-20260910.plist`, with the same private state directory.
  A restart invalidates funding capabilities: renew and reload before recovery.
- Earlier gas failure was RPC admission, not a mined revert: MetaMask supplied
  21,000,000 gas above the 16,777,216 cap when the page omitted an explicit
  estimate. Mint/approval/deposit now simulate the exact call, use the SDK's
  20% plus 50,000-gas margin, reject failed/oversized estimates, and recheck
  account/chain afterward. The connected wallet's approval estimate/limit was
  26,363/81,635 gas; mint 51,353/111,623; deposit 6,814,110/8,226,932.
  Fee rates remain MetaMask's choice. Never fall back to a guessed gas limit.
- The original flow also omitted missing test-token minting. Both Go and browser
  now require chain 11155111 plus the deployment's explicit demo flag, mint only
  the missing amount, and verify balance at the canonical receipt block. RPC
  lag retries reads without another mint. Existing balances and allowances are
  reused across expired sessions. Mainnet never enters the demo-mint path.
- Earlier unfunded Open WebUI and wallet-preflight records are retained as
  historical failure-path evidence; they no longer describe the current funded
  validation result. Wallet confirmations were performed by the user because
  browser security policy prohibited controlling the extension or alternate
  surfaces. The allowed local funding page was exercised through computer use.

## 2026-09-09: Go local API daemon and service packages

- The standalone `daemon/` Go module exposes OpenAI models/chat completions
  with immediate SSE flushing for Open WebUI and other clients. See
  [CLI setup and validation](https://github.com/OpenAnonymity/oa-chat/blob/de53408c20b101d1c1597730a3f065980b3e9c37/daemon/README.md), [ticket recovery](https://github.com/OpenAnonymity/oa-chat/blob/de53408c20b101d1c1597730a3f065980b3e9c37/daemon/docs/CLI_TICKETS.md),
  [zkAPI companion/funding](https://github.com/OpenAnonymity/oa-chat/blob/de53408c20b101d1c1597730a3f065980b3e9c37/daemon/docs/CLI_ZKAPI.md), and [packaging](https://github.com/OpenAnonymity/oa-chat/blob/de53408c20b101d1c1597730a3f065980b3e9c37/daemon/docs/CLI_PACKAGING.md).
- Ticket blinding uses CIRCL with browser interoperability tests. Wallet
  mutations use a process-shared lock and durable reservations. Each API call
  obtains a separately verified key; client identity headers/metadata are stripped.
- zkAPI retains its Rust prover as a supervised authenticated companion. Go
  owns streaming and self-hosted MetaMask funding. Companion HTTPS uses a
  local authenticated CONNECT bridge over Wisp. Mainnet is default, Sepolia
  explicit. Leases are single-use across requests/restarts; current servers
  may require waiting for settlement before the next request.
- Live ticket issuance passed at `org-staging.openanonymity.ai`; the dotted
  historical hostname is stale. The verifier intentionally returns 16 hex:
  browser `_hashKey()` truncates SHA-256 to eight bytes, matching the deployed
  verifier. Requiring 64 hex was a daemon implementation error, now corrected
  with exact 16/full-64 comparisons on the key-specific HTTPS response while
  retaining station/status checks. No verifier server change is needed.
  The public Wisp relay closed before its handshake; tests use a temporary
  relay on the staging host via SSH, with no direct-transport bypass.
- Live staging ticket inference now passes: 114 content events, first content
  at 3.329 seconds and `[DONE]` at 4.183 seconds, including access preparation.
  The temporary SSH forward must remain alive independently of the remote
  Wisp process; a healthy remote helper does not guarantee a local listener.
- Open WebUI streaming passed both with the deterministic fixture and with
  real staging tickets/OpenRouter inference. The live browser recorded 38
  content updates, first content at 3.329 seconds and completion at 6.095 seconds.
  Evidence and screenshots are linked from [the daemon README](https://github.com/OpenAnonymity/oa-chat/blob/de53408c20b101d1c1597730a3f065980b3e9c37/daemon/README.md). Its automatic title/tag
  requests cost extra access and conflict with pending zkAPI settlement.
- Homebrew install/start/stop passed. Linux packages were built and inspected;
  publishing and Linux boot tests remain distinct from that validation record.
  Real MetaMask/Sepolia funding and inference later passed on September 10,
  as recorded above.
- Computer use of the MetaMask extension page was rejected by browser security
  policy, including alternate control paths. On September 10, computer use of
  the local funding page progressed through wallet connection to the exact
  0.100000 test-USDC allowance prompt. A user-reported submission was rejected
  before broadcast for an excessive gas limit; see the September 10 fix above.
  Subsequent user confirmations and the compatibility fixes completed the
  Sepolia deposit, streamed inference, and settlement on September 10; see the
  current result above.

## 2026-09-08: Payment runtime reconciled with current account and UI baseline

- `codex/zkapi-browser-sdk` combines the payment runtime changes with the current
  account/settings baseline (`1380827`). Captured-session send, settlement,
  metadata and deletion reservations remain authoritative during navigation.
- The shared navigation helper now persists every owned selection, including
  forks and clearing the current chat, while retaining the payment branch's
  stale-navigation guards. Its versioned tab record preserves an explicit new
  chat across return navigation.
- Host-required sign-in and the visible-modal send guard apply before either
  payment path. Accountless compositions still skip authentication bootstrap
  and auth-intent handling. The optional account component factory coexists
  with the newer settings dialog.
- Memory import/export retain the newer ability to run with the global Memory
  preference off; payment capability guards still prevent unavailable composer
  actions. Streaming awaits buffered reasoning before content and preserves
  returned-model pricing alongside interleaved reasoning segment formatting.

## 2026-09-08: Shared model tiers and private-key budgets

- Trusted compositions can import the lightweight `chat/publicModelTierApi.js`
  seam, or `publicRuntimeApi.modelTiers`, for `getTicketCost`,
  `ensureModelTiersReady`, `initModelTiers`, and `onModelTiersUpdate`. Both paths
  share the ordinary OA tier cache and live map. Cached and heuristic values
  support display; access issuance must await the live tier map. Dollar budgets
  belong to the downstream payment policy, not the shared ticket service.
- `presentation.getModelPricing(model, {reasoningEnabled})` receives the same
  reasoning setting used for ticket pricing. Optional escaped
  `balanceBadgeLabel` and `balanceBadgeTooltip` fields show the required private
  balance in the same right-aligned badge position and style as ticket counts.
  zkAPI uses concise labels such as `≥ $2`; the accessible tooltip explains
  that a private balance of at least that amount is required. Token prices
  remain below the model name, with no separate cap/minimum explanation line.
  Omitting these fields preserves the existing presentation and ticket rows.
- The zkAPI composition maps reviewed OA ticket tiers to public dollar buckets.
  A key's cap is a cumulative usage limit and minimum balance proof, not an
  upfront fee. Its System Panel displays the actual owned key cap while that
  key is live; otherwise it uses the selected model's budget.
- `renderCurrentModel()` notifies the optional right-panel
  `onModelSelectionChange()` hook. The private panel updates only its existing
  usage labels, so selecting a different model immediately updates the next
  key cap without remounting billing controls or waiting for wallet activity.

## 2026-09-06: Composer capabilities follow the owning payment mode

- Products may supply `runtime.supportsFeature(feature, session)` and
  `getFeatureUnavailableReason(feature, session)`. The ordinary app keeps every
  existing feature; mixed products can retain the normal controls while limiting
  Memory, Scrubber, or Parallel per payment method. Global Memory and Parallel
  preferences and historical Council configuration stay intact when switching.
  The System Panel also gates lane-key rows by capability so an unavailable
  historical or pending Parallel choice still presents the single-key access panel.
- The composer leaves its scrubber shortcut area empty when the payment method
  does not support Scrubber. Switching back restores the normal shortcut hint;
  unavailable mode reserves no hint space and shows no replacement message.
- Memory retrieval and background extraction both require a separate confidential
  Tinfoil key funded with tickets. Gate these flows, one-shot memory overrides,
  stale approvals, and uncached Scrubber restoration by their captured session.
  A visible chat in another payment mode must not change background ownership.
  Cached scrubbed/restored text and existing Parallel transcripts stay readable.
- `beginFeatureOperation` owns confidential work through its complete promise;
  its abort signal never releases an unfinished request. Mode changes and Delete
  drain this work. Empty-draft work captures its default backend and can bind the
  created session through `bindFeatureOperation`; components finish in `finally`.
- Backfill writes `memoryProcessedAt` through `updateMemoryProcessedAt`, which
  merges into the current live session under a metadata reservation. Never save
  a stale candidate record over a newer payment mode, lease, or deleted chat.

## 2026-09-06: Routed response usage pricing

- Streaming usage snapshots carry the returned model's catalog price as soon
  as its ID arrives, before output or usage in the same SSE event. Exact model
  variants take precedence over their base ID. An unknown response model has
  no local price; it must not inherit Auto Router's rate.
- Runtime accounting accepts the backend's price snapshot (including an
  explicit `null`) and only falls back to the owning session's catalog when
  pricing is absent. It never overrides returned-model pricing with the
  requested model's rate or a different visible chat's catalog.
- A late `modelOnly` event reprices the existing usage preview while retaining
  its token counts and provider cost. Metadata alone still creates no durable
  charge. Cancellation with partial output retains the repriced snapshot.
  Completed usage and the later message metadata write use the same pricing.
- Products persist these response-time snapshots with usage; historical totals
  are not recalculated against today's model catalog. This changes estimates
  only, not the requested model, access budget, or settlement amount.

## 2026-09-06: Runtime payment modes share the same conversation

- Trusted runtimes can choose ticket access per session with
  `usesTicketAccess(session)`. A false result requires explicit `checkCanSend`
  authorization and skips ticket-tier loading during key acquisition. The
  normal ticket and verifier path remains unchanged for ticket sessions.
- `context.changeSessionBackend(backendId, {sessionId?})` captures the chosen
  conversation, reserves its exclusive mutation, drains outstanding title,
  access and Quick Ask work, and awaits `beforeBackendChange`. Its hook receives
  a staged clone so lease settlement metadata and the backend are persisted in
  one session write. Failed settlement or storage keeps the live backend and
  recovery metadata. New Send, Quick Ask, title and access work cannot enter
  during the transition; Delete waits for its reservation before removing data.
- Switching clears active access, old verifier failure presentation, shared-key
  marking and Council lane access, while retaining message history, historical
  ephemeral mappings, title, draft and attachments. It never navigates or
  rebuilds the conversation. Model refreshes reject stale results after
  navigation or another backend selection. All configured verifier caches
  initialize before persisted access is restored, even when the default mode
  uses an alternate payment backend.
- `context.isSessionBusy()` lets a mode selector disable itself during any
  owned work. `presentation.renderComposer` is notified as Send, title, Quick
  Ask, access and exclusive mutations start/end, as well as navigation.
- Mixed runtimes can set `shouldCancelOnNewChat({session})` so ticket chats
  continue streaming in the background while paid chats retire their lease.
  `onNewChat` still runs synchronously to establish any retirement barrier.
- Empty-composer mode changes only change the inference service default. Send
  captures that default before its first await, and new session creation retains
  the captured backend. Products own durable preference storage and may call
  `setDefaultBackendId()` after switching an existing conversation to choose
  the next chat's default. Unknown explicit backends fail closed rather than
  routing a request through another payment mode.
- Legacy sessions and imported keys without a backend use the registry's
  stable `legacyBackendId` and optional `resolveLegacyBackendId(session)`,
  independently of the preferred new-chat mode. A dual product must identify
  historical ticket sessions as `openrouter`; provider API keys must never be
  interpreted as alternate-backend session bindings.
- Historical/new-chat navigation replaces the prior backend's model catalog
  synchronously with the destination's cached catalog before refreshing it.
  Ticket key request/renewal reserves its captured session before animations;
  navigation cannot redirect redemption or apply its key to another panel.
- Background ticket requests keep their backend's catalog for ticket pricing,
  key acquisition, response model resolution, Quick Ask and usage estimates.
  `getModelsForSession(session)` and `context.getModels(sessionId?)` must replace
  reads of the visible `state.models` in inference work that can outlive
  navigation. Model configuration callbacks receive the captured session.
- Rename, star/unstar and model selection reserve session metadata persistence.
  A mode switch cannot snapshot over an in-flight metadata write, and those
  controls acknowledge busy while settlement holds an exclusive reservation.
- `publicApi.js` additionally exports the ordinary Account and Welcome UI;
  `publicInferenceApi.js` exports the normal `openRouterBackend`; and
  `publicRuntimeApi.js` exports the shared `modelConfiguration` namespace for
  compositions that offer ticketing alongside another funding method.
- The shared attestation modal describes the selected payment method rather
  than assuming ticket redemption. Its issuance overview describes the
  available checks without claiming a current key has verified issuance proof.
  ZK runtime attestation and station broadcast evidence are distinct from the
  ordinary ticket key's signatures and persisted `submit_key` proof; this copy
  change does not create missing key evidence or alter any security checks.

## 2026-09-06: Vercel Git builds restore the memory browser link

- Vercel Git builds were receiving the initialized root `nanomem` submodule but
  omitting the tracked `chat/nanomem -> ../nanomem` symlink. A diagnostic build
  confirmed root `nanomem/browser.js` exists while `chat/nanomem` is absent.
  `prepare:nanomem` passed because it checks the root source directory; esbuild
  subsequently failed the three `../nanomem/browser.js` imports in chat services.
- `scripts/build.mjs` now runs `prepareNanomemBrowser(...)` before copying and
  bundling. It validates both root browser entrypoints and recreates the missing
  link (or an exact Git link-text placeholder). Valid local symlinks and packaged
  directories remain unchanged, and unrelated existing paths fail explicitly.
- Copying root `nanomem` into `dist` cannot fix this alone: esbuild reads the
  original `chat/` source. Keep the source link valid through bundle creation.
- The existing `.vercelignore` includes the root submodule and its descendants;
  this failure does not require widening the upload allowlist or restoring Git
  metadata. Keep the final `.git` and `.env*` exclusions intact.

## 2026-09-06: Auto Router response model attribution

- Assistant responses show the model reported by inference, with its provider
  icon, as soon as that metadata arrives. The selected session/composer model
  stays Auto Router; subsequent turns and regenerations continue routing.
- Response IDs resolve through the existing local catalog and display-name
  overrides, with the returned ID as the fallback for uncatalogued models.
  Never pass the requested router name as a concrete response ID's fallback.
  If the provider does not identify a different model, retain the selected name.
- The shared SSE parser publishes `modelOnly` token callbacks before processing
  output from that event. These callbacks update attribution but are not output
  or new token/cost measurements. Runtime accounting merges the model and its
  price into its latest usage snapshot; cancellation retains that attribution.
- Ordinary Chat persists the resolved name/ID in the existing `message.model`.
  Parallel/Council lanes keep their requested `model`/`modelId` for access and
  regeneration and store separate `responseModel` attribution. This survives
  history reload, export, and sharing; regeneration clears the old lane result.
- Live header updates patch only the model label/icon, including the standalone
  waiting indicator before the first output chunk, scoped to its owning session.
  Completed reasoning's
  optimized final-render path must refresh this header too. All returned model
  labels are escaped or assigned via `textContent`; attribution adds no requests
  or account metadata. Old responses saved only as Auto Router cannot be
  retroactively attributed without their original provider metadata.

## 2026-09-06: Composer live announcements stay visually hidden

- `Message accepted.` and `Response complete.` are screen-reader announcements,
  not visible composer labels. Keep the single `chat-operation-status` node and
  its `role="status"`; do not remove it or use `display: none` / `aria-hidden`.
- The shared `styles.css` owns the `.sr-only` accessibility primitive so all
  consumers stay clipped and out of layout even when a composed build copies an
  older generated Tailwind stylesheet. This applies in both themes and reduced
  motion. Do not fix future leaks only in a downstream payment-specific class.

## 2026-09-05: Product UI composition keeps the shared renderer

- Optional `ui.components` factories replace only Account, Welcome, and the
  right-panel funding integration; ordinary OA uses its existing components.
  Downstream funding panels extend the public shared `RightPanel` and override
  `generateFundingSectionHTML()`, preserving the shared key/proxy/activity UI.
  Do not extract markup using comment markers or copy a snapshot of RightPanel.
- `ui.presentation` supplies plain model-price copy, a session-operation badge,
  and a detailed pending presentation. Product-specific progress calculation and
  copy stay downstream. The default ticket product keeps its existing pending
  labels and model ticket prices when no presenter is installed.
- Pending details belong only in the assistant placeholder. The generic
  `preparing-access` phase is not model reasoning or response output. Rendering
  and updating use the same presenter for both a live placeholder and a restored
  streaming session. Updates mutate keyed progress steps and text in place;
  identical visual snapshots are no-ops so a timer cannot close a disclosure or
  restart its animation. The hidden accessibility announcement must remain
  visually hidden; it is not a second visible status paragraph.
- A downstream `ui.integration` object is an explicitly supplied component
  capability, not access to the underlying ChatApp. Product services can be
  injected through `ui.services`; shared data, inference and UI facades retain
  their existing boundary. Never place wallet or credential secrets in progress
  presentations or session-status copy.
- The UI inference service defaults to the controller's configured runtime
  service, not a separate default backend. Renewal, access display, and key
  tests must use the same backend as real inference. A semantic runtime
  transition can notify the product right panel through
  `onRuntimePresentationChange`; clock-only data must not remount the panel.
- Optional `ui.mountShell` runs once after component construction. Product
  shells must move existing controls rather than clone them so focus and event
  handlers survive; state refreshes must never rerun shell mounting.
- Regenerate and Resend capture their session and prompt IDs before yielding,
  reserve an exclusive timeline mutation, and acknowledge conflicting actions
  on the initiating button. They must not truncate the newly selected chat
  after navigation. Sidebar deletion remains visibly busy until the controller
  has stopped outstanding jobs and completed durable deletion.
- A response with `finishReason: 'length'` offers one assistant-side Continue
  action. Other finish reasons and user messages do not show this action.
- Memory API overrides live only in an in-memory map keyed by session ID.
  Async augmentation, approval recovery, file processing, Parallel lanes, and
  cleanup all use their captured owner. Never restore a single global override:
  simultaneous work in another chat could otherwise inject private context into
  the wrong request. Each entry has a revision, separate from the global Memory
  feature generation, so a changed approval within the same generation is
  reprocessed before inference. Turning Memory off invalidates all entries;
  finishing one chat clears only that chat.
- `updateInputState` preserves send-button descendants when the semantic icon
  state is unchanged. Navigation briefly disables input and Send with a loading
  indicator; background preparation leaves drafting and cancellation available.
  Repeated refreshes must not restart the progress animation.
- Send captures session, draft, attachments and request settings before its
  first await. Its acceptance callback runs only after the message and parent
  session transaction commits, before optional indexing/title/UI work. Raw
  attachment File objects remain durably retryable until conversion succeeds;
  delayed conversion cannot recreate deleted history or overwrite edited files.
- Fork persists its transcript atomically. It may snapshot an active response
  without interrupting ordinary OA streaming. Product runtimes can decline
  access reuse and transform copied billing metadata. Background writes never
  navigate unless the initiating action still owns the selected view.
- Delete first drains captured send/title/Quick Ask/attachment/timeline work,
  then runs the product recovery hook and atomically removes session/messages.
  A failed recovery hook retains history. A delete completing after navigation
  cannot clear the new chat's draft or change its URL.
- Accountless compositions skip account bootstrap, automatic unlock and
  authentication-intent routing, including `?auth=google`; their extension auth
  capability fails explicitly. Standalone/commercial account behavior remains
  enabled by default, with the existing verified-ticket path unchanged.
## 2026-09-06: First-time accounts go straight to the passkey too

`maybeAutoPromptPasskey()` now also fires for `oauthSetupRequired` (first
Google keyring setup), and `handleAccountContinue()` chains
`handleUsernamePasskeyContinue()` when the lookup returns `register`
(reserve + WebAuthn create) as well as `login`. The setup card lost its
"Encrypt your data" heading; like the returning path it is untitled
(`aria-label="Create your passkey"`), hidden behind the spinner while busy,
and only drawn for Try again / Back. Legacy migration and legacy-passkey
cards are unchanged.

## 2026-09-06: One continuous wait from the landing button to the passkey sheet

`chat/index.html` paints `#auth-arrival` — the same dim backdrop and spinner
as the account dialog's waiting state — from an inline script and style that
run before any stylesheet, whenever the URL carries `?auth=google`,
`?auth=username` or `?tickets=`. `AccountModal.open()` removes
`html[data-auth-arriving]` once its own backdrop is up, and `app.js` removes
it in the `finally` of `routeAuthenticationIntent` so it never outlives the
route. The username lookup ("Checking username…") is drawn the same way:
untitled card with `data-waiting`, spinner only, status text for assistive
technology. Net effect: landing button spinner → page load → lookup → OS
sheet with no blank frame and no card in between.

## 2026-09-06: Login dialog matches the landing card; spinner behind the passkey prompt

The **Log in** dialog's username step is a standalone **Choose a username**
field followed by a full-width filled **Continue with username** button
(`.account-login-submit`, #000 / near-white in dark, hover lift), the same
control as the landing card; the attached arrow cell is gone. While the
automatic passkey prompt is in flight the dimmed page shows only a small
spinner (`.account-unlock-waiting`, role=status) — no card, no text — and
the untitled card fades in only for Try again.

## 2026-09-06: The core Account item hides through the app facade

`AccountModal` reaches extension slots only via the component facade
(`appInterface.js`): `refreshExtensionSlot`, and the new
`hasExtensionSlotNode(name, selector)` and `subscribeExtensionSlot(name,
listener)`. The earlier `this.app.extensionSlots?.…` calls were `undefined` in
the real app (the facade never exposed the registry), so the core Account
fallback was never hidden and the menu showed two Account entries on staging.
`accountModal.test.js` now asserts the component never touches
`app.extensionSlots`.

## 2026-09-06: Nothing is drawn behind the automatic passkey prompt

The untitled unlock card carries `data-waiting="true"` while the automatic
prompt (Google keyring or returning username) is in flight, and CSS hides it
(`opacity: 0; pointer-events: none`). The OS passkey sheet is the only thing
the user sees; the card stays mounted for focus and the status sentence and
fades in only for Try again. `.account-menu-item[hidden]` now actually hides,
so the core Account fallback item no longer shows beside the extension's
Account item in the composed app.

## 2026-09-05: Returning accounts prompt their passkey on arrival

The "Welcome back → Unlock" explanation is gone from the returning-user flow.
`AccountModal.open()` calls `maybeAutoPromptPasskey()`, which runs
`handleOAuthKeyringUnlock()` once per open for a locked Google keyring (never
for setup, legacy migration, legacy passkey, busy, error or unsupported
states), and `handleAccountContinue()` calls `handleUsernamePasskeyContinue()`
as soon as a username lookup resolves to an existing account. The shared
`renderPasskeyUnlockCard` renders no `<h2>` for that returning case — the
dialog carries `aria-label="Unlock your encrypted data"` and the
`account-unlock-card-untitled` class — so the card only ever shows the waiting
and Try again states. Setup ("Encrypt your data"), legacy migration and the
legacy-passkey account keep their headings. Safari's user-activation rule for
WebAuthn is the known risk on the Google return path: a refused prompt lands
on the untitled Try again card rather than an idle one.

## 2026-09-05: The account menu prefers the composed Account surface

When `account.menuActions` has mounted content, the core
`#account-security-menu-item` is hidden and the commercial extension's item,
labelled **Account**, opens the unified Account dialog (identity row, Get
tickets, Payment, Invoices), followed by the core **Log out** item. Standalone
oa-chat keeps the core **Account** item and compact account-security dialog, so
installing no extension never removes existing account management.
`context.ui.getAccountIdentityLabel()` gives extensions the signed-in display
name (username, else Google email) for that identity row; it deliberately
stays out of `account.getSnapshot()`. `renderCompactAccountUI` is no longer
reachable from the menu only in the composed commercial app.

## 2026-09-04: Compact Log-in hover matches Account controls

- On hover-capable pointers, the Google button and the complete username
  input/arrow shell use the same restrained background and border change as the
  Account `Unlock` button.
- Keep hover separate from OA-blue keyboard focus, suppress it for disabled
  controls, and do not add movement, shadow, or sticky touch hover.

## 2026-09-04: Reliable external returns and ticket recovery

- `navigationState.js` owns sessionStorage-only `oa-chat-navigation-v1`:
  either a conversation selection or explicit New Chat. It synchronizes the
  legacy `oa-current-session` key and removes that key for New Chat. Generic
  return loads restore this record before hydration; explicit `?s=` links keep
  precedence. Deleted conversations become New Chat; unavailable or malformed
  storage cannot block startup. The commercial host calls the opaque
  `ui.persistNavigationForReturn()` before Stripe navigation.
- Preparation reports waiting for storage, issuer, or locks separately from
  actual blinding/finalization. Existing staged recovery schemas, ticket fields,
  publication ownership, and account guards remain unchanged. Queued preparation
  and publication locks time out after 30 seconds without stealing ownership or
  timing out a running durable commit.
- `tickets.refreshSnapshot({ signal })` explicitly refreshes only browser-local
  account-scoped wallet state and exposes redacted counts/readiness. Both its
  wallet and nested account-data lock queues accept cancellation/deadlines;
  scope is rechecked after reading. Existing broadcasts remain authoritative
  notifications to refresh, never evidence that an unrelated purchase completed.
- Regression coverage: `navigationState.test.js`, `ticketRefresh.test.js`, and
  the existing entitlement recovery/account-isolation tests. Public interface
  details are in [EXTENSIONS.md](EXTENSIONS.md).

## 2026-09-04: Focus indicators do not use black UI boxes

- All app-owned focus treatments share a dedicated OA-blue focus token rather
  than the near-black light-theme foreground token. This covers the fallback
  `:focus-visible` outline, Tailwind ring utilities, and component-specific
  focus styles without changing non-focus borders. Controls with their own
  component treatment continue to override the low-specificity fallback, and
  pointer focus on non-text controls remains quiet.
- The model picker still focuses search immediately so users can type without
  a second click. Its full rectangular outline is replaced by a two-pixel blue
  underline on the existing search row, avoiding a black box while preserving
  a visible focus state. The underline clears when focus moves to the close
  button. Forced-colors mode retains a system `Highlight` outline.
- Model filtering, keyboard navigation, selection, modal focus movement, and
  light/dark theme tokens are otherwise unchanged.

## 2026-09-04: Account footer uses a unified disclosure chevron

- The bottom-left account identity row remains one full-width button. Its
  trailing affordance is now a downward chevron rather than a settings gear;
  the existing `aria-expanded` state rotates it upward while the account menu
  or Account dialog is open.
- The rotation uses the established 240ms ease-out disclosure motion and is
  disabled for reduced-motion users. The row is not rebuilt, so rapid reversal,
  focus restoration, pointer/keyboard menu behavior, and full-row hover/press
  feedback remain intact.
- This is presentation only. Account restoration, authentication, menu actions,
  Membership extension mounting, and logout behavior are unchanged.

## 2026-09-04: Account disclosure opens with invoice-style motion

- **Passkey & encryption** stays mounted and expands with the same 240ms
  grid-row easing used by Membership's **Invoices** disclosure. Content opacity
  settles during the height transition instead of appearing all at once.
- The collapsed panel is `aria-hidden` and `inert`; reduced-motion users receive
  the same state change without animation. The toggle still updates mounted
  nodes without rebuilding the Account modal, and no authentication, passkey,
  encryption, sync, or account-state behavior changes.

## 2026-09-04: Landing authentication handoffs require an identity match

- A restored account now satisfies `/chat/?auth=google` only when it is a Google
  account. A username or legacy account is logged out and its saved local binding
  is cleared before the Google sign-in surface opens.
- A restored username account satisfies
  `/chat/?auth=username#username=...` only when its NFKC-normalized, trimmed,
  lowercase username matches the requested username. A different username,
  Google account, or legacy account is logged out and cleared before the requested
  username lookup begins.
- Matching verified/unlocked identities still continue directly, while matching
  locked identities keep their normal unlock flow. Switching is automatic and
  does not add a confirmation prompt. A username handoff with no submitted
  username keeps the saved binding and shows the normal form.
- OAuth profile refreshes capture the account and lifecycle generation before
  requesting provider state. A response that finishes after logout, lock, or an
  account switch cannot repopulate provider metadata onto the cleared identity.

## 2026-09-04: Invoice-style Account disclosure chevron

- The signed-in Account dialog's **Passkey & encryption** disclosure uses the
  same 18px downward chevron and 240ms easing as Membership's **Invoices**
  disclosure. It rotates upward when expanded and disables the transition under
  reduced motion.
- Toggling updates the mounted `aria-expanded`, `aria-hidden`, and `inert` state in place
  instead of rebuilding the modal, preserving button focus and allowing the
  transition to complete. Authentication, passkey, encryption, and account
  state behavior are unchanged. Commercial compositions must pin the public
  Chat revision containing this change.

## 2026-09-04: Current-base modal title alignment

- Port the intent of old commit `9f660e0` onto public Chat `b37e246`; do not
  deploy or pin its obsolete `ca47d9d` parent. This preserves the later compact
  login, unified username/Google encryption, Memory fallback, Welcome-back
  no-logout behavior,
  Account focus, Membership, and invoice behavior in the commercial composition.
- `renderHeader()` and the compact login use semantic `h2.account-dialog-title`
  at 22px/600/-0.01em, matching Billing & Plan's title scale. The current
  left-aligned compact-login layout, 48px controls, 32px desktop/24px narrow
  card padding, radii, close target, body copy, and handlers remain unchanged.
  Its Google label alone moves from 16px to 15px.
- The shared Welcome/Encrypt title keeps its existing 26px size, line height,
  tracking, and card layout while moving from the newer 500 weight to the
  explicitly requested 600. The account-number and recovery headers use the same
  shared Account title rule.
- The sans stack puts `system-ui` and `-apple-system` before the named SF Pro Text
  font, allowing platform optical sizing for larger text. This is a global
  family-order change, so browser verification covers body copy as well as the
  compact Account, login, and Welcome surfaces in both themes and narrow widths.

## 2026-09-04: Focus rings are keyboard-only

- An inline script at the top of `chat/index.html` sets `html[data-keyboard-nav]`
  on Tab/arrow/Home/End keydown and clears it on pointerdown/mousedown/touchstart.
  It runs before any stylesheet or focus call.
- `chat/styles.css` draws the app-wide ring only under `html[data-keyboard-nav]`
  and forces `outline: none` on `:focus-visible` otherwise. Component rings
  (account footer avatar, menu items, compact rows, unlock/login controls,
  dialog close) are scoped the same way and retain the dedicated OA-blue focus
  token. Model search and the username-login shell are quiet when opened by the
  app and show their blue treatment only during keyboard navigation. Tailwind
  ring utilities are unaffected.
- Why: the app focuses elements itself — dialog open (`focusModal`), focus
  restore in `close()`, the model search input in `ModelPicker.open()` — and
  browsers report script focus as `:focus-visible` until the next pointer
  interaction. That lit rings on first load, unlock, the Account dialog's X,
  the footer avatar after closing, and under the model search. Prod
  (`origin/main`) has no global ring and is the reference behaviour.
- The earlier `data-auth-restored-focus` (footer) and `data-pointer-focus`
  (menu) markers were per-component workarounds for the same heuristic and are
  removed; `openAccountMenu` no longer takes `fromPointer`.

## 2026-09-04: Quiet pointer focus in the Account menu

- The menu still focuses its first item on opening for Escape/arrow navigation.
  Mouse/touch opening now sets a menu-local `data-pointer-focus` marker **before**
  moving focus. This suppresses the inherited focus-only outline and tint left
  by the login input, including on the Account row, without blurring the item.
- Any menu keydown removes that marker immediately. Keyboard/assistive activation
  (zero-detail click), ArrowDown/Enter/Space opening, and later arrow/Home/End
  navigation retain visible focus. Pointer interaction within the menu switches
  back to quiet focus; closing clears the marker. Normal hover feedback remains.
- This is menu presentation/input-modality state only: footer authentication
  restoration, menu actions, Membership, logout, and login routing are unchanged.
- `test/fixtures/account-menu-focus.html` uses the shipped footer markup with
  fake services to check post-auth focus, pointer reopening, keyboard navigation,
  and both themes without real authentication or billing.

## 2026-09-03: Lighter login typography

- The compact login card uses the supplied **Login Modal / 1a** proportions:
  16px Google text, an 18px outlined inline arrow, 48px controls, and a 22px
  medium heading with tighter line-height/tracking. Google text is regular (400)
  to address the requested lighter appearance, while retaining OA's system font
  and theme tokens. The smaller close glyph retains a 32px button target.
- The shared **Welcome back / Encrypt your data** title now uses weight 500,
  matching the **Account** title. Its size and layout are unchanged. These are
  presentation-only changes; auth handlers, Membership, and landing are untouched.

## 2026-09-03: Preserve the restored compact Memory fallback

- Restore the exact presentation fix from `40d9fad5bde7d7e0667666d91d73626b2cdd1ed7`
  (08:46 PDT, **Restore compact memory fallback**). That branch's fix was missing
  from the later combined login/Membership staging composition; do not revert the
  whole client or the membership work to recover it.
- Failed retrieval again says **No added memory. Sending original prompt.**
  with no extra bordered **Note:** card, including when older saved messages
  carry failure metadata. Allowlisted diagnostics, key invalidation, retrieval,
  extraction, and ticket-budget behavior remain unchanged. This restores the
  requested presentation; it does not claim to repair the underlying provider failure.

## 2026-09-03: Google and username share the encryption explanation

- Google and returning username unlock use the same centered **Welcome back** card,
  an outlined **Unlock** action, a disabled **Waiting…** spinner during the
  passkey prompt, and **Try again** with an alert on failure. Setup and legacy
  migration share the card with their own copy and existing action handlers.
- `renderPasskeyUnlockCard()` owns the shared copy, actions, and busy/error shell.
  Username Continue now looks up the account and pauses at **Welcome back → Unlock**
  or **Encrypt your data → Create passkey**. This explicitly supersedes the earlier
  direct-to-passkey request. The same step is used by landing and modal entry;
  landing still does not repeat the username form. Username uses **Back** because
  authentication has not occurred yet. **Welcome back** has no **Log out** action,
  including waiting/retry and legacy-passkey variants. Logout remains in unlocked
  Account settings; setup and legacy-migration cards retain their existing exit.
- No WebAuthn operation begins until that explicit action. Returning username
  Unlock obtains a fresh challenge, since the initial lookup challenge can expire
  while the explanation is open. New-account lookup is read-only: `/auth/init`,
  username reservation, and the registration challenge wait until **Create passkey**.
  Back before that click therefore leaves no ten-minute name reservation, and
  reading the explanation cannot expire a sixty-second registration challenge.
  Cancellation stays on **Try again**, never starts
  registration, and does not retry automatically. Back abandons an uncompleted
  registration without forgetting an existing saved account.
- Pending-account generation/object guards discard late initializer or native
  credential results after cancellation. Modal callbacks also belong to one
  open-view version. Username finalization briefly disables dismissal while its
  wrapper is committed, avoiding cancellation that zeroes the master key during
  registration. A separately cancelled finalization cannot install that key or
  overwrite a replacement account.
- The first-account Membership signal, returning-account Chat route, saved legacy
  recovery, encrypted sync, and post-login footer focus restoration remain intact.
- Escape and the compact close button dismiss the unlock card without
  decrypting data or signing Google out. Per the revised UI request, a returning
  locked Google account must unlock before reaching Account-settings logout;
  dismissal itself is not a signout/account switch. Successful unlock closes
  the card through the existing account lifecycle.

## 2026-09-02: Authentication intent waits for account restoration

- Successful authentication closes with `afterAuthentication: true`. If focus
  returns to the account footer, its temporary `data-auth-restored-focus` marker
  suppresses the automatic focus indicator: no black box, avatar ring, or
  focus-only tint remains after login/unlock. Focus still returns to the same
  button. Its next keydown or blur removes the marker, so later keyboard
  navigation shows the avatar's theme-colored ring (system `Highlight` in
  forced-colors mode). Ordinary dismissal, other return targets, menu focus,
  full-width hover/pressed feedback, and first-account Membership routing are
  unchanged. Do not replace this with unconditional outline removal or blur.
- The commercial landing page now hands Google entry to `/chat/?auth=google`;
  this is distinct from `membership=1`, which remains an explicit billing UI
  request. Core chat owns the one-use auth intent and removes it with
  `history.replaceState` after the initial authentication bootstrap settles.
- Initial account restoration has an explicit `authBootstrapComplete` state
  and `waitForAuthBootstrap()` gate. A remembered verified/unlocked account
  proceeds directly into chat; a verified locked account opens the encryption-
  passkey UI; and a genuinely signed-out account opens the Google UI. The
  signed-in Account summary is never opened by this route.
- The footer keeps stable compact geometry but renders no visible provisional
  identity until verification settles. A visually hidden live region announces
  account restoration to assistive technology. Opening the footer during that
  interval still shows the neutral restoration dialog; verified actions and
  commercial slots remain unavailable. The account-bound identity appears only
  when bootstrap completes, without caching it in `localStorage`. Profile
  refresh and encrypted sync continue in the background.
- Encryption-passkey errors are classified at the failing stage. Only a
  `NotFoundError` from `navigator.credentials.get()` becomes “passkey not
  available in this browser profile or private window.” A successful WebAuthn
  unwrap followed by IndexedDB failure instead reports that the key could not
  be saved. Once the durable key is stored, a later synchronization failure
  keeps the account unlocked and schedules restoration again; it must never be
  relabeled as a missing passkey.
- The footer restores its previous 49px total height at the user's request:
  a 3rem full-width trigger plus its 1px top border, for mouse and touch alike.
  The 1.75rem avatar and zero outer padding remain. The square-cornered trigger
  paints hover/pressed feedback edge-to-edge; horizontal spacing lives
  inside it, and pressing does not scale it into an inset highlight. The
  sidebar reserves 3.5rem below its content so the restored footer still clears
  the last chat. The settings menu stays
  anchored to the footer row with 0.5rem side insets and 2.625rem rows.
  The settings gear, flat open
  trigger, menu typography, hover states, focus restoration, and keyboard
  navigation remain part of the contract.
- The build versions copied `styles.css` from its own SHA-256 content digest,
  independently of the JavaScript bundle hash. CSS-only footer updates must
  produce a new stylesheet URL even when executable bundles are unchanged;
  deployed stylesheets may otherwise remain browser-cached for hours.

## 2026-09-03: Pseudonymous username accounts use one authentication passkey

- First-time username setup shows the shared **Encrypt your data** card before
  the prompt and its **Waiting…** state through creation/finalization, never a
  username reminder. A generated username keeps
  creation rendering active until close, even after sync publishes the new
  account ID; otherwise sync notifications could briefly show Account before
  the Membership handoff. Retry/error actions and returning login are unchanged.
- Username login uses the compact reference card: 360px maximum width, rounded
  24px corners, a left-aligned **Log in** heading, and the close button at the
  upper right. Google and the joined **Username →** control are 48px high,
  separated by a subtle lowercase **or** divider. The arrow is a stroked SVG,
  not the landing's filled arrow. Padding drops from 32px to 24px on narrow
  screens. This is modal-only; the landing still has no divider between Google
  and Username. The arrow retains the accessible **Continue** name and existing
  click/Enter handler; while busy it becomes a disabled spinner. Scoped CSS uses
  Chat's light/dark theme tokens, neutral autofill, and a 16px input. Saved
  account-number login keeps its existing layout. Returning Google and username
  accounts open the passkey prompt immediately; setup and legacy migration retain
  their explanatory step. A cancelled automatic prompt stays on the untitled
  encryption card with **Try again** focused, and never prompts again by itself.
  Username is an input placeholder with an accessible name, not a
  visible label or example handle. Introductory/helper copy and the separate
  signup/account-number rows are removed. Continue checks for a username
  challenge before reserving a new account, then waits for the explicit passkey
  action. Only typed lookup/registration errors select another flow, never
  passkey cancellation, network failure, or rate limiting. The button is
  single-flight and a close/reopen invalidates its pending lookup.
- The commercial landing page renders Username directly below Google and above
  the OR/access-code row. Both text rows share the same visual control rules,
  while independent handlers preserve the existing Google and anonymous
  access-code routes. The username route is a one-use local UI intent; Chat
  removes the username from its URL after the normal authentication bootstrap
  settles, then checks the username before showing the shared encryption step.
  **Checking username…** covers only lookup, without a redundant username form.
  Lookup errors restore the form; cancelled passkeys keep an explicit retry on
  the encryption card. Missing usernames (including no-JS entry), unsupported/busy states,
  and remembered legacy/Google unlock or recovery still use their normal UI.
  The native prompt does not block the rest of Chat initialization. Startup composer autofocus also respects
  an open Account dialog, including its forced first attempt, so focus stays
  on the authentication surface rather than moving behind it.
- Account entry now offers Google or a normalized, unique pseudonymous
  username. Username registration and returning login use one WebAuthn prompt:
  the assertion authenticates the opaque OA account while PRF unwraps its
  random master key locally.
- The server-generated 16-digit account ID remains the WebAuthn user handle and
  all account/sync cryptographic scoping remains ID-bound. The username is only
  the human-readable passkey label and login locator; it is stored in local
  account settings so restored UI can display it immediately.
- Username accounts do not generate, display, or upload recovery material. The
  first passkey prompt completes registration immediately and emits
  `registerFirstAccountReady`, matching the first-time Google-to-Membership
  handoff. Losing every synced copy of the passkey is intentionally permanent;
  remembering the public username alone cannot prove ownership or decrypt data.
- Existing account-number clients and users remain supported. `/auth/init`
  still accepts no body, old request/response fields and recovery derivation
  remain unchanged, and a saved legacy account automatically receives the
  account-number login UI. Manual account-number entry on a fresh device is
  intentionally removed per the product decision; saved legacy login/recovery
  remains available and the backend protocol is unchanged.
- Username challenge and login responses must resolve to the account already
  saved on the device. Creating or switching to a different username requires
  the existing explicit **Forget saved account** action, preserving the same
  account-scope boundary as Google sign-in.
- Each username login carries an opaque, single-use challenge transaction ID,
  so concurrent public lookups cannot replace an in-progress passkey prompt.
  OA limits every attempt by the trusted client IP and adds a hashed-username
  bucket only after a failed lookup or proof; a third party therefore cannot
  exhaust a public-name quota and lock out a valid owner.
- The Continue action passes an explicit username into account preparation. Blank
  or invalid input fails validation and cannot fall through to the retained
  no-body legacy account-number initializer.
- Conditional auto-unlock also uses the username route for a saved username
  account. Falling back to the legacy opaque-ID route would authenticate but
  clear the local username label when settings are persisted.
- Usernames are visible stable pseudonyms; the compact login no longer displays
  pseudonym guidance. They never accompany ticket
  redemption or inference. See [USERNAME_PASSKEYS.md](USERNAME_PASSKEYS.md) for
  the protocol, compatibility, and privacy boundaries.
- Username accounts mark encrypted sync as identity-backed, like SSO accounts,
  so consuming a ticket does not trigger an immediate authenticated sync.
  The consumed/archive state propagates during the next initial or periodic
  sync; deletion tombstones remain reserved for cash-style transfers.

## 2026-09-01: Commercial onboarding and ticket surfaces use core UI seams

- A newly created Google account closes Account after passkey setup and emits
  `registerFirstAccountReady`; the commercial extension opens Membership and
  focuses its heading. Returning accounts close the authentication dialog and
  remain in Chat; they do not emit this signal. The signed-in Account summary
  is opened only by an explicit Account action.
- Avatar, account label, and disclosure affordance are one accessible sidebar
  button. There is no separate gear. Long labels truncate within the shared hit
  target. The new account identity and menu actions match the existing sidebar
  type scale at 14px regular; only an open/selected state uses medium weight.
  Existing chat-history typography is unchanged. Log out is separated from account actions and remains fully legible
  in both themes, with destructive color reserved for hover/focus.
- The public extension ticket capabilities no longer expose ticket export.
  Membership and standalone ticket management retain Import, Share, and Redeem.
  Account-data/chat/memory export remains independent and never includes
  inference tickets.
- The System Panel uses its original compact styling: a 14px semibold title,
  12px medium ticket/key headings, and the original icons and help buttons.
  The larger September 3 heading redesign was reverted at the user's
  request; only the full-width theme-aware divider remains. It is positioned
  midway through the commercial stack's 24px gap, increased from 16px in a
  follow-up request for 4px more space on each side of the line. The divider
  itself adds no layout height. Its anchor follows expanded ticket help and preparation
  status, so the line stays below that content. Live counts, zero-balance,
  pending/live keys, expiry/renewal, and per-key Council attestation remain
  unchanged. The compact bottom-left footer and stylesheet cache versioning
  are separate changes and are not reverted. Commercial ticket
  preparation mounts directly below the ticket row; component rerenders must
  reattach that extension slot through `refreshExtensionSlot(...)`, never an
  internal registry. Paid preparation uses the same compact text and progress
  bar presentation as ordinary ticket issuance, without a separate spinner.
  A commercial zero balance labels its action **Get tickets** only while an
  account is verified and unlocked; signed-out zero balances remain the neutral
  **Inference Tickets: 0** state.
- Paid preparation stages finalized tickets durably in the account/purchase-
  scoped recovery store, outside the live wallet, until the commercial
  controller has removed its completed progress state. The narrow public
  completion method revalidates the active account, imports that staged batch,
  then publishes the scoped aggregate UI/broadcast update and starts encrypted
  sync without exposing ticket records to the extension. This keeps every live
  ticket consumer behind the loading UI without making preparation durability
  depend on presentation. A per-account Web Lock is held through the completion
  fade and publication. Other tabs wait, then observe the owner's single
  aggregate update without replaying a second success panel; account changes
  release an uncommitted owner while leaving staged recovery intact. Once the
  live-wallet commit begins, external cleanup cannot release its lock; scope is
  revalidated after the durable write, and ready/imported/published recovery
  checkpoints make interrupted publication and cleanup idempotent.
- Commercial Membership inherits the public `--font-sans` token and stays on a
  compact 12/14/20/24–28px interface scale. Negative space groups automatic
  reload beneath the two bordered offers; it is not presented as another card.
- The chat search placeholder is **Search chats...**; shortcut space remains
  reserved at narrow sidebar widths.
- The signed-in account menu is a floating popover that spans the sidebar edge
  and overlaps the account/thread divider slightly. **Log out** uses the same
  neutral hover surface as the other account actions; destructive color is not
  used for hover emphasis.
- Commercial can replace the standalone **Account** menu item only with an
  enabled, visible extension menu action. Slot mount/unmount notifications keep
  that fallback correct even while the menu is open; an empty, malformed, hidden,
  or disabled extension node never removes the only route to account security.
- The public account identity label is empty until bootstrap has completed and
  the session is both server-verified and unlocked. Cached usernames or emails
  must not leak into commercial UI while an account is restoring, locked, or
  signed out.
- Its trigger remains a flat, full-width footer row while open, with the
  account identity on the left and a disclosure chevron on the right. The
  chevron points down while closed and rotates up while expanded; the row does
  not turn into an inset selected pill.
- A restored signed-in account reuses its account-bound cached identity label
  immediately after session validation. Profile refresh and encrypted sync
  continue in the background, so the footer does not briefly fall back to the
  generic **Account** label on every reload.
- Long conversation history settles its initial paint at the top position, then
  leaves scrolling completely free without snapping or delayed row visibility
  changes. A short gradient blur softens a partially visible conversation only
  while more history exists below, and a real trailing spacer remains in both
  full and virtualized lists. The last title can therefore scroll fully above the
  account footer. The account identity
  row and menu keep the existing 14px typography but use a stronger full-row
  neutral hover/focus surface.
- Explicit logout preserves the current device theme while account-scoped
  preferences and encrypted wallet state are deactivated. A Google-authenticated
  session that still needs its encryption passkey is labeled **Unlock encrypted
  data** in the sidebar instead of looking fully logged in. Closing the unlock
  dialog keeps Google authentication but never marks encrypted data or tickets
  unlocked; the Welcome back card explains that a passkey protects the data.
- The viewport permits browser zoom. Do not restore `maximum-scale` or
  `user-scalable=no`; authentication, Membership, and ticket recovery must remain
  usable under magnification.
- The public entitlement preparer accepts an issuer response whose `key_id` is
  absent for rollout compatibility, while still deriving the key ID locally and
  rejecting any advertised value that does not match. Monthly rotation may
  therefore discard stale unsigned recovery without weakening issuer binding;
  the commercial extension immediately restarts the paid allowance.

## 2026-09-01: Browser Back cancels unpaid ticket-bundle Checkout

- Ticket-bundle Checkout now stores the exact Stripe Session and initiating
  billing scope in its tab marker, matching the subscription return boundary.
- A full navigation return or BFCache `pageshow` clears **Opening Checkout…**
  and asks oa-org to cancel that exact unpaid bundle automatically. A confirmed
  payment still wins the race and proceeds into private ticket preparation.
- A definitive unpaid return restores **Membership** with both purchase
  actions enabled and no cancellation notice. Subscription and ticket-bundle
  returns now share this behavior for browser Back and Stripe cancel URLs.
- The modal is made visible synchronously when the exact tab marker is detected,
  before account readiness and server cancellation. Purchase actions remain
  briefly disabled, so a cold ticket-bundle return cannot flash the chat shell
  or start a second Checkout while the payment race is unresolved.
- This temporary purchase lock is independent of ordinary modal `busy` state.
  It survives close/reopen and respects a modal the user leaves closed. An
  unresolved payment or transient cancellation error may hide Membership while
  presenting **Check status**, but it keeps the purchase lock until that exact
  Checkout resolves. An account/readiness change clears the lock and exact tab
  marker without sending the old Checkout Session under the new identity.
- `checkout_pending` no longer renders **Continue Checkout** or **Cancel
  Checkout**. An exact ticket-bundle return keeps the normal disabled purchase
  action in place and shows no transient cleanup copy. Marker-less durable
  recovery is also silent; cancellation and retry status remain owned by the
  navigation-return flow.
- Scope-less, mismatched-account, and mismatched durable records fail closed
  without sending the Checkout Session ID across account partitions.
- Paid-success reconciliation uses the same current/marker/durable scope
  validation before submitting the Session ID. Loopback demo cancellation and
  its **Check status** retry require the exact demo scope but not an Account ID.
- A stale marker-less top-up recovery no longer strands Membership without a
  button. Startup or Membership refresh schedules cleanup of only the exact
  durable Session stored under the current billing scope. The same tab and
  legacy records use a two-minute grace; new records bind a random local
  owner-tab ID, and a different or restored tab waits until 31 minutes, after
  oa-org's fixed 30-minute Checkout lifetime. Matching live tab markers remain
  owned by their return flow. Payment still wins a cancellation race, and
  loopback demo scopes participate without an Account ID.

## 2026-08-31: Browser Back cancels unpaid subscription Checkout

- The commercial subscription flow saves its exact Stripe Checkout session ID
  and initiating account scope in tab-scoped storage in addition to durable
  account-scoped recovery.
- Returning to chat in that tab without a Stripe outcome, including a BFCache
  `pageshow`, clears the transient **Opening Checkout…** state and asks oa-org
  to cancel that exact Session automatically. It never cancels from unload or
  guesses a Session from another tab/account.
- The tab marker scope must match the active account and any durable recovery
  scope before the Session ID is sent. Mismatched or legacy scope-less markers
  are cleared and fail closed without crossing account privacy partitions.
- oa-org remains authoritative for the payment race: confirmed payment proceeds
  to ticket preparation, a pending result keeps retry recovery, and only a
  confirmed cancellation restores Membership. No cancellation banner is shown.

## 2026-08-31: One-trip Desktop Google and encryption-passkey handoff

- Desktop-capable clients request flow version 2; oa-org explicitly negotiates
  it behind a disabled-by-default gate, so existing clients and deployments
  retain the custom-protocol plus separate-passkey flow.
- The stable HTTPS relay keeps its random loopback port and nonce in tab-scoped
  storage while the same tab travels through Google. oa-org returns opaque
  one-use OAuth and passkey-context tokens in a fragment, which the relay removes
  before consuming the context without cookies.
- Touch ID evaluates the WebAuthn PRF in that browser tab. The PRF output goes
  only to the local Desktop loopback listener; oa-chat validates the credential
  against the authenticated account keyring and wraps or unwraps the master key
  locally. oa-org never receives the PRF result or plaintext master key.
- Passkey failure falls back to the established Desktop unlock UI after OAuth;
  state, PKCE, exact-origin validation, and account continuity remain fail-closed.

## 2026-08-31: Staging Desktop encryption-passkey relay

- `/passkey-relay.html` is a static, same-origin WebAuthn bridge for OA
  Desktop. It receives the one-use nonce, random `127.0.0.1` callback port,
  operation, and serialized public-key options in the URL fragment, removes
  that fragment immediately, evaluates WebAuthn in the system browser, and
  form-posts the result only to the loopback listener.
- The legacy passkey-only route never calls oa-org. The combined route consumes
  only its one-use, sanitized context; neither route logs or transmits the
  WebAuthn assertion or PRF output. Desktop must still validate both the HTTPS
  relay origin and one-time nonce.
- `OA_WEBAUTHN_RELAY_URL` selects the exact relay page at build time and is
  recorded in `dist/build.json`. Staging Desktop packages must use the stable
  Vercel origin that also appears in oa-org's `WEBAUTHN_RP_ID` and
  `WEBAUTHN_ORIGIN`; the production relay remains the default.
- See [DESKTOP_PASSKEY_RELAY.md](DESKTOP_PASSKEY_RELAY.md) for the full handoff
  and packaging contract.

## 2026-08-30: Native desktop browser sign-in

- `accountService.authenticateWithOAuth(...)` uses the ordinary popup flow in
  browsers and the Electron preload handoff in OA Desktop. Both paths converge
  on the same Google session record and encryption-passkey setup/unlock logic.
- Desktop preserves a saved OA account ID while signed out and sends it as an
  OAuth account-binding check. The signed-out Account dialog exposes **Forget
  saved account** so switching Google identities requires an explicit local
  reset instead of silently replacing the account or weakening the check.
  Rendering that recovery action uses the privacy-safe
  `hasSavedAccountBinding` boolean (and the categorized mismatch failure as a
  fallback), so it does not disappear merely because no account identifier is
  visible in the signed-out UI.
- The renderer-facing `sessionService` API is unchanged. Electron owns PKCE,
  custom-protocol callback handling, rotating SuperTokens header credentials,
  refresh/retry, and encrypted persistence; oa-chat never receives a token.
- Desktop account traffic remains restricted to the configured org origin's
  `/auth/*` and `/api/billing/*` routes. Public ticket redemption/inference
  requests do not pass through the identity session bridge.

## 2026-10-09: Refresh ticket pricing for open chats

- OA preflight refreshes the anonymous model-price map before checking a new
  turn's ticket requirement. New OpenRouter key acquisition independently obtains
  an authoritative price through the backend's optional `getAccessTicketCost`
  capability. Council lanes use their own model ID, not a previously computed
  fixed ticket override. Existing usable keys and non-ticket backends retain
  their acquisition behavior; explicit ticket-budget overrides remain explicit.
- Pricing loads coalesce while in flight, bypass the browser HTTP cache, and
  refresh after ten minutes while visible and immediately on returning to the
  foreground, updating model-picker badges through the existing update event. New key requests force a refresh even inside
  that window. Failed refreshes cannot authorize cached prices; unknown models
  cannot use heuristic prices for redemption. Model IDs stay client-side: only
  the existing public all-model pricing endpoint is fetched without credentials.
- HTTP 400 with structured `TIER_TICKETS_MISMATCH` (or the exact legacy
  `Invalid ticket count` message when no code is present) is classified as
  `TICKET_PRICE_CHANGED`. The wallet keeps rejected tickets. Acquisition refreshes
  the model price, rechecks available tickets and cancellation, and retries once.
  A second rejection is surfaced as a pricing-change message. Network errors and
  ambiguous failures are not retried by this recovery path.
- Regression coverage exercises 5-to-9 repricing before/during acquisition,
  concurrent refreshes, failed refreshes, unknown models, insufficient balance,
  cancellation, bounded retry, and preservation of rejected tickets. This is a
  client fix; publication still requires the normal commercial release workflow.

## 2026-08-24: Live ticket pricing and non-blocking relay fallback

- Investigation on 2026-10-09: `livePricingReady` remains true for the lifetime
  of the page, so subsequent `ensureModelTiersReady()` calls do not refresh a
  successfully loaded map after server tier changes. Production's public map
  priced `openai/gpt-6.1-sol` at 9; its active tiers had no 5-ticket option.
  Sanitized issuance history showed earlier successful 5-ticket requests and
  rejected 5-ticket requests beginning at 15:27:18 PDT, matching the reported
  screenshot, followed by a successful 9-ticket request. The public tier
  configuration's latest update was 12:43:19 PDT. This supports stale in-page
  pricing after a tier change; it does not identify an anonymous request's owner
  or the specific admin edit. The October 9 implementation above addresses
  stale pricing and recovery from rejected obsolete counts.
- Key acquisition waits for the live model-ticket map before selecting tickets,
  including the synthetic `openrouter/auto` price. A failed refresh remains
  retryable and fails the send clearly instead of redeeming cached or heuristic
  ticket counts; stopping a send also cancels this wait promptly.
- If the encrypted relay fails, only that request retries directly. No
  account-scoped proxy preference is written, so an account sync lock cannot
  leave the UI stuck on `Requesting ephemeral key`, and later requests still
  retry the relay instead of remaining silently direct.

## 2026-08-14: Public core and private commercial composition

- Stripe presentation, Checkout orchestration, top-up state, and subscription
  UI now live in the private `oa-commercial` composition. Standalone `oa-chat`
  contains no billing modal, Stripe client, pricing copy, or upgrade CTA.
- `chat/publicApi.js` is the only supported downstream import. Extension API v2
  provides four isolated UI slots and narrow account, public-org, ticket, and
  UI capabilities; downstream code must not import oa-chat internals.
- Component rerenders refresh extension hosts through the narrow
  `refreshExtensionSlot(name)` UI-facade method. Do not reach through the
  component facade for `extensionSlots`: that registry is intentionally not
  exposed, and doing so silently drops mounted commercial controls when a
  modal replaces its contents.
- The public entitlement preparer retains the privacy-sensitive browser work:
  blinding, issuer-generation validation, strict response allowlisting,
  unblinding, crash-safe IndexedDB recovery, and durable ordinary-wallet
  import. This keeps the unlinkability boundary auditable in the public tree
  without placing commercial product logic there.
- The existing `oa-billing-local-v1` IndexedDB name is intentionally retained
  so a pending preparation survives the extraction. The record format is
  generic entitlement state and final wallet tickets contain no account,
  payment, subscription, or claim metadata.
- At the time of the public/private extraction, account registration was
  Google-only. The 2026-09-03 username-passkey entry above supersedes that
  sign-in limitation without changing the extension boundary.
  A commercial extension observes only the sanitized account snapshot and can
  resume an upgrade after the verified session becomes ready; Account itself
  has no Checkout-specific callback.
- A composition mounted below `/` passes `routeRoot` to `createChatApp`.
  Ticket-code path cleanup and generated shared-chat links use that root, so a
  refresh cannot fall back to the composition's separate landing document.
- Same-origin production builds replace the production-org fallback at compile
  time and remove the now-bundled raw `services/orgEndpoints.js` copy. The
  build scans every published JavaScript file for that hostname, so an inert
  source copy cannot silently weaken the disposable-demo isolation claim.
- `createChatApp({ welcomePanel: false })` lets the commercial composition
  suppress both legacy invite/free-access ticket panels: the first-run Welcome
  modal and the post-ticket Thanks/no-tickets modal. The standalone public
  default is unchanged. Guard both branches when changing ticket-startup logic;
  otherwise an authenticated commercial account that once held tickets can
  unexpectedly fall back into the old invite-code flow.
- A disposable same-origin verifier-bypass build may use a credential-free
  alternate Wisp endpoint through `OA_DEMO_PROXY_URL` when the ordinary relay
  is unavailable. Production builds retain the normal relay. Same-origin demo
  API requests have a ten-second hard timeout so an unresponsive WASM
  transport closes and enters the existing visible direct-fallback path
  instead of hanging forever. Provider inference streams remain unbounded.
- Vercel demo config repeats the non-secret compile flags in `build.env`, and
  the disposable project should store the same Production variables. A build
  can otherwise succeed under a project-level command override while silently
  retaining the production-org endpoint. Handoff must inspect the emitted app
  bundle for both absence of that endpoint and presence of the demo relay.
- The commercial composition now uses a three-panel, self-hosted-Newsreader
  landing page from `oa-commercial/feature/pre-chat-landing`, originally
  reconciled with the reviewed Google-only account handoff. The Account modal
  now adds a recovery-free username passkey path; Apple and access-code
  authentication alternatives remain absent. Its Premium modal keeps server-owned
  subscription/top-up prices and eligibility, exposes Customer Portal and
  ticket-pack actions when status authorizes them, and adds a collapsed ticket
  explanation without hard-coding model costs.

See [EXTENSIONS.md](EXTENSIONS.md) for the supported contract. The Premium
entries below describe the pre-extraction implementation history; the current
commercial behavior is documented and tested in `oa-commercial`.

## 2026-08-07: Disposable Demo Same-Origin Routing

- Normal production builds still target `https://org.openanonymity.ai`.
  Disposable Vercel builds must compile `OA_ORG_SAME_ORIGIN=true`; account,
  billing, ticket, and sync calls then use the exact frontend origin.
- `scripts/generate-demo-vercel-config.mjs` validates an HTTPS oa-org tunnel and
  creates deployment-only rewrites for `/auth/*`, `/api/*`, and `/chat/*`
  before the SPA fallback. Do not commit a rotating tunnel hostname or expose
  backend/provider secrets as frontend variables.
- Deploy the disposable Vercel project with `vercel deploy --prod` and use its
  stable production hostname for SuperTokens, WebAuthn, Google OAuth, and
  cookie origins. Preview hostnames rotate and cannot satisfy that fixed
  identity/callback contract.
- A disposable station that is absent from an isolated verifier may compile
  `OA_DEMO_VERIFIER_BYPASS=true` only with same-origin HTTPS routing. The build
  rejects production OA hostnames, points no request at the production
  verifier, labels the result as an unverified demo bypass, and prevents access
  sharing. This is an explicit test-only privacy/assurance deviation requiring
  user acceptance; omit it when an isolated verifier is available.
  The guard rejects `openanonymity.ai` and every subdomain, not only the known
  production frontend names, so a demo-bypass artifact cannot be hosted under
  any OA production namespace.
- Same-origin builds strip the production-org DNS prefetch from built HTML.
  The production build keeps that hint. `scripts/build.mjs` must preserve the
  tracked `chat/nanomem` symlink rather than copying over it and dirtying the
  source tree.

Packaged OA Desktop builds may instead set `OA_ORG_ORIGIN` to an exact HTTPS
oa-org origin. This is mutually exclusive with disposable same-origin mode and
is recorded in `dist/build.json`; the Electron main process independently
allowlists that origin before storing or attaching any account credentials.
- Immutable station archives still need an empty, secret-free `station/.env`
  marker (`root:root`, mode `0444`) before service start, even when systemd
  provides the real protected environment file. See the run record before a
  clean redeploy; omitting the marker causes a restart loop.

See [DEMO_DEPLOYMENT.md](DEMO_DEPLOYMENT.md) for the deployment contract and
[DEMO_ENVIRONMENT_2026-08-11.md](DEMO_ENVIRONMENT_2026-08-11.md) for the
secret-free record and teardown targets of the integrated disposable run.

## 2026-08-07: Monthly Premium Ticket-Key Epoch

- Premium renewal and the global Privacy Pass ticket generation share the
  first-of-month 00:00 UTC boundary in oa-org. This must remain a global epoch,
  not a per-account rotation: every subscription and invitation ticket uses the
  same unlinkable issuer public key, and rotating it invalidates all earlier
  generations immediately.
- The Redis epoch marker includes both the UTC billing month and Stripe mode.
  Changing a deployment from test to live rotates under the ordinary global
  fence even within the same month, preventing sandbox-issued tickets from
  crossing into live billing resources.
- `BillingClient.runPreparation(...)` verifies the current RFC 9578 public-key
  ID before generation, at the signed/finalization transition, and immediately
  before durable wallet import. The same expected key ID is sent with the blind
  claim so oa-org's generation fence can reject a rotation race before signing.
  `BILLING_ISSUER_ROTATED` deletes the obsolete account-scoped pending record
  and asks the user to retry the current allowance.
- Pending records without `issuerFingerprintVersion: 2` use the pre-integration
  hash-of-base64 convention. Accept one only when that legacy hash matches the
  currently fetched key, then persist the RFC key ID and version before any
  further recovery work; otherwise an already consumed signed allowance could
  be discarded during upgrade.
- An exact boundary race remains recoverable: oa-org rotates before reservation
  and signing, and the claim completion transition is also atomically fenced
  on the same key/month. Requests blinded to the old key fail without consuming
  the entitlement; an issuance counted immediately before rotation is rolled
  back, and the next browser attempt regenerates. Keep the issuer fingerprint
  local-only and never add billing or account metadata to finalized tickets.
- Invitation/ticket-code issuance and request-key, confidential-key, and split
  redemption use exact-batch server replay records. Client retries must reuse
  the identical serialized blind/ticket batch so a lost HTTP response cannot
  consume a one-use credential, tickets, or an ephemeral key irrecoverably.
  Ticket codes created by splitting are bound to their source key generation
  and billing month so they cannot carry an allowance across rotation. The
  split response carries that UTC month-end expiry and the right panel displays
  it beside the one-show code.
- oa-org keeps an owner-fenced, exact-request ticket-spend lease before any
  downstream one-show key/code side effect. A crashed worker can be resumed by
  the identical ticket batch; a completed request leaves a tombstone longer
  than the spent-nonce record. After the secret replay window expires, the UI
  must treat the request as completed/unrecoverable rather than trying to reuse
  or release those tickets.

The active lifecycle is documented in `oa-commercial/docs/BILLING.md`.

## 2026-08-05: Premium $7 / 50-Ticket Top-Ups

- The Premium modal renders the one-time pack only when both public
  `plan.ticket_pack` exists and authenticated `status.ticket_pack.eligible` is
  true. Price and count are server data; ineligible and signed-out users see no
  pack copy or action.
- Checkout recovery is now version 3:
  `sessions[accountScope].subscription` and
  `sessions[accountScope].topup` are independent. Version-2 and legacy records
  migrate into the subscription slot. Reconciliation, clearing, frozen auth,
  and account-switch abortion are scoped to both account and purchase kind.
- A top-up claim is an explicit 50-ticket operation. Local IndexedDB recovery
  adds `source: "topup"`, `claimRef`, and `targetCount: 50`; the claim request
  sends that reference, while finalized wallet records retain the same four
  ordinary ticket fields. The reference must never enter exports, shares,
  redemptions, tickets, or logs.
- If oa-org has committed a claim and reports the pack `ready` before staged
  ticket publication finishes, the pending local record projects browser state back
  to `claiming` and disables another purchase. That override is cleared only
  after durable wallet write/read-back and archive-precedence verification.
- Top-up and subscription work share the existing account-scoped Web Lock,
  frozen authentication context, ten-ticket chunks, strict response allowlist,
  and account-switch abort behavior. A claimable pack takes precedence over an
  older implicit subscription entitlement, because only it has the explicit
  `claim_ref`.
- Stripe return values are distinct (`topup_success` / `topup_cancelled`). A
  successful return prepares the pack automatically. A canceled return uses the
  session ID saved by that specific tab in `sessionStorage`; it never guesses
  from the durable account slot, so an old tab cannot cancel a newer Checkout.
- `checkout_pending` has no manual Continue or Cancel controls. Returning with
  browser Back in the opening tab cancels the matching unpaid Session
  automatically; tab close, crash, and connectivity loss preserve durable
  recovery. Stripe expiration and status reconciliation clear older unpaid
  records, while payment winning a cancellation race proceeds to normal
  50-ticket preparation.
- Checkout recovery and durable IndexedDB claim/import recovery remain separate.
  No unload/beacon/tab-close cancellation exists, and the tab-scoped session ID
  never enters sync, exports, wallet state, tickets, or logs. Purchase fills the
  ordinary wallet and does not redeem a ticket or alter issuer-key rotation.

The active contract and privacy boundary are documented in
`oa-commercial/docs/BILLING.md`.

## 2026-07-31: Stripe Premium and Genuine Ticket Issuance

- The sidebar has one adaptive entry: signed-out users see `Register and upgrade`; any local
  account changes it to `Account` without a reload. Free accounts get an
  `Upgrade to Premium` action in Account, and subscribed accounts get
  `Manage billing`. Logging out restores `Register and upgrade`.
- `Register and upgrade` opens the public Premium modal without requiring an account, while
  starting Checkout routes through account creation or sign-in and resumes
  exactly once afterward. The initial Welcome screen uses the same
  `Register and upgrade` entry. Explicitly
  cancelling the account step clears the session-scoped Checkout intent and
  returns to Premium. Public price and interval data come from oa-org's
  Stripe-validated `/api/billing/plan`; the UI does not hard-code the amount.
  A failed plan request shows `Price unavailable`, offers a retry, and removes
  the Checkout action until a validated price and allowance are loaded.
- Stripe success and saved-Checkout recovery wait for account initialization
  and SuperTokens verification before reconciliation. Components mount before
  `accountService.init()`, so billing must not interpret the initial
  `sessionVerified=false` state as an authenticated user having signed out.
  Explicit Checkout cancellation remains pending until the account scope is
  settled; it must not time out into generic saved-Checkout recovery.
- Signed-out registration currently exposes Google SSO only. Legacy direct
  passkey creation, account-number passkey login, and recovery-code entry points
  remain compatible in the service layer but are intentionally absent from the
  registration picker. Google-first accounts still create or use an encryption
  passkey after OAuth because that passkey protects synced ciphertext locally.
- Checkout, status, portal access, and paid claims use `BillingAuthProvider`.
  Local development may create a random identity only when both oa-chat and
  oa-org are loopback. Non-loopback deployments require the account adapter.
  Pending Checkout reconciliation is stored under that billing scope and resumes
  after reload only for the same identity.
- A full paid period creates a 300-ticket entitlement. The initial payment and
  allowance may be prorated to a smaller positive count. A claim sends exactly
  `next_claim_ticket_count` browser-blinded requests to the existing org issuer;
  no alternate RSA or demo issuer exists in oa-chat.
- Pending generation, signed responses, and finalization live in the separate
  local-only `oa-billing-local-v1` IndexedDB database. Work is persisted every
  ten tokens, survives reload, is scoped to the active billing identity, and is
  intentionally excluded from settings sync and export.
- Paid preparation freezes one authentication scope, holds a scope-specific Web
  Lock across the complete operation, and fails closed if Web Locks are
  unavailable in a browser. Account switches abort without deleting the old
  scope's recovery state.
- The ordinary ticket wallet receives only `blinded_request`,
  `signed_response`, `finalized_ticket`, and `created_at`. Redemption continues
  through the existing accountless endpoints and sends no billing metadata.
- Recovery state is cleared only after a strict IndexedDB write and read-back
  confirms every finalized ticket. Claim responses are field-allowlisted before
  finalization, so server-provided billing or finalized-ticket metadata fails
  closed.
- Checkout recovery is stored per account scope and uses frozen authentication;
  stale status responses are discarded after identity changes. Ticket recovery
  treats active and archived wallet records as imported, preserving archive
  precedence so a spent ticket is never resurrected.
- One available allowance is prepared automatically per billing activation and
  entitlement identity. Subscription auto-preparation is keyed by
  `current_period_end`, so a tab that survives into the next paid month can
  prepare the new period; top-ups remain keyed by `claim_ref`.
  Additional accumulated allowances require an explicit action labeled with
  the next server-provided count. The modal intentionally omits server allowance
  counters such as `Current paid allowance`; those are not browser wallet counts.
  See `oa-commercial/docs/BILLING.md` for the extracted implementation.

## How Agents Should Use This

1. Read this file before changing UI-heavy or stateful parts of the app.
2. Read any more specific doc in `docs/` that matches the feature area you are touching.
3. After meaningful work, update this file or the feature-specific doc with what changed,
   what was learned, and any non-obvious behavior the next agent should know.

If a lesson belongs in a dedicated feature doc, add it there and leave a short pointer in
this file so future agents can find it quickly.

## What To Record

- Subtle UI expectations or interaction rules that are not obvious from reading the code.
- State coupling across components, services, persistence keys, or responsive layouts.
- Known constraints, sharp edges, and regression risks discovered during implementation.
- Follow-up work or unresolved questions that the next agent should evaluate.

Keep entries concise and factual. Prefer short bullets over long narratives.

## Current Notes

- 2026-09-27: Verifier outage release validation was integrated onto main `33d44f1`
  in a separate worktree. The original `538aa9c` branch predates the current
  shared access-acquisition controller. Council now uses that existing controller
  for outage admission; current account, payment, and inference recovery behavior
  is retained. Newly acquired Council keys immediately register retry observers
  so a rejection cannot be lost before the next prompt. Regression checks cover
  live/stored rejection, deleted chats, replacement keys, and metadata preservation.
  Browser fixtures verified light/dark warnings and real IndexedDB persistence
  through reload, approval, and rejection without sending real requests. Retry deadlines are serviced by the existing broadcast polling
  interval rather than a dedicated five-second timer.

- 2026-09-27: Verifier outage behavior follows the deployed production client
  (`app-AU5ENDBB.js` inspected read-only), with explicit key-response binding.
  - Ordinary transport/timeouts and transient HTTP failures permit
    `verifier-unavailable` access only when issuance says `recentlyAttested === true`.
    As in production, HTTP 429 and the exact 503 `ownership_check_error` response
    can also continue while retrying. Explicit refusals, bans, invalid keys, and
    unknown/pending responses block; arbitrary exceptions are not outage approval.
  - Single-model and Council RHS cards show an orange warning. The key remains
    unverified until a matching successful per-key response arrives; a healthy
    broadcast alone cannot upgrade it. Expiry, credit limits, cached bans, and
    sharing restrictions still apply.
  - Broadcast polling processes bounded background retries: three total attempts
    for ordinary outages, ten for rate limiting/temporary ownership-check errors,
    with exponential backoff. Only retry fields are retained in browser memory.
    Using a saved pending key resumes retries after reload. Exhausted retries are
    persisted as `verification_retry_exhausted`, with an honest warning and no
    automatic requeue. Successful verification removes the warning; rejection
    clears the matching key. Late responses cannot replace renewed keys, and
    persistence updates existing rows atomically without recreating deleted chats.
  - Admin email delivery, station failover, deployment, and ticket-redemption
    changes are outside this change. The operator accepted the temporary loss of
    ownership/privacy verification described in PRIVACY_MODEL.md.

- 2026-08-30: Math rendering accepts conservative single-dollar inline delimiters.
  - `chat/services/mathRendering.js` is the shared KaTeX entry point for chat,
    reasoning, Quick Ask, navigation, and share previews. Keep new message
    surfaces on this helper so delimiter behavior does not drift.
  - Gemini can return `$...$` despite the system prompt requesting `\(...\)`.
    Text normalization protects valid single-dollar pairs before Markdown
    parsing, while code/preformatted content, escaped dollars, ordinary prices,
    and price ranges such as `$5-$10` remain literal text.

- 2026-08-30: The user's explicit Chat/Parallel composer choice now persists in
  the versioned `parallelModePreferenceV2` setting alongside the remembered lane models. A fresh chat or
  newly opened tab/window starts in Parallel when Parallel was the last chosen
  mode, and starts in Chat after the user switches back. Opening the view alone
  never sends a request or spends tickets. Legacy mode flags are deliberately
  ignored, and changing a lane/review model does not overwrite a newer explicit
  mode choice from another tab.

- 2026-08-11: Each chat session's sidebar options menu has an `Export as Markdown`
  action. It reads that session directly from local IndexedDB without switching the
  active chat, preserves message Markdown, and replaces user/model images and other
  attachments with readable placeholder lines instead of embedding binary data URLs.
  Exported messages use explicit plain-text delimiters with shared conversation turn
  numbers (`--- User turn 1 ---`, `--- Assistant turn 1 ---`). These remain literal
  text under CommonMark, which keeps them visible and deterministic for text parsers.
  Delimiter-shaped lines inside message content are prefixed with a Markdown backslash
  escape so they cannot be mistaken for transcript boundaries in the source file.

- 2026-08-04: Plain `Cmd/Ctrl+F` uses an app-owned find-on-page toolbar instead
  of the browser's native find UI, so a forgotten find field cannot retain
  keyboard focus after the user returns to the app. The toolbar follows standard
  next/previous, `Enter` / `Shift+Enter`, `Cmd/Ctrl+G`, `Escape`, close-button,
  and click-away behavior. It auto-dismisses after 10 seconds without find
  activity and restores the previously focused input when dismissed by timeout,
  Escape, or its close button; clicking elsewhere preserves the user's new focus.
  If that return target becomes unavailable (for example, a modal opens), focus
  moves to an eligible text control in the active dialog and never remains in the
  hidden find toolbar. True modal dialogs take precedence over visible non-modal
  `role="dialog"` surfaces such as quick ask. Tabbing out also dismisses find
  without later focus theft.
  Matching can span adjacent inline Markdown nodes and uses original-string
  offsets so Unicode case folding cannot create invalid DOM ranges.
  The deadline is rechecked when the tab/app becomes visible or focused so
  background timer throttling cannot leave a stale find toolbar open.

- 2026-08-07: The public chat shell now has an optional versioned extension seam.
  - `chat/publicApi.js` exposes `createChatApp`, extension API version 2, and
    stable slots including `sidebar.accountActions`, `account.menuActions`,
    `account.commercial`, `welcome.actions`, and `modalLayer`.
  - The sidebar footer remains core-owned. Signed-out users see Account;
    verified sessions see the available account or SSO email identity (or Account fallback).
    The full identity row opens a menu containing Account & security, extension
    actions, and Log out; there is no separate gear. The menu restores focus on
    Escape and supports arrow/Home/End keys.
  - The Account dialog ignores backdrop clicks so an accidental click beside
    the card cannot dismiss it. Its close button remains the explicit pointer
    action, while Escape remains available for keyboard users.
  - `account.menuActions` is the preferred commercial membership entry. It
    exposes no billing state or credentials to the core; older sidebar and
    account-modal slots remain available for compatible integrations.
  - Standalone startup passes no extensions. Empty slots are invisible and the
    public Account UI remains fully functional.
  - Account modal rerenders recreate their slot host and ask the slot registry
    to reattach the existing extension-owned node. Extensions must never query
    or import internal component/service implementation details.
  - Client-side entitlement ticket blinding/finalization remains public through
    `application/entitlementTicketPreparer.js`; downstream integrations supply
    the authorized count and claim operation.
  - Paid integrations can attach only `subscription` or
    `topup:<64-hex-reference>` as local claim-recovery context. Reload recovery
    reuses that saved context when invoking the blinded-claim callback. It stays
    in the separate recovery record and never enters finalized tickets, wallet
    exports, shares, redemptions, logs, or progress snapshots; progress exposes
    only a redacted `subscription` or `topup` source.

- 2026-07-31: Ticket signing-key rotation is an immediate invalidation
  boundary.
  - Every newly redeemed ticket stores the global RFC 9578 `token_key_id` as
    `ticket_key_id`. Legacy/imported tickets are normalized by extracting the
    same 32-byte field from the finalized token in
    `chat/domain/ticketKeys.js`.
  - Org ticket errors are unwrapped from FastAPI's structured `detail`. On
    `TICKET_KEY_INVALIDATED`, `TicketStore.consumeTickets(...)` atomically
    deletes every active or archived local ticket with `invalidated_key_id`
    and leaves tickets from newer generations untouched. Deleted generations
    cannot reappear through export or sync: the local, union-merged
    `tickets-invalidated-key-ids` list filters local loads, imports, and
    incoming sync blobs. Sync publishes one encrypted append-only record per
    invalidated generation (plus the legacy aggregate migration record), so
    concurrent devices cannot lose distinct tombstones through the org's LWW
    blob store. Account-data transitions and sync merges share the outer
    `oa-sync` Web Lock; local ticket mutations take their narrower ticket lock
    inside that boundary. This nesting prevents local/remote unions and account
    switches from overwriting each other. Sync schema v2 performs one full pull after upgrade
    so records skipped by older clients are rediscovered. Tombstones contain
    only global public-key fingerprints, never tickets or identity metadata.
    Never infer a batch from invite metadata or timestamps; the embedded
    public-key fingerprint is the grouping authority.
  - `acquireSessionAccess(...)` automatically retries when enough tickets from
    another generation remain. Otherwise it tells the user that the org
    rotated its key and that a new invite must be redeemed. The
    `ticket-key-invalidated` window event drives the seven-second removal toast.
  - Invite issuance binds each blinded batch to the public `key_id` fetched by
    the client. If rotation wins before issuance is committed, the org restores
    the single-use credential reservation and returns `TICKET_KEY_CHANGED`;
    the client tells the user the invite was not consumed and can be retried
    against the newly fetched public key.
  - The key ID is a shared public-generation fingerprint, not identity
    metadata. It stays in the user's local ticket store and does not weaken the
  blind-signature unlinkability boundary.
- 2026-08-04: Account session refresh is owned by SuperTokens. See
  [Account Sessions](ACCOUNT_SESSIONS.md). Browser requests use HttpOnly cookie
  mode; Electron renderer requests use the same `sessionService` API but run the
  SDK in the isolated desktop preload with header-mode tokens encrypted by the
  main process. Keep access/refresh tokens out of OA response bodies,
  IndexedDB/localStorage, renderer APIs, and hand-written `Authorization`
  headers. `encryptedSyncService` retains only non-extractable client-side
  derivation keys and relies on
  the SDK's automatic refresh/retry. Keep both the SDK interception override and
  `sessionService.fetch(...)` restricted to the org `/auth` and `/api/billing`
  account paths. Premium claims belong inside this identity boundary because
  they authorize paid blinded issuance; accountless redemption, request-key,
  sharing, and model paths must remain outside it.

- 2026-08-04: Local oa-org inference can bypass the external verifier only when
  both the oa-chat page and configured oa-org URL use exact loopback hostnames.
  The access proof is stored as `local-loopback-bypass`, not `verified`; the
  same credential is discarded on non-loopback startup and cannot enter shared
  access payloads. Ordinary Chat and Parallel/Council use the same policy.

- 2026-07-31: OpenRouter catalog labels for Anthropic models are normalized to
  include the `Anthropic:` prefix when upstream omits it. Already-prefixed names
  remain unchanged.
- 2026-07-16: Parallel/Council share and provider-display rebase notes.
  - Shared chat payloads serialize `responseMode` and `councilConfig`, and both
    first import plus update-import paths restore those fields. Otherwise imported
    Parallel/Council transcripts render old aggregate messages but silently continue
    as single-model chats.
  - Parallel/Council composer and response labels should use catalog provider
    metadata or `resolveProviderFromModelReference(...)` for explicit provider
  prefixes/model IDs. Do not infer providers from bare model-family words such
  as Llama, Gemini, Claude, or Nemotron; bare names should fall back to neutral
  initials when catalog metadata is unavailable.

- 2026-08-17: Insufficient-ticket preflight exposes a redacted commercial hook.
  - After synchronized budget calculation blocks a send or regeneration,
    `context.tickets.registerShortageHandler()` receives only aggregate
    `availableTickets` and `requiredTickets` counts. Prompts, model identities,
    Memory context, sessions, and account data stay inside core.
  - The original inference request remains unsent. A commercial build may use
    this user-initiated event to start an already-consented refill or show an
    explicit purchase surface without risking a duplicate model request.
  - Signed-in preflight never treats the temporary pre-sync balance as a
    shortage. It asks the user to wait for ticket loading (or unlock) and does
    not notify the commercial handler until account scope and ticket sync are
    ready.

- 2026-08-17: Commercial Checkout recovery can render beside the public ticket count.
  - `rightPanel.ticketStatus` is a generic extension slot below the compact
    Inference Tickets launcher. Core owns its location and reattaches mounted
    nodes after each top-section rerender; it contains no billing copy or state.
  - The commercial extension sends only aggregate preparation progress and
    ticket counts into its own slot node. The slot never receives ticket
    records, billing identifiers, account credentials, or inference content.
  - Post-sign-in plan routing must wait for verified unlock, account-scope
    activation, the first encrypted ticket sync, and a billing-ready ticket
    snapshot. A transient startup zero must never open Membership.

- 2026-08-18: Submitted prompt bubbles keep the normal chat reading width.
  - Normal, manual-wide, and Parallel/Council layouts cap user prompts at the
    shared `44rem` reading width. Short prompts remain content-sized and
    right-aligned; only assistant lane responses use the expanded transcript
    width in Parallel/Council.

- 2026-08-16: Ticket-code share links stay within their issuing environment.
  - Ticket codes are one-time and environment-scoped, so the sender's current
    origin is retained instead of hard-coding the production chat host.
  - Commercial/preview chat links use `/chat/?tickets=<code>`; root-mounted
    public chat links use `/?tickets=<code>`. This keeps Sandbox codes on the
    Sandbox backend and preserves automatic recipient redemption.
  - A code that was already consumed is reported separately from a code that
    is expired, missing, or belongs to a different OA environment.

- 2026-08-16: The chat toolbar no longer draws a horizontal separator.
  - The toolbar still switches between opaque and floating presentation as
    side panels change the available width, but neither desktop nor mobile
    adds a rule above the conversation content.

- 2026-08-16: Extensions can subscribe to redacted ticket-count changes.
  - `context.tickets.subscribe()` waits for local ticket storage, then emits
    only the existing count/max-share/busy snapshot, never wallet records or
    ticket cryptographic material. A transient startup zero is not emitted.
  - Signed-in snapshots remain ineligible for automatic billing until the
    account's initial encrypted sync succeeds. Returning accounts therefore
    cannot be charged against a temporary empty wallet before remote tickets
    arrive.
  - This supports downstream opt-in zero-ticket refill UX without putting
    Stripe, billing identity, or charging logic into the public client.

- 2026-08-16: Parallel per-model regeneration uses the same combined ticket
  preflight as send and full regeneration.
  - The preflight counts a fresh Memory key when needed plus only the selected
    lane's fresh model access, and runs before later messages are deleted.

- 2026-08-21: Citation and inline-link rendering is network-silent.
  - URL display metadata is derived locally from the hostname. The client no
    longer sends response-derived URLs to CORS preview proxies or loads remote
    favicons automatically.
  - Keep source cards and inline links on local SVG/domain markers. The cited
    origin should see the browser only after the user explicitly opens a link.

- 2026-08-16: The full signed-in identity row opens the account action menu.
  - The email/avatar/settings affordance is one button with one hit target;
    signed-out clicks still open Account.
  - Focus returns to that control, and the identity row
    exposes menu semantics only while a verified, unlocked account is active.
- 2026-08-16: Commercial Membership can host the public ticket tools.
  - The extension context exposes count-only ticket-tool state plus the existing
    import, split/share, and access-code operations. It never exposes
    wallet records, account credentials, billing identifiers, or inference data.
  - Ticket counts remain billing-unready until account startup finishes. For an
    anonymous session, startup first archives any stale account-bound wallet and
    restores the anonymous scope; for a signed-in session, readiness additionally
    requires verified unlock, scope activation, and the first encrypted ticket
    sync. This prevents checkout recovery or automatic refills from acting on a
    transient zero balance.
  - The account-data guard canonicalizes a missing persisted scope to the
    anonymous `null` scope. It still rejects every real account mismatch while
    allowing a clean anonymous wallet to accept prepared tickets.
  - A commercial extension can register one compact right-panel ticket-count
    action that opens Membership. While registered, the right panel omits its
    ticket-code controls but keeps a collapsed question-mark explanation of
    inference tickets. Membership supplies Import, Share, and
    account-free access-code redemption in one place.
    Standalone public builds still render their original access-code controls.
  - Signed-out commercial actions may transition from the Account dialog into
    Membership through `context.ui.closeAccount()`. They must capture
    `getAccountMenuReturnTarget()` first, close Account, and then open the next
    dialog so only one modal and one keyboard focus trap are active.
  - The compact ticket launcher's icon and label share the same left edge as
    the Ephemeral Access Key heading below it; avoid adding nested horizontal
    padding to the launcher.
  - The commercial launcher uses its original `text-xs font-medium` heading
    treatment, with its original compact question-mark control
    immediately after the count. Do not replace it with a full-width navigation
    row or move the help control to the far edge of the panel. Standalone
    public ticket controls retain their existing compact typography.


- 2026-08-07: Google is the only supported SSO provider.
  - The account UI and client account state no longer expose GitHub sign-in,
    GitHub-linked flags, or GitHub compatibility wrappers.
  - The org no longer mounts `/auth/github/*` routes or accepts GitHub OAuth
    configuration. Access and refresh tokens carrying GitHub authentication
    provenance are rejected. Older provenance-less refresh records are also
    retired because their original provider cannot be distinguished safely, so
    sessions issued before provider removal cannot outlive the route removal.
    Existing identity rows remain opaque storage records, but there is no
    GitHub authentication path into them.

- 2026-08-11: Popup OAuth completion creates the SuperTokens browser session
  through an intercepted API response.
  - The callback navigation cannot deliver its `front-token` header to the
    Session SDK. It instead posts a short-lived, opaque single-use completion
    token to its exact opener. The client sends that token in the body of
    `/auth/google/complete`; the backend atomically consumes it and creates the
    HttpOnly session on that SDK-intercepted response.
  - Keep the order `complete -> verify -> provider session read`. Creating the
    session on the callback navigation or checking `doesSessionExist()` first
    leaves the SDK unaware of a valid Core session.
  - `/auth/google/start` is deliberately session-independent. It must remain
    usable when a browser carries a stale invalid SuperTokens access cookie;
    linking mode is still rejected, and an `expectedAccountId` is only a
    continuity hint that cannot create or retarget an identity mapping.

- 2026-07-30: SSO encryption passkeys use the provider email as their WebAuthn
  username and display name.
  - Google requests `openid email`. The org stores the verified email with the
    provider identity and returns it from the authenticated provider session.
  - `accountService.oauthEmail` is populated by the Google session path and
    is passed explicitly into every SSO encryption-passkey creation, including
    legacy SSO migration. `encryptionPasskey.js` has no generic label fallback;
    missing email requires a fresh SSO sign-in.
  - Existing identity rows gain a nullable email column. If an older refresh
    session restores `PRF_PENDING` or `LEGACY_SSO` before a new OAuth callback
    has populated it, the client returns to the provider sign-in screen instead
    of entering a passkey flow that cannot be labeled.

- 2026-07-30: SSO accounts now sync encrypted inference tickets across devices.
  - The SSO-only `syncTickets` gate was removed. Active and archived tickets,
    preferences, and their timestamps use the same version-1 encrypted blob
    format for identity-backed and legacy account-number accounts.
  - Ticket additions/imports/clears schedule the normal debounced sync.
    Redemption consumption deliberately does not for identity-backed accounts:
    its encrypted archive record is uploaded by the next initial/periodic sync,
    avoiding a deterministic
    identity-authenticated request two seconds after anonymous redemption.
    Legacy identity-free accounts retain immediate consumption sync.
  - Empty wallet arrays are encrypted too. Cash-style clear/export removes
    redeemable ticket secrets locally and syncs a separate encrypted SHA-256
    deletion-tombstone blob so stale devices cannot resurrect them. Remote
    active/archive merges always apply those tombstones.
  - A new device must authenticate with Google and unlock the shared
    master key with the PRF passkey before it can decrypt the restored wallet.
    A newly created SSO account adopts and uploads tickets already on that
    device, matching legacy account creation. Remote ticket merges immediately
    broadcast a cache invalidation to other tabs; stale notifications for a
    prior account are ignored instead of clearing the current account cache.
  - The org sees identity-bound sync metadata (request timing, ciphertext size,
    and stable opaque blob IDs), but not ticket plaintext or the HMAC-derived
    logical IDs. Redemption remains separate from account authentication, but
    optional identity-backed ticket sync weakens the strict metadata-level
    unlinkability claim: a malicious org can still attempt timing/size
    correlation around later syncs.

- 2026-07-29: SSO uses a Confer-style authentication/encryption split; see
  [ENCRYPTION_PASSKEYS.md](ENCRYPTION_PASSKEYS.md).
  - Google authenticates and authorizes opaque account storage. A
    separate client-only WebAuthn PRF passkey wraps the random sync master key.
    The org stores `credentialId` plus the versioned AES-GCM wrapper and never
    receives a WebAuthn assertion, PRF output, or plaintext key.
  - New SSO users are no longer shown an OA account number or recovery code.
    The required post-OAuth step is create/unlock encryption passkey. Losing all
    copies of that passkey is unrecoverable by design.
  - `oauthSetupRequired` means the authenticated account has no keyring and must
    create its first encryption passkey. `oauthKeyringRequired` means wrappers
    exist and a passkey must unlock one. `oauthRecoveryRequired` is only the
    one-time migration path for SSO accounts from the recovery-wrapper build.
    `oauthLegacyPasskeyRequired` is distinct: a legacy linked account still
    authenticates through its original WebAuthn credential.
  - `encryptionPasskey.js` handles the PRF-specific WebAuthn flow. Keep the
    follow-up `credentials.get()` after creation: some authenticators report
    PRF support at creation but return output only from an assertion.
  - IndexedDB persists non-extractable AES-GCM, HKDF, and HMAC `CryptoKey`
    objects in one account-bound `account-key-bundle-v1`, never new raw
    master-key bytes. Loading rejects a bundle for any other account. A
    one-time migration imports and deletes the old independent key values.
    Logout/token invalidation deletes the bundle.
  - Syncable tickets/preferences and their metadata now have per-account local
    snapshots (`sync-account-data:<accountId>`). OAuth reauthentication and
    logout must deactivate the active scope before clearing sync credentials,
    or unsynced local wallet state can be lost. Clear credentials first to
    invalidate in-flight work. Scope transitions and sync share the `oa-sync`
    Web Lock, and sync verifies its account against the persisted active marker
    before reading live values. Ticket mutations and syncable-preference writes
    also take this lock; scope snapshot/live-key/marker changes commit through
    one settings transaction, and stale store caches are cleared.
  - Superseded by the 2026-07-30 entry above: identity-backed accounts now sync
    encrypted ticket wallets as well as preferences. Google linking
    remains rejected to preserve dedicated account identity/recovery semantics.
  - Legacy unscoped values are adopted when the user creates a new account on
    that device, matching the original account-number flow. For a returning
    account, adoption requires persisted settings proving continuity with the
    same account. Otherwise values are preserved under `sync-unclaimed-data`
    and restored on logout; canceling setup before scope activation leaves them
    untouched.
  - Keep the legacy server-authentication `credentialId` separate from the
    client-only `encryptionCredentialId`. A linked legacy account still needs
    its original ID as the `/auth/challenge` hint and still displays its account
    number.
  - The sync blob format itself remains version 1. The service accepts the new
    non-extractable key bundle while retaining raw-byte input only for existing
    tests/compatibility.
  - An OAuth refresh token records its original auth method and time. Refresh
    preserves those claims, so a stale cookie cannot become a fresh provider-
    linking step-up merely by calling `/auth/refresh`.

- 2026-07-28: Account authentication supports Google OAuth in addition to
  passkeys; see [GOOGLE_SIGN_IN.md](GOOGLE_SIGN_IN.md).
  - `accountService.authenticateWithOAuth(provider, ...)` owns the shared popup,
    setup, recovery-unlock, account-mismatch, and local-key restoration flow.
    The Google-linked flag plus `lastOAuthProvider` are persisted so a locked
    browser can recover through Google.
  - Superseded by the 2026-07-30 passkey-label entry above: Google now requests
    `openid email`, and the org retains the verified email with `sub` so it can
    label the user's encryption passkey.
  - `npm run dev` serves static assets and proxies non-static requests to the
    local org on port `8005`. The browser therefore uses its own origin for
    passkey, OAuth, ticket, and sync API calls, avoiding local-network/CORS
    restrictions. OAuth callbacks still come directly from port `8005`, so
    `ORG_AUTH_ORIGIN` remains separate from the local `ORG_API_BASE`.
    The dev server injects a runtime-only proxy marker, so `npm run preview` on
    localhost still uses `https://org.openanonymity.ai`. The callback host is
    canonical `localhost`; requests to the dev server via `127.0.0.1` redirect
    there before the app loads.
  - `authenticateWithGoogle(...)` uses the shared popup
    flow and the org's HttpOnly refresh cookie. OAuth/access tokens never travel
    through the popup message or app URL.
  - Superseded by the 2026-07-29 encryption-passkey entry above: new or
    logged-out SSO browsers now unlock with WebAuthn PRF, not a recovery code.
  - Superseded by the 2026-07-29 identity-partition rule above: provider linking
    is rejected. A legacy passkey account and an OAuth identity account remain
    separate namespaces.
  - Refresh preserves the original provider/passkey method and authentication
    time; refresh does not manufacture newer authentication provenance.
  - Opting into Google makes the sync account identifiable to the org,
    but does not put identity into blinded ticket redemption or inference
    traffic.
  - Superseded by the 2026-07-29 account-scope entry above: syncable local state
    is now snapshotted and restored per account.

- 2026-08-16: Sticky Parallel width can be collapsed with the existing width icon.
  - Active Parallel/Council with two model columns stays wide and hides the
    manual width control. A one-model Parallel configuration, or a session
    returned to Chat after Parallel, shows the existing expand/collapse icon.
  - The control has no visible label. Its assistive name switches between
    `Expand view` and `Collapse view`, and a per-session collapsed hint keeps
    old Parallel transcripts narrow until multi-column mode is active again.


- 2026-07-11: OpenRouter `~author/*-latest` aliases normalize in the catalog adapter,
  while provider display/icon metadata resolves through the shared provider registry;
  cached OpenRouter catalog entries also recompute provider metadata from their model
  IDs when used as a network fallback. Legacy UI paths must prefer catalog metadata,
  then resolve model IDs by author or explicit `Provider: Model` prefixes; do not infer
  a company from family keywords such as `llama`, and do not default unresolved names
  to OpenAI. Clean unknown display names keep their initial, while malformed/empty or
  explicitly `Unknown` providers use the generic `A` badge. All runtime provider
  assets are self-hosted. Unknown or missing providers fall back
  to neutral initial badges. Image load failures are handled by one capture-phase
  delegated listener, which swaps the failed image for its neutral initial badge;
  keep this fallback free of inline event handlers for strict-CSP compatibility.
  The image-failure badge uses an explicit dark foreground because known-provider
  consumers retain their white icon-circle background after the image is hidden.

- 2026-07-13: Provider logos hydrate from the local model-catalog cache before a saved
  model choice is rendered. `inferenceService.getCachedModels(...)` delegates to the
  restored session's backend; OpenRouter normalizes cached provider metadata before
  returning it. The result lives in `cachedModelDisplayMetadata`, not `state.models`, so
  stale cache entries cannot influence request-time availability or model selection.
  Session switches refresh this display-only cache for the new backend, and clearing the
  current session restores the default backend's cached metadata.
  Keep the live catalog fetch as a background refresh so saved choices such as `Auto
  Router` never flash an unknown initial while waiting on the network.

- 2026-07-02: Memory retrieval fallback now shows a safe, calm note in-chat.
  - `runMemoryAugmentFlow(...)` still logs the raw exception to the browser
    console as `Memory augment query failed:`, but the persisted local Memory
    Agent message now also carries `memoryRetrievalFailure`.
  - The failure note is classified by `chat/services/memoryRetrievalError.js`
    into safe categories such as auth, network, timeout, service, request,
    storage, runtime, and unknown. User-facing copy should stay calm and avoid
    scary diagnostic wording such as raw HTTP statuses or provider exception
    strings. Do not render raw provider error bodies, prompts, memory file
    contents, URLs with secrets, or API keys in the chat.
  - The visible Memory Agent fallback deliberately matches the normal empty
    retrieval state: `No added memory. Sending original prompt.` Structured
    failure metadata remains available for safe diagnostics and shared-payload
    compatibility, but the chat does not add a second bordered `Note:` card.
  - `buildSharePayload(...)` now routes through `chat/services/sharePayload.js`
    so shared Memory Agent messages preserve this safe reason metadata without
    pulling share-service network side effects into payload tests.
- 2026-06-27: Memory now has a global feature gate.
  - IndexedDB setting `memoryFeatureEnabled` defaults on. When false, app
    initialization and `setMemoryFeatureEnabled(false)` force `memoryMode` false
    and persist that reset so reloads stay in Chat mode.
  - The settings menu has a dedicated `Memory` section. Its first row is the
    global `Memory feature` switch; `Always attach retrieval`, the memory agent
    model, and memory import/export controls are flat rows beneath it rather
    than nested behind a vertical rule, and become disabled when the feature is
    off.
  - `triggerPostTurnMemoryExtraction(...)`, `runPostTurnMemoryExtraction(...)`,
    and `runMemoryAugmentFlow(...)` all check the feature gate before requesting
    confidential memory keys or constructing retrieval/extraction memory banks.
    Disabling the feature increments a memory-work generation, aborts in-flight
    memory retrieval/extraction signals, clears pending memory prompt overrides,
    resolves pending approval prompts as skipped, and closes/aborts memory-editor
    backfill work. The bottom chat/memory slider remains hoverable but locked to
    Chat with `Memory is off in settings` copy on the Memory icon.
    Confidential memory-key redemption now receives those abort signals, and
    returned keys are not stored if the feature is disabled during redemption.
    Memory-editor local storage operations also use an operation generation and
    abort signal so stale saves, imports, maintenance, and folder operations do
    not continue their UI completion path after the global feature flips off.
    `memoryBridge`, `memoryInstances`, and OMF import helpers lazy-load
    `chat/nanomem/browser.js` only inside active memory operations. Importing
    the app shell, constructing `MemoryEditor`, toggling settings, or validating
    disabled controls must not evaluate nanomem while the global feature is off.
    The memory panel/import/export storage bank is also lazy and only constructs
    when the feature is enabled and the user explicitly opens or uses memory
    management.
- 2026-09-14: Quick Ask caps its growing panel at the space below its positioned
  top edge, leaving 16px at the viewport bottom. Chat scrolling and window resize
  re-fit the panel while retaining its content anchor. The mini-chat scrolls
  internally and is keyboard focusable. Streaming follows the end only while
  the reader is within 24px of the bottom; scrolling upward preserves their place.
- 2026-06-03: Inline quick ask is a non-persistent mini-chat for selected
  assistant text.
  - Selecting text inside an assistant `.message-content` shows a compact
    fixed-position `Ask` popover. User-message selections, selections inside the
    quick-ask window, scrubber-restored assistant responses, and collapsed
    selections are ignored.
  - Clicking `Ask` opens a small force-touch-style panel near the selection
    as a body-level fixed overlay with a saved chat-scroll anchor, with a single unsaved user turn,
    `Briefly explain "<selection>" in context.`, and a streamed assistant
    answer. The panel is portaled out of the message container so it paints
    above the composer and message chrome while staying below modal layers, but
    `ChatArea` updates its saved anchor on chat scroll so it still moves with
    the selected response instead of staying pinned to the screen. Clicking
    elsewhere in the chat UI hides the panel without aborting the in-flight
    answer. While the popover or panel is visible, `body.quick-ask-layer-active`
    lowers the composer-specific z-indexes below the quick-ask layer; keep quick
    ask below modal `z-50` surfaces.
  - The panel intentionally has no title/selected-term header; the selected text
    is already represented by the generated user question. Keep the panel shadow
    restrained and reuse the main `.message-user` bubble styling for the quick
    user prompt so it stays visually consistent with normal chat turns. Pending
    labels and reasoning traces reuse the main chat `.pending-response-*` and
    `buildReasoningTrace(...)` formatting rather than custom quick-ask labels.
    The panel has no close control; outside clicks and Escape hide it without
    aborting the request, and reopening the same selected text restores the same
    in-memory quick-ask state. Same-session message rerenders must preserve and
    reconnect the cached quick-ask panel; otherwise key acquisition or storage
    refreshes can leave `this.quickAsk.window` pointing at a detached DOM node
    and make later `Ask` clicks appear to do nothing. Restores should reattach
    the panel without recomputing its position because its saved absolute
    `left/top` are already content-relative and should continue to scroll with
    the message.
  - `ChatApp.inlineQuickAsk(...)` appends the quick question to the sanitized
    current transcript in memory only. It reuses the current session backend,
    scrubber redaction, file-to-API processing, search and reasoning toggles,
    and an eligible current ephemeral access credential. Ask prefers GPT-6 Luna
    (`openai/gpt-6-luna`), followed by Mistral Small 3.2 and Amazon Nova Micro.
    Fallbacks must have catalog rates at or below $0.10/M input and $0.50/M
    output tokens in every listed tier. In ticket mode, fallback selection also
    checks the one-ticket price. With ZDR enabled, each candidate needs an
    eligible endpoint. Ask stops before requesting access if none qualifies.
    Reopening an unavailable selection reruns these checks. For sessions with a
    missing or expired key, quick ask goes through the same
    `acquireAndSetAccess(...)` ticket redemption path as a normal send with a
    model id override so ticket cost is based on the resolved Ask model even
    when catalog display names differ from normalized names, shows the standard
    `Requesting ephemeral key` pending state, and re-checks the panel abort
    before inference begins. Access acquisition is keyed by backend, session,
    and model so callers with different ticket-cost models do not incorrectly
    share a redemption; same-model callers still share via
    `accessAcquisitionInFlight`. Normal send/regenerate call
    `reserveAccessAcquisitionHandoff(...)` before closing the quick-ask panel so
    same-model key requests can survive the handoff. The underlying key request
    receives an abort signal and is cancelled when the last waiter aborts
    outside that handoff window.
  - Quick-ask answers are not written to IndexedDB, do not create sessions, and
    do not update session search/title state. User close only hides the panel and
    lets the request finish in memory. Full `ChatArea.render()` calls abort/reset
    the panel so a quick ask cannot linger across session switches. Starting a
    normal send or regeneration hides any active quick ask before the main
    session stream begins.
- 2026-08-14: Fresh-chat default model is OpenRouter Auto Router.
  - `modelConfig.getDefaultModelConfig()` returns `openrouter/auto` / `Auto Router`
    unless the org explicitly disables that model. The pinned model order is an
    availability fallback rather than an override of the product default.
  - Send-time fallback tries Auto Router first, then walks pinned model IDs in
    order if Auto Router is absent from the loaded catalog, and finally uses the
    catalog's first selectable model.
  - `ModelPicker` refreshes its default label when pinned-model config updates
    and asks `ChatApp.getDefaultModelName()` for empty-session display, keeping
    the button aligned with the rendered pinned section after models load.
  - Stored preferences matching recent default labels (`GPT-5.1/5.2/5.3
    Instant`) upgrade to Auto Router. Explicit custom preferences and
    per-session model choices are still left intact.
  - When fresh pinned-model data arrives after a stale local cache, the
    availability refresh reruns the stored default preference upgrade and updates
    the no-session pending model if it was still tracking the old default.
    Initial model-catalog load also drains pinned updates that arrived while
    `modelsLoading` was true.
- 2026-08-04: Parallel/Council lane access is bound to its selected model.
  - Ordinary Chat keeps the existing key-based charging behavior: changing its
    model does not redeem immediately, and a valid verified session key can be
    tried until expiry or credit exhaustion. Parallel/Council is stricter for
    cost preflight and lane isolation. Each lane reuses access only when its
    verifier proof is approved, its station is not banned, it has not expired,
    and its recorded model matches that lane's selected model. A lane model
    change therefore makes only that lane stale and the next Parallel send
    acquires a fresh key at the new model's ticket cost.
- 2026-05-29: Parallel/Council response mode is wired as a session-level opt-in.
  - The bottom response-mode slider has `Chat` and `Parallel` states. Memory is
    a separate book-icon toggle immediately to the left of that slider, so users
    can combine `Chat + Memory` or `Parallel + Memory`; clicking Parallel no
    longer turns Memory off, and clicking the book no longer leaves Parallel. A
    single book click toggles memory auto-attach; a quick double-click opens the
    memory panel and leaves auto-attach on. Turning on user-facing `Parallel`
    from the composer exposes an inline second-model picker beside the primary
    model picker and, by default, keeps output to Stage 1 only: two model
    responses, no synthesis/chairman request. Council is no longer a visible composer mode;
    the settings menu has a `Parallel` section with a `Council review` switch.
    Turning that switch on also turns Parallel on, writes
    `outputMode: 'synthesis'`, reveals a Council model select inside settings,
    and enables the existing review pass below the two first responses. The
    primary picker uses `⌘K`, the secondary picker uses `⌘J`, and `⌘L` still
    opens the shared searchable model picker for Council selection when Council
    review is enabled or the settings menu is open. The visible Council setting
    itself follows the Scrubber/Memory settings pattern: a compact native
    select row, not a composer-style model chip. Its option values stay as raw
    catalog names for model matching, but visible option labels omit provider
    prefixes/company names like `OpenAI:` or `Anthropic:`. Secondary and Council selection can
    choose any selectable model, including the current primary model. If a
    persisted Council model is
    no longer selectable, settings fall back to the same primary/default model
    the controller will charge for instead of displaying a stale model name.
    Ticket costs remain shown inside the modal options. While Parallel is
    active, the composer shows primary and secondary model chips with provider
    icons, provider-stripped names, and full model names in tooltip/aria labels;
    the Council model is never shown in the composer. Turning Council review
    off leaves the user in Parallel but skips the Council answer. Switching the composer
    from Parallel back to Chat resets `outputMode` to plain Parallel, so the
    next Parallel use starts as two-model comparison unless the user re-enables
    Council review; synthesis access is still only preflighted/acquired when
    Parallel is active with Council review on. Toggling Council review does not
    alter the independent Memory book state.
    The picker derives the same fallback secondary model as the controller,
    including legacy model-id members and stale-member skipping, so its
    displayed model matches the lane that will be charged, and refreshes when
    model ticket tiers update. When there is no configured second model,
    Parallel prefers Google Gemini 3.5 Flash as the secondary lane if it is
    available and not already the primary model; otherwise it falls back to the
    first available non-primary model. This keeps GPT OSS from becoming the
    implicit second lane just because it appears earlier in the catalog. If the
    session's primary model is stale or unavailable, both the composer and
    controller resolve the primary lane to the default/fallback model before
    assigning the secondary lane.
    The settings menu no longer exposes duplicate legacy multi-model rows.
    Parallel is an explicit composer choice. A new chat/tab/window inherits the
    last explicit Chat/Parallel choice from the versioned
    `parallelModePreferenceV2` setting; an older global `parallelModeEnabled`
    value is ignored so historical state cannot opt a user into extra requests.
    Only the mode control writes the versioned preference, so model changes in
    another tab cannot overwrite it. The last secondary model, Council model,
    and Parallel/Council output mode are persisted as
    `parallelSecondaryModel`, `parallelSynthesisModel`, and
    `parallelOutputMode`. New single-chat sessions still keep the saved
    secondary model in their disabled `councilConfig`, so turning Parallel on in
    that session reuses the user's last secondary model instead of reverting to
    the default. The empty New Chat composer rebuilds its pending council config
    from those persisted model defaults and the versioned mode preference before
    rendering. Composer components update
    the in-memory persisted defaults through `ChatApp.setParallelDefaults()`;
    direct writes like `this.app.parallelModeEnabled = ...` will fail through
    the strict component facade.
  - The switch can be set before a session exists; `ChatApp.pendingCouncilConfig`
    carries that choice into the first created session. Enabled sessions persist
    `responseMode: 'council'` plus `councilConfig` with up to two member display
    names, `outputMode`, `synthesisModel`, and `reviewEnabled` derived from
    whether output mode is `synthesis`. The
    active session model is the primary lane; the selected second model is the
    comparison lane. Parallel with Council review off writes
    `outputMode: 'parallel'`, so synthesis is skipped and no synthesis key is
    acquired. Parallel with Council review on writes `outputMode: 'synthesis'`,
    so the selected Council model gets its own synthesis key and writes the
    final answer. Missing/legacy `outputMode` still normalizes to `parallel` to
    avoid unexpected third-key redemption. If a config only names the primary
    model, the controller adds the first available non-primary model as the
    secondary lane.
  - The Council synthesis prompt lives in `chat/domain/councilPrompts.js`. It
    asks the synthesis model to act as an independent reviewer over anonymous
    `Response A` / `Response B` drafts, briefly compare material differences,
    errors, missing caveats, and useful synthesis, then produce a concise final
    answer to the original request. It focuses on specific differences, useful
    contributions, and limitations while avoiding overall winner declarations.
    It avoids generic praise, model/provider identities, scores/grades/ranked
    lists, chatty phrasing, and generic follow-up offers. Partial synthesis is
    supported when only one draft response is available.
  - `chat/application/councilController.js` runs the selected models in
    parallel through `inferenceService.streamCompletion(...)`, preserving the
    browser-only OpenRouter path and the existing ephemeral access flow. Strict
    completion remains only as a fallback for tests or future backends that do
    not expose streaming.
  - Council access is lane-scoped under `session.councilAccess.primary` and
    `session.councilAccess.secondary`, plus `session.councilAccess.synthesis`
    for the Council answer. Each lane stores its own ephemeral key, access
    metadata, expiry, and last-issued model id. Lane keys are both lane-scoped
    and model-bound: primary only uses `councilAccess.primary`, secondary only
    uses `councilAccess.secondary`, synthesis only uses
    `councilAccess.synthesis`, and a model change refreshes that lane before
    inference. There is no cross-lane key pooling.
    `RightPanel` renders these lane records as separate Ephemeral Access Key
    rows when Parallel/Council is active: `Model 1`, `Model 2`, and `Council`
    only when synthesis/Council review is enabled. This is display-only and
    does not change key acquisition, ticket preflight, or lane isolation. The
    RHS panel intentionally shows lane roles, not model names; the current model
    choice belongs in the composer/settings while the RHS panel represents
    access-key state. The multi-lane panel notes that keys persist until expiry,
    model change, or exhaustion. When there is no active session, the RHS panel
    mirrors `pendingCouncilConfig` and shows pending `Model 1` / `Model 2` /
    optional `Council` rows only after Parallel is explicitly selected. These no-session rows
    are a preview only: they do not create a session, redeem tickets, or acquire
    access until the first send.
    Lane rows mask the actual lane token rather than the session's primary
    ephemeral alias, and use their own lightweight expiry refresh when there is
    no single-chat key timer active. If a single-chat key timer is active while
    lane rows are displayed, that timer refreshes the lane panel instead of
    looking for the single-key expiry chip; when the single key expires, it
    forces one lane-panel refresh and lets the lane timer take over. Each lane
    row owns its own verifier-attestation button and passes that lane token and
    access metadata to the modal; do not reuse the single-session key
    attestation context for the multi-lane panel.
  - If a lane key is missing, expires, is banned, or OpenRouter reports credit
    exhaustion, only that lane is cleared and refreshed. Reused lane keys are
    also checked against the verifier's live/cached banned-station state before
    use; a now-banned lane key is treated as stale, cleared, included in ticket
    preflight, and replaced before inference. A lane model switch also counts
    as stale access for ticket preflight and causes that lane to acquire a fresh
    key priced for the selected model before inference.
    Before acquiring any missing/expired/banned lane keys, the controller checks
    that enough tickets exist for all fresh primary/secondary/synthesis lanes so
    it does not partially charge one lane and then fail on another. Parallel
    with Council review off preflights/acquires only the primary and secondary
    lanes. Changing the Council model or toggling Council review does not
    proactively clear `councilAccess.synthesis`; synthesis access refreshes only
    when that lane actually needs a fresh key.
  - Parallel/Council reasoning uses the same collapsed reasoning trace UI as
    normal chat. Stage 1 lanes render `entry.reasoning` above each lane
    response with lane-specific IDs, and Council synthesis stores and renders
    `council.synthesis.reasoning` above the Council answer. Lane responses now
    stream through lane-scoped DOM targets (`primary`, `secondary`, and
    `synthesis`), so content and reasoning can appear token-by-token without
    clobbering the other lane. `ChatArea` keeps a separate
    `councilReasoningStreams` map for those concurrent traces while the normal
    single-chat `reasoningBuffer` remains unchanged. Final lane/synthesis
    completion still saves parsed reasoning, duration, citations, and canonical
    message content as before.
  - Persisted Memory mode can remain enabled globally, and send/regenerate now
    run memory augmentation once before a Parallel/Council turn fans out to
    model lanes. The approved `_lastApiContent` override is applied by
    `processMessagesWithFiles(...)` to the shared last user turn, so primary
    and secondary lanes receive the same memory-augmented prompt. The Council
    synthesis prompt still uses the canonical chat context plus Stage 1
    responses; memory is not injected a second time into synthesis. The
    override is cleared by the app-level send/regenerate `finally` block after
    the full turn completes, fails, or is cancelled. Council regenerate
    preserves the current local-only Memory Agent status row while pruning old
    model responses. A single book-toggle click only changes `memoryMode` and
    does not alter Parallel/Council session config; double-clicking the book
    opens the memory panel and keeps `memoryMode` enabled. Post-turn background
    memory extraction still runs after successful Parallel responses, so a
    separate confidential memory key redemption can appear after the visible
    model requests finish; that is memory ingestion, not a hidden response lane.
  - If Parallel is enabled after a normal single-model turn, the primary
    lane can seed from the existing `session.apiKey` when the key is valid and
    the access metadata identifies the same primary model. In that case,
    opening Parallel only redeems tickets for missing/new lanes such as the
    secondary model; seeded primary lane access records use
    `ticketsConsumed: 0`. Newly acquired single-model access records are stamped
    with `modelId`/`modelName` so council does not seed an old key whose model
    ownership is ambiguous.
  - If Parallel is disabled, `ChatApp.setCouncilModeForCurrentSession(...)`
    seeds normal single-chat access back from a valid `councilAccess.primary`
    record. Returning to single chat should therefore keep using the primary
    lane key instead of redeeming a new ticket, unless that primary lane key is
    missing, expired, banned, or later rejected by OpenRouter for exhausted
    credit. Secondary and synthesis keys are never pooled into single-chat
    access.
  - A Stage 1 council turn is stored as one assistant message with
    `message.council` metadata. `message.council.stage1` keeps the two
    first-opinion responses. In Stage 1-only mode, each future lane request
    builds API history from that lane's own prior Stage 1 responses, so the
    secondary lane does not inherit the primary lane's previous answer.
  - With Council review enabled, `message.council.synthesis` keeps the Council
    answer status/response/error. When synthesis succeeds,
    `message.content` is the Council answer and `message.model` is `Council`, so
    future turns use the prior Council answer as normal assistant context. If
    synthesis fails or the user chose Stage 1-only mode, `message.content` falls
    back to the first completed Stage 1 response; synthesis failures set
    `message.council.synthesis.fallbackUsed` to true.
  - The current implementation covers Stage 1 "first opinions" plus one
    Council review pass. It does not yet run Karpathy-style peer ranking or
    scoring.
  - `MessageTemplates` renders two council lanes side by side on desktop and
    stacked on narrow screens, then renders the Council Answer below them only
    after synthesis actually starts. Stage 1 response headers include provider
    icons. Parallel/Council does not use the generic typing-indicator row during
    access acquisition; `CouncilController` saves the assistant message before
    lane access is acquired so the selected model cards and `Waiting for
    response` shimmer appear immediately. The aggregate assistant row
    intentionally omits a visible `Parallel`/`Council` text label and redundant
    top-left mode icon; the lane cards and optional Council Answer section
    already identify the mode. Completed lane and synthesis status chips are
    also hidden, while error/cancelled/partial/fallback status remains visible.
    Pending lane cards reuse the normal chat `Waiting for response` shimmer
    instead of showing a `Pending` chip or custom `Waiting for this model to
    finish...` copy. Stage 1-only mode removes the aggregate status/note row
    instead of showing a waiting row, completion label, lane-history
    implementation note, or canonical-context explanation. While synthesis
    runs, the Council answer section is separated from the two draft responses
    by a subtle horizontal rule, then shows the selected synthesis model with
    its provider icon, providerless model name, and a visible `Council` role
    badge. It reuses the normal chat `Waiting for response` shimmer while
    omitting the aggregate `Council`/ready status row. Once the Council answer
    is available, the same selected-model row remains above the answer,
    matching the model the user chose and was charged for; redundant `Council
    Answer` header copy and completed-status text stay hidden. On synthesis failure it shows `Council synthesis failed.
    Continuing from Response A.` (or the actual fallback label). Council
    review suppresses the aggregate copy/regenerate/fork action row while
    synthesis is waiting/pending/running, then restores copy/regenerate inside
    the Council synthesis block once synthesis reaches a final or fallback
    state; fork stays disabled. Plain Parallel keeps normal actions directly
    under each completed lane response instead of on the aggregate message,
    because aggregate copy/regenerate/fork is ambiguous when two drafts are
    visible. Both the synthesis and lane action rows reuse the normal
    `assistant-actions-row` anchor so their spacing matches single-chat
    assistant actions.
    Web-search sources are also lane-local: each Stage 1 lane renders its own
    Sources button and citation carousel at the bottom of that response only
    when that lane produced citations. Council synthesis renders its own
    separate Sources button when the synthesis response has citations; aggregate
    Council/Parallel messages no longer reuse one canonical sources button for
    all visible responses.
    The Council answer block is width-capped, centered, and given extra top
    spacing below the two lanes so synthesis reads like the normal narrow
    transcript even when Parallel keeps the page wide. Lane copy copies only that lane response. Lane fork is
    intentionally disabled for Parallel lanes for now, and completed aggregate
    Council answers also omit fork; normal fork remains on single-chat
    assistant messages only.
    Lane regenerate refreshes only that lane, reusing or refreshing only that lane access; if the lane was not canonical, the
    existing canonical response stays canonical. Like normal regenerate, lane
    regenerate prunes later messages before rerunning so future context cannot
    depend on the replaced answer. Canonical citation controls stay available
    with the aggregate message.
  - Parallel/Council layout has two separate stability rules. Selecting
    Parallel changes the composer without changing transcript width. Submitting
    a turn with more than one model sets `session.hasCouncilLayoutPreference`
    and expands the transcript before the prompt and response lanes render.
    That preference preserves the wider layout when the user toggles back to
    Chat, even before a Parallel response is saved. Pending no-session Parallel
    configuration is transferred into the first session without widening the
    empty page; the submitted turn activates the layout. `session.hasCouncilTranscript`
    separately tracks saved `message.council` output across session switches and forks, and
    `ChatArea.render(...)` backfills/recomputes it from stored messages for
    older sessions. Regenerate, resend, prompt edit, and cancelled Council turns
    recompute the transcript hint after pruning, but they do not clear the
    user's sticky layout preference. The manual wide-screen toggle and
    Parallel/Council share the production transcript cap (`66rem`) so switching
    modes keeps a consistent readable measure. The top-left manual wide-mode
    button remains available while Parallel is only being configured, then is
    hidden while a submitted multi-model layout owns the wider transcript.
    Background saves may mark a non-visible session as having a council
    transcript, but root layout classes should only update for the currently
    viewed session. Composer controls are
    stable independently: the default composer keeps attachment and Settings
    visible inline, while Web search moves to the bottom of the existing
    Settings menu; there is no separate `+` menu. File upload, settings, and
    web search keep their original element IDs/handlers, and response mode and
    Memory stay visible beside them. Web search defaults on, but only the Web
    search row shows `On`/`Off` and active styling. Compact model pickers sit on
    the left side of the composer, with file/settings/mode/memory/send controls
    anchored together on the right to reduce layout flash. Chat mode shows the
    primary model icon plus a compact name; Parallel reveals the secondary
    model chip after primary. Model chips use `fit-content` natural width up to
    a shared responsive max width (`12.25rem` on desktop, `8.75rem` on small
    screens) so short model names produce short buttons while long names cap
    cleanly. The root `data-composer-mode` is refreshed from both the mode
    toggle and the multi-model settings refresh so Chat/Parallel layout rules
    apply immediately after switching modes. The composer label is the
    full provider-stripped catalog name; JavaScript does not apply a character
    budget or semantic/family-name rewrite. CSS owns the
    visual ellipsis via the label span (`overflow: hidden`, `white-space:
    nowrap`, `text-overflow: ellipsis`), so truncation follows actual rendered
    button width across devices. Labels must not wrap to multiple lines. The
    chip should not hide overflow at the button level because that clips
    descenders in labels with letters like `g`, `p`, and `y`; horizontal
    clipping belongs on the label span. The composer left action group allows
    visible overflow so model-chip tooltips are not clipped. Composer model
    chips set both
    `data-tooltip` and native `title` to the full provider-stripped catalog
    name, with no lane label like `Primary model:` or `Secondary model:` and no
    provider prefix like `OpenAI:` or `Anthropic:`. Those hover labels stay on a
    single line. When a user edits/rewrites a prompt, the edit box mirrors the
    models that will receive the regenerated turn: Chat shows the primary chip,
    while active Parallel/Council sessions show primary and secondary chips.
    The Council/chair model remains Settings-only and is not shown in the edit
    box. Changing either model while edit mode is open refreshes those edit
    chips from the composer chips. Full provider names remain visible in the shared model picker. Run
    `npm run audit:model-labels` to check the current live OpenRouter catalog
    for labels that fail providerless normalization and to inspect the longest
    CSS-truncated label. Chat mode primary chips use natural width and can grow
    up to the same width as two Parallel chips plus their gap; Parallel stays
    unchanged. Chat max width is calculated as two Parallel chip maxes plus
    `--composer-model-chip-gap`, the same variable used for the actual Parallel
    model-chip gap. Short model names still use natural button width. Keep the
    Chat width selector at ID-level specificity because the base composer chip
    width rule is also ID-scoped. The send button has a small
    left margin (`0.9rem`) so the Memory-to-send gap is wider without changing
    spacing between Memory and the other right-side controls. This targets only
    `.composer-right-actions #send-btn`, not the shared right-side control gap.
    The Chat/Parallel slider also has a small left margin so it breathes after
    the Memory/book button without changing spacing between the other tool
    buttons. The Memory book tooltip is two-line copy: the first line names
    auto-attach, and the second line says double-click opens Memory with the
    Beta badge. If the global Memory feature switch is off, only the Memory
    book is marked disabled; the Chat/Parallel slider remains interactive.
    OpenRouter catalog display names are trimmed on live ingest and cache
    load/save, and model selection helpers compare by id plus trimmed display
    name so provider catalog quirks
    like `Baidu: ERNIE 4.5 VL 424B A47B ` do not make secondary selection fail
    when the visible label omits the trailing whitespace. Parallel mode permits
    the same model in both lanes. `session.councilConfig.members` may therefore
    contain duplicate model names, and the controller preserves them as separate
    primary/secondary lane entries with separate lane access records. If both
    lanes need fresh access, they are still charged independently even when the
    selected model is the same.
  - The old `?composerVariant=...` and `?composerWidth=...` design comparison
    knobs were removed after the composer direction settled. The fixed behavior
    is full model-name chips, attachment and Settings visible inline, Web
    search inside Settings, and wider Chat-mode model-chip capacity by default.
  - Completed assistant Markdown finalization now funnels in-place content
    updates through `ChatArea.renderCompletedAssistantContent(...)`, the same
    citation -> Markdown/LaTeX -> inline-citation -> link-enhancement pipeline
    used by the normal full render path. This guards the single-chat path where
    finalized reasoning can otherwise update only `.message-content` in place.
    Normal send completion must always call `finalizeStreamingMessage(...)`,
    even when text content exists, because the streaming DOM may contain only a
    partial Markdown render from the last chunk; regenerate already followed
    this final-render pattern. Run that final message render before
    `finalizeReasoningDisplay(...)` so the final action row and Sources UI are
    rebuilt before the reasoning trace is polished. Citation metadata
    enrichment must call `finalizeStreamingMessage(message, { forceFullRender:
    true })`, because enriched source cards live outside `.message-content` and
    would otherwise be skipped by the no-flash finalized-reasoning branch.
  - `CouncilController` receives `chatDB`, `inferenceService`, and
    `ticketClient` from `ChatApp` instead of importing the service singletons
    directly. This keeps browser storage/network singleton initialization out
    of unit tests and lets `test/application/councilController.test.js` lock
    down mixed lane costs, model-switch refresh, synthesis 402 retry,
    insufficient-ticket preflight behavior, lane-specific Stage 1 history,
    partial synthesis, and synthesis fallback behavior with small stubs.
  - `chat/domain/councilPrompts.js` defines the Council synthesis prompt. It
    intentionally omits Stage 2 peer-ranking inputs, anonymizes first-opinion
    drafts as `Response A`, `Response B`, and asks for a brief material
    comparison followed by a concise final answer. It avoids overall winner
    declarations, model/provider identities, scores/grades/ranked lists,
    generic praise, chatty phrasing, and generic follow-up offers.
- 2026-05-26: Prompt edit file drag feedback is scoped to the inline editor.
  - While a prompt edit draft is open, file drags highlight the edit prompt card
    and keep the bottom composer drop overlay hidden, matching the drop target.
  - The edit form does not replay its enter animation on attachment add/remove
    refreshes, avoiding a post-drop flash when the attachment list rerenders.
- 2026-05-25: Memory-agent status summaries were shortened.
  - Approved/reused memory sends now use compact copy such as `No new retrieval.
    Using previously approved memory.` instead of spelling out minimized
    personal context or generic sending state.
  - No-memory adaptive sends now say `No added memory. Sending original prompt.`
    so the status row stays easier to scan.
- 2026-05-25: Pulled `nanomem` to `dbdbd4b` on top of latest upstream
  `origin/main` `9dd3581`.
  - Upstream added ingestion prompt/version-log cleanup and temporal wording
    changes. Root still depends on cancellation propagation through
    `memoryBridge`, so the abort-support patch was carried forward on top of
    upstream and verified with `test/engine/retrieveAbort.test.js`.
  - While integrating, `nanomem` version-log mutation paths were adjusted to
    respect stored bullet `v=` metadata as well as existing `_vlog` entries.
    This keeps delete/update/corroboration/compaction entries monotonic for
    memories that already have inline versions but no companion vlog yet.
  - `_vlog/` audit files are now treated as internal storage: they stay readable
    through raw storage/export paths but are excluded from the memory tree,
    search/list surfaces, bullet index, deletion deep scans, and portable
    text/ZIP exports so the agent does not ingest its own audit log. OMF export
    in the browser/IndexedDB app still preserves vlogs under
    `extensions.nanomem.vlogs` for round-trips.
  - Agent-facing memory tools normalize path strings before internal-path
    checks and reject `_tree.md` / `_vlog/` paths across read and write tools,
    including `./_vlog/...` and `work/../_vlog/...` forms.
  - Storage writes canonicalize internal paths before persisting, so OMF vlog
    extension keys like `./_vlog/...` are restored as canonical `_vlog/...`
    records instead of becoming normal memory files.
- 2026-05-25: User prompt edit mode now has an attachment draft.
  - `ChatApp.editDrafts` keeps edited text plus attachment metadata in memory while
    the inline editor is open; IndexedDB is not updated until the user saves.
  - The edit form can add newly validated files and remove existing attachments.
    On save, `message.content` and `message.files` are committed together before
    later turns are truncated and `regenerateResponse()` runs.
  - Empty-text prompts are valid only when at least one attachment remains, matching
    normal send behavior for file-only turns.
  - Edit attachments render inside the same bordered prompt editor surface as the
    textarea and controls. Global file paste routes to the active edit textarea's
    draft instead of the main chat input.
  - Edit-mode file drop routes to the hovered edit prompt card, falling back to
    the focused edit textarea. The attachment count label opens the same file
    picker as the paperclip icon.
- 2026-05-25: Forked conversations preserve generated/manual titles.
  - `ChatApp.forkConversation(...)` now asks `chat/domain/sessionSearch.js` for
    fork title fields instead of rebuilding every fork title from the first user
    message.
  - Source sessions with `titleSource: 'generated'` or `manual` keep that
    visible title plus ` (fork)`. Local fallback titles still derive from the
    first copied user prompt.
  - Forks explicitly set `titleGenerationPending: false`; copied historical
    messages are saved directly and should not restart async title generation.
- 2026-05-21: The left chat sidebar can now be toggled with `Cmd/Ctrl+\`.
  - The shortcut calls the same `showSidebar()` / `hideSidebar()` paths as the
    toolbar buttons, preserving the existing desktop persistence and mobile
    overlay behavior.
  - Superseded on 2026-09-21: a single fixed toggle stays available during the
    close animation. `data-left-sidebar-closing` only suppresses rail tooltips.
  - The sidebar toggle uses real tooltip markup, not
    `[data-tooltip]`, so the shortcut can match the model-picker style with
    separate muted `⌘` and key glyphs.
  - The delete-history sidebar icon uses the shared `[data-tooltip]` hover
    bubble, right-aligned to stay inside the sidebar edge.
  - While `data-left-sidebar-closing` is set, sidebar hover bubbles are
    suppressed so a hovered icon does not leave tooltip feedback during the
    collapse animation.
- 2026-05-18: Memory-mode stop now cancels the active memory retrieval itself.
  - The input stop button's existing chat-stream `AbortController` is threaded
    from `ChatApp.runMemoryAugmentFlow(...)` through `chat/services/memoryBridge.js`
    into `nanomem` `augmentQuery(...)` / `augmentQueryAdaptive(...)`.
  - `nanomem` now accepts optional `{ signal }` on retrieval/augment entrypoints
    and forwards it through the tool loop, adaptive no-op check, direct answer
    rendering, and the inner `augment_query` prompt-crafter request/retry sleep.
  - Aborted retrieval normalizes back to the app's cancelled-error path, persists
    `Memory retrieval cancelled.`, and does not continue into the frontier-model
    send.
- 2026-05-18: Resending a user prompt prunes approved memory context linked to
  the resent turn and any later user turns before regenerating.
  - First-turn resend clears `session.memoryRetrievedContext.entries` because
    there is no earlier approved chat context that should be reused.
  - Later-turn resend keeps entries from earlier user turns, so adaptive memory
    can still reuse context the user already approved before the resend point.
  - The resend action button is blurred and given a stable pressed/busy style
    before the message list rerenders to avoid a transient white focus flash.
- 2026-05-18: Pulled `nanomem` to `24871d9` / `v0.1.3-26-g24871d9`.
  - The latest commit tightens adaptive retrieval: before re-querying memory, it
    runs a small no-op check to skip only obvious already-covered follow-ups.
    If the adaptive agent skips with partial/low coverage before trying a
    targeted retrieval, `nanomem` now falls back to keyword search instead of
    silently reusing incomplete context.
  - `augmentQueryAdaptive(...)` now returns retrieval sufficiency metadata more
    consistently on skipped/no-new-memory paths (`retrievalConfidence`,
    `coverage`, `missingVariables`, `retrievalReason`). Root already normalizes
    these into `memoryRetrievalAssessment`, and the revised-prompt header only
    shows confidence when metadata is explicitly present in the retrieval
    result.
  - First-turn `augmentQuery(...)` still crafts prompts through the
    `augment_query` terminal tool and does not yet forward retrieval confidence
    into successful prompt results. Keep the UI quiet for that path unless
    `nanomem` later adds explicit metadata there.
- 2026-05-17: Pulled `nanomem` to `3510fb2` / package `0.1.3`.
  - The browser seam remains compatible with root `oa-chat`; `src/browser.js`
    still exposes `createMemoryBank`, `stripUserDataTags`, OMF helpers, and
    `augmentQueryAdaptive(...)`. It now also exposes `memoryBank.pruneExpired()`,
    which root uses for deterministic expired-memory cleanup.
  - Retrieval keyword search tool calls are now named `search_memory` instead of
    `retrieve_file`. Keep both labels in `MessageTemplates` so new streaming
    traces render polished names while older persisted traces remain readable.
  - Retrieval results may include sufficiency metadata
    (`retrievalConfidence`, `coverage`, `missingVariables`, `retrievalReason`,
    `uncertainFacts`). Root normalizes this into `memoryRetrievalAssessment` on
    local Memory Agent messages and `ciPromptDraft`. The UI only surfaces
    confidence as a small badge in the revised prompt header when the retrieval
    result explicitly includes confidence metadata; conservative fallback
    defaults stay internal. Coverage and missing/uncertain details remain
    internal metadata.
  - The Memory panel now understands numeric `confidence=0..1` metadata while
    preserving legacy `low` / `medium` / `high` bullets, and exposes a
    deterministic `Clean expired` action backed by `memoryBank.pruneExpired()`.
- 2026-05-10: The first UI-facing app interface seam is in place.
  - `chat/ui/appInterface.js` exposes component-specific facades for
    `ModelPicker` and `Sidebar`.
  - `chat/ui/vanilla/VanillaChatUi.js` now owns concrete component construction;
    `chat/app.js` should not import files from `chat/components/` directly.
  - `ModelPicker` now selects models through `ui.actions.selectModel(...)`
    instead of importing `chatDB`, so UI rewrites can call the same action
    without inheriting persistence details.
  - `Sidebar` still renders the current DOM, but it now receives a sidebar-only
    interface instead of the whole `ChatApp` object.
- 2026-05-10: The vanilla shell now has explicit persistence and backend ports.
  - `app.data` is supplied by `chat/ui/appInterface.js` and is the only path
    shell components should use for message/session/settings persistence.
    `ChatArea`, `ChatInput`, `MessageNavigation`, `RightPanel`,
    `MemoryEditor`, and `ChatHistoryImportModal` no longer import `chatDB`.
  - `app.services` groups ticket, network logger, proxy, and inference gateways
    for the vanilla shell. `RightPanel`, `WelcomePanel`, `ThanksPanel`,
    `ChatInput`, and `MemoryEditor` should call the injected services instead
    of importing those gateways directly.
  - The same service port now also covers verifier attestation, share URLs,
    account state, and sync. `TLSSecurityModal`, `VerifierAttestationModal`,
    `ShareModals`, `AccountModal`, and `MessageTemplates` should be configured
    through the vanilla adapter rather than reading backend modules/globals.
  - The architecture tests in `test/architecture/uiBoundary.test.js` enforce
    the current boundary: `app.js` cannot construct concrete components,
    domain/application modules cannot import UI, shell components cannot import
    `chatDB`, and gateway-heavy shell components cannot import backend gateway
    modules directly.
- 2026-05-06: The frontend architecture refactor has started with tested domain
  seams.
  - See [FRONTEND_ARCHITECTURE.md](FRONTEND_ARCHITECTURE.md) for the target
    component map and progress tracker.
  - `chat/app.js` now delegates message API payload shaping, session search/title
    helpers, model-selection helpers, and streaming pending-phase normalization
    to pure modules under `chat/domain/`.
  - Access acquisition now goes through `chat/application/accessController.js`;
    keep UI notifications as injected callbacks so ticket redemption and verifier
    behavior remain testable without DOM dependencies.
  - `npm test` runs unit tests through `scripts/run-unit-tests.mjs`, which
    bundles browser-style ES modules with esbuild and executes Node's built-in
    test runner. This avoids adding a framework test dependency while the app is
    still HTML-first.
- 2026-05-06: `.docx` attachments are supported by local text extraction.
  - `chat/services/fileUtils.js` reads the DOCX ZIP in the browser, inflates
    `word/document.xml` plus headers/footers/notes, and extracts plain text from
    WordprocessingML before inference. The original document still stays in the
    stored attachment `dataUrl` for preview/download.
  - `chat/app.js` persists `file.extractedText` on the user-message file metadata
    for DOCX uploads. `chat/domain/messageContent.js` uses that cached text for
    normal sends, reloads, and regeneration; it does not send the DOCX binary as
    an OpenRouter file part.
  - DOCX parsing requires browser `DecompressionStream('deflate-raw')`; upload
    validation rejects unreadable documents before they enter the draft.
- 2026-05-06: Sending or regenerating a prompt now starts a prompt slide-up effect.
  - `ChatApp.startPromptSlideUpEffect(...)` anchors the active user prompt at roughly 25%
    from the top of `#chat-area`, then keeps `isAutoScrollPaused` true while the response
    streams so long model output does not pull the viewport down.
  - The effect uses a DOM-only `.prompt-scroll-spacer` at the end of `#messages-container`.
    `ChatArea` streaming/append hooks call `updateActivePromptScrollSpacer()` so the spacer
    shrinks as assistant content appears; once output is tall enough, the spacer is hidden.
  - Explicit bottom-following should go through `ChatApp.shouldAutoScrollChat(...)`.
    A live prompt slide-up effect always returns false for non-forced auto-scroll.
    `#chat-area.prompt-slide-active` and `.prompt-scroll-spacer` use `overflow-anchor: none`
    so browser scroll anchoring does not nudge the viewport as the spacer shrinks near the
    bottom of the screen.
  - While the active prompt-slide response is streaming, `updateScrollButtonVisibility()`
    suppresses the scroll-to-bottom button. That button otherwise appears exactly when the
    streamed assistant output reaches the fixed input box and can cause a one-time visual
    flicker at the bottom edge.
  - Once streaming is over, automatic visibility checks may hide the scroll-to-bottom button,
    but they must not clear a visible spacer. The minimally sized spacer often makes the
    anchored prompt technically sit at the scroll container's real bottom; clearing it there
    drops the prompt back down after stream completion. Only clear automatically when the
    spacer is already gone/tiny, or clear explicitly from the scroll-to-bottom button/new
    prompt/session cleanup paths.
  - Final stream cleanup can replace streaming DOM with shorter final markdown/reasoning DOM.
    `ChatArea.finalizeStreamingMessage(...)` and `finalizeReasoningDisplay(...)` must wrap
    those mutations with `captureActivePromptScrollAnchor({ primeRunway: true })` and
    `restoreActivePromptScrollAnchor(...)`; otherwise the browser can clamp `scrollTop`
    before the prompt spacer is recomputed and visually drop the prompt at stream end.
  - Do not persist this spacer in IndexedDB or message records. It is only a viewport runway
    for the current tab. `sessionPromptScrollAnchors` remembers the active prompt per
    session in memory, and `session.promptSlideAnchorMessageId` persists the anchor message
    id so refresh can rehydrate the viewport runway. Switching sessions detaches the DOM
    spacer, and switching back rehydrates it before scroll restoration so an in-flight or
    just-finished response does not snap downward. Reaching the real bottom or clicking the
    scroll-to-bottom button clears the per-session anchor; sending another prompt retargets
    the existing spacer rather than clearing it first.
  - When appending while a prompt-slide spacer is present, insert new message DOM before the
    spacer. Appending after the spacer and then retargeting/removing it causes a visible
    lower-then-slide-up motion on follow-up prompts.
  - Do not detach the old prompt-slide spacer at the start of `switchSession()`. `ChatArea`
    may await IndexedDB before replacing messages, and early detach creates a visible flash
    where the old session drops down. Instead, `ChatArea.render()` calls
    `detachStalePromptSlideUpEffect()` immediately before writing the new session DOM.
  - Stream cancellation must preserve any chunks already received. `chat/api.js` normalizes
    non-Error abort throws before setting `isCancelled`; otherwise a thrown abort string can
    become a generic TypeError and make `ChatApp` replace the partial assistant output.
- 2026-05-04: Sidebar filtering now combines text search, starred-only, quick
  updated-time ranges, and an exact local-date picker.
  - Star state is stored directly on session records as `session.starred` with
    optional `starredAt`; toggling it does not change `updatedAt`, so starring a
    chat does not reorder history.
  - The filter popover lives at the right edge of the sidebar search field. The
    shortcut hint is shifted left to make room for the filter button.
  - Session rows show a separate star affordance on hover/focus so users can
    discover starring without opening the overflow menu. Starred sessions keep
    that star visible. The adjacent overflow menu remains compact.
  - The popover is intentionally compact: a single `Starred only` toggle, one
    `Updated` select, and one exact-date input. Avoid expanding quick ranges
    into a grid of buttons; it makes the sidebar feel like a panel instead of a
    small filter menu.
  - When search, starred-only, or date filtering is active, the sidebar scans
    all session records from IndexedDB so older chats outside the paged sidebar
    are still eligible. Message loading is still avoided unless a text query
    needs lazy `conversationSearchText` backfill.
- 2026-04-30: Memory mode now uses `nanomem.augmentQueryAdaptive(...)` for multi-turn follow-ups.
  - New sessions initialize `session.memoryRetrievedContext = { version: 1, entries: [] }`.
  - A memory context entry is appended only after the user approves the memory prompt or auto-include sends it. Denied/skipped prompts are not reusable context.
  - First memory turns still use `nanomem.augmentQuery(...)`. Once a session has approved memory context, later turns call `augmentQueryAdaptive(query, previouslyRetrievedContext, conversationText)` so adaptive skip decisions and prompt crafting both stay behind the nanomem seam.
  - If adaptive retrieval returns `skipped: true` because previously retrieved context already covers the follow-up, root does not create another review prompt, but it does set a one-shot API override from the already-approved context so the frontier model still receives it. `No new relevant memory found` / `No new memory context needed` skips still send the plain prompt.
  - Turns with newly retrieved `assembledContext` receive a review prompt from nanomem that contains only that new context, and root appends only that new context, so the session context does not duplicate itself every turn.
  - The root app relies on the browser entrypoint exposing `memoryBank.augmentQueryAdaptive(...)`; keep `nanomem/src/browser.js` in parity with `nanomem/src/index.js` when adding new browser-safe APIs.
- 2026-04-27: First-user-message chat titles now get an async model-generated summary.
  - The app still writes an immediate local fallback title from the first user message, then after the session has a valid ephemeral OpenRouter key it requests a short title from `google/gemini-3.1-flash-lite-preview`.
  - Title generation is fire-and-forget and failure-tolerant: a failed title request leaves the local fallback title unchanged and does not block the main chat stream.
  - `session.titleSource` protects user edits. Local automatic titles use `local`, generated titles use `generated`, and sidebar/manual renames use `manual`; async generation only overwrites the unchanged local title it started from.
  - Sidebar search matches the visible title, the legacy first-prompt `session.titleSearchText` for non-manual titles, and the bounded full-conversation `session.conversationSearchText` index.
  - `session.conversationSearchText` is built from non-local user/assistant message text, capped at 12k chars per session and 2k chars per message. Long chats preserve the first searchable message plus the most recent turns, trading complete recall for bounded IndexedDB size and predictable search cost.
  - Sidebar search uses literal/token matching, not arbitrary subsequence matching. Otherwise queries like `meaning` can match characters scattered across `means. In ... GPU`.
  - Existing sessions without `conversationSearchText` are lazily indexed during sidebar search and persisted through `chatDB.updateSessionSearchIndex(...)` without broadcasting a session reload.
  - See [SIDEBAR_SEARCH.md](SIDEBAR_SEARCH.md) for the current search algorithm and cap policy.
  - While a local fallback title is waiting for model generation, `session.titleGenerationPending` applies the sidebar title shimmer. Clear that flag on success, failure, empty-title output, missing/expired access, access-acquisition failure, or manual rename so the temporary-title animation does not persist indefinitely.
- 2026-04-26: Sidebar session titles must use attribute escaping when rendered into input values.
  - First-turn titles are generated from the raw user prompt, so prompts that begin with a double quote can produce titles like `"A CPU TEE ...`.
  - `Sidebar.escapeHtml()` is text-node escaping and is not sufficient inside `value="..."`; use the attribute-safe helper for session title inputs or quoted characters will break the attribute and the browser will show the `Untitled Chat` placeholder.
- 2026-04-26: Chat send now treats OpenRouter 402 credit exhaustion as a recoverable ephemeral-key condition.
  - When a pre-stream inference call fails with a 402 whose provider message mentions credits / affordability / `max_tokens`, `ChatApp.sendMessage()` clears the exhausted session key, shows a toast, redeems a fresh key through the normal inference-ticket flow, advances the pending UI from `Requesting ephemeral key` back to `Waiting for response`, and retries the same turn once.
  - The refresh is intentionally limited to pre-stream failures so an already-started partial assistant response is not discarded or replayed unexpectedly.
- 2026-04-20: Investigated where a future pre-ingestion memory gate should live.
  - Root conversation ingestion currently happens through live post-turn extraction and manual `Backfill`; OMF import and panel edits are explicit storage writes, not chat-session extraction.
  - Live extraction runs after successful `sendMessage()` / `regenerateResponse()` completions while the global memory feature is enabled, re-reads the normalized session, and calls `memoryBridge.ingestMessages(...)` regardless of the chat-vs-memory mode toggle.
  - `memoryProcessedAt` is written after live extraction but only consulted by manual backfill; live dedupe is limited to `memoryExtractionInFlight`.
  - Keep semantic "is this worth remembering?" policy in `nanomem`. Root `oa-chat` should only handle session/UI dedupe such as "did a new user turn appear since the last ingest?"
  - `nanomem` still has no semantic pre-gate or ingest-side progress/decision event, and a no-write tool loop returns `status: 'processed'` with `writeCalls: 0`.
- 2026-04-18: Root memory backfill now runs newest-first and can be stopped mid-run.
  - `chat/components/MemoryEditor.js` now sorts backfill candidates by `updatedAt` / `createdAt` descending before calling `nanomem.importData(...)`, so the freshest chats are processed first.
  - The memory-panel `Backfill` button is now a stop control while the run is active. Clicking it aborts the in-flight confidential import request instead of waiting for the entire batch to finish.
  - Closing the memory panel no longer stops that run. `ChatApp` keeps a single long-lived `MemoryEditor` instance, so the current backfill state/controller stay on that object while the modal is hidden.
  - Abort now threads through `nanomem`'s import loop, ingestion tool loop, and OpenAI-compatible fetch client. This is currently used by root backfill; completed chats still get `memoryProcessedAt`, while the interrupted current chat stays eligible for the next resume run.
  - Root now persists `memoryProcessedAt` on each successful/skipped item completion instead of waiting for the entire backfill call to return. That way, if the user stops and immediately starts backfill again, already-finished chats are skipped on the next candidate scan.
  - Root backfill no longer relies on one confidential key for the whole batch. It now ensures a valid key before each chat import, and if a chat fails with `401` / `403`, it invalidates that key, redeems a fresh one when tickets remain, and retries that same chat once before stopping the run.
- 2026-04-13: Dev startup now hard-requires the `nanomem` submodule, not just production build.
  - `npm run dev` now runs the same submodule init step as build before launching `python3 -m http.server -d chat`.
  - This avoids the misleading browser-side `GET /nanomem/browser.js 404` that happened when `chat/nanomem` still pointed at an uninitialized empty submodule directory.
  - If a local clone does not include submodule contents, dev should now fail immediately at startup and point the user at submodule setup instead of looking like an asset-path bug.
- 2026-04-10: Root `oa-chat` now has a browser-only memory mode wired through the `nanomem` submodule.
  - Read [MEMORY_MODE.md](MEMORY_MODE.md) before touching this path.
  - The app-side contract is `chat/app.js -> chat/services/memoryBridge.js -> chat/nanomem/browser.js`; do not import `nanomem/src/...` from app code.
  - `chat/nanomem` is a tracked symlink and production build now hard-requires the `nanomem` submodule. If the bundle suddenly starts failing on `node:*` imports from `nanomem`, check that the browser entry is still pointing at `nanomem/src/browser.js`, not the generic index.
  - Memory mode is a global book toggle persisted in IndexedDB setting `memoryMode`, not a per-session mode.
  - Memory mode now also persists `memoryAutoInclude` and `memoryAgentModel`. The first short-circuits the in-chat approval wait, and the second is used by both live retrieval and memory backfill/import.
  - The retrieval summary is a local-only assistant message with an agent trace and explicit include/skip controls. Regeneration clears older local-only memory status messages after the last user turn before rerunning retrieval.
  - The pending approval row now has `Include memory`, `Always include`, `Skip`, and `Edit prompt`. After memory is approved/sent, the revised prompt remains visible in the local status message, so the approved row only shows the status chip and omits a separate view/edit button. `Always include` is not just a one-shot approve: it flips the global `memoryAutoInclude` setting on and the settings-menu switch should reflect that immediately.
  - Confidential retrieval keys are cached per session on `memoryKey` / `memoryKeyInfo` and must be invalidated on `401` / `403` auth failures.
  - Root `oa-chat` currently does not use that attested SDK path for memory mode. `chat/services/memoryBridge.js` intentionally forces the confidential memory client onto the plain OpenAI-compatible HTTPS path against `https://inference.tinfoil.sh/v1` (`provider: 'openai'`, not `provider: 'tinfoil'`).
  - `nanomem` still supports the SDK-backed, attested Tinfoil transport, but the root app is not opting into it right now.
  - The generic root-app fallback text `No added memory. Sending original prompt.` logs the underlying exception to the browser console as `Memory augment query failed:`. Check that before assuming the failure is in the retrieval prompt itself.
  - Root `oa-chat` now also has the memory filesystem modal shell from `memory-chat`, opened by `Cmd/Ctrl+Shift+M`. Storage editing and local-chat backfill are ported there, but the old `memory-chat` extractor/cancel UI is still not.
  - The settings menu `Data Controls` section now has a dedicated `Memory` row. `Export` uses the same OMF exporter as the memory panel header. `Import` uses a hidden settings-menu file input, then opens the memory panel and hands the selected file into the same OMF preview/merge flow as the panel header import button.
  - The root memory panel now also uses `memory-chat`'s OMF import/export UX, but the actual OMF logic has been moved into `nanomem`. `Export` now goes through `memoryBank.exportOmf()`, and import preview/merge go through `memoryBank.previewOmfImport()` / `memoryBank.importOmf()` instead of app-local format logic.
  - The canonical OMF format doc now lives in [nanomem/docs/omf.md](../nanomem/docs/omf.md). If OMF behavior changes, update that spec in the same change as the implementation.
  - Root `oa-chat` memory backfill is now a real `nanomem` import flow. The `Backfill` button gathers local chat sessions, normalizes them into `{ title, messages, updatedAt }`, and sends them through `nanomem.importData(...)` over the confidential memory key path instead of using a root-app extractor.
  - Backfill progress in root is intentionally light-touch: the header button turns into a stop control while it runs, and completion/stop/error is reported via toast. There is still no separate queue modal.
  - Backfill uses `session.memoryProcessedAt` to skip chats whose `updatedAt` has not changed since the last successful import. If a user reports repeated full re-imports, inspect whether `memoryProcessedAt` is getting saved on the session records.
  - Backfill/import now retries transient confidential-model transport failures inside `nanomem`'s OpenAI-compatible client before an item is marked failed. The current policy is 3 attempts total for network errors plus `408/429/5xx`, with `Retry-After` respected for `429`.
  - Failed backfill items still do not set `memoryProcessedAt`, so even after in-run retries are exhausted they remain eligible for the next manual backfill run.
  - Backfill input must exclude local-only memory-agent status messages (`message.isLocalOnly` / `message.model === 'memory agent'`) and should prefer restored scrubber content when available before falling back to plain message text.
  - The memory agent receives recent in-session conversation text on every run. `chat/app.js` builds it from all non-local-only messages in the current session, then `nanomem` trims it to about 2k chars for outer retrieval and about 3k chars for the inner prompt crafter.
  - That trim is now turn-aware, not a blind tail slice. Long assistant answers are clipped before older user turns, so follow-up retrieval is less likely to lose the previous user question while keeping the most recent turn.
  - Root `oa-chat` now runs background memory extraction after every successful assistant response in both normal chat mode and memory mode. Explicit actions such as `Backfill`, `Import`, or direct memory editing still use the same `nanomem` write path, but the post-turn extractor is no longer gated on the mode toggle.
  - The memory-agent model selector in settings is populated from the confidential model list. The allowed list is currently `kimi-k2-5`, `gpt-oss-120b`, `gpt-oss-safeguard-120b`, `llama3-3-70b`, and `gemma4-31b`. `gemma4-31b` is now the default memory-agent model. `kimi-k2-5` remains allowed and is still the only one marked slow.
  - Root `oa-chat` now mirrors `memory-chat`'s post-response extraction pattern after every successful assistant response while the global memory feature is enabled, regardless of whether the session is currently in chat mode or memory mode. The app kicks off a non-blocking background `nanomem.ingest(...)` run for the current session.
  - That live extraction path uses the same normalized message filter as backfill: local-only messages and `memory agent` status messages are excluded, and scrubber-restored text is preferred over raw stored content when available.
  - The chat controller does not implement a separate extractor. It only orchestrates `ensureMemoryKey(...)` plus `memoryBridge.ingestMessages(...)`; the actual extraction prompt/tools remain inside `nanomem`.
  - Unlike backfill, live post-turn extraction does not skip on `memoryProcessedAt`. This is intentional so regenerations and repeated assistant completions can still re-run extraction if needed. The only dedupe is an in-flight session guard.
  - The memory prompt viewer is no longer the simplified review/API modal. It now uses the same tagged prompt editor/viewer pattern as `memory-chat` (`showTaggedPromptEditor` / `showCiPromptEditor`) and persists edits in `message.ciPromptDraft.editedFullPrompt`.
  - `ciPromptDraft` in root is now a flat prompt shape: `fullPrompt`, optional `editedFullPrompt`, `status`, `linkedUserMessageId`, and `memoryFiles`. `apiPrompt` may still exist as a cached original result, but approval should derive the final send payload from the edited/full prompt via the bridge seam.
  - `nanomem` augment mode now executes `augment_query` as a real tool. The outer retrieval loop only selects files and calls `augment_query(user_query, memory_files)`. A separate prompt-crafter call inside `nanomem` then turns those inputs directly into the final `reviewPrompt`/`apiPrompt`.
  - The inner prompt-crafter prompt is now modeled on `memory-chat`'s later `ciPromptCrafter` flow, not the older "outer retrieval LLM drafts the final prompt" design. The key privacy rule is stronger minimization: names, relationship labels, and locations should be omitted unless the task truly needs them.
  - The crafter should omit generic background facts that only confirm what the current query already makes obvious. Memory should only survive minimization when it changes the answer through real constraints, tradeoffs, personalization, or disambiguation.
  - The inner `augment_query` prompt-crafter no longer sends a forced `max_tokens` cap. It now relies on the provider default and retries empty / invalid / task-less model outputs up to 3 total attempts before surfacing an error.
  - If the final crafted `reviewPrompt` contains no `[[user_data]]` tags, `nanomem` now treats that as "no personal context actually used" and returns a no-memory result instead of surfacing a redundant review prompt.
  - That inner crafter call is now streaming when the provider supports it, but the visible trace only shows coarse phase updates such as prompt-crafting / minimization / finalization. Raw inner prompt-crafter chain-of-thought should not be forwarded into the user-visible memory-agent trace.
  - There is currently no app-imposed timeout on that non-streaming crafter request. If it fails fast, look for transport/model issues or empty-output behavior, not a short client timeout.
  - Because of that change, the memory-agent trace should now show `augment_query(user_query: "...", memory_files: [...])` instead of exposing the already-crafted final prompt in the outer tool-call arguments.
  - `augment_query` is also allowed to finish with `memory_files: []` when nothing relevant exists. That should render as a benign no-memory outcome in the trace, not an executor error.
  - Memory-agent tool rows must render as soon as the LLM emits the tool call, not after executor completion. `nanomem` now emits `started` and `finished` tool events from the tool loop, and `chat/app.js` upserts trace rows by `toolCallId` so the same row transitions directly from a live running state to the final result without an extra inline `working...` / `running...` result line.
  - `nanomem` retrieval now resolves `read_file(...)` through a separator/punctuation-tolerant fallback before declaring `File not found`. This specifically covers model-generated path variants like swapping spaces / `-` / `_`, dropping `./`, or changing slash style.
  - `retrieve_file` path matching now uses the same normalized comparison and skips unreadable/path-only records, so discovery and `read_file` are less likely to disagree on whether a file exists.
  - `nanomem` now canonicalizes resolved memory paths before returning them from retrieval/augment flows. If the model emits a weird-but-resolvable path wrapper like `<|"|personal/family.md<|"|`, the storage layer may still resolve it, but the UI/returned `files` list should now show the real canonical path (`personal/family.md`) instead of the raw malformed tool arg.
  - Augment-mode progress must not blindly claim `augment_query` succeeded. If the executor returns JSON `{ error: ... }`, surface that error text in the Memory Agent trace instead of a fake “crafted augmented prompt…” status.
  - Memory-agent assistant messages are identified by `message.model === 'memory agent'`. The header is intentionally custom: inline book icon, `Memory Agent` label, and a non-hover-fading timestamp to avoid header flash during trace refreshes.
- 2026-03-22: Welcome-panel Turnstile for free preview is now intentionally lazy and single-submit.
  - The Cloudflare script/widget should not load on modal open. Warmup now starts on the first meaningful preview-email edit, not on initial render or invite-code mode.
  - Interactive Turnstile UI remains submit-gated: typing may load/render the invisible widget, but the challenge bubble should only open once the user actually submits the free-preview form.
  - While Turnstile verification is in flight, the welcome access-mode toggle, access input, submit button, and import/invite actions are locked in place. This prevents the validated email snapshot from drifting before `/chat/free_access` is posted.
  - Free-preview submission must use the locally validated email snapshot captured before `requestToken()`, not `this.previewEmail` after async waits.
  - `TurnstileBubble.destroy()` should clean up only its own widget/script DOM. Do not delete `window.turnstile` or globally remove Cloudflare iframes from the page.
- 2026-03-14: Mid-stream message actions are intentionally split between snapshot-safe actions and active-session mutations.
  - Safe actions that should keep working during streaming are copy actions and `forkConversation()`.
  - Assistant/user copy should prefer the live DOM for the actively streaming message because IndexedDB saves lag the UI by design during token streaming.
  - Code-block copy now hooks on `pointerdown` for streaming content so rapid DOM replacement does not eat the click before the handler runs.
  - Streaming code-block updates must patch the existing `.code-block-wrapper` in place; replacing the whole message HTML while the model is still appending code makes the hovered copy button flicker and drops transient copy-feedback state.
  - Forking during streaming must clone a static snapshot of each copied assistant message and clear `streamingPending`, `streamingPhase`, `streamingReasoning`, and `streamingTokens`; otherwise the new session can inherit a fake "still streaming" placeholder.
  - Timeline-mutating actions that intentionally restart generation (`edit`, `resend`, `regenerate`) should interrupt the current stream first, wait for abort cleanup to finish, then apply their normal truncate-and-regenerate behavior.
  - `Edit prompt` is side-effect free until confirm/send. Opening the editor during streaming must not stop the in-flight response; only confirming a non-empty edit should interrupt the stream and regenerate.
- 2026-03-14: The welcome-panel access-mode segmented control must position its indicator with layout-space metrics (`offsetLeft` / `offsetWidth`), not `getBoundingClientRect()`.
  - The welcome dialog is scaled down on narrow/mobile viewports with `transform: scale(...)`.
  - Measuring the active button with `getBoundingClientRect()` inside that transformed dialog returned already-scaled pixels, which made the indicator too narrow and horizontally offset only on mobile.
  - `WelcomePanel` now resyncs that indicator via `ResizeObserver` so late font/layout settling does not leave the selected pill misaligned.
- Inline source badges wrap together with immediately following punctuation. The preceding space permits a line break, and the punctuation sits outside the link's click target.
- 2026-03-12: Inline citation styling must not run as a global regex over rendered HTML.
  - Replacing `[\d+]` across the full HTML string corrupted code blocks when code contained array indexing like `choices?.[0]`.
  - The breakage was especially severe because the same pattern appeared inside the code block copy button's `data-code` attribute, which malformed the header DOM and produced bogus code-block titles.
  - `addInlineCitationMarkers()` now traverses DOM text nodes and skips `pre`, `code`, `a`, `button`, and other non-prose containers so only real prose markers become clickable citations.
- 2026-03-12: Fenced code block headers should only use the first token from the Markdown info string.
  - `marked` exposes the full fence info string, not just the language token.
  - The custom renderer now trims to the first non-whitespace token and escapes it before using it in the visible label or `language-*` class, which avoids titles/classes ballooning when extra fence metadata or malformed text appears.
- 2026-03-08: Established this file as the canonical handoff log for ongoing web-app
  state. Future agents should read it before UI-heavy work and update it after learning
  something that is not obvious from the code alone.
- 2026-03-09: Assistant streaming/pending UI now has an explicit two-phase placeholder
  model coordinated across `chat/app.js`, `chat/api.js`, `chat/components/ChatArea.js`,
  `chat/components/MessageTemplates.js`, and `chat/services/networkLogRenderer.js`.
  The phases are:
  - `requesting-key`: The session is actively redeeming tickets for a fresh access token.
  - `waiting-response`: The access token is ready and the app is waiting for reasoning or
    response output to begin.
- 2026-03-09: Pending copy is semantic, not purely cosmetic.
  - Show `Requesting ephemeral key` only when the session actually needs a new or renewed
    access token (`!getAccessToken(session)` or `isAccessExpired(session)`).
  - If the session already has a valid access token, start directly at `Waiting for response`.
  - If the session starts without access, flip to `Waiting for response` when key redemption
    succeeds, at the same boundary that produces the `Ephemeral access key granted` activity.
    Do not wait for the first streamed token, because some providers emit reasoning or answer
    tokens immediately and otherwise make key acquisition look slower than it was.
- 2026-03-09: `Response stream open` in the activity timeline intentionally means
  "HTTP/SSE stream established", not "visible output rendered". Keep this separate from the
  pending placeholder semantics in chat: the label should already be `Waiting for response`
  once access is granted, so the later stream-open event must not visually reset the shimmer.
- 2026-03-09: Avoid DOM replacement during pending-state phase changes.
  - Updating the standalone placeholder by replacing the whole node caused visible header
    flashes and restarted the shimmer.
  - `updateTypingIndicator()` now mutates the existing label in place and no-ops if the
    phase is unchanged.
  - The first real assistant message must replace the existing pending placeholder in place
    via `ChatArea.appendMessage()` rather than removing the placeholder and appending a new
    node, otherwise the header visibly repaints.
- 2026-03-09: Bottom-of-viewport spacing is easy to regress in the assistant pending flow.
  - The standalone placeholder and the streamed assistant message must reserve the same
    bottom footprint as a reasoning-only assistant message.
  - `typingWrapper` was trimmed to match the assistant wrapper, and the pending states now
    include the same invisible action-row spacer used by reasoning-only messages.
  - If you tweak pending copy/layout again, compare three cases at the bottom of the screen:
    `Requesting ephemeral key`, `Waiting for response`, and reasoning-trace-only streaming.
- 2026-03-09: Assistant toolbar buttons (copy/regenerate/fork) are intentionally hidden
  while a response is still in reasoning-only streaming and no actual output tokens/images
  exist yet.
  - The buttons are not reliably actionable during pure reasoning streaming anyway.
  - A placeholder row is kept in the layout to avoid a jump when the buttons appear once
    actual output content starts.
  - Any stream-time DOM insertion that adds text/images before final re-render must target
    the shared action-row anchor, not only the real toolbar row. Otherwise the placeholder
    stays above the new content and creates a temporary gap between the reasoning trace and
    the streaming answer until completion.
- 2026-03-09: Pending shimmer styling is intentionally distinct from the reasoning-trace
  shimmer.
  - Pending labels use a dimmer muted-gray shimmer so they read as pre-output status, not
    as actual reasoning content.
  - Both `Requesting ephemeral key` and `Waiting for response` share the same shimmer effect.
- 2026-03-09: Production build cache-busting matters for pending-state UI correctness.
  - JS entry bundles were already hash-versioned, but `index.html` also references shared
    local CSS/vendor assets that can otherwise remain stale in browser cache.
  - `scripts/build.mjs` now appends the current build hash as `?v=<hash>` to local
    `link[href]` and `script[src]` references in `dist/index.html` so fresh JS does not run
    against stale shared CSS.
  - If users report "the pending UI looks wrong only in one browser" after deploy, inspect
    the built `index.html` first and confirm the versioned asset refs are present.
- 2026-03-14: Android background-streaming support now lives at the transport seam in
  `chat/api.js`, not in the chat controller.
  - `oa-chat` still builds the OpenRouter request body and still parses SSE lines into
    reasoning/content/image/token updates.
  - On Android WebView only, `chat/services/androidNativeInferenceTransport.js` can hand the
    live HTTP/SSE call to native code and poll buffered raw SSE lines back into the existing
    parser.
  - This keeps pending/reasoning/content UI behavior aligned with web/desktop because the
    parser and message-update path remain in JS.
- 2026-03-14: Launcher resume matters for Android background streams.
  - The native transport alone is not enough if the Android shell force-reloads the page on
    launcher re-entry.
  - `MainActivity` now preserves the current page when a `singleTask` launcher intent has no
    deep-link URL, so the in-flight JS promise/state survive Home -> launcher reopen.
- 2026-09-05: The composition merge is source-only for existing Vercel apps.
  - `vercel.json` skips Git builds only when the commit message contains
    `[preserve-deployments]`. This release marker preserves existing deployment
    aliases while separately named downstream apps are deployed explicitly.
  - Ordinary later commits still build normally; no project settings or domains
    need changing. This does not change the chat runtime or ticket/account defaults.

### Approved UI motion pass (2026-09-14)

The approved motion studies now use the Transitions.dev recipes in `chat/styles.css`
and the presentation-only adapter `chat/ui/uiMotion.js`. Shared dialogs (Settings,
Memory, Account, model picker, Share, Import, security details and delete history),
zkAPI Welcome/balance/withdrawal, Settings/context menus, Quick Ask, tooltips,
activity details, memory folders, native proof/wallet disclosures, toasts, wallet
status text and the accepted payment-mode pill have matching motion. Production's
waiting-response shimmer remains unchanged. No transaction, sign-in, memory or
inference state is delayed by these animations.

Closing surfaces become logically hidden and inert immediately, then retain the
actual outgoing DOM for the CSS close duration. Rapid reopening cancels that
cleanup; modal rerenders are resolved to the current child when closing. Never
clone private content for animations. Replaced toasts relinquish their ID before
an incoming toast is mounted. Activity disclosures reuse an outgoing node when
reopened. Native details retain their own open state and keyboard behavior; direct
child CSS overrides prevent an open parent exposing closed nested disclosures.
Browsers without `::details-content` keep native disclosure behavior. Reduced-motion
preferences skip delayed cleanup and CSS movement.

Quick Ask animates its inner scroller so its measured outer position and viewport
height cap stay stable. Payment-mode pill movement follows runtime acceptance,
not the initial click; initial layout and resize place it without motion. Motion
helpers are owned by the UI layer, not imported as concrete components by app.js.
Commercial's separately deployed landing/billing adapter deliberately contains only
its used DOM utilities; the commercial build deploys those modules under /landing.

The private-balance help fixture must implement `classList.toggle`, native `hidden`,
and `inert`: `setDisclosure` now owns those states together. After changing shared
motion adapters, run the entire native zkAPI suite, including
`private-balance-help.test.mjs`, not only the wallet render tests. Vercel runs both
the core and native suites from the pinned commercial checkout.

## 2026-09-21: Inference silence and failure recovery

The commercial checkout's shared chat code now implements the fixes from the
[historical review](INFERENCE_RELIABILITY_REVIEW.md). See
[Inference reliability](INFERENCE_RELIABILITY.md) for deadlines, limits and tests.
Normal waiting/streaming UI is unchanged. A session-owned warning appears after
45 seconds without transport activity, clears on activity or termination, and
is restored correctly when navigating back to a still-silent request. Council
lanes own separate warnings. Heartbeats reset silence, but not output deadlines.

`inferenceError` is a separate persisted assistant-message field for interrupted
partial answers; it is rendered with escaped text and the existing regenerate
action. It is not included in model context. Keep partial text, reasoning and
images when failing or stopping; clear pending flags in both cases. Errors must
be saved to the originating session even if the user has navigated elsewhere.
The reasoning render optimization must fall back to full rendering when an
error notice is present. Stop remains ordinary cancellation, without an error.

The stream watchdog races fetch, body reads and callbacks because not every
relay honors AbortSignal. Cleanup must never await a potentially stuck cancel
promise. HTTP error-body reads own their reader so timeout can cancel/unlock it;
response cleanup also covers an onStreamOpen callback that never settles.
The parser requires completion evidence plus usable output; malformed/empty or
truncated streams now fail instead of silently finalizing. Stream failures and
permanent HTTP errors must not be retried automatically.

## 2026-09-19: Recover OpenRouter output-budget rejections before rotating access

- Normal browser streaming requests previously omitted `max_tokens` under the
  incorrect assumption that OpenRouter would fit output to the key's credits.
  A provider default (65,536 in the reported incident) can exceed the allowance
  even when a useful answer is affordable. Broad 402 detection then spent a
  fresh ticket without changing the rejected request.
- `services/inference/openRouterCreditRecovery.js` retries a rejected HTTP 402
  once on the same key with 90% of the explicitly reported affordable output,
  respecting smaller product caps. Body preparation runs once so composed
  products cannot overwrite the reduced cap. The user subsequently requested
  a 30,000-token default ceiling, applied as described below.
- Structured in-flight-budget errors wait for `Retry-After` (1s fallback), up to
  two retries. A requested wait over 30s surfaces rather than being shortened.
  Waits are abortable. No successful HTTP body or partial generation is replayed.
- Access rotation excludes positive affordability, account-wide credit limits,
  in-flight holds and unknown structured limit sources. Explicit key exhaustion
  and legacy generic credit errors retain the existing single refresh policy.
- Terminal activity errors now carry status and an allowlisted local credit
  code, not provider text. This explains why the earlier timeline said only
  `Request failed`: its privacy sanitizer discards strings, including the
  provider message. Prompts, keys and raw error bodies remain excluded.
- Coverage: browser streaming, including regeneration and Parallel/Council
  through the shared adapter. Native Android transport and non-streaming helper
  requests do not use this HTTP recovery wrapper. These remain follow-up work,
  alongside production monitoring of station balance and admission failures.
- Tests include the exact reported affordability rejection, repeated rejection,
  cancellation, provider scope, exhausted-key classification, composed budgets,
  and a production API streaming harness. No live credentials or ticket spending
  are needed. Changes prepared against commercial chat revision `a38e534`;
  deployment and live verification are separate from local validation.
- Validation: production build succeeds; 843 core and 200 native tests pass,
  including all 11 new regression tests. Six existing native streaming tests
  fail attempting to load live model tiers; the same six failures reproduce
  on unchanged `a38e534` in this environment. Independent final diff review
  approved the change with no actionable findings.

## 2026-09-19: Set a 30,000-token generation ceiling

- At the user's request, shared request-body preparation now caps output at
  exactly 30,000 tokens. This covers browser streams, strict completions and
  Android native request bodies. Input history is not truncated. Reasoning
  continues to count toward the provider's generation budget where applicable.
- Smaller caller limits (including 24-token titles), catalog output limits and
  composed billing limits win. Capture the caller limit, run billing policy on
  the original body, then apply the ceiling. The actual SDK skips affordability
  calculation when `max_tokens` is already set; applying the ceiling first
  would raise a $1 key's 18,000-token budget to 30,000. A regression test uses
  the real SDK adapter. The 402 recovery still reduces the result further if
  the key cannot afford the request.
- Fable 5.1's published standard rates checked on 2026-09-19 are $10/M input
  and $50/M output. At these rates 65,536 output tokens cost $3.2768 and 30,000
  cost $1.50, excluding input. Thus a fresh $5 key with a short input should
  cover 65,536 output tokens; the reported 46,897 affordability does not by
  itself establish why the first request failed. Its output value is $2.34485.
  Actual key limit/usage, request input and error metadata are needed to tell
  whether this was an input cost, issued-key cap, account balance or hold issue.
  Sources: https://openrouter.ai/anthropic/claude-fable-5.1 and
  https://platform.claude.com/docs/en/models/fable-5-1/overview.
- Validation after the ceiling change: 846 core tests and 203 native tests pass;
  the same six baseline native streaming failures remain. Production build
  succeeds and independent re-review approves the real SDK budget integration.
  The user confirmed the failed request's panel shows only HTTP 402 and generic
  `Request failed`, so the incident's actual key balance remains unverified.
## 2026-09-22: Smooth widen-button placement during sidebar motion

- The left-toolbar spacer stays mounted and animates its width and compensating margin with the sidebar's existing open/close timing. Previously `display: none/block` introduced a 40px jump in the opposite direction before the sidebar moved. Shared timing variables now live at the root so both elements use the same curve.
- Overlay layouts retain a fixed 36px spacer; reduced motion disables both sidebar and spacer transitions. Endpoint positions and the fixed sidebar toggle remain unchanged.

## 2026-09-22: Wait for the session transaction before reporting access ready

- `saveSession` now resolves and broadcasts `sessions-updated` only after the IndexedDB transaction completes. A successful `put` request alone can still be rolled back. Transaction errors and aborts reject the save, including an abort after put success.
- Access acquisition already awaits this save, so inference cannot advance through that path before the credential record commits. Verification requirements, ticket redemption, and server storage are unchanged.
- Three mocked lifecycle regressions fail against the old implementation and pass with the commit barrier. They prove ordering and serialization of the key with its proof, not browser reload recovery. All 893 core and 312 zkAPI tests and the commercial production build pass; independent review approved the source change.
- The user's report of a missing key after a prolonged response wait has not been reproduced. This narrow race is a confirmed persistence defect, not a confirmed complete explanation of that incident. Reload still cannot resume an existing provider stream; this change does not refund redeemed tickets or recover credentials whose response never reached the browser.

### 2026-09-23 — host sign-in presentation

The account modal can use `signIn.renderEntry` for its signed-out username view,
including after logout. The commercial host shares its landing card there and
adapts its colors to the chat theme. Core still owns authentication, recovery,
focus and dismissal guards. The wallet button selects zkAPI in the current chat
through `changePaymentMode`, closing the sign-in focus trap before funding opens.
It does not navigate to the landing page or reload the transcript. Busy authentication,
recovery and repeated clicks cannot start an overlapping switch; a rejected switch
restores the sign-in dialog with the runtime's error. The display callback receives
only the fields documented in `EXTENSIONS.md`; no credential or inference state.
Focused regressions cover logout, recovery bypass, host data boundaries, disabled
controls, and the existing authentication handlers.

### 2026-09-23 — Google popup completion race

Chat now listens for the OAuth result before navigating the popup and keeps the
origin/source/type-checked listener alive for 1.5 seconds after observing closure.
This matches the landing page's protection against a queued completion arriving
after the close poll. Unreadable popup state is not treated as cancellation. Real
closure without completion reports that the window closed before sign-in finished;
provider errors, invalid tokens, and the five-minute timeout still fail closed.
`test/services/oauthPopup.test.js` covers the race, immediate callbacks, transient
closure, unreadable state, forged messages, errors, and timer/listener cleanup.
## 2026-09-25: Deleted local chat reload does not become a share lookup

- A tab can retain `?s=...` after its chat is deleted elsewhere. Because local and shared links use the same parameter, a local miss previously fell through to downloading a share and could show a misleading share error.
- Locally visited chats now carry `oaLocalSessionId` in that tab's `history.state`. On reload, if that exact chat is missing from IndexedDB, clear only `s` and the marker, preserve other URL/state fields, and show the neutral notice “This chat is no longer saved in this browser.” No share lookup or upload is made.
- Existing local URLs acquire the marker even when initial selection makes `switchSession` a no-op. New Chat clears it. This is navigation metadata, not a persisted deletion log; it contains no chat text or credentials and is not synced.
- External/legacy links without a matching marker retain share import behavior. This cannot retroactively distinguish an unmarked, already-deleted local URL from a real legacy share link. Storage failures still propagate instead of being mislabeled as missing chats.
- Regression tests cover deletion/reload, local startup, clearing selection, external/legacy links, unrelated markers, and unavailable IndexedDB.

### 2026-09-25 — Optional isolated localized checkout (commercial integration)

Commercial ticket purchasing has a new optional checkout site outside the chat
origin (`oa-commercial/docs/LOCALIZED_CHECKOUT.md`). Never include its Stripe.js
entry in chat's artifact: a path on the same host does not isolate local browser
storage. Catalog amounts stay explicitly labeled in their integration currency;
the separate purchase page uses Stripe's formatted localized Session amounts.
Billing history supports verified presentment currency without changing the
USD entitlement ledger. The backend creation flag stays off pending a separate
checkout deployment and real sandbox-session checks. Independent review approved
the disabled local implementation after configured-startup and Stripe CSP fixes.


## 2026-09-30: Adversarial withdrawal safeguards and confirmation

- MetaMask now shares the mandatory fee-readiness gate with Send ETH, including
  SDK checks before settlement/server clearance and revalidation of the reviewed
  account, chain and reserve. Existing submitted transactions retain recovery.
- Browser wallet mutations fail closed without Web Locks. Node tests explicitly
  preload a test-only lock implementation; this must never ship as a fallback.
- Escape rejects unfinished leases/journals before wallet interaction and checks
  again inside the preparation lock. The form explains the restriction and has
  Update chat balance. A settled escape avoids server settlement. **Offline escape
  with an unfinished key remains a protocol limitation**, not a repaired path.
- Continue opens the requested warning with Continue/Cancel. If fee polling fails
  or funds become insufficient there, review returns to the actionable fee form.
- Payment history has a top back arrow; top-up uses one Send amount line; copied
  addresses no longer acquire a container ring (keyboard focus stays visible).
- See [payments](ZKAPI_PAYMENTS.md) for scope and remaining recovery limitation.


## 2026-09-30: Withdrawal fee review and strict payment-mode isolation

- Send ETH withdrawal review now has one fee panel: conservative reserve,
  available ETH and the additional amount/address only when needed. Deposit
  receipts and public ETH return controls no longer clutter Withdraw. The
  two close methods explain server approval versus a delayed two-transaction escape.
- `WithdrawalFees.js` owns scoped, read-only budget polling and rejects late
  responses after close, signer/mode changes or note replacement. Checks happen
  before private access settlement and server clearance; increased fees require
  another explicit click. The provider bounds signed withdrawal fee liability.
- The reserve uses the SDK transaction gas ceiling because exact proof calldata
  does not exist before withdrawal preparation. It is conservative, not an exact
  fee; this limitation and the later escape fee are disclosed. MetaMask's fee
  confirmation remains wallet-owned. See [payments](ZKAPI_PAYMENTS.md).
- `createPaymentModeUi` gates saved and late dialog opens on the active zkAPI
  mode. Moving to OA hides the dialog without canceling any authorized transaction
  or clearing the SDK journal. An old same-tab marker cannot reopen over OA.

## 2026-09-30: Google handoff and external sign-in completion

- Removed `maybeAutoUnlock` and its idle/timer startup scheduling. A remembered
  username must not independently start a passkey ceremony during the landing
  page's Google completion handoff. Explicit username login and the Google
  encryption-passkey setup/unlock steps remain in AccountModal.
- An open login dialog closes when authentication and the account wallet scope
  become ready outside its own handler. Registration, recovery and OAuth handlers
  retain ownership of completion/Welcome routing; already signed-in Account
  settings remain open during ordinary updates.
- A busy OAuth completion now reports a sign-in error without clearing the other
  operation's busy state. A null completion cannot silently fall back to login
  without an error; existing specific service errors are preserved.
- Google key unlock (including deferred sync recovery), locally restored Google
  login and new account registration broadcast the existing account-login-complete
  event after the current verified account scope is ready. The payload contains
  only the account ID. Other tabs reconcile saved state using their existing
  listener; focus/send reconciliation remains the fallback.
- Regression coverage: `accountSignInCompletion.test.js` and
  `accountCompletionBroadcast.test.js`. Real Google and passkey prompts still
  require the staging browser acceptance test after this patch is integrated.


## 2026-09-30: Withdrawal dismissal and quiet recovery

- A blocked send no longer opens withdrawal recovery repeatedly. It stays blocked
  with an explanatory message pointing to Balance details. Explicit balance-panel
  actions still open recovery, and OA/zkAPI mode isolation remains enforced.
- A reserved mutual close cannot restore spendability by clearing browser state.
  The UI now discloses this before approval and labels dismissal Close. Only an
  SDK-confirmed cancellable escape offers Cancel. Existing stranded balances need
  their fee funded to finish (or the existing recovery options).
- Removed the misleading withdrawing readiness pill, old-key success history, and
  old deposit fee from the current fee-address explanation. Private expiry help
  uses the same OA help class in panel and dialog.

## 2026-09-30: Compact withdrawal fee review

- Removed the reserve disclosure and funded-state refresh button; fee polling and
  pre-submit validation remain. Shortfalls and failed reads keep explicit retry.
- Fee data failures retry one validated block/history pair, then pause neutrally.
  Successful refresh clears only the marked fee-read outcome, fixing the stale
  red warning alongside a subsequently funded quote. No automatic transaction retry.
- Removed Set aside from the withdrawal dialog, including its click handler:
  the SDK park guard does not atomically cover all ambiguous-history cases or
  validate the identity shown by a stale tab. Close still preserves recovery.
  Existing parked records stay accessible. Shared progress markers are unchanged.

## 2026-09-30: Withdrawal confirmation and reload status

- Fresh MetaMask and Send ETH withdrawals now open a final confirmation before
  settlement or server approval. The warning explains irreversibility even when
  a later MetaMask prompt is rejected. Going back has no wallet side effects.
- Confirmation is tied to note, balance, method and destination, and is consumed
  once. Send ETH requires a valid destination before review or submission; fee
  readiness is rechecked at confirmation and by the existing provider preflight.
- Restored withdrawals say Checking saved withdrawal while SDK initialization
  reconciles chain state. Actions stay disabled; the header X is hidden, while
  Close preserves the saved work. Completion requires a new explicit click.
- A close/reopen invalidates any action previously queued behind startup, even
  when the new dialog is open by the time initialization resolves. No SDK recovery
  or reconciliation gates were bypassed to shorten the wait.

## 2026-09-30: Exclusive help and stable withdrawal fee review

- zkAPI billing/expiry help now shares OA's exclusive System Panel controller.
  Modal help has scoped outside-click/Escape listeners with cleanup on rerender
  and close. Explanations omit duplicate headings; main dialog titles remain.
- Withdrawal amount and irreversible-close warning appear together. Fee data
  preloads from Balance details, with stable rows on direct entry. Add ETH opens
  transfer instructions only on request; fresh fee readiness still gates submit.
- Settlement action says Pause update and uses theme colors; it still aborts only
  waiting, preserving SDK recovery. Refresh feedback is Balance updated.
- Leaving the withdrawal form invalidates any pending submission intent. A late
  fee response may refresh the cache but cannot start a cancelled withdrawal,
  even if the user has already reopened the form.

## 2026-09-30: Balance status without pills

The private-balance side panel and dialog omit ready/expired/claimed pills.
Expiry and claim information remain in their existing text; clock updates still
reveal the expired-balance notice. Problems retain readable labels: a triangle
marks attention, while an octagon with a cross marks failures in balance errors,
transaction steps and error outcomes. These SVGs are decorative and use theme
colors. Loading spinners and normal OA access-key controls are unchanged.

## 2026-10-01: Private balance polish — no amount flash, ETH-marked QR, compact signer switch

- **The amount no longer flashes "5.00" → "5" on open.** The suggested deposit
  was written with `toFixed(2)` while a quoted intent writes `usdAmount` with
  `formatDecimal` (no trailing zeros), so the field repainted when the quote
  arrived. `formatSuggestedDeposit()` in `services/depositAmount.mjs` writes the
  suggestion the quote's way; WalletMethodControls, AccountModal and
  WelcomePanel all use it. vm-context tests that inject WalletMethodControls'
  globals must pass `formatSuggestedDeposit` too.
- **The payment QR carries the ETH mark.** `FundingPaymentQr` now encodes at
  error correction H (was M) and draws a white plate (`data-qr-logo`, ~22% of
  the width, ~5% of the area) with the ETH glyph in the centre. The test
  rasteriser clears the plate and paints the glyph's box solid dark, so a
  passing decode proves the code survives the occlusion. Caption: "Scan with
  your phone's wallet".
- **Signer switch matches Settings.** `.zkapi-segmented` is an inline two-column
  grid sized to its labels (2px track, 8px/6px radii, 26px segments) instead of
  a full-width 32px bar; hover changes the label colour only (the hover fill made
  both halves look selected). The address option is labelled "Ethereum wallet".
  The sliding pill and `data-from` mechanics are unchanged.

## 2026-10-01: Ethereum wallet funding as transfer details; quiet waiting line; deposit success

- **Rows instead of a QR-and-heading block.** `renderFundingAccount` (quoted and
  loading states) draws `.zkapi-transfer`: Deposit · Network fee "up to $X" (its
  ⓘ opens the fee note) · Send / Still to send / Received (copy ETH amount) ·
  Your address (whole address, ends bold, copy) · Network (its icon opens the
  QR). The fee note and QR use the same accordion/state path as the other rows
  (`fundingFeeOpen`, `fundingQrOpen`, cleared by `stopFundingFlow`). The
  Transaction breakdown row is no longer shown in the funding view.
- **One slot at the bottom.** While waiting it is a quiet line (`.zkapi-funding-wait`):
  "Waiting for your ETH · usually under a minute", "Received A ETH · send B more",
  "Network fee went up · amount updated", "Checking your deposit address…". When
  enough has arrived it is the Deposit button (`data-funding-next`); funded but
  with a stale quote it is a disabled "Updating network fee…" button with no
  `data-funding-next`. No dead, unexplained Deposit button.
- **The shown total holds still.** `owner.fundingShownTotal` keeps the total (and
  the QR amount) while it still covers deposit + today's required fee; it changes
  only when it would fall short (`fundingFeeUpAt` drives the notice for 6 s).
  Deposit authorization is unchanged: it still needs `flow.ready` and a fresh quote.
- **Fee hint.** Under the amount, Ethereum wallet only, before any ETH arrives,
  when the fee reserve is over 25% of the deposit.
- **Success.** After a deposit confirms, the balance view first shows one
  confirmation ("$X added to your private balance", the leftover fee at the
  funding address when it would not read $0.00, Start chatting / View balance).
  The leftover is read once with `addressFundingWallet.getStatus()` in
  `recordDepositConfirmation`, since the funding poll stops with the deposit.
  Closing the dialog clears the outcome, so it shows once.

## 2026-10-01: Private balance round 3 — calm loading, lighter Return ETH, withdraw as a send form

- **Loading without the jolt.** While the fee is estimated, the transfer rows
  hold `.zkapi-skel` placeholders (with visually hidden "Estimating…"/"Loading"
  text). When the first quote lands, `owner.fundingRevealAt` marks the moment and
  the rows fade in. Because the dialog re-renders with innerHTML, the animation
  carries `--zkapi-reveal-delay:-<age>ms` so a re-render continues it instead of
  replaying it (`revealAttrs`, 600 ms window). The network-fee hint is wrapped in
  `.zkapi-fee-hint-wrap` and opens (grid rows 0fr→1fr) via `owner.fundingFeeHintAt`;
  while the amount is being edited the last hint stays (`fundingLastHintUsd`).
- **Return ETH (Send ETH route) is one sentence, the address field with Paste,
  a "Return all" button and a quiet "Return part of it" link** that opens the
  amount field in place (`owner.fundingReturnPartial`, `t-acc`, labels
  cross-fade with `.zkapi-swap-text`). Copy no longer says the ETH "isn't part
  of your private balance"; it keeps the warning that only this browser can
  move it. Blank amount still means "all". The token route keeps its fields.
- **Withdraw is a wallet-style send form.** Amount; To (one field with Paste,
  `data-funding-withdrawal-paste`, or "Your MetaMask account"); one network-fee
  row from `renderWithdrawalFeeLine()` that says who pays it, or "Add X ETH to
  your deposit address" with "Show deposit address" (same
  `data-withdrawal-fee-*` controls and `.zkapi-fee-topup` motion); Continue /
  Cancel; and the escape hatch as a quiet link (`#zkapi-withdraw-mode-toggle`)
  instead of radios. The review is rows (You withdraw / To / Network fee / You
  receive) with "Withdraw $X" and Back. A saved (prepared) withdrawal keeps the
  full `renderWithdrawalFees()` receipt.

## 2026-10-07: Council model selection uses pinned models

- Council review dropdowns and the Council keyboard picker offer only available
  pinned models. Primary/secondary selection, inference and wallet flows are
  unchanged. An existing unpinned selection is shown as disabled `(current)` in
  the dropdown, preserving the actual session model until an explicit change.
- Pin updates refresh the settings controls as well as the searchable picker.
  No available pins means no new selectable Council model, not a full-catalog
  fallback. See [Parallel and Council](PARALLEL_COUNCIL.md).

## 2026-10-08: Phone scrolling and model picker

- Touch opening focuses the model dialog, not the search input; touch closing
  returns to the picker button, not the editable composer. This supersedes the
  older unconditional-autofocus notes. Desktop/hardware-keyboard opening retains
  search focus and returns to the composer. Cmd/Ctrl+K/J/L pass explicit focus
  intent even after pointer input cleared the focus-ring modality attribute.
  Delayed focus and search work cannot run after a close/reopen.
- Phone/coarse-pointer picker uses a larger, viewport-bounded scrolling area,
  44px row/close targets, 16px search text and scroll containment. Its visible
  viewport uses the existing responsive-composer CSS variables, so the search
  header stays reachable when a keyboard reduces available height.
- Picker opening still recomputes prices and selection (OA/zkAPI pricing can
  change without the catalog version changing), but skips replacing identical
  list markup. Do not cache solely on `getRenderSignature()`.
- On phones the toolbar avoids geometry reads for the desktop-only floating
  layout. Message navigation coalesces scroll bursts per animation frame, uses
  linear ID lookup and changes only indicators whose state changed.
- Scope, reproduction and verification: [Phone scrolling](PHONE_SCROLLING.md).
  These are local UI changes; real iPhone Home Screen scroll/keyboard behavior
  must still be checked before claiming the user's lag is resolved.

## 2026-10-08: Stop idle UI work and recover interrupted scrolling

- Single and Council reasoning reveal timers now stop once the displayed text
  catches up, retaining the current text and thinking indicator. The next
  buffered update restarts the timer; same-length corrections still render once.
  Detached single-reasoning elements also stop the timer rather than polling.
  Settling the final trace and stored message content are unchanged.
- Scroll-button fades are reversible and own one hide timer per button. The
  hidden selector now overrides the component's display style, removing an
  invisible button from the layout/tab order. The click wait ends on user
  interruption, chat change, element removal, reaching bottom or 15 100ms checks;
  no infinite polling or permanently suppressed button after an interrupted jump.
- Long-history search yields between batches and drops obsolete database
  responses before sorting. See [Sidebar search](SIDEBAR_SEARCH.md).
- Verification and measured before/after: [Interaction performance](INTERACTION_PERFORMANCE.md).
  This work remains local with the phone picker changes, pending staging/device
  validation. Login, storage format, wallets, payments and inference transport
  are untouched.

### Phone keyboard / shared motion follow-up (2026-10-08)

See [PHONE_SCROLLING.md](PHONE_SCROLLING.md). No HTML composer autofocus on load;
startup and async send/regenerate completion use phone-aware automatic focus.
User-triggered focus remains available. Phone prompt anchoring measures the
usable space above the fixed composer and can move the top of a tall prompt
out of view to show the reply; desktop anchor semantics remain unchanged.
`responsiveComposer` coalesces viewport writes and cancels pending work on cleanup.
Shared `showSurface` calls must not replay entrance animation on a refresh or
snap to the starting scale on rapid reopen; close still makes controls inert
immediately. Disclosure observation visits only added subtrees (including a
root details), never the entire parent transcript on streamed insertions.

### Compact composer wrapping (2026-10-08)

Compact cards hide the keyboard shortcut, so ordinary input no longer reserves
its 150px/64px right padding. This applies below 560px of actual card width,
including narrow desktop columns. Pending rewrite controls still reserve their
visible space through the existing more-specific selector. Browser regression
fixture and evidence: [PHONE_SCROLLING.md](PHONE_SCROLLING.md).
Changing compact state also invokes ChatInput's existing autosizer after the
CSS state update, so restoring desktop hint padding cannot clip a saved draft.
Height-only ResizeObserver notifications do not retrigger this callback.

## Council, Settings, and host ticket progress release (2026-10-08)

Integrated Council image/quiet/error states and Settings disclosures on top of the
phone focus, scrolling, motion, and compact-composer wrapping fixes. See
PARALLEL_COUNCIL.md and MEMORY_MODE.md. Settings populates and positions before
showSurface runs. Edited prompts no longer flex-shrink against their manual height.
The optional host tickets.subscribeRedemption interface emits aggregate progress
and completion only; it never exposes codes, ticket material, credentials, or
account identifiers. Paid preparation continues to own its existing status and
deferred wallet-publication path.

## 2026-10-09: Spent keys arrive as 403; reasoning read from reasoning_details

OpenRouter now reports a spent per-key limit as HTTP 403 with the body
`{"error":{"message":"Key limit exceeded (total limit). Manage it using
https://openrouter.ai/…","code":403}}` and no `metadata`, where it used to send
402 with `limit_source: "openrouter_key_limit"`. `isAccessCreditExhaustedError`
now accepts a 403 whose retained original message says "Key limit exceeded"
(`isKeyLimitExceededResponse` in `openRouterCreditRecovery.js`), so the send
loop, Council lanes and quick ask request a new key once, as they did on 402.
Every other 403 (moderation, permissions) keeps the key: a refresh spends a
ticket. The error code for that shape is `INFERENCE_KEY_CREDITS`, and the
"try again" credit copy covers it when the refresh itself fails.

Reasoning: the stream parser read only `delta.reasoning` (plus the
Responses-style events). It now also reads the delta's structured
`reasoning_details` (`reasoning.text` text, `reasoning.summary` summary;
`reasoningTextFromDetails` in `reasoningParser.js`) when the string is absent, so
a chunk carrying both is not counted twice. A `reasoning.encrypted` entry means
the provider reasoned but withheld the words; the stream result reports it as
`reasoningWithheld: true` and nothing is drawn for it. Council's non-streaming
`extractReasoning` reads the same details. Tests:
`test/services/reasoningDetails.test.js`, `test/zkapi/inference-reliability.test.cjs`,
`test/application/accessController.test.js`, `test/services/openRouterCreditRecovery.test.js`.

## 2026-10-09 — Reasoning not shared by the provider

When a stream carries only `reasoning.encrypted` details before any content, `api.js` calls `onReasoningChunk('', { withheld: true })` once. The send loops set `streamingMessage.reasoningWithheld`, start the reasoning timer, and move the pending indicator to the `thinking` phase ("Thinking..."; `normalizePendingPhase` passes it through in both domain modules, and the zkAPI presentation has a matching entry). The first content chunk sets `reasoningDuration`. `buildReasoningTrace(..., { withheld: true })` with no words renders the header alone: "Thought for 12s · not shared by the provider", no chevron, no body, not a button (`.reasoning-trace-withheld`). Words always win over the flag.

## 2026-10-09: Phone panels and menus (Safari + Home Screen)

- `ui/phoneAppLayout.js` owns the presentation scope: viewport under 768px,
  physical screen short side under 768px, touch support and a coarse pointer.
  Both phone Safari and the Home Screen app qualify. Laptop browser windows,
  large tablet layouts, Electron and `app:` pages retain their released layout. The prelude
  sets `data-phone-app-panels`; changes to the width/pointer media query update
  it without polling. Wide phone landscape keeps the existing wide layout.
- Only in that scope, opening history dismisses System Panel and vice versa.
  Automatic dismissal uses `persist: false`, so it does not alter synced panel
  preferences. Local `phoneVisibilityIntent` wins over a late initial preference
  read or a delayed save notification, even if System Panel was initially hidden.
  Returning from a wide layout reconciles two open rails, keeping history.
- Settings anchors to `#input-card`, matching its edges and using at most 70%
  of the visible viewport. Existing fold/glide helpers keep working. Laptop and
  Electron use the released 340px/button-based placement.
- In the same scope, the model list sizes to its rows (up to 55dvh/420px), with
  the dialog anchored at the top so filtering does not move the search field.
  Right-panel motion animates transform only; solid segment controls drop their
  blur. Reduced-motion overrides still disable the transition.
- Host `oa-commercial/src/chat/phoneAppPanels.css` adds guarded key-row layout,
  headings, timeline wrapping, hit areas and the 44px account row. The original
  host `phonePanels.css` is unchanged. Long station names wrap within a bounded
  value column rather than overflow.
- Tests: `test/ui/phoneAppLayout.test.js` and
  `test/components/phoneOverlays.test.js` cover scope, geometry, media changes,
  delayed preferences and rotation. See [PHONE_SCROLLING.md](PHONE_SCROLLING.md)
  for the browser fixture and real-device limitations. This is local preparation;
  no production or staging deployment is implied by these changes.


## 2026-10-10: Sources disclosure follows the right response

Sources cards now use the shared Transitions.dev accordion (grid height, opacity,
blur and chevron), in both directions. Closed links are inert and aria-hidden;
closing with a card focused returns focus to the Sources button without scrolling.
Inline citation links use the same opening path and independently center their
card horizontally. Reduced motion disables the disclosure and scroll animation.

`ui/sourceReveal.js` follows the animated edge for older responses, revealing the
cards above the composer without skipping later answers. Opening the bottommost
response follows the effective transcript bottom, excluding a temporary prompt
spacer; closing stays bottom-anchored only if the reader was already there. A later
user turn or lower visible Parallel lane/synthesis prevents the bottom follow.
The scroll-to-bottom pill stays out of the way during motion and is reevaluated
at completion/cancellation. Scroll targets are recomputed while the CSS height
changes; measuring only once stops short against the collapsed scroll height.
Owned animation frames stop on gestures, chat changes and detached panels, so
native compositor frames cannot move a newly selected chat. Core behavioral
checks are in `test/ui/sourceReveal.test.js` and `test/components/citationDisclosure.test.js`;
local browser fixtures also cover phone layouts, both animation directions and
Parallel ordering. No live inference, accounts or wallet data are needed.

Product clarification: source cards must stay inline **below** the answer and
its Sources row on desktop as well as phones. The temporary desktop popover
was removed because placing cards above the trigger and preventing page scroll
was the wrong interaction. Preserve smooth bottom follow on the latest response
and local reveal for older responses. A web page cannot reposition the user's
mouse cursor; do not substitute an above-trigger popup to promise a stationary
click target while the page scrolls.

## 2026-10-11: First-use scrub charge is reported with the result

Local fix, December 4, 2026. When another device has already spent the first
ticket, the Scrubber now requests its key with the next ticket in the same
wallet. This also covers a restore that needs a fresh key. Only successful
issuance triggers the one-ticket notice. An ordinary validation failure ends
acquisition. A wallet that runs out reports the usual shortage.

The confidential key behind the Scrubber costs one ticket, charged when the key
is issued, before the scrub itself runs. The composer used to announce it at
that moment with a second toast (`showToast`, which replaces the current
toast), so the loading spinner disappeared mid-scrub and the rewrite looked
finished. The loading toast now stays untouched for the whole scrub; the charge
is kept and reported on the completion toast instead ("PII removed · 1 ticket
used", "No PII detected · 1 ticket used"). Scrubs on an already valid key stay
silent about tickets. `#app-toast` is also sized `width: max-content`: centred
with `left: 50%` and a translate, its auto width shrank to the right half of the
viewport, so phone toasts wrapped at roughly half the width the `max-width`
rule allows. Covered by `test/components/chatInputFeatures.test.js`.

## 2026-10-13 — preserve queued events at the completion-tail deadline

The five-second stream tail must not cancel a reader while a line handler awaits
usage/accounting or rendering. That discards unread transport chunks and can hide
a provider error or lose final usage/cost/citations. Tail expiry now races only a
read. A queued read wins the tie with an expired tail; queued events drain before
an idle read closes the stream. Native polling likewise drains its event queue
before ending the tail. Required accounting and message saves remain awaited.

Each read consults the current tail promise. Resumed output disarms and replaces
an expired tail and clears the obsolete finish reason, so EOF after an incomplete
continuation fails closed. A new finish arms a fresh deadline; `[DONE]` remains
immediate. Stop still aborts pending reads and callbacks. No UI, ticket, telemetry,
or production configuration changes are part of this repair.

Regression coverage: `test/zkapi/inference-tail.test.cjs` includes delayed callback
queues with provider errors, authoritative usage/cost and citations; output after
an already-expired tail; truncated continuation; Stop; zero-clock/reset behavior;
and native queue handling. These are synthetic source tests, not a packaged-app
or live-provider release approval. Sentry remains outside this branch.

## 2026-10-13: Independent new-chat send ownership

- New-chat submissions use unique in-memory map keys. Duplicate prevention is
  still scoped to the empty composer's navigation generation until creation
  binds the submission to its session ID. A background first response no longer
  reserves every later New Chat through a shared `__new_chat__` sentinel.
- `getPendingSend` matches uncreated work only to its own empty composer; null
  session IDs alone are not ownership. Created work remains discoverable by its
  session, including when revisiting it, so duplicate sends and Stop stay local.
- New Chat captures its departing submission before advancing navigation and
  respects the existing runtime cancellation policy (OA ticket streams continue;
  zkAPI retirement still cancels/drains via its runtime). Completion cleanup
  removes only its own map entry; ticket and account locks are unchanged.
- Abandoned session creation returns without inference. Never fall back to the
  visible currentSessionId after an asynchronous creation: navigation may have
  selected an unrelated conversation while preferences/storage were pending.
- Regression coverage exercises rapid A/B/C creation, duplicate clicks, Stop
  isolation, late cleanup, abandoned creation, runtime retirement, and overlapping
  redemption through separate ticket stores with one or two available tickets.
- Release check: start long A, New Chat -> B -> Send before A ends; confirm both
  transcript ownership and independent Stop. Repeat before A has an ID and during
  final persistence; switch back, reload, and confirm both histories. Repeat from
  separate browser tabs and check ticket balances. Keep zkAPI's settlement gate.

## Staging-only request timing (2026-10-15)

Controlled test instrumentation is isolated on the experiment branch. Its source
and revisions must not enter production, even disabled. See
[STAGING_REQUEST_TIMING.md](STAGING_REQUEST_TIMING.md) for semantics, limitations,
opt-in boundaries and experiment-free UI baselines. No live collection is implied.

## October 17, 2026 — withdrawal fees paid from the payout

The sponsored withdrawal choice now bypasses the ordinary ETH balance/top-up
check and shows the fee and net payout in the existing review. Quotes bind the
balance, destination, signing account and mode; changes require another review.
The revision-4 SDK preserves the exact approved gas and total fee caps through
replacement and resume. Contract recipients' possible payout-credit surcharge
is included in the disclosed net. Saved sponsored withdrawals continue to their
`payout` address, not their intermediate contract destination, and can recheck
a changed fee before continuing. Old versions without sponsorship retain their
ordinary wallet-funded withdrawal. See the October 17 addendum in
[ZKAPI_VERSIONING.md](ZKAPI_VERSIONING.md).

The revision-4 SDK additionally rechecks the exact prepared operation and
statement under the wallet lock for sponsored resume and background replay.
The host now carries `prepared_withdrawal.operation_id` through continuation;
a concurrent replacement or concession change returns to review before send.

## October 18, 2026 — withdrawal fee estimates can change

Sponsored withdrawals no longer treat the displayed network-fee estimate as
an exact approval cap. Live fee reads and relay gas adjustments may increase
between the quote and signing, which previously caused repeated
`gasless_cost_above_cap` refusals. The form and review now describe the network
fee and net payout as estimates that can change before signing.

The host passes the existing pinned deployment limit as `maxCostWei`, plus
the flat fee and worst-case credit reserve as `maxTotalFeeWei`. This preserves
contract policy limits, uneconomic-withdrawal checks, and note/destination/
signature validation. Continuing an older prepared withdrawal supplies those
explicit limits again, replacing its stale quote caps without discarding its
journal or requiring another estimate. The SDK's optional explicit-cap API and
CLI approval behavior are unchanged. This supersedes the exact-quote approval
description in the October 17 entry above.
## Still-working elapsed clock — 2026-10-18

The stalled-answer line now reads `Still working · Ns` after one second, measured from the last answer output, for single replies and Parallel lanes. Its counter is aria-hidden and the static status remains accessible. The existing runtime display registry owns the single-reply timestamp, so session restoration preserves elapsed time without changing Stop/disposal ownership. Parallel keeps the timestamp on its live lane state; no additional persistence operation or network telemetry is added. A shared DOM clock stops when no lines remain. Flat and bubble spacing follows the answer text edge. Rounded reasoning labels and the model → reasoning → answer order are preserved.

Parallel restoration also reapplies active stalled lanes from the controller’s runtime registry after rendering saved messages. This covers simultaneous quiet lanes whose last persisted snapshots predate the stall. Entries are scoped per invocation, filtered by session/abort signal, and discarded on settlement. Both dynamic and restored lane lines use `role="status"`.
## October 22, 2026 — sidebar hover cards for every title

The sidebar title/activity-time hover card now appears for fully visible titles
as well as clipped ones. The existing 500ms delay, pointer-only eligibility,
rename/menu suppression, and dismissal on scroll, headings, gaps, or pointer
exit are unchanged. This is a display-only change; no chat storage or account
behavior changes.

The Account footer separator is always visible using the existing border color
token, including empty/short histories and when scrolled to the bottom. It no
longer depends on `has-more-below`. Footer placement and spacing are unchanged.

## Staging tier-aware ticket access (2026-11-04)

See [TICKET_TIER_ACCESS.md](TICKET_TIER_ACCESS.md). No picker/UI change. Fresh full-price keys on an uncovered upgrade; reuse equal/cheaper access and retained purchases, with cross-tab locking and verifier retirement. Activation is staging-only and requires the corresponding org/station policy rollout. Do not promote this staging source wholesale to production.

### Local PDF text for chat attachments

The web client keeps the original PDF and, for new uploads, its readable text in the same local message. Ordinary questions send the page-labelled text. A question referring to figures, tables, layout or other visual details sends the original through the existing PDF route. Quick Ask uses its selected passage for that decision. Routing uses the user's wording before attachment text or Memory is appended.

PDF.js runs on-device. An unreadable or sparsely labelled page, an image-dominant page, invisible OCR text, or an extraction limit falls back to the whole original. Text still counts toward the model's context limit. Older messages derive text when used, with a small per-session in-memory cache. Shares carry the original and recipients derive their own text. The attachment preview always uses the saved original.

The self-hosted Mozilla PDF.js legacy browser and worker modules in `chat/vendor/pdfjs-6.5.438/` come from the Apache-2.0 `pdfjs-dist@6.5.438` npm distribution. The shipped license is alongside them. The browser regression fixture is `test-browser/pdf-attachments.html`.

Sending a PDF moves the text and attachment out of the composer and into a temporary prompt bubble immediately, including before the first chat is created. Follow-ups in a rendered PDF chat use the same immediate bubble. The saved attachment row identifies its session before the history read, including after reopening a chat. File and context validation still finish before inference. The reply area uses the normal pending label as soon as the prompt appears. A fresh ticket session shows “Requesting ephemeral key” through local PDF preparation and key acquisition. A session with ready access shows “Waiting for response”. A rejected or stopped send restores the draft to its own chat, preserving additional text and files entered during preparation. The browser gives the saved message the same ID after preflight succeeds. Stopping or failing preflight removes the temporary bubble and leaves the draft and attachments available. The browser regression is `test-faults/pdf-send-preview.mjs`.

### Apple sign-in on staging web

The landing and chat accept an Apple completion on the registered staging web origin.
Apple identity and the encrypted wallet are separate steps. The account service uses
the authenticated account ID to select the wallet, even if an Apple account is
already open in the browser. An Apple account can lack email. Its OA account ID
provides a local passkey label in that case. Google keeps its existing email checks.

## 2026-12-08 · Canceling browser sign-in

Google and Apple handoffs keep a new identity provisional until its passkey succeeds.
Dismissing the passkey or canceling the dialog releases that attempt. A previously
saved identity stays on the device and requires authentication again after a switch.
The regression in `test/services/googleAccountSwitch.test.js` cancels at the native
credential boundary and completes a new username registration in the same session.


A tab now holds a browser-managed Web Lock during a provisional OAuth passkey
prompt. A fresh tab can revoke the abandoned session after the original tab
closes. An open tab retains ownership even when a second one opens the sign-in
form. The commercial signup regression G10 exercises both paths in Chromium.
