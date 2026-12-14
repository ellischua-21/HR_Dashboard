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

### Active UI/UX cleanup handoff — December 11, 2026

Use docs/UiUxPageByPageImplementationPlan.md as the compact, authoritative
execution brief and checkpoint. Read docs/HrisUiUxRulesForLuna.md completely:
all 11 categories and 180 entries, retrieving truncated ranges. Both planner
and implementer must do this in a new chat or after the guide changes.

Latest checkpoint after the user's explicit resume: **P12 Employee Archive is
complete**. P01-P12 are recorded, 12 of 28; P13 Executive Summary is pending
until the user's next explicit resume. Archive now announces list loading/count/
retry state, distinguishes empty search results, identifies row actions by
employee name/EmployeeID, and labels the employee detail and restore dialogs.
The existing restore confirmations, active-status requirement for separated
records, disabled-account behavior, HR/ADMIN checks, audit, and service logic
were preserved. Two focused existing BrowserWorkflow restore cases passed;
`npm.cmd run check`, Prettier for touched JS/HTML/index files, and
`git diff --check` passed. No test files changed. Rendered fit, touch, focus,
and assistive-technology output remain unverified; no Browser Use or live
API/database was used. The focused tests cover restore confirmation/status
selection, not the new list-state presentation. Asset version:
`20261211-p12-employee-archive-1`. See the active plan and implementation
history. Dated checkpoint notes below record earlier states and are historical;
the active plan is authoritative, with P12 complete and P13 paused for explicit
resume.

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
