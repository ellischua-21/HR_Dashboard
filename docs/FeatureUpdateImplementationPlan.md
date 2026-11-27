# Saved signatures and attendance updates — implementation instructions

Prepared 11/27/2026. Implementation and verification status are recorded in
[`docs/qa/2026-11-27/FeatureUpdateVerification.md`](qa/2026-11-27/FeatureUpdateVerification.md).
The current website is being deployed. Preserve existing live data and signed
documents. General manual QA is paused; only verification needed for these
updates is in scope. The leave-token explanation was informational: do not
change leave eligibility, grants, balances, or approval routing.

## 1. Confirmed requirements and working rules

The user confirmed the following behavior:

- One saved signature per account, managed through **My Signature**, available
  to STAFF, SUPERVISOR, HEAD, HR, and ADMIN. Automatically populate it wherever
  that account must sign, including ordinary forms and current incident/NTE
  actions. Preserve acknowledgments and explicit Submit/Approve confirmations.
  Users can replace/delete the saved signature or draw a different signature
  for one document without replacing the saved one.
- Replace the existing HR/ADMIN Attendance single-status selector with a compact
  checkbox selector. No selections means All. One selection matches everyone
  with that attribute, including combined statuses. Multiple selections use
  **AND**: a row must satisfy every checked condition. Late + Overtime means
  both; Late + On Time produces no matches. An unchecked condition is not an
  exclusion: Late + Overtime can still include someone who also left early.
- Keep the personal Daily Attendance card. Display the selected day's status,
  keep Refresh immediately left of Time Logs, align day arrows with the date
  selector and calendar button, put the weekday bar directly above Time In, and
  place the disclaimer in small italic text at the bottom of the card. The
  personal status is a read-only badge, not a list filter.

Follow AGENTS.md, README.md, and docs/SharedControls.md. Carry forward the user's
existing instructions:

- Plan first; implement this handoff only when instructed. Do not resume the
  broad manual suite, add unrelated features, or turn this into a redesign.
- Reuse HTML/CSS/vanilla JavaScript, Express/MySQL, shared controls, and existing
  lifecycle/security helpers. No new dependencies or frameworks. Use the
  ponytail principle: the smallest complete change that preserves behavior.
- Preserve uncommitted work. Keep shared styles and layout consistent. Avoid
  extra explanatory notes in product screens except the requested disclaimer
  and feedback necessary for an action. Preserve master-list widths/frozen
  columns, registration field order, and existing page layouts outside this task.
- Keep employee identity/account linking, ADMIN-only grants, either-head approval,
  designated Head HR routing, HR task ownership, incident visibility, NTE
  deadlines, and the single employee acknowledgment signature unchanged. A saved
  signature does not add another signing step or grant review permission.
- After a successful action's final confirmation, close its dialog/return to the
  appropriate page. Preserve the distinct employee edit-versus-registration save
  behavior. Do not introduce forced printing, refresh unrelated sections, or
  discard failed/unsaved input.
- Use isolated QA data for mutations. Never reset/reseed the live database or
  copy QA records into it. Do not log credentials, signature images, or real
  employee details. Do not print .env values.
- Verify actual behavior with targeted checks; do not write large test suites
  or tests that merely mirror implementation. Never change established test
  expectations just to obtain a pass. If a manual variant cannot be completed,
  record why and move on immediately; partial evidence is not a full-case pass.
- Suggest commits at coherent completed milestones, not every small edit. Provide
  a concise one-line message; do not commit or deploy merely because the work is
  ready. For each live release, write nontechnical What's New notes covering
  only visible features, workflow changes, and user-noticeable fixes.

## 2. Relevant existing implementation

Read these paths and their callers before editing:

