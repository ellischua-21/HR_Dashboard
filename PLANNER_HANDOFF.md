# Planner and implementer handoff

Updated December 16, 2026. This file preserves the user's workflow across chats.
Follow AGENTS.md for project standards; inspect current code and Git status before
relying on the dated implementation context below.

## Current checkpoint - P28 Version Changelog complete; P01-P28 complete

The Version Changelog page now shows its title once in the application shell.
Removed the duplicate panel heading and the static “Version Changelog” heading
from each generated entry. Each entry's Published date/time now takes the
existing announcement heading style and sits above its message. Newest-first
ordering, paging, empty state, read
acknowledgments, popup, badge, navigation, and audience permissions remain in
the existing workflow. The rendered article and announcement card classes
remain; this was a scoped markup/render change.
P27 and earlier uncommitted work are preserved.

`npm.cmd run check` passed (141 files/assets/paths/IDs). Changelog service tests
passed 17/17, including role audience boundaries for all five roles; focused
BrowserWorkflow history rendering and popup acknowledgment checks passed 2/2.
After making Published the entry title, the focused render test passed 1/1 and a
simulated DOM assertion confirmed the Published heading precedes the message.
Targeted Prettier, JavaScript syntax and `git diff --check` passed. No test files
were changed. No browser automation or live operation ran. The user screenshot
identifies the original repetition; corrected rendered appearance and
responsive fit remain unverified. Asset version: `20261216-p28-changelog-3`.
P01-P28 are complete; stop after P28. UserGuide and this handoff are tracked;
the active plan/history are locally Git-ignored and require separate transfer.

## Completed P27 My Signature

My Signature retains only the shell title. The duplicate inner heading and,
at the user's request, the visible Signature label are removed; the canvas
retains its accessible name. Save sits left, with Clear/Delete together at the
right in one wrapping action row. The canvas is 200px tall on this page; other
signature canvases are unchanged. The centered panel remains. No replacement
text, instructions or cards were added.

Save/Delete wait for the current-account lookup. Drawing/Clear remain available
during lookup, and manual work cannot be overwritten by a late saved image.
Conflicting actions and canvas interaction lock during confirmation/write;
cancellation and failure restore controls and preserve the draft for retry.
An unsuccessful lookup requires confirmation before potentially replacing an
existing signature. Same-owner reentry preserves pending work; late writes
cannot change a different account's displayed state or feedback. Existing
SignaturePad, SavedSignature, AppConfirm, Loading and feedback are reused.
Server self-ownership, permissions, audit and stored document signatures remain
unchanged. Prior P24-P26 work is preserved.

Structural check passed (141 files/assets/paths/IDs), along with syntax,
targeted formatting and diff checks. Existing SignatureService tests passed
5/5 and selected BrowserWorkflow checks passed 2/2. Transient simulated-DOM
checks passed for all five roles: loading, manual drawing, cancel, failed
save/delete and retry, duplicate/opposite actions, same-owner reentry, lookup
failure confirmation, account switches and stale reads/writes. No test files
were changed; no browser automation, service startup or live operation ran.
Rendered spacing, touch/pen behavior, focus appearance, mobile and print remain
unverified. The last visible-label removal is covered by final markup/structural
checks; behavior checks preceded that markup-only correction.
Asset version: `20261216-p27-signature-2`. P01-P27 are complete, 27 of 28;
at that checkpoint P28 Version Changelog was still pending. UserGuide and this
handoff are tracked;
plan/history remain locally Git-ignored and require separate transfer.

## Completed P26 Change Password

P26 preserves the same self-service route and `account.password` permission for
USER, OFFICER, HEAD, HR and ADMIN. The centered form retains its field order,
masked inputs, password-manager autocomplete, required fields, 12–128 new
password bounds and existing bottom Save action. Length guidance now sits
beside New password and describes both replacement inputs. A quiet divider
separates the current password from the matching replacement pair; ordinary
labels use sentence case. The panel references the shell title without a
duplicate heading. Existing width, shared controls and mobile sizing remain.

Mismatch feedback now focuses confirmation; reuse feedback focuses New
password. Save ignores repeated submit calls while pending, holds the three
fields read-only and exposes `aria-busy`. Failures retain values and restore
editing for retry; success retains the existing reset and feedback. The
existing API payload preserves password characters exactly. Server permission,
current-account ownership, password verification/hashing, transaction and audit
logic remain unchanged. My Signature/P27 content and behavior were not changed;
prior P24/P25 work is preserved.

Structural check passed (141 files/assets/paths/IDs), as did JavaScript syntax,
targeted Prettier and diff checks. Existing checks passed: all-role sidebar
navigation 1/1, role/current-account authorization 6/6, password hashing 1/1.
Transient simulated-DOM assertions passed across all five roles for masking,
autocomplete, field order/help, local-error focus, exact payload, pending lock,
duplicate prevention, repeated entry, failure retention/retry and success reset.
The first transient check read native `name` properties unsupported by the
helper; using its parsed name attributes passed without source/test changes
for that harness issue. No tests were edited, and no browser automation,
service startup or live operation ran. Native validation interaction, rendered
fit, focus appearance, password-manager/device behavior and mobile/print output
remain unverified. Asset version: `20261216-p26-password-1`. P01-P26 are complete;
stop before P27. Plan/history remain locally Git-ignored; UserGuide and this
handoff are tracked.

## Completed P25 Account Requests

P25 retains the ADMIN-only Account Requests route, Refresh, six columns,
oldest-first ordering, primary/secondary reviewer context and shared date
formatting. The Actions cell now uses normal table layout with a nested,
wrapping group of consistently sized buttons and a 16px gap. The surrounding
panel retains its clay top accent line on normal/hover states, with no hover
shadow. Name now scrolls horizontally with the other columns; table headers
remain sticky vertically. The shell remains the only page title.
The final spacing follow-up gives the request table explicit column base
widths: Name 320px, Login Email 320px, Assigned Role 144px, Reports To 240px,
Requested 200px and Actions 216px. This gives longer names more room and
tightens the surplus Reports To space. Existing horizontal scrolling remains.

Approve/Reject accessible names and confirmations identify the employee and
current login email shown in the row. A row-local guard disables both buttons
during confirmation and the request, suppresses duplicate/opposite actions,
restores controls on cancellation/error, and uses existing success feedback
after the awaited list/badge refresh. The server still receives the original
request ID; permission, identity/reviewer prerequisites, transactions and audit
paths are unchanged. Prior P24 work remains preserved.

`npm.cmd run check` passed (141 files/assets/paths/IDs), as did targeted
Prettier, JavaScript syntax and diff checks. Existing focused checks passed:
BrowserWorkflow account navigation/resolution 2/2, authorization 14/14, and
employee/account approval integrity 10/10. Transient simulated-DOM assertions
passed for both decisions: current-login identity, both reviewers, six cells,
cancel without write, duplicate suppression, error recovery/retry, completion
feedback and in-flight locking. The first transient attempt mocked global
properties instead of Main.js's lexical api/showErr; rerunning at the existing
fetch/AppErrors boundaries passed without application or test changes for that
harness issue. No tests were edited; no browser automation, service startup or
live operations ran. Rendered spacing, keyboard/focus, narrow layouts and print
remain unverified. The final accent/Name-scroll correction passed the structural,
targeted formatting and diff checks; behavior tests above preceded this CSS-only
follow-ups. Asset version: `20261216-p25-account-requests-3`.
P01-P25 are complete; stop before P26. The plan/history files under docs remain
locally Git-ignored and need separate transfer across machines; UserGuide.md
is tracked.

## Completed P24 Accounts

P23 Inbox is complete per the user's instruction. The user discarded the P23
changes made in the preceding turn; they were not restored or revisited during
P24.

P24 Accounts keeps the existing ADMIN-only menu/API permission boundary and all
six tab functions. Following the user's screenshot correction, the existing
selector uses folder tabs labeled USER, OFFICER, HEAD, HR, ADMIN, ORG SETTINGS.
One shared card contains the selected content. The existing Save button appears
at its upper right for role tabs and beside the Incident Reviewers heading at
the right for Org Settings. Tab switching moves that same button between two
slots without replacing it, its handler, or staged state.
Redundant tabpanel headings and Role columns are removed;
the shell Manage Accounts heading remains. All role tables now use the same
two-column reviewer field group with labels above inputs, no optional suffix,
and a single-column stack below 700px. Suggestions are anchored to each field.
The spacing follow-up adds explicit base widths for every column in all five
role tables, including Name at 200px so it no longer absorbs all spare width:
Login Email 224px, Reports To/Assigned Heads 200px, Status 88px, Created 156px,
and a 432px assignment column (220px with stacked fields below 700px). Every
reviewer input stays 200px wide across roles and breakpoints; cell side padding
is 10px. HR retains its additional 88px Head HR column. Long text wraps.
All columns, including Name, scroll horizontally together; only the header's
vertical stickiness remains. Organization Settings starts with three responsive
lookup-add groups at full available width. The existing help text follows the
groups. A two-pixel divider with 24px spacing separates Incident Reviewers.
Reviewer assignment drafts remain in the existing staging maps while changing
tabs; lookup additions continue to preserve staged assignments. Print continues
to hide the selector. Account Requests remains P25 and was not changed.

