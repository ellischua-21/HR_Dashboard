# Planner and implementer handoff

Updated December 11, 2026. This file preserves the user's workflow across chats.
Follow AGENTS.md for project standards; inspect current code and Git status before
relying on the dated implementation context below.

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
Apache, Node/Express, and MySQL architecture remains. No separate feature
implementation is pending; the active UI/UX checkpoint is below.

Recent completed work, as recorded in Git through December 1, 2026:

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

### Active UI/UX cleanup handoff — December 10, 2026

The user authorized a top-to-bottom cleanup preserving the existing layout,
palette, feature organization, and working behavior. Read
`docs/UiUxPageByPageImplementationPlan.md` for all role-specific pages, forms,
popups, and the saved checkpoint. Read `docs/HrisUiUxRulesForLuna.md` in full:
all 11 tables and 180 assessed entries, with no skipped/truncated ranges.
Follow the plan's mandatory design-rule application section: map named rules
to controls/states, record actual selected animation scale/timing/easing and
justified non-use, and account for all 11 categories before page completion.
The P01/P02 first-pass records do not establish exhaustive 180-entry per-page
coverage. P01 through P08 visible-improvement rework now each record all 180
entries across 11 categories, named outcomes, motion values/non-use, and
acceptance checks. P08 Employees / Master List is complete; pause at P09
Employees / Attendance until the user's next explicit resume.
The user may switch to Luna manually. The P01 through P08 visible-improvement
reworks are implemented in the workspace under the explicit request. P01–P05
have first-pass changes and checks recorded, but the user reported no meaningful
visible/interactive improvement and requested reworking everything from the top.
The current rework checkpoint is 8 of 28 pages: P01 My Dashboard, P02 HR
Overview, P03 Admin View, P04 Forms / Fill Out, P05 My Submissions, P06 Review
Requests, P07 Employees / Registration, and P08 Employees / Master List. Resume
at P09 Employees / Attendance only after the user's explicit resume command.
The user confirmed a P07-specific planning addendum in the page-by-page plan:
use its server-backed required-field map; group Corporate/Primary/Secondary
emails above phone fields; move Reports To into the former secondary-reviewer
cell as Primary Officer/Head, with Secondary Officer/Head directly below in the
same column and other role/password cells unchanged; remove assignment guidance
and the top-left `r_cancel` X plus its handler; remove Age's spinner while keeping
it read-only and calculated. Preserve reviewer IDs, account rules, saved values,
and shared detail-renderer grouping. P07 was implemented at the 7 of 28
checkpoint; P08 is complete below. Do not begin P09 before the user's next
explicit resume.
No extra interview or repeated layout approval is needed.
P01/P02/P03/P04/P05/P06/P07/P08 results,
source/check evidence, rule coverage, and unverified rendered checks are
recorded in the plan. P01 now has equal-width Refresh/View Time Logs
actions, matched 44px icon targets, flatter summary/attendance surfaces, a
familiar profile disclosure, a regular note, and a recognizable shared calendar
icon. P02 has equal larger filter actions, clearer metric figures, consistent
analytics-card accents, stronger doughnut colors, and no false hover lift on
static cards. P03 has equal 44px filters and task actions, the restored
clay/sage/gold KPI color cycle with tabular figures, compact View task actions
with task-specific accessible names, and a fixed-width shared dashboard mode
switch. Report headings are aligned, panels remain static, and dialog titles
identify their task. P01's icon change affects other generated date controls without
completing those pages. Seven focused P01, two focused P02, four initial P03,
and five P03 user-review follow-up BrowserWorkflow tests passed; `npm.cmd run check`, targeted formatting, and
`git diff --check` passed. No Browser Use or live data was used; rendered checks
remain user-owned and unverified. The P03 shared assignment-dialog styling also
reaches UserDashboard, Incident Review, and Incident Workflow; that dialog was
outside the P03 page acceptance. At the P05 checkpoint, My Submissions was
complete; Review Requests, Incident Review, and the related workflow surfaces
remained pending their own checkpoints. P04 now uses existing clay/sage/gold soft surfaces for
its eight catalog cards, removes the gold icon's white tile, uses full-width 44px
Open actions, and sets both applicant dialogs to 44px buttons; its loader asset
version is `20261210-p04-visible-rework-2`.
`npm.cmd run check` and `git diff --check` passed for this P04 presentation-only
rework; no tests were run. Rendered form/dialog checks remain user-owned and
unverified. P05 now gives View/Edit/Print in My Submissions fixed-width 76px by
44px targets with 8px gaps in a stable 244px group; Print stays in its final slot
when Edit is hidden. Actions have serial-specific accessible names. Static P05
summary cards and its page panel no longer show a hover shadow;
the existing status palette stays intact. Its `npm.cmd run check` (135 JavaScript
files, browser assets, module paths, and HTML IDs) and `git diff --check` passed;
no tests or Browser Use were run. P05 rendered checks remain user-owned and
unverified. After P05 completion, the user requested a form-control follow-up:
Leave and all seven generic applicant templates now use equal 76px by 44px
Add/Delete controls, aligned 44px date fields and square calendar buttons, and
right-aligned Clear buttons in the Submit/Cancel row. The Head/HR signature
dialogs use the same Clear placement beside Approve/Cancel. The visible “Delete
removes the last row” helper and its hover title were removed; populated-row
delete confirmation remains. Loader cache version: `20261210-form-dialog-controls-1`.
`npm.cmd run check`, `git diff --check`, and
Prettier for `UserDashboard.js` and `UserDashboard.html` passed; no tests or
Browser Use were run. This follow-up does not complete P06 Review Requests.