| Area | Existing implementation / implication |
| --- | --- |
| Shared signing | public/js/SignaturePad.js exposes clear, hasSignature, toDataURL. Preserve these consumers while extending it to load a saved PNG. |
| Ordinary signing | public/js/UserDashboard.js initializes leave, generic applicant, assigned-reviewer, and HR signature pads; public/views/UserDashboard.html contains their dialogs. Refill at dialog opening after its reset, not just at application boot. |
| Current incident signing | public/js/incident-management/Workflow.js builds pads lazily through its signature helper. This helper is the primary integration seam for all current incident actions. Verify other createSignaturePad/drawing consumers by search. Historical renderers remain read-only. |
| Signature validation | server/services/FormService.js has validSignature; server/services/incident-management/Validation.js has normalizeSignature. Preserve existing submission contracts and constraints. |
| Account navigation/lifecycle | public/js/Main.js has role navigation, session initialization, session-expiry handling, and logout. public/js/ui-loader.js loads assets and owns their version. |
| Persistence/API | server/db/database.js initializes schema and compatibility migrations; user_roles is keyed by email. server/server.js registers API methods; server/middleware/Auth.js supplies authenticated identity. |
| Attendance filter | public/views/Attendance.html already has attendance-status; public/js/Attendance.js loads options and submits status; AttendanceService.normalizeQuery accepts a string and listAttendance compares one status. |
| Attendance calculations | server/services/AttendanceRules.js supplies attendanceStatus and isOvertime; preserve timing thresholds. Primary labels are On-time, Late, Early departure, Late and early departure, and Absent. Overtime is an additional flag. |
| Personal attendance | public/views/EmployeeDashboard.html and public/js/EmployeeDashboard.js render the card. AttendanceService.getMyDailyAttendance derives identity from session and combines matched scanner records, but currently returns times/logs without a status. |
| Shared appearance | public/js/AttendanceUI.js, public/js/UI.js, public/css/Styles.css, public/css/Theme.css, docs/SharedControls.md. Reuse badges, control dimensions, loading slots, and time/date formatting. |

## 3. Saved signatures

### Persistence and server ownership

Add nullable saved_signature and saved_signature_updated_at columns to
user_roles, following existing safe-to-rerun column checks. MEDIUMTEXT can hold
the existing PNG data URL without a new file-storage subsystem. Existing accounts
start with no saved signature; never extract one from an old signed document.

Add a small server/services/SignatureService.js with self-only get, save/replace,
and delete operations; register them in server/server.js. Resolve the target
account exclusively from the authenticated session. Do not accept a target email,
employee ID, or account selector. Require a current active account through the
existing authentication path, including the existing first-setup ADMIN exception.
Do not gate this feature on forms.self, which ADMIN lacks, or add employee-record
permissions. No HR/ADMIN endpoint for reading/managing another saved signature.

Validate PNG data URLs, strict base64, PNG header, and size on the server. Keep
the saved format within the ordinary form validator's existing 200,000-character
limit, as well as the incident validator's size bound. Reject blank/invalid input;
use DELETE for removal. Reuse existing validation where compatible; do not relax
document validation or introduce an image package. Audit save/replace/delete
events through the existing transaction/audit infrastructure, without recording
image data. Mark saved-signature responses Cache-Control: no-store and keep
signature bytes out of generic account/session/list responses.

### Management screen and shared signing control

Add a small My Signature view/controller using the existing pad, buttons, loading,
confirmation, and feedback components. Group it with Change Password under My
Account for non-ADMIN roles and keep both under Manage Accounts for ADMIN. Register
assets in the loader and update the existing asset version. Keep public/index.html
as the shell. Saving without a drawing must
not erase the previous signature. Preview, replace, and delete are self-service;
confirm deletion through AppConfirm. Successful save/delete follows the normal
close/return behavior after final confirmation; failure retains the drawing.

Extend SignaturePad.js with a compatible image-loading operation. Keep cropping,
output sizing, pointer drawing, clear, and hasSignature accurate. Provide a shared
small browser controller for fetching the current account's saved signature and
applying it to pads. Avoid a new generic state-management layer.