Verification passed `npm.cmd run check` (141 files/assets/paths/IDs),
the existing simulated-DOM Head HR save/retry check (1/1), and mocked
ConfigurationIntegrity account save/rollback/authorization checks (3/3).
For the latest correction, the existing Head HR save/retry check passed (1/1),
and transient assertions passed 18 tab switches with one Save button, the same
handler/enabled state, and retained reviewer drafts. The first transient check
used the helper's simplified append behavior and reported a duplicate; enabling
its existing enhanced DOM mode supplied normal node moves and passed. No test
or application change was made to address that harness limitation.
Targeted Prettier, JavaScript syntax, and `git diff --check` passed. No tests,
server logic, or permissions changed. No browser automation or live operation
ran. Rendered appearance, focus, responsive behavior, and end-to-end tab
switching remain unverified. Asset version: `20261216-p24-accounts-4`.
P01-P24 are complete; stop before P25.

## Completed P22 - Incident Management / Code of Conduct - December 16, 2026

The matrix now has a visible **Corrective Action Matrix** heading and uses it as
its accessible name. The employee-history search action says **View history**;
the HR editor is titled **Edit Corrective Action Matrix**, and its action column
is labeled **Actions**. The two main headings align, and the second peer panel
uses the existing clay accent instead of a positional green accent. The existing
two-column layout and 1100px stack breakpoint remain.

The page remains available to all five roles. Matrix reads still require
`inbox.read`; only authorized HR with `incidents.coc.manage` can edit. Personal
history remains self-scoped, and HR/ADMIN employee searches still require
`emp.read`. The shared EmployeeSearch suggestion popup is unchanged.

`npm.cmd run check` passed (141 files/assets/paths/IDs), as did targeted Prettier
and `git diff --check`. No relevant Code of Conduct test exists; no tests were
changed or run. No browser automation or live operation was used. Rendered role,
responsive, focus and table-scroll behavior remain unverified. Asset version:
`20261216-p22-code-of-conduct-1`. P01-P22 are complete; P23 is pending. Stop
before P23.

## Cutoff row color correction - December 16, 2026

Updated My Submissions cutoff row shades: blue means **Within cutoff** and pink
means **Did not reach cutoff**. Hover shades follow the same meanings. This is a
visual-only correction to eligible marked overtime rows; classification, HR
permissions, row-only display, and all stored states remain unchanged. Updated
UserGuide.md and the cutoff implementation notes. `npm.cmd run check`, targeted
Prettier, and `git diff --check` passed. No tests, browser automation, or live
operations ran. Rendered contrast and responsive appearance remain unverified.
P22 was paused at this earlier checkpoint and was later resumed and completed
above.

## Completed HR pre-signing cutoff and owned queue priority - December 16, 2026

Implemented docs/HrPreSigningCutoffAndOwnedQueuePriorityCorrectionPlan.md.
Eligible new overtime approvals now begin with an explicit cutoff choice before
the signature pad or saved-signature request appears. Within cutoff, Did not
reach cutoff, and Not marked are explicit choices; a choice is required to
advance, while Not marked maps to the existing null/no-mark argument. Submit
from the first step cannot approve. Back cancels pending signature loading,
clears the pad, and retains the selected choice. Final approval remains the
existing atomic approval/signature/mark/audit request. Other form flows and
postapproval cutoff editing are preserved.

Forms -> Review Requests now sorts the signed-in HR user's pending unfinished
owned tasks first, latest current ownership first. `TaskService.attachForms`
derives current ownership time from the latest matching TAKEN/REASSIGNED event,
with existing taken_ms as a legacy fallback. Unowned pending work stays
oldest-first, other waiting/owned/archived work follows, and resolved outcomes
remain at the bottom. The change is scoped to the HR form queue; ADMIN retains
the previous ordering. Existing filters and awaited Take reload are unchanged.
UserGuide.md documents both UI changes; the existing asset version was bumped.

Verification passed `npm.cmd run check` (141 files/assets/paths/IDs), JavaScript
syntax checks, targeted Prettier, and `git diff --check`. Transient in-memory DOM
and mocked TaskService assertions passed for the three choice values, delayed
signature loading, no approval from the cutoff step, late-load cancellation,
HR-owned ordering, ADMIN ordering, owner isolation, and legacy fallback. Existing
`Test.js` checks were 27/29 with the same baseline failures at lines 175 and 229.
Focused BrowserWorkflow checks were 5/6 with the previously recorded assigned-HR
failure at line 224. The current-account authorization check passed 1/1. No test
files changed. No browser automation, live operation, API/database startup, or
migration ran. SQL execution and rendered/focus/mobile behavior remain
unverified. P01-P21 remain complete; P22 remains paused. Stop before P22. The
implementation plan is Git-ignored locally and needs separate transfer.

## Completed overtime cutoff row marking - December 16, 2026

Implemented docs/OvertimeCutoffRowMarkingImplementationPlan.md. Newly inserted
overtime requests receive server-owned UNMARKED eligibility; old and non-OT
records retain NULL. HR can optionally set a mark in the existing final approval
dialog or change an approved eligible mark through the existing review viewer.
Both paths require current HR authorization and reject self-processing. Changes
are manual, revision-checked, and audited in the transaction. Later changes do
not alter completed tasks, review revisions, signatures, approval fields, or
signed form_data.

Employee My Submissions colors only approved eligible Overtime Request rows:
blue for WITHIN_CUTOFF and pink for MISSED_CUTOFF. It adds no visible
text, columns, filters, legend, or other employee control; the existing status
cell carries a screen-reader-only meaning. Shared row variables keep frozen,
striped, hover, and focused cells consistent. HR controls are not added to
employee views or printed forms. UserGuide.md documents the meaning and eligibility
limit. README.md records the additive-schema rollout requirement. No browser
automation, test-file change, live operation, or API/database startup was used.

Verification passed `npm.cmd run check` (141 files/assets/paths/IDs), JavaScript
syntax checks, targeted Prettier, and `git diff --check`. Transient mocked
service assertions passed for authorized HR marking/audit, unchanged-mark no-op,
stale revision conflict, non-HR denial, optional initial mark, neutral approval,
and transaction rollback after a cutoff-audit failure. Existing `Test.js` checks
were 27/29, with the same two baseline failures at lines 175 and 229. Focused
BrowserWorkflow checks were 5/6, with the existing assigned-HR failure at line
224; it reproduced before implementation. The current-account authorization
check and focused browser API routing check passed (1/1 each). No test files changed. Real SQL rollout and rendered,
responsive, and print appearance remain unverified. P01-P21 remain complete;
P22 remains paused. Stop before P22. The implementation plan is Git-ignored
locally and needs separate transfer when moving machines.

## Completed P21 - Incident Management / History — December 16, 2026

The visible Incident History title has been removed, and Refresh now occupies
the title's former left position. The existing search, IR number, closure-date
and outcome filters share the established wrapping toolbar, with Apply/Clear
grouped together. All six table columns are named, and the empty message says
“No matching historical cases” because the archive also includes legacy
workflow records. The panel retains an accessible name.

USER and OFFICER retain the existing History navigation and server access check.
HEAD, HR and ADMIN retain their existing Closed Review-to-Track route; no History
sidebar entries were added. Legacy records continue in the read-only document
dialog with existing evidence, signatures, timelines, audit reads and Print.
Closed section-based cases continue through Track and its case-level access.
No incident service, permission, stored history, evidence route, or test file
changed. The shared style/theme/fragment-loader asset version is
`20261216-p21-history-2`.

Verification passed `npm.cmd run check` (141 files/assets/paths/IDs), targeted
Prettier, `git diff --check`, BrowserWorkflow History role navigation (1/1),
IncidentTracking scope/case-access checks (2/2), and current-workflow read
dispatch (1/1). One focused LegacyIncidentConfidentiality historical read test
failed at its existing `READ` audit assertion, matching the previously recorded
failure in unchanged service code. No tests were edited. Browser/live
verification was not used; rendered and responsive quality remain unverified.
P21 is complete. P22 remains paused; stop before P22.

## Completed P20 scoped correction - December 16, 2026

Implemented docs/ReviewerOutcomeAndTaskTableCorrectionPlan.md. Review Requests
keeps the same four status choices and four summary cards, and now opens on
Pending for each authorized role. The chosen status persists through in-page
refreshes, date changes, task updates and review actions; re-entry resets it to
Pending.

Review list rows and counts use a shared server-side classification derived from
the existing authorized scope branches. HEAD uses immediate-stage outcomes; HR
uses final HR outcomes; ALL prioritizes final HR context only for forms in its
authorized HR branch. Both assigned immediate reviewers see the same outcome,
with the saved signer and decision time shown as the actual actor. First-stage
approval requires saved signing evidence. In immediate-review context, missing
evidence cannot manufacture immediate approval; a final stored status without
first-stage evidence remains Pending and shows Review evidence unavailable. HR
final-context rows retain their saved final HR status. No stored history is
repaired or inferred from current reviewer roles. Workflow state, actions,
guards, assignments, permissions, signatures, notifications and audit history
are preserved.

Review filtering, displayed-status search and backlog ordering use the review
outcome. Immediate approvals use head_signed_at for completed ordering. My
Submissions and global status behavior remain unchanged. Existing summary scope
and HR task-owner suppression are retained.