The next user-requested cross-cutting follow-up replaced form/dialog Cancel and
Close controls with plain top-right × buttons across applicant, signing,
rejection, restore, employee registration, employee/asset/incident details, and
generated task-assignment/history dialogs. Existing control IDs and dismissal
handlers remain; primary form actions are unchanged. The × has a transparent
44px target, no border or hover fill, an accessible name, and keyboard focus
outline. Choice-based confirmation buttons and the employee preview's Back
action remain. Loader/cache version: `20261210-form-date-entry-width-1`.
`npm.cmd run check`, `git diff --check`, and formatting for touched HTML/JS
passed. No tests or Browser Use were run. Rendered dialog positions and narrow
screen behavior remain user-owned and unverified. At that checkpoint P06 Review
Requests remained next; this follow-up did not mark it complete.

The date-control sizing was corrected after the user reported that the 44px
date field and 32px calendar button did not match adjacent ordinary fields.
Leave and generic applicant date/time text fields now inherit the ordinary
`--control-height` (currently 38px); inline picker width, height, and minimum
height use the same token. This supersedes the earlier applicant-form 44px/32px
size instructions, not the scoped P01 attendance layout. Keep the inline layout
and `DateTimeInputs.js` behavior. Cache version:
`20261210-form-date-shared-height-1`. Rendered alignment remains user-owned and
unverified. Structural, index formatting, and diff checks passed; no tests or
Browser Use were run for this CSS-only correction. P06 was pending at that
dated checkpoint.

P06 Review Requests is now complete. The review-row View and role-allowed task
buttons use a wrapping row of 76px by 44px targets with 8px gaps; ownership and
reviewer details sit below at full cell width. P06's generated submitted-date
calendar buttons match the text field height (`--control-height` desktop, 44px
at the existing mobile breakpoint). Static metric cards and the panel keep
their warm palette and no longer lift on hover. Page and review-dialog buttons
use the existing immediate inset pressed treatment; no workflow, permission,
server, or API behavior changed. Cache version:
`20261210-p06-review-requests-rework-1`.

`npm.cmd run check`, 5 focused P06 `BrowserWorkflow.test.js` cases,
`git diff --check`, and Prettier for `public/index.html` and
`tests/BrowserWorkflow.test.js` passed. A pre-edit run of the full
`BrowserWorkflow.test.js` had 58/62 passing; the four existing failures were
unrelated employee registration, Admin View chart interaction, stale
registration header expectations, and NTE recipient wording. The full file was
not rerun after this CSS and test-title-only change. Rendered checks remain
user-owned and unverified; Browser Use was not used. Historical checkpoint: 6 of
28 pages; this P06 checkpoint is superseded by the P07 implementation record
below.

P07 Employees / Registration is complete. Contact Information now keeps the
two addresses first, then Corporate/Primary/Secondary Email on one wide row,
with Mobile and Company Contact Number together below. Account Access now uses
the confirmed four-column layout: Assigned Role, Primary Officer/Head, Password,
and Confirm Password; optional Secondary Officer/Head sits directly under the
primary reviewer. At narrower widths the grids retain logical DOM and keyboard
order. The existing generated `reports_to` control, selected email, search
component, and handlers move into the primary slot; its employment metadata
remains for shared detail rendering. The assignment paragraph and registration
`r_cancel` X/handler are removed. Age uses a read-only text input and the same
`DateUtils.ageOnDate` calculation.

Required markers and preview validation now reflect the existing server rules,
including create/edit EmployeeID state, account request changes, role-specific
reviewers, optional secondary selection, password confirmation, church
selection, and future/due separation. Corporate and Primary Email remain
alternatives. Existing profile-only edits do not start an account request;
editing an employee without account access can create the first request by
entering account details. A due separation hides account controls and keeps
reviewer text in the legacy `reports_to` field. Existing account outcomes and
server/API behavior remain unchanged. Reused `RequiredFields.js`,
`EmployeeSearch.js`, `FormStatus`, `DateUtils`, and existing employee/account
services; no server, schema, migration, API, or dependency changes were made.
The Siblings, Children, and Organizations Add buttons also have a consistent
56px width and 8px separation from their tables, scoped to Registration; their
theme, height, and table behavior remain unchanged.