At each signing dialog/action opening: reset the pad, retrieve the current saved
signature, and fill it if one exists. Apply it only after the visible canvas has
usable dimensions. Do not auto-submit or auto-check acknowledgments. Clear means
clear this document's pad; it must not immediately refill. Drawing a replacement
is a per-document choice unless the user explicitly saves it in My Signature.
Do not let a late fetch/decode overwrite a manual drawing or a cleared pad; guard
by session identity, opening/request token, and user interaction. Closed/reopened
dialogs must not receive stale image results. Failure to load saved data must
leave manual signing available and preserve the existing signature requirement.

Feed the chosen PNG through existing form/incident submission payloads and
validation. Keep document signatures as immutable snapshots with the actual
signer identity/timestamp: replacing/deleting the saved image affects future
signing only. Do not retroactively edit submitted documents or version hashes.
Update error wording only where it incorrectly insists that a valid saved image
must have been freshly drawn. Preserve existing authorization and confirmation.

### Shared-computer isolation

Persist the reusable signature only in the authenticated server database: no
localStorage, sessionStorage, IndexedDB, cookies containing image data, browser
cache, downloaded file, or service-worker/offline storage. Browser memory/canvas
is necessary to preview/sign, but must be cleared on logout, session expiry,
account change, and management-view/signing-dialog teardown as appropriate.

Do not preload other users' signatures. Reject late responses from the previous
session and invalidate pending image loads. Preserve document-reader permissions:
authorized users may already see signatures attached to documents, but that
must not expose a reusable-signature management endpoint. Do not claim that this
prevents screenshots/copies of visible documents or protects an account left
signed in; account sign-out remains essential on shared computers.

## 4. Attendance checkbox status filter

Replace the single select in its current toolbar position with a compact Status
button/popup containing labeled checkboxes and a clear-selection action. Reuse
existing controls, spacing, popup dismissal, focus, and layering conventions.
Show All when empty and a concise selected label/count otherwise. Preserve the
existing Apply filters and Refresh behavior. Support keyboard focus, Space,
Escape, outside dismissal, and touch; no extra explanatory paragraphs.

Use existing primary status options plus Overtime. Interpret conditions as:

| Checked option | Predicate |
| --- | --- |
| Late | Primary status Late OR Late and early departure |
| Early departure | Primary status Early departure OR Late and early departure |
| Late and early departure | Primary status Late and early departure |
| On-time (display may read On Time consistently) | Primary status On-time |
| Absent | Primary status Absent |
| Overtime | Existing overtime flag is true |

Use every(predicate) for multiple selections and no predicate for All. Do not
exclude extra unchecked attributes. Keep contradictory selections possible and
show the standard empty state without treating them as a provider failure.
Break-status badges are not new filter categories in this update.

Extend the request with statuses: an allowlisted, deduplicated string array.
Keep the legacy status string supported for existing clients; when statuses is
supplied it is authoritative, including an empty array meaning All. Preserve
legacy string matching semantics so an older cached frontend keeps working.
Reject malformed array shapes, nonstrings, unknown values, and conflicting
invalid payloads with 400 rather than silently returning all rows.

Keep options available from unfiltered source rows and preserve legitimate
checked values across Apply/Refresh/date changes, even when a new date has zero
matches for that condition. Validate against known conditions, not only the
current day's options. Combine status predicates with the existing employee,
department, and date filters. Preserve provider account boundaries, source data,
cache/refresh behavior, row ordering, summary counts, and existing failure handling.

## 5. Personal Daily Attendance card

Return status and overtime from getMyDailyAttendance using the existing shared
attendance rules on the merged daily times already returned. Do not add a client
employee selector or expose another employee's rows. For an ordinary single
scanner identity, the personal badge must agree with the HR row for that day.
For several linked scanner records, derive status from the same merged timeIn
and timeOut used on the card; verify and document this aggregation rather than
choosing an arbitrary row's badge.

Reuse the Attendance status badge colors and label mapping. Keep combined
Late/early-departure information and the additional Overtime badge rather than
collapsing everything into Late/On Time. On a successful empty-day response,
use the existing attendanceStatus convention (currently Absent); on loading,
link ambiguity, or provider failure, show no definitive status. Clear stale
status immediately when the date/request/session changes. Never turn a network
error into an Absent claim.