Review Tasks now has nine aligned columns. Current Owner Time was removed from
this table only; Total HR Time, per-owner timing data and ownership clocks remain.
The table keeps its scroll/focus/sticky/frozen structure and 12px cell padding.
It fills the available scroll-container width while retaining a 1520px minimum
for its scoped columns (Reference 180px, Stage 100px, six informational columns
160px each, Actions 280px). This preserves horizontal scrolling on narrower
screens and uses the previously unused space on wider screens. Existing
filters/cards and the remaining performance tables are unchanged. Incident Task
Assignments has a separate sizing follow-up below. UserGuide.md was updated.

Verification passed: npm.cmd run check (141 files/assets/paths/IDs), syntax
checks for changed JavaScript, targeted Prettier, git diff --check, transient
source/UI assertions, the Review Tasks action test, review-row test, and the
Test.js scope/ADMIN-boundary checks. Focused baseline and final results were
3/4 passing; the assigned-HR approval-view check fails at
BrowserWorkflow.test.js:224 both before and after this change. No test files were
changed. No browser automation, API/database startup, live SQL, or live
operations were used. SQL and visual rendering remain unverified; manual
role-specific, responsive and print checks remain. The full result is recorded
in the scoped plan. P01-P20 remain complete. P21 was completed after this P20
checkpoint; P22 remains paused. See the current P21 result above.

## Incident Task Assignments spacing follow-up - December 16, 2026

Applied the same fill-and-minimum-width treatment to Incident Task Assignments.
Its table fills the available scroll-container width and retains a 1360px
minimum, with scoped widths for IR Number (180px), Incident Title (300px), HR
Reviewer (190px), Date Taken / Assigned (230px), Ownership (180px), and Actions
(280px). The existing filter/action toolbar, scroll region, sticky header,
frozen first column, and empty-row behavior remain unchanged. The change is
limited to this table's column geometry. P21 was completed subsequently; P22
remains paused.

## Previous handoff - December 15, 2026 (superseded by P21 completion above)

### Completed Track follow-up - related reports and progress summaries

Implemented docs/TrackRelatedReportsHeaderCorrectionPlan.md while preserving
current uncommitted P20 work and all Track/form corrections. The top Track card
now displays only other unique authorized reports, hides the related row when
none remain, and retains the current W2 document View action beside Refresh.
Selection, actor changes, empty results and current errors clear stale header
controls. The standalone related-reports card is removed.

All standalone status/closure summaries were removed from the top progress card.
The actual stage tracker and the bottom Closure details/timeline remain.
WorkflowReports.view and its authorized payload/group/progress calculation are
unchanged. Display filtering excludes the current and duplicate IDs. The View
handler retains the existing document builder, signatures, escaping and Print
template. No server, permission or stored-history changes were needed. P20
remains complete; P21 remains paused.

Verification passed: `npm.cmd run check`, syntax checks for the three changed
incident scripts, 30 existing IncidentSecurity/IncidentReview/IncidentTracking
checks, two focused BrowserWorkflow Track/document checks, transient DOM/source
assertions, targeted Prettier, and `git diff --check`. No tests were edited and
no browser or live operation was used; rendered quality remains unverified.
Stop before P21.

### Completed P20 - Incident Management / Review

Review now shows each role-authorized case count inside its existing category
filter, replacing the duplicate summary row while preserving button selection.
Search names the fields the server already searches, and the case action reads
**Open in Track**. Case cards keep their existing information and actions, use
meaningful stage accents, and no longer repeat a decorative left stripe. One
**Date Of** control filters by the original submission date (`created_at`) for
the list and category counts; it does not use the incident occurrence date. The
shared wrapping toolbar keeps the category row scrollable on narrow screens.

Role navigation, scoped server results, permissions, Track routing and HR-only
Take behavior are unchanged. `docs/UserGuide.md` was updated and the shared
style/theme/loader asset version is `20261215-p20-review-2`. Verification passed:
`npm.cmd run check`, Review.js and WorkflowQueries.js syntax,
`IncidentReview.test.js` (9/9), the
BrowserWorkflow role-navigation check (1/1), targeted Prettier and
`git diff --check`. A transient in-memory service check confirmed exact-day
filtering uses `created_at`, narrows counts after HR scoping, and rejects an
invalid date. No tests were edited. No browser or live operation was used;
rendered quality remains unverified. P20 is complete; P21 History remains
paused. Stop before P21.

### Completed correction - full-width form rows and readable acknowledgments

Implemented under docs/FormViewerGridAndAcknowledgmentCorrectionPlan.md. Leave
From / To / Days now use the existing full-width EmployeeID / Position /
Department three-column grid. Generic metadata uses full-width one-, two-,
three-, or four-column rows based on the actual group size; single-field
remainders use the full row. Amount and its Authority To Deduct acknowledgment
share a two-column row. Property accountability and returns acknowledgments
follow their tables, retain complete wording and saved states, and use readable
full-width or two-column regions. The return clauses stack on narrow screens.
Viewer and print continue to use the same builders, and table/signature,
date, status and approval behavior remain preserved. P19 remains complete;
P20 remains paused.

Verification passed: `npm.cmd run check` (140 files/assets/paths/IDs),
`node --check public/js/UserDashboard.js`, targeted Prettier, `git diff --check`,
six focused existing BrowserWorkflow form/signature/date/table checks, and
transient DOM/source checks across all eight templates for metadata widths,
Leave periods and totals, complete acknowledgment wording/states, table order,
repeat rendering, responsive rules and shared viewer/print builders. The full
BrowserWorkflow file reports 69/79 passing with 10 failures in broader approval,
registration, Admin View, overtime and incident workflow assertions; no
pre-change run was available to establish their baseline. No tests were edited.
Actual browser appearance and printed output remain unverified. No browser
automation or live operation was used. The centered-three result documented
below is superseded by this correction.

### Completed Leave viewer duration alignment correction

The user supplied a Leave viewer screenshot where From/To/Days triples flowed
through four columns and split across rows. The user later extended this
correction to all form viewers and printed forms: center three-field rows while
preserving full four-field rows. Implemented under
docs/LeaveViewerDurationAlignmentCorrectionPlan.md. `buildLeaveSheet` now groups
each saved From/To/Days triple in a centered Leave-only three-column grid, with
Total Days on a separate full-width row below. The same renderer serves review
viewing and printing. Legacy single-range data, dates, half-days, totals,
signatures, other form layouts and the existing P19 work are preserved. The
asset version is `20261215-p19-leave-1`.

Verification passed: `npm.cmd run check` (140 files/assets/paths/IDs), JavaScript
syntax, targeted Prettier, `git diff --check`, four focused existing
BrowserWorkflow viewer/signature/date checks, and transient DOM/source checks
for legacy, 1, 2, 4 and the supported maximum of 100 periods; these checked
ordered fields, values, totals, centered generic three-field rows, unchanged
four-field rows, all seven existing non-Leave template builders, shared
viewer/print rendering and narrow/print CSS rules. No tests were edited.
Real-browser layout and actual print output remain
unverified; no browser automation or live
operation was used. P19 remains complete and P20 remains paused.

### Completed P19 correction - remove section chooser and improve content grouping

The user requested removal of Choose a section / Go navigation,
stronger separation between major sections AND contents inside them, and
removal of the standalone Current stage: ... caption. Their Employee Information
screenshot shows the two employee groups blending together and weak label/value
grouping. Implemented under docs/TrackSectionSeparationCorrectionPlan.md. This
overrides the earlier section-navigation requirement below. P19 is complete;
P20 remains paused.

Remove navigation markup/code/styles/lifecycle hooks cleanly, preserving the
case selector and stage tracker. Use subtle major-heading treatments, measured
spacing and quiet flat employee-group surfaces with compact label/value grids;
do not restore orange stripes, shadows or per-value boxes. Remove only the open-
case current-stage caption, preserving current-step and closed-case information.
The Details Of The Alleged Incident fields now use aligned fact and paired
content rows, stacking naturally on narrow screens. Preserve permissions,
drafts/signatures, actions, print and refresh behavior.

Verification passed: `npm.cmd run check`, syntax and formatting checks,
`git diff --check`, Track source assertions and a transient Progress DOM check.
IncidentSecurity passed 5/5, IncidentReview 9/9, and focused Track/print
BrowserWorkflow checks 2/2. IncidentTracking and
LegacyIncidentConfidentiality passed 30/35; the same five known failures remain
in unchanged legacy audit/evidence facade assertions. No test files were edited.
Rendered appearance remains unverified; no browser or live operation was used.

### Superseded P19 follow-up - long Track case readability and navigation

The first implementation added a way to jump to visible case sections. The user
later removed that navigation in the correction recorded above. Implemented at
the time under
docs/TrackReadabilityAndSectionNavigationPlan.md; P19 is complete and P20 remains
paused.

Track's read-only current and legacy details use one outer document surface,
section whitespace and light separators. Person subgroups and field values no
longer have nested card outlines or orange/green stripes. A compact sticky Go to
section selector is built from visible rendered headings after each accepted
render; it stays outside draft listeners, scrolls and focuses in place, and
clears targets on case changes and empty states. Actions, role gates, evidence,
signatures, Case Timeline, print behavior, stage tracking and P19 improvements
remain in place. The guide and shared asset version were updated.

### Completed P19 - Incident Management / Track

P19 makes each current-workflow action disclosure identify its purpose beside
Open/Close. The Track case selector has 12px separation from Refresh. Pool
reviewers see a 52px **Take Review** button after Related Incident Reports and
before Reporter Details. Current and legacy case views show Case Timeline
without the duplicate Internal Activity History; stored activity/audit records
are untouched. Request recipients flow in responsive columns with each
checkbox beside its name; evidence and HR review options use responsive grids.
NTE and employee acknowledgment forms place Clear at the far right of the same
action row as Issue/Save or Submit/Save, reusing the existing
`.form-signature-actions > .signature-pad-clear` layout.