P07 files: `public/views/Employees.html`, `public/js/Employees.js`,
`public/css/Styles.css`, `public/css/Theme.css`, `public/index.html`, and focused
`tests/BrowserWorkflow.test.js` coverage. Cache version:
`20261211-p07-registration-rework-2`.

Latest verification passed: `npm.cmd run check` (135 JavaScript files, browser
assets, module paths, and HTML IDs); 5 focused P07 BrowserWorkflow cases;
45 EmployeeEmailIntegrity cases; 2 focused CleanupRegression HR/ADMIN parity
cases; Prettier for `Employees.js`, `Employees.html`, and `public/index.html`;
and `git diff --check`. Whole-file Prettier checks for
`Styles.css` and `Theme.css` remain non-clean in both the current workspace and
`HEAD`; their existing CSS formatting was retained. The pre-edit baseline
already had stale registration assertions for nonexistent `landline_no` and
obsolete workbook headers/layout; those tests were not changed. A full
`CleanupRegression.test.js` run has one unrelated stale `seq_no` vs `record_id`
assertion failure (12 passed, 1 failed). A combined BrowserWorkflow selection
also hit the stale `landline_no` assertion before the table-editor assertions;
the focused P07 state cases pass. The full suite and full BrowserWorkflow file
were not run. Rendered desktop/mobile, keyboard,
required-star, and Age spinner checks remain user-owned and unverified; Browser
Use and live data were not used.

Historical P07 checkpoint: 7 of 28 pages, P01 through P07 complete. P08's
current implementation checkpoint follows.

## Current UI/UX checkpoint — P08 Employees / Master List

P08 is complete for HR and ADMIN. Sortable column headings now use native
buttons with `aria-sort` and a decorative direction arrow; nonsortable headings
are plain text. Employee rows retain click and Enter behavior, add Space
activation without page scrolling, and show a visible focus outline. The search
accessible name identifies name/EmployeeID, the empty state refers to the active
search and filters, and the import heading/template action use clearer labels.
The static import panel has no false hover lift. Existing table columns, widths,
frozen No./Name/EmployeeID offsets, account-status strip, palette, details group,
archive/restore confirmations, import/export flows, and server checks are
preserved. The shared immediate press shadow is reused; no animation was added.

P08 source review covered the HR/ADMIN list, filters, account status, details,
edit/print/archive/restore visibility, import mapping/validation/commit, export,
and direct server authorization. All 180 guide entries across 11 categories,
named decisions, motion values/non-use, and acceptance checks are recorded in
`docs/UiUxPageByPageImplementationPlan.md`.

P08 files: `public/views/Employees.html`, `public/js/Employees.js`,
`public/css/Styles.css`, `public/css/Theme.css`, `public/index.html`,
`tests/BrowserWorkflow.test.js`, `docs/UserGuide.md`, and the plan/handoff.
Asset version: `20261211-p08-employee-master-rework-1`.

Verification passed: `npm.cmd run check` (135 JavaScript files, browser assets,
module paths, and HTML IDs); two focused BrowserWorkflow tests (sort/keyboard
interaction and read-only details); two focused CleanupRegression tests
(report field grouping and all-row list query); Prettier for `Employees.js`,
`Employees.html`, `BrowserWorkflow.test.js`, and `public/index.html`; and
`git diff --check`. Whole-file CSS Prettier was not run because these files
already had baseline formatting differences. No full test suite, live data,
actual import/export file, API server, or Browser Use was used. Rendered table
overflow/frozen columns/status alignment, sort and focus appearance, import,
export, print, screen reader, mobile/touch, zoom, and motion checks remain
user-owned and unverified.

Current checkpoint: 8 of 28 pages, P01 through P08 complete. Pause here and
resume P09 Employees / Attendance only after the user's explicit resume.

Preserve prior working changes. The user explicitly
requires modernizing the look and prioritizing Jakob's law across every surface
and role/state variant; follow the complete guide's modernization and familiarity
priority while preserving layout, palette, organization, and workflows. This
priority does not replace the other rules.
After each page, save its checkpoint, STOP, and wait for the
user's explicit resume before the next page. Rendered checks stay user-owned;
the existing waiver remains in force.
The user instructs us not to use the Browser Use integration for this or
upcoming tasks. Record rendered checks the agent does not perform as
user-owned/unverified, not passed; continue source review and applicable code
checks for every page.
`docs/UiUxPageByPageImplementationPlan.md` is Git-ignored locally and must be
transferred separately if changing machines; `PLANNER_HANDOFF.md` is tracked.
This subsection updates the current task; older checkpoints below
remain historical context rather than authorization for unrelated work.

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