Move Refresh and its loading slot into the heading's action group immediately
left of Time Logs. Retain the button's form association using form= or explicit
existing refresh behavior; moving a submit button outside its form must not
break date validation or loadAttendance(true). Preserve double-click/loading
guards, previous/next day, time logs, and the shared eight time fields.

Place the weekday in a clear bar directly above the Time In row. Keep the date
label above the selector, and align previous/next arrows vertically with the
date selector and its calendar button. Use existing Manila date/time helpers;
no unrelated dashboard rearrangement. Keep heading controls usable at narrow
widths.

Place this disclaimer as small italic text at the bottom of the card:

> Attendance status may be inaccurate because office hours vary by company and
> location. This is an early version; support for each work schedule is being
> developed. Your recorded time logs are unchanged.

Do not add an information icon or tooltip. Do not build company/location
schedule configuration or change existing late, departure, overtime, or break
thresholds in this update.

## 6. Bounded verification and rollout handoff

Before edits, establish the relevant check baseline; preserve existing failures.
During implementation use the existing Attendance and incident/form tests where
they exercise these behaviors. Add only small meaningful checks for new security
boundaries and selection logic, following repository instructions. Do not alter
old expectations merely to get green results.

Required targeted verification:

1. Signature ownership: each role manages its own signature; signed-out/forged
   cross-account access fails. Invalid/oversized/blank PNGs reject without
   losing the previous saved value. Save/replace/delete survive a server restart;
   rerunning migrations preserves both saved images and historical documents.
2. Shared-computer behavior: account A fills applicant/reviewer/incident pads;
   switch to B, including a delayed A fetch/decode, and confirm B never receives
   A's reusable image. No persistent browser storage. Clear/manual override,
   network failure, repeated dialog opens, and acknowledgments behave correctly.
   Existing signed documents remain unchanged after replacing/deleting a saved
   signature. Check current incident signing stages through the shared seam,
   including the single acknowledgment/explanation signature rule.
3. Filtering: All, Late including combined rows, On-time, Early departure,
   Overtime, Late + Overtime, Late + Early departure, and contradictory choices.
   Include legacy string requests, malformed arrays, employee/department
   combinations, no matches, date changes, and Refresh without losing selections.
4. Card: same-day HR/personal agreement, multi-scanner aggregation, empty-day
   success versus provider/link failure, fast date switching, refreshed logs,
   moved Refresh validation, disclaimer wording/placement, and narrow/desktop
   layouts.
5. Run npm.cmd run check for code/assets and the relevant focused node --test
   files identified from callers. Report baseline failures separately. If an
   external scanner prerequisite is missing, use existing isolated fixtures for
   controlled checks and state the live-provider check was not run. Do not
   restart general manual QA or mark whole old cases passed from these checks.

Update README.md, docs/UserGuide.md, docs/Attendance.md and any directly changed
API/control documentation. Record targeted verification without overwriting
existing QA evidence. Report changed files, reused helpers, checks passed/failed/
not run, migration requirements, and any remaining user check.

Suggest coherent commit milestones, e.g.:

- Add account-owned saved signatures across forms and incident actions
- Add combined attendance status filtering and improve daily attendance cards

The live deployment requires the additive user_roles migration and matching
backend/frontend assets. Inspect production schema/deployment procedure before
rollout; test the migration on isolated data first. Do not delete the original
database or export QA data for deployment. Bump the frontend asset version so
users receive the new controls. Keep the legacy single-status API available for
clients still running the old assets. Deployment itself is a separate action.

Prepare What's New text only after implementation/verification, based on actual
shipped behavior, such as:

- Save your signature securely to your account and reuse it when signing forms.
- Combine attendance status filters to find employees matching your selections.
- See attendance status on your daily card, with easier Refresh access and a
  clearer date display.

Do not present these as released features until they are deployed.