Case-specific server access, section masking, protected evidence endpoints,
role-specific actions, signatures, attachments, printable documents, and legacy
read-only behavior remain unchanged. The readability follow-up adds no server
or database changes. `public/index.html` uses the shared
`20261215-p19-track-3` asset version for styles and the fragment loader.

Verification passed: `npm.cmd run check` (140 JavaScript files/assets/paths/IDs),
syntax checks for all changed incident controllers, targeted Prettier,
`git diff --check`, source assertions, and a transient DOM stub for visible
targets, scroll/focus, role-rendered lists, clean/dirty refresh, draft retention,
case switches, legacy rendering and empty cleanup. `IncidentSecurity` passed
5/5; `IncidentReview` passed 9/9; the focused BrowserWorkflow Track/print checks
passed 2/2. The broader focused BrowserWorkflow run had three failures on older
visible-label/detail-text expectations. `IncidentTracking` plus
`LegacyIncidentConfidentiality` had 30/35 pass; five failures were in legacy
audit/evidence facade assertions against unchanged server code. No tests were
edited. No Browser Use, live API, database, migration or other live operation
was used. Rendered appearance, sticky positioning, focus styling and real
role-specific workflows remain unverified. P20 Incident Management / Review
remains paused; stop before P20 until explicit resume.

### Completed P18 - Incident Management / File

P18 replaced ten initially empty party-search inputs per report with optional,
on-demand Add Person Involved and Add Witness rows, each visibly and accessibly
labeled and capped at five. Entries can be removed; numbering and keyboard
focus are updated. Filing data, employee selection, evidence, confirmation,
Track navigation, and server-side limits and authorization remain unchanged.
Ordinary HR and USER still have no File entry; OFFICER, HEAD, assigned ADMIN,
and designated Head HR retain eligibility. Initial IR signatures remain absent
under the approved current workflow. `docs/UserGuide.md` now describes the
filing controls. `public/index.html` uses `20261215-p18-file-1` for styles and
the fragment loader.

Verification passed: `npm.cmd run check` (140 files/assets/paths/IDs),
`node --check public/js/incident-management/Workflow.js`, targeted Prettier, and
`git diff --check`. No incident workflow/browser tests are present in the
current `tests/` directory, and no tests were edited or run. No Browser Use,
live API, database or migration operation was used. Rendered layout, browser
focus, screen-reader output, and live employee search remain unverified. At
this checkpoint P19 was paused; the user later resumed and completed it above.

### Completed P17 - Update Changelog

P17 changed the textarea label to **Changelog message** and gives each existing
role option a 32px minimum clickable label height. The five role choices,
checked defaults, order, wrapping, publish flow and ADMIN-only server permission
remain unchanged. `public/index.html` now uses the shared
`20261215-p17-changelog-1` asset version for styles and the fragment loader.
Existing changelog service tests passed (17/17), focused publish UI checks
passed (2/2), as did the structural, formatting, source and diff checks. No
tests, authorization rules, server behavior, database or stored history changed.
Rendered appearance and assistive-technology output remain unverified. At this
checkpoint P18 was paused; the user later resumed and completed it above.

### Completed P16 correction - rejected announcement heading and audience notes

The user supplied old/new screenshots and rejected the duplicated Create
Announcement heading and new audience notes as contrary to the design direction.
Implemented docs/AnnouncementUiCorrectionAndReviewPlan.md. The duplicate
fragment heading and composer/popup audience notes and their dead code/styles
are removed. The shell title, useful empty state, 16px panel gap and existing
publishing/recipient behavior remain. Preserve all unrelated uncommitted work.

The P16 brief falsely diagnosed no composer heading by overlooking the shell
title in Main.js; role-context notes were added without a demonstrated task need.
Behavior checks did not establish improved design. The correction reviewed the
shell and fragment, removed those additions, and retains useful panel spacing
and all publishing/recipient behavior. P01-P16 were recorded complete at that
checkpoint; the user later resumed P17, now complete. No new rule catalog or
design-guide rewrite.

### Completed plan - suppress passive read/view audit entries

Implemented docs/AuditReadViewSuppressionImplementationPlan.md. AuditService
suppresses exact normalized READ, VIEW, and VIEW_SENSITIVE writes, and filters
historical passive rows in the API before ordering/limits, including allRows.
Five incident attachment/evidence downloads now record DOWNLOAD. Historical READ
rows with the five exact download detail prefixes remain visible as DOWNLOAD;
other passive history is hidden without deleting or rewriting stored rows.
Decision audits, denied access, business read acknowledgments, incident/task
timelines, permissions, and transaction behavior remain intact.

Verification passed: transient in-memory writer/query assertions for exact-code
suppression, preserved actions/connections/failures and recordType overload,
legacy download mapping, and filtered/unfiltered/limited/allRows query
composition; audit filter check (1/1), Authorization (21/21),
ConfigurationIntegrity (15/15),
`npm.cmd run check` (140 files/assets/paths/IDs), targeted Prettier, and
`git diff --check`. No test files or database records were changed. Actual MySQL
filtering, existing-row behavior, and rendered display remain unverified. P14
remains paused.

### Completed correction - forms and incidents in separate task lists

Implemented docs/SeparateFormAndIncidentTaskListsCorrectionPlan.md. Review Tasks
now contains forms only. Incident Task Assignments combines current eligible
incident/NTE work with the existing HR ownership history, including untaken
tasks without assignment events. The current owner appears once; transferred
reviewers remain as history; completed tasks without an owner are not labeled
Unassigned. ALL/FORM/INCIDENT list selection, independent original-submission
date filters, current unfinished-first order, HR-only report metrics, incident
case masking, and authorized View/Logs/Assign/Reassign behavior are preserved.

The six-column incident table and existing scroll wrapper remain. Null taken
times stay null and display as Not taken for current untaken rows or Not
available for other missing times. The prior task-list plan's mixed-list clauses
were corrected. P14 remains paused.

Verification passed: transient mocked service assertions for list separation,
no-event incidents, reviewer/history deduplication, dates, metrics, status,
ordering and confidentiality; transient DOM-stub controller assertions for
six-column rendering, null dates and View/Logs/Assign/Reassign handlers; the
named BrowserWorkflow check (1/1), the ADMIN scope regression (1/1),
Authorization (21/21), `npm.cmd run check` (140 files/assets/paths/IDs), targeted
Prettier and `git diff --check`. No test files or live records were changed.
The current-task SQL starts from `hr_tasks` without requiring ownership events,
but actual MySQL and rendered behavior remain unverified. Preserve all existing
uncommitted implementation below and stop before P14.

### Completed plan - task filters, Archive filters and backlog order

Implemented the user's requested changes from
docs/ReviewTaskFiltersArchiveAndBacklogOrderingPlan.md. Review Tasks now has form
type, one Date Of submission field, stage and task-status filters. Incident Task
Assignments has its own Date Of submission, stage and status filters. Both dates
use the original submission day: user_forms.submitted_at for forms and
incident_reports.created_at for incidents. The list filters do not change report
metrics. Archive has independent Company and Department filters. Review Tasks
and Review Requests put oldest untaken/unreviewed work first, other unfinished
work next and finished work last.

Preserve the current HR-only analytics, Reviewer/Stage/status table presentation,
verified HR completion fallback, unsigned-form guards, ADMIN reporting scope,
collation/null-credit fixes, task ownership, incident visibility and lower Archive
panels. No test files or live data were changed. P14 remains paused.

Verification passed: `npm.cmd run check`; the three focused BrowserWorkflow cases
(3/3); the ADMIN review-list regression (1/1); Authorization and SharedUtilities
(33/33); transient mocked service/controller checks for submission-date filters,
registration fallback, cross-list/analytics independence, ordering and Archive
filters; targeted Prettier; and `git diff --check`. No browser or live database
was used. Rendered layout, actual MySQL filtering and behavior with the user's
archived records remain unverified.

### Preserved implementation checkpoint

At inspection, `main` matched `origin/main` at `8a67fa2` and the worktree was
clean. The latest committed correction restores the familiar Admin View HR
analytics: only current HR accounts qualify for reviewer lists, completed-form
counts and time credit. It removes the inferred **Historical HR** category and
restores the **Reviewer**, **Stage** and original status/waiting display. A
verified HR completer can still appear on a completed form task whose owner is
missing. Earlier collation and nullable-credit fixes remain in place. The
previous attribution plan's historical-role and phase/stage presentation choices
are superseded by the user's correction, even where older sections below describe
them as implemented.

The last correction passed a mocked HR analytics check, `npm.cmd run check`,
`Authorization.test.js` (21/21), the ADMIN reporting regression (1/1), and the
existing HR Performance task-action controller check (1/1). It also passed syntax,
targeted Prettier and diff checks. Those checks do not verify the corrected page
against the user's live records or its rendered appearance. The pending-form
conversion and the reported older unsigned form still require separate live
investigation and authorization before any repair. Do not infer an HR role from a
signature, task event or form audit.

P01-P13 are recorded complete, 13/28. P14 HR Reports remains paused until the
user explicitly resumes it. Preserve the ADMIN reporting restriction and the
completed layout corrections. Follow the user's no Browser Use/browser automation,
no test-file edits and no live startup/migration/repair instructions. Do not
commit, push or deploy without a new request. Read the applicable plan before
implementing another scoped change. Plans under Git-ignored `docs/` require
separate transfer; `docs/UserGuide.md` and this handoff are tracked.

Next-chat brief: Read `AGENTS.md`, this handoff, current Git status and the
relevant plan. Treat this section as the current checkpoint. Address only the
user's next request; keep P14 paused. Verify the actual affected behavior and
report source/mock checks separately from live or rendered verification.

## Latest handoff - December 14, 2026

### User correction - preserve HR-only analytics and original table presentation

The user rejected the added Historical HR category and Task Phase / Form Stage
presentation. This instruction supersedes the prior attribution plan's broader
reviewer-list and presentation decisions below. A form decision audit proves
the action, not that the actor held the HR role. Do not label HEAD or ADMIN
reviewers as former HR based on form/task activity.

`PerformanceService.js` restores current HR-account eligibility for final form
counts and time credits; it no longer adds inferred historical accounts. Completed
form task rows require a verified completer in the existing HR account list.
Ordinary HEAD work and conflicting completion evidence remain excluded. Verified
HR completion still displays its actor when task ownership is null, with no
invented ownership, taken time or credit. Task/history records are not changed.
The prior collation and nullable-credit corrections remain preserved.

The existing Review Tasks table again uses Reviewer, Stage and the original
status/waiting text. Only the reviewer value for completed forms uses the verified
HR completer. Phase/form-stage strings, combined statuses and lengthy assignment
explanations were removed from the ordinary table. SharedControls layout check:
Incident Task Assignments supplies the existing scroll-wrapper reference; the
same ten columns, 1,780px task table, sticky first column, wrapping cells, action
handlers, body replacement and ten-column empty state remain. No CSS changed.
Frontend asset version: `20261214-hr-analytics-scope-correction-1`.

Verification: a transient mocked service check passed for HR-only accounts and
counts, HR-only credit-query scope, HEAD final rejection exclusion, ordinary
HEAD task exclusion, null-owner HR completion, HR-applicant HEAD work, conflicting
actors, owner/completer disagreement, reviewer filtering, null credits and current
unassigned backlog. Markup/source checks confirmed the original column labels
and simple stage/status rendering. Existing authorization tests passed 21/21;
ADMIN reporting regression passed 1/1; the HR Performance task-action controller
test passed 1/1 using its existing Node.js DOM stub. No browser was launched.
`npm.cmd run check`, syntax, targeted Prettier and diff checks passed. No tests
were edited. Actual MySQL results and rendered fit remain unverified; no live
operation, startup, initialization, migration, deployment, commit or push ran.
P13 remains complete (13/28); P14 remains paused. The attribution plan is
Git-ignored and must be transferred separately when needed; UserGuide is tracked.

### Implemented correction - nullable task credit owner

The user reported `getDashboard` throwing at `credit_owner.toLowerCase()`.
Task events legitimately use a null credit owner when no reviewer earns time.
`PerformanceService.js` now excludes null owners from the reviewer-credit map
while retaining all recorded event time in task totals. Unknown credit is not
assigned to a reviewer. The collation and attribution corrections are retained.

A transient mocked dashboard call reproduced the reported TypeError before the
change. Afterward, null-only, mixed, empty and named credit cases passed, checking
recorded totals, reviewer credit and unassigned backlog. Existing authorization
tests passed 21/21 and the ADMIN reporting regression passed 1/1. Structural,
syntax, targeted formatting and diff checks passed. No test files changed.
Actual database rows and rendered behavior remain unverified. No startup,
database initialization, migration, live operation, deployment, commit or push
was performed. P13 remains complete (13/28); P14 remains paused.

### Implemented correction - HR performance query collations

After the task-seeding collation correction, the user reported the same MySQL
error in `PerformanceService.getDashboard`. The dashboard still had independent
cross-table email, employee-key and audit-record comparisons. Those comparisons
now reuse `sameCollationEqualsSql`; audit status-pattern comparisons explicitly
use `utf8mb4_unicode_ci` on both operands. Task-history actor lookup uses the same
helper. Completion evidence, conflicting-actor exclusion, permission scopes and
attribution rules are retained. No schema or stored data was changed.

Verification: `npm.cmd run check` passed for 140 JavaScript files;
`Authorization.test.js` passed 21/21; the existing ADMIN reporting regression in
`Test.js` passed 1/1. Targeted Prettier, syntax and diff checks passed. A transient
mock captured dashboard/history SQL and checked normalized comparisons and the
conflicting-actor exclusion. This checks generated SQL structure only; MySQL
execution and the rendered dashboard remain unverified. No test files changed.
No startup, database initialization, migration, live query, deployment, commit or
push was performed. P13 remains complete (13/28); P14 remains paused.

### Implemented correction - completed HEAD tasks and missing HR attribution

The user supplied Admin analytics rows marked Head / Completed / Unassigned
for reportedly fully signed forms, asked whether HR can approve without Take,
and requested that completed work identify the actual HR signer despite missing
assignment. Implemented
docs/CompletedFormTaskAttributionCorrectionPlan.md in the local workspace.

`PerformanceService.js` now attributes final form completions through matching
reviewer/status audit evidence, including historical HR reviewers whose current
role changed. Completed task rows resolve HR actors from final form evidence or
HEAD signer/task-event evidence; conflicts stay unknown. Ordinary officer HEAD
tasks are excluded from HR task rows, while HR-applicant HEAD work remains a
separate phase. The Admin View distinguishes task phase, current form stage and
status, assigned owner, and actual completer. Reviewer filtering follows the
completer on completed form tasks. No assignment or timing is synthesized.

The existing ADMIN reporting regression passes (1/1) and
`Authorization.test.js` passes (21/21). `npm.cmd run check`, targeted
formatting, `node --check`, and `git diff --check` pass. Transient in-memory
projection checks cover null-owner HR completion, officer HEAD exclusion,
HR-applicant HEAD attribution, owner/completer disagreement, reviewer filtering,
conflicting evidence, historical reviewers, and unavailable timing. A transient
TaskService check confirms an unowned task still returns 409 before writes and
phase settlement records its actor without creating ownership or time.

Two selected `HeadHrTransfer.test.js` cases fail on superseded HEAD-to-HR routing
expectations in unchanged task/form code; no tests changed. The rendered UI and
generated SQL remain unverified. The reported live rows and any repair remain
uninspected; no live operation, startup, migration, deployment, commit, or push
was run. The unsigned-form guard below is implemented locally but not deployed.
P13 remains complete and P14 remains paused. The attribution plan under ignored
`docs/` is local-only unless transferred separately.

### Implemented guard - older unsigned USER Leave in live Admin analytics

The user reports an older USER-role Leave form appearing in live Admin analytics
without officer approval/signature; a new local submission correctly stays out.
The form exists only live; its control number, saved stage and audit/task evidence
have not been inspected. Implemented
docs/HistoricalUnsignedFormHrStageGuardImplementationPlan.md without connecting
to a live database or changing tests.

`FormReviewEligibility.js` reuses the existing signature provenance rules. The
locked final approve/reject path now requires first-review evidence before task
ownership or any leave/Offset/asset/status/audit write. Review scope and Inbox,
TaskService source/take/assignment/sync/attachment, task seeding and HR
performance aggregates filter invalid/stale active form work while preserving
valid signed forms, HR-assigned HEAD tasks, direct-HR property exceptions,
terminal history and ADMIN direct submissions. The ADMIN reporting restriction
and layout changes remain preserved.

Verification: the three planned `Test.js` checks passed 3/3;
`Authorization.test.js` passed 21/21; review-scope/status checks passed 2/2;
`npm.cmd run check` passed (140 JavaScript files); and `git diff --check` passed.
Targeted Prettier formatting and `node --check` passed for all eight changed
JavaScript files.
Transient mocked checks confirmed the unsigned USER Leave hold, valid/audit-backed
signer acceptance, HR HEAD/property exceptions, terminal history, final approve
and reject stopping before writes, and filtering from analytics rows/backlog.
The unchanged task restart seeding test stopped before its assertions because
its stub returned a non-iterable DML result for the existing stale-task SELECT;
tests were not changed. Generated SQL was not executed against MySQL.

The live record and cause remain unconfirmed. The plan contains a prepared,
unexecuted read-only diagnostic and a conditional single-form correction proposal.
No live query/repair, startup/schema initialization, migration, deployment,
commit, or push was performed. P01-P13 remain complete (13/28); P14 remains
paused. Do not apply the HR-only converter to USER forms or reopen terminal
history.

### Active layout correction and Luna guidance - December 14, 2026

The user resumed the discussion paused for the urgent ADMIN fix and authorized
only the three corrections in docs/LayoutConsistencyCorrectionImplementationPlan.md.
They are implemented in the workspace: Executive Summary filters and Apply/Print
share one rebuild-safe toolbar, Archive responsibility panels have a scoped
16px gap, and reviewer-correction fields use a responsive grouped dialog.
P01-P13 remain complete (13/28); P14 HR Reports remains paused. Preserve the
separate ADMIN reporting fix below.

AGENTS.md now triggers a short required layout check in SharedControls.md for
new or changed surfaces, including generated controls and new-feature dialogs.
Use actual reference markup, the parent/child layout, matching selectors,
dynamic/hidden states and observable outcomes; inspect the final diff against
those outcomes. All 180 design entries remain. The plan records the concrete
references, the buildFilters node-preservation risk and limits of source-only
checks. Final source assertions passed, as did three existing BrowserWorkflow
checks, the unchanged ADMIN reporting regression, `npm.cmd run check`, targeted
Prettier, and `git diff --check`. No tests or browser automation were used.
Rendered appearance and print remain unverified; no live operation, startup,
migration, deployment, commit or push was performed. The implementation
checkpoint is saved in the active plan and history. Stop before P14.

### Urgent active plan - ADMIN form reporting regression, December 14, 2026

The user reported unrelated employee requests cluttering ADMIN Review Requests
and Inbox. Read docs/AdminReportingScopeRegressionFixPlan.md. The fix is
implemented in the workspace; deployment and live checks are pending. Commit
60a4185 removed the ADMIN current-primary/secondary-reporting wrapper from
FormReviewScope.js addBranch while changing HR routing. The shared ADMIN guard is
restored without reverting current HR policies. `reviewUserForm` also checks the
locked applicant's current primary/secondary reporting assignment before an
ADMIN first-stage action. The unchanged named regression test passes (1/1); the
existing reviewer role test passes (1/1); `Authorization.test.js` passes (21/21);
`npm.cmd run check`, targeted Prettier, and `git diff --check` pass. No tests were
changed. Live deployment/API reload and verification with two ADMIN accounts
remain pending. No migration, live-server operation, commit, or push was done.
The layout/Luna-guidance discussion was subsequently resumed as recorded above;
its scope does not authorize changes to this ADMIN fix.

### Layout pause/resume record - December 14, 2026

The user paused the layout discussion for the ADMIN regression, then explicitly
resumed it. The current brief above and docs/UiUxPageByPageImplementationPlan.md
supersede that pause. The three layout corrections are implemented; P14 is
still pending. The P13 record below preserves the earlier page implementation
and links the toolbar correction to the scoped record above.

### Latest UI/UX page implementation - P13 Executive Summary

The user explicitly resumed P13 Reports / Executive Summary. P01-P13 are now
complete (13/28); stop before P14 HR Reports. Executive Summary keeps its
existing ADMIN-only aggregate API and filters. Printed results now include the
returned date period, prior-year comparison date, and company/department
context. Apply/Print are grouped; loading marks the section busy and disables
Apply. Every chart has a data text alternative and an explicit empty state;
empty distribution tables now explain the result, with scoped column headers.
KPI and chart order, business values, notes, API, and permissions are preserved.

Verification: `Authorization.test.js` passed 21/21 before and after;
`npm.cmd run check` passed (139 JavaScript files, browser assets, module paths,
HTML IDs); targeted Prettier, `node --check public/js/Reports.js`, and
`git diff --check` passed. Tests were not changed. The test file verifies service
authorization, not UI behavior. No Browser Use, rendered or print check, live
API/database behavior, startup, migration, database initialization, deployment,
commit, or push was performed. Layout, assistive-technology output, and print
pagination remain unverified. Frontend asset version:
`20261214-p13-executive-summary-1`. P14 remains pending explicit resume.

### Latest implementation - immediate HR Master List edits, December 14, 2026

Implemented `docs/HrMasterListImmediateEditImplementationPlan.md`. An existing
linked account is identified from the locked `user_roles` row. HR and ADMIN
Master List edits to its role, password or reviewers now apply in the employee
transaction through the shared validated account writer. The real actor is
audited; saved disabled state and same-role extra permissions are preserved.
Only that employee's queued update is consumed by an explicit account edit.
Profile-only saves leave queued updates untouched. HR edits to a first-account
request still require ADMIN approval; editing its profile does not activate it.

The editor loads live account values before any queued update, identifies pending
first registrations and existing-account updates, previews the correct timing,
and reports the result accurately. README and User Guide were updated. Frontend
asset version: `20261214-hr-master-list-immediate-edit-1`. Submitted forms keep
their reviewer snapshots; the separate pending-HR-form correction remains its
own implementation with live conversion/form verification still pending.

Verification: `npm.cmd run check` passed (139 JavaScript files, browser assets,
module paths and HTML IDs); targeted Prettier and `git diff --check` passed. The
three planned existing test files produced the same pre-change baseline and final
result: 134 passed, 11 failed of 145. The unchanged failures are assigned HR
approval, two registration layout/header assertions, two Admin View assertions,
the Overtime spinner, NTE rendering, and four archive/responsibility assertions.
Tests were not modified. No rendered browser check or live SQL/database behavior
was verified; no startup, migration, database initialization, deployment,
commit or push was performed. Existing uncommitted work was preserved. P12 and
P13 are complete (13/28); P14 HR Reports remains pending explicit resume.

### Active correction - existing pending HR forms, December 14, 2026

The scoped corrective brief is
docs/HrPendingFormReviewerRollbackCorrectionPlan.md. Its implementation is now
complete in the workspace; its live conversion and the reported live form remain
unverified and pending. P12 and P13 remain complete (13/28); P14 is pending
explicit resume.

The existing Employees → Archive correction list now finds unconverted ordinary
HR requests, requests rolled back to the HR stage, and saved reviewer snapshots
that differ from current eligible Reports To assignments. It previews saved and
current reviewers and confirms primary/optional secondary reviewers through the
existing correction flow. The locked transaction persists HR_ASSIGNED and HEAD
for unsigned requests, increments the review revision, settles/synchronizes task
phases with work-time credit, records the audit event, retires old reviewer
ownership, and clears the new reviewers' read markers. Reports To saves count
affected unsigned HR forms through this same inventory and offer to open it.

Valid immediate signatures are preserved; a signed request rolled back to HEAD
returns to HR without asking for a second signature. Legacy ADMIN name/time-only
forwarding is recoverable only when the matching FORM_HEAD_SIGNED audit evidence
exists; its provenance is retained while operational attribution is cleared.
Unknown or conflicting signature evidence stays held. Completed forms and
direct-HR property templates are excluded from repair. No leave, Offset or
property approval is performed by correction.

Verification: `npm.cmd run check`, targeted Prettier, and `git diff --check`
passed. Transient in-memory checks passed for legacy/stale stage repair, actual
reviewer scope, signature/status display, valid-signature preservation, audited
ADMIN forwarding, unknown-evidence hold, completed-history exclusion, and the
property exception. Seven relevant existing test files reported 195 passed and
32 failed out of 227; the failures match the recorded superseded Head HR / Exec
Approval expectations, BrowserWorkflow assertions, leave balance assertion and
EmployeeEmailIntegrity mocks missing the responsibility schema/query shapes.
No test file changed. No rendered check or live API/database verification ran.

Remaining: additive schema preparation, target identification/read-only
inspection, explicit per-form correction or reviewed bulk conversion, and
verification of the actual form's signature block, reviewer list/count, detail
actions and Inbox remain pending. No startup, setup/database initialization,
live migration, deployment, commit or push was performed. Frontend asset version:
`20261214-hr-review-correction-1`.

### Earlier workspace implementation checkpoint - December 14, 2026

The user completed Q1-Q14 and authorized implementation of
docs/HrFormReviewAndResponsibilityHandoverImplementationPlan.md. Its
implementation checkpoint is authoritative; it supersedes older
ordinary-HR/Head HR routing requirements while preserving their history. The
workspace implementation is complete. The additive schema, pending-form
conversion, live handovers and deployment have not been run.

HR and Head HR forms return to assigned HR/ADMIN immediate signing, then final
HR approval, including existing pending requests. The same HR may perform both
stages through separate actions. Preserve completed requests, valid immediate
signatures and direct-HR property-template exceptions. Missing assigned
reviewers require correction; Head HR fallback and the new/pending Executive
Approval route are removed. Historical Executive Approval documents stay intact.

HR and ADMIN may perform narrowly scoped responsibility handovers, including
existing privileged and incident duties, without broader account/settings or
case-reading powers. Transfers act immediately; unresolved duties may remain
listed while archive/separation removes access. Repair already archived holders
without restoring them. Personal requests, assets, signatures and incident
responses stay with the employee and are flagged for resolution, not silently
approved, cancelled, transferred or answered by a replacement. Preserve the
last usable ADMIN safeguard. See the plan for conversion, durable queue,
concurrency, verification and deployment boundaries.

Verification: `npm.cmd run check`, targeted Prettier and `git diff --check`
passed. The 12 relevant existing test files reported 245/277 passing and 32
failures: baseline BrowserWorkflow/OTHER failures, tests asserting superseded
Head HR/Executive Approval behavior, and archive/restore mocks without the new
queue SQL. Test files were preserved. Database behavior, conversion, rendered
UI, accessibility and deployment remain unverified. No Browser Use, database
initialization, live mutation, startup, deployment, commit or push was performed.
See the plan's implementation checkpoint for the exact breakdown and remaining
deployment work. The two existing employee archive restore confirmation/status
tests also passed as a focused run (2/2).

### Preserved UI/UX checkpoint

The user works with a planner/prompt writer and manually switches to Luna for
implementation. Planning requests produce inspected, concrete instructions;
they do not authorize application implementation. The latest saved active plan
records **P01-P17 complete, 17 of 28**. P17 Reports / Update Changelog is
complete. **P18 Incident Management / File** is next only after explicit resume.
Complete only that page when resumed, save the checkpoint and stop before P19.

Read AGENTS.md, relevant README sections, the current
docs/UiUxPageByPageImplementationPlan.md, and docs/SharedControls.md. Read
docs/HrisUiUxRulesForLuna.md completely (11 categories, 180 entries), retrieving
truncated output. Consult only relevant parts of
docs/UiUxPageByPageImplementationHistory.md; do not reload the whole archive.
The active plan and latest user directions supersede old checkpoint wording.

Preserve the existing layout, warm palette, navigation, feature organization and
working behavior. Modernize spacing, hierarchy, proportions and familiar
interactions; prioritize Jakob's law throughout. Inspect each page fully,
including role variants, tabs, forms, popups and generated controls, before
choosing changes. Repeated button/label fixes and rule-compliance claims do not
substitute for the page's own diagnosis and observable outcomes. Reuse existing
controls/helpers; no frameworks, dependencies or broad rewrites.

Keep the user-approved Master List filter pattern across headers: no visible
above-field labels; descriptive defaults/search placeholders and explicit
accessible names. Ordinary data-entry forms keep labels. Controls use contextual,
responsive sizing, not universal equal dimensions. Attendance Apply/Refresh stay
an adjacent equal-sized pair; its header stays in one control row when space
permits and wraps only when necessary on narrow screens. Keep readable date
text, compact square pickers, and table-contained horizontal scrolling. Preserve
Miscellaneous (Other) accounting: stored Others maps to OTHER, manually funded
yearly eligibility/balance, paid deductions and no unpaid deductions/history replay.

No Browser Use or substitute browser automation. Do not create, append to or
modify test files unless explicitly requested; preserve existing tests and any
existing test edits. Relevant existing tests, npm.cmd run check, targeted
formatting and git diff --check may run. Do not invent substitute permanent test
scripts. Report what was actually checked; rendered fit/touch/accessibility
output remain user-owned/unverified. No startup, migrations, live mutation,
deployment, commit or push as a verification step. Preserve the current worktree.

P12's recorded checks remain in its history. For P13, the existing
`Authorization.test.js` passed 21/21 before and after; `npm.cmd run check`,
targeted formatting, `node --check public/js/Reports.js`, and `git diff --check`
passed. The authorization test covers the service permission path, not the UI.
Rendered and print output remain unverified. Earlier broad BrowserWorkflow runs
had four failures without a pre-change baseline; retain that uncertainty rather
than calling them proven pre-existing failures.

For P14, source assertions passed; focused BrowserWorkflow report-detail and
sort checks passed (2/2); Authorization passed (21/21); the employee-output
report check passed (1/1); `npm.cmd run check`, targeted Prettier,
`node --check public/js/Reports.js`, and `git diff --check` passed. A separate
baseline report test has a stale `record_id` versus `seq_no` expectation. No
tests were edited. Rendered layout, assistive-technology output, and print
pagination remain unverified; Browser Use remains prohibited.

P14's follow-up compacted the HR Reports controls for wide desktop viewports
and suppresses only the empty “Filters: none” caption text. Source assertions,
`npm.cmd run check`, focused BrowserWorkflow (2/2) and employee-output (1/1)
checks, syntax, formatting, and `git diff --check` passed. No tests changed.
Rendered one-row fit remained unverified at that checkpoint; P15 was later
explicitly resumed and is recorded below.

P15's Audit Logs follow-up caps the two date-time filters at a readable 230px
basis, groups Apply/Clear, and names the keyboard-scrollable five-column table.
The existing audit filter test passed (1/1), Authorization passed (21/21),
`npm.cmd run check` passed (140 files/assets), and source assertions,
formatting and `git diff --check` passed. No tests, permissions, service,
stored audit history or live data changed. Rendered layout and assistive-
technology output remain unverified.

P16's composer and recipient dialog have no added audience explanations; the
shell title, previous-announcement list, popup content and 16px panel gap remain.
`AnnouncementAudience.test.js` passed (4/4), the focused existing
notification-popup check passed (1/1), and `npm.cmd run check`, targeted
Prettier, JavaScript syntax checks and `git diff --check` passed after the
correction. No tests, permissions, server, database, recipients, acknowledgment
or stored history changed. Rendered variants remain unverified.

For the UI/UX sequence only: after the user's next explicit UI/UX resume,
inspect and implement only P18 from the active plan. Save actual outcomes/limits
in history, update its checkpoint and stop before P19. The separately authorized
feature plans above do not advance the UI/UX sequence. The dated details below
are reference history; their earlier P11-P13 pending instructions are
superseded here.

## Shortcut and model setup

The user uses **Sol 6.1 for planning** and **Luna with high reasoning for
implementation**, switching models manually. The user may change these choices.
Model switching can happen in the same chat. A new chat should read this file and
the relevant saved plan; it need not receive the old conversation again.

**"instructions for next fixes:" followed by requirements means:**

1. Act as the planner. Read README.md, AGENTS.md, relevant documentation, and the
   affected UI/API/service/data paths. Check existing implementations and tests.
2. Resolve routine choices from the code and approved rules. Ask only material
   questions that cannot be answered from those sources; keep questions concise.
3. Write a scoped implementation plan under docs/ with concrete behavior,
   affected files and reusable code, permission/data/history implications,
   deployment steps if needed, and targeted acceptance checks. Include the
   applicable project rules by reference and call out task-specific constraints.
4. Finish with the saved plan path and a ready-to-paste command:
   `Implement docs/<PlanName>.md. Follow AGENTS.md and the plan's scope and verification steps.`
5. Stop at the plan. Implement only after the user requests implementation.
   The implementation model reads the plan, verifies its assumptions against
   current code, completes the authorized scope, and reports actual verification.

The user should not have to repeat "write the plan and instructions, then I will
switch models." The shortcut already carries that instruction. An explicit
request to implement a plan authorizes its scoped work; it does not require
another round of approval for the same changes. The agent cannot switch the
user's selected model itself.

## Working preferences to preserve

December 11 testing instruction: stop creating `.test.js` files and stop adding
to or modifying existing test files unless the user explicitly requests test
work. Preserve existing tests and uncommitted test changes; this does not
authorize deleting, splitting or rewriting them. Use relevant existing tests,
`npm.cmd run check`, formatting/diff checks and focused source inspection.
Report coverage gaps honestly; do not create permanent substitute test scripts.
No Browser Use; rendered checks remain user-owned. This user instruction
supersedes older requirements to add/extend tests in AGENTS.md, skills or plans.

- Employee identity: the user explicitly requires the current Hik-Connect person
  code as the sole EmployeeID **including internal employee keys**, replacing
  EMP-prefixed keys as well as former employee numbers. Preserve leading zeros.
  This is not satisfied by display substitution. Implementation/migration scope
  is recorded in docs/CanonicalEmployeeIdMigrationImplementationPlan.md.
  Hold unmatched records for correction; preserve original signed documents.
- The user has designated **pause** as a checkpoint command. On receiving it,
  finish only the current safe operation, save the active scope, confirmed answers,
  open questions, inspected paths, and exact next step in the current plan, then
  stop. Resume from that checkpoint when asked; do not restart the interview or
  discard earlier requirements. This also applies when pause arrives mid-task.
- Keep changes small, complete, and reviewable. Reuse existing controls and
  business logic. Avoid speculative features, broad rewrites, dependencies, and
  permanent machinery for one-time tasks unless necessary and justified.
- Preserve working flows, historical documents, employee records, server-side
  authorization, and shared visual formats. Protect secrets and use isolated
  data for mutation checks. Identify the target database before any reset.
- Broad manual QA is paused. Run only checks relevant to approved changes.
  Report blocked/unverified steps promptly rather than repeatedly retrying or
  counting partial coverage as passed. Keep existing results in the QA records;
  fixes outside the approved task need approval.
- Give concise, actionable progress and honest verification. Offer one-line
  commit messages at meaningful completion points when requested/appropriate;
  do not commit, push, or deploy merely because a plan was implemented.
- For a release, provide dated version notes in plain language covering only
  features and behavior users see. Match this format:
  `Version MM/DD/YYYY` followed by short bullets. Separate implemented changes
  from deployment actions whose completion has not been verified.

## Current project checkpoint

The site is being used/deployed. Netlify setup was cancelled; the existing
Apache, Node/Express, and MySQL architecture remains. The separately planned
HR review/handover feature is described in the latest handoff above; the
preserved UI/UX checkpoint is below.

Recent completed work, as recorded in Git through December 1, 2026. The HR
workflow bullets are preserved history and are superseded by the December 14
implementation checkpoint above:

- Roles renamed throughout from STAFF to USER and SUPERVISOR to OFFICER.
- The 2026 SL/VL closure runs once per database during API startup, preserving
  history and normal 2027 allowances. Deployment/reset success on the live
  database has not been independently verified in this chat.
- HR forms honor assigned reporting relationships. "HR supervisor" is a job
  title/reporting relationship, not a new role. Assigned eligible HR reviewers
  and the designated Head HR can review; one task owner makes the final
  approval/rejection. Another HR reviewer's approval informs Head HR through
  Inbox only. HR forms use Employee Signature and HR Approval without an
  additional Head HR signature/stage. Groups and reporting levels are variable.
- Admin can assign current eligible HR reporting reviewers to an older pending
  form. Explicit reassignment repairs that form's reviewer snapshot; existing
  signed/completed stages are preserved.

Reference the current code and docs/UserGuide.md for exact behavior. The HR plan
is docs/HrReportingHierarchyImplementationPlan.md. Supporting QA notes are at
docs/qa/2026-12-01/HrReportingHierarchyVerification.md when present. Recent work
had targeted mocked tests and structural checks; live database behavior and
end-to-end deployment were not thereby verified.

## Persistence and next-chat instruction

### Active UI/UX cleanup handoff — December 15, 2026

Use docs/UiUxPageByPageImplementationPlan.md as the compact, authoritative
execution brief and checkpoint. Read docs/HrisUiUxRulesForLuna.md completely:
all 11 categories and 180 entries, retrieving truncated ranges. Both planner
and implementer must do this in a new chat or after the guide changes.

Latest checkpoint after the user's explicit P17 resume: **P17 Reports / Update
Changelog is complete**. P01-P17 are recorded, 17 of 28; P18 Incident
Management / File remains paused until explicit resume. The field label says
Changelog message; role labels have a 32px minimum target height and still wrap.
All five roles remain checked by default, and ADMIN-only permission, audience
selection, publication feedback and stored history are unchanged.

Existing `Changelog.test.js` passed 17/17. Focused BrowserWorkflow checks for
selected-role publishing/retry and empty-audience rejection passed 2/2.
`npm.cmd run check`, targeted Prettier, source assertions and `git diff --check`
passed. No test files changed. No Browser Use, rendered role variants, live API,
or database operation was used. Rendered wrapping, focus and screen-reader output
remain unverified. Asset version: `20261215-p17-changelog-1`. See the active plan
and implementation history. Stop before P18.
Dated P16 and earlier checkpoint notes below preserve prior history; the active
plan is authoritative and stops before P18.

The previous plan/root UI notes were archived without losing their content in
docs/UiUxPageByPageImplementationHistory.md. Read only history relevant to the
current page, earlier user decisions, shared behavior or known failures. Old
checkpoint and instruction wording there is superseded by the active plan.

P09 Attendance and the P10 follow-ups are recorded (P01-P10, 10 of 28). The
table-width regression is corrected: the scoped allowance selector overrides the
shared minimum-width rule, keeps heading words intact, and restores horizontal
scrolling inside the existing wrapper. Preserve Miscellaneous accounting and
prior fixes. The user confirmed one manually enabled/funded yearly Others pool,
paid deductions, and no unpaid deductions. P11 remains pending until explicit
resume.
After the user's screenshot showed the balance number should be centered and the
native spinner at the field's right edge, the six editable fields remain 86px
wide, the number is centered, and the added trailing padding was removed so the
browser can place the spinner at the right edge. Preserve that approved field
treatment during the table-width correction; do not advance to P11.

Latest authorized correction: standardize page-header filters across existing
pages and role variants using Master List as the reference. Completed December
11, 2026. Visible above-field filter labels were removed while accessible names,
filter values/defaults, date formatting, responsive behavior and actions were
preserved. Attendance now shows All Departments after dynamic option rebuilding
and Status: All Statuses initially. Leave Allowance has descriptive active,
archive and year choices. The same pattern covers HR Overview/Performance,
Employee Dashboard/Archive, submission/review, Reports/Inbox/Executive/Audit,
and Incident Track/History/Review/violation lookup. Master List and Assets
already matched the reference and remain intact. Ordinary data-entry labels,
business rules, and the latest responsive/table fixes are preserved.

The shared DateTimeInputs wrapper now supports noneditable in-control From/To
prefixes for filter dates. Audit and HR Performance date controls have scoped
width allowances to keep filled values readable. Asset version:
`20261211-filter-header-standardization-1`.

Verification: focused BrowserWorkflow source/controller checks passed 8/8. The
full BrowserWorkflow file passed 85/89; its four failures are the same four
listed in the previous responsive-sizing checkpoint. No pre-change baseline is
available, so they are not claimed as pre-existing. `npm.cmd run check` passed
for 135 JavaScript files, browser assets, module paths and HTML IDs. Targeted
Prettier and `git diff --check` passed. Rendered visibility, assistive
technology output and responsive/zoom fit remain unverified; no Browser Use or
substitute automation was used. Progress stays P01-P10, 10/28. Stop before P11;
it remains pending until explicit resume.

Attendance filter reuse follow-up, also completed December 11: the employee
search now uses the same direct toolbar input pattern as Master List. The visible
Date prefix was removed while preserving the date control's accessible name, so
the editable display field fills the freed prefix width. The status summary has
a 160-180px width and stays on one line when available space permits. Keep its
existing multi-select behavior; Master List's status control is single-select.
Focused BrowserWorkflow source/mock-DOM checks passed 4/4; `npm.cmd run check`
passed for 135 JavaScript files, browser assets, module paths and HTML IDs.
Targeted Prettier and `git diff --check` passed. Asset version:
`20261211-attendance-filter-reuse-1`. Rendered sizing remains user-owned and
unverified; no Browser Use was used. P11 Assigned Assets remains pending until
the user's explicit resume.

Prior completed correction: Attendance only. Leave Allowance and
Master List remain preserved. Styles.css now gives Attendance a width budget
that keeps Previous/Date/weekday/Next, filters, Apply, and Refresh on one row
when available space permits. Apply/Refresh use equal grid tracks, with an
independent loading slot. Forced row breaks were removed from the 800px and
600px Attendance rules; the date group reflows at narrow widths while retaining
the generated input, visible date, picker, and source-order navigation.

Verification: focused BrowserWorkflow source/markup and controller tests passed
2/2; Attendance date/filter validation passed 1/1; `npm.cmd run check`, targeted
Prettier, and `git diff --check` passed. Asset version:
`20261211-p10-attendance-toolbar-1`. No Browser Use. Rendered fit, touch,
sidebar/zoom behavior, loader states, and unchanged neighboring pages remain
user-owned/unverified. Progress stays 10/28; P11 remains pending.

Prior completed correction: review responsive button/control sizing across all
previously implemented pages P01–P10, starting with the supplied Leave Allowance,
Attendance and Master List screenshots. The active plan's current working brief
supersedes literal equal-size/fixed-width instructions where they break layout.
Use contextual shared variants and responsive action groups; protect nested date
pickers from broad toolbar-button flex rules. Avoid oversized isolated Save
bars, label-height Apply buttons, crushed date text and spacer-created gaps.
Preserve prior table/accounting fixes. This correction is complete; stop before
P11; it does not advance the page sequence. See SharedControls.md for the updated
sizing principle. No Browser Use; rendered fit remains user-owned/unverified.
Verification: four focused responsive source/markup checks passed. The full
`BrowserWorkflow.test.js` run passed 82/86. Four failures remain:

- `employee registration renders personal details, address fields, and repeatable family sections`
- `Admin View exposes chart data and contextual task actions without restricted incident details`
- `registration exposes the supplied workbook headers without moving existing controls or submitting generated fields`
- `current issued NTE identifies the recipient and excludes internal HR actions for its employee`

No pre-change baseline was run, so these failures are recorded without claiming
they are pre-existing.
`LeaveAccounting.test.js` passed 33/33. `npm.cmd run check`, targeted Prettier,
and `git diff --check` passed. The Overtime spinner source check passes. These
source/controller checks do not verify rendered responsiveness. Asset version:
`20261211-p10-responsive-control-sizing-1`. Preserve all uncommitted work;
P11 remains pending until explicit resume.

Start each authorized page with its user's task, complete surface/workflow
inventory, and a fresh whole-page design diagnosis. Modernize hierarchy,
density, spacing, typography, surfaces and familiar interactions within the
existing layout, palette and business rules; prioritize Jakob's law across
all surfaces. Repeated button/label/hover fixes cannot stand in for that review.
Assess every rule, but record findings and meaningful decisions concisely
instead of repeating all 180 names and eleven tables. Show exact before/after
outcomes and distinguish source/test evidence from rendered verification.
Do not manufacture new defects or superficial edits to make pages look different.

Follow AGENTS.md, current code, shared controls and relevant checks. Do not use
Browser Use, resume page work from a status/documentation request, or run
background continuation. After one page, save its compact result in the history,
update the active checkpoint, and stop until explicit resume. The user's
rendered-check waiver remains; do not add another approval gate.

The docs files are Git-ignored locally and need separate transfer across
machines. The remaining dated project notes below are historical context.

Latest implementation checkpoint (December 7, 2026):
`docs/LeaveAllowanceAndOffsetImplementationPlan.md`. The leave allowance,
multiple-duration, and Offset redesign is implemented in the workspace only;
all 25 policy answers remain saved. It uses the current central employee
identity and must be deployed after the separate canonical employee ID
migration. Offset expires after 60 days excluding Sundays, counting approval
day unless Sunday. The 2026 annual/rank grant lock stays; explicit HR corrections
and newly earned Offset are allowed. No database connection, migration, restart,
deployment, or commit was performed. Visual desktop/mobile QA and live SQL
behavior remain unverified. `npm.cmd run check`, focused leave/assets tests,
formatting, and `git diff --check` passed. The full suite has 18 failures outside
the leave-accounting tests; see the plan for the exact verification record. Do
not run the unrelated demo cleanup.
AGENTS.md points here so the shortcut can work without repeating this setup.
If a new chat needs an explicit starting prompt, use:

`Read AGENTS.md and PLANNER_HANDOFF.md. Instructions for next fixes: <requirements>`

The root handoff is outside the ignored docs/ directory so it appears in Git
changes. New plans and QA notes under docs/ may be ignored by .gitignore; check
their tracking status and report it before a cross-machine handoff. A plan file
that exists only locally will not arrive on another machine through git pull.
