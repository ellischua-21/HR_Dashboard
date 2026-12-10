# Planner and implementer handoff

Saved December 3, 2026. This file preserves the user's workflow across chats.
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
Apache, Node/Express, and MySQL architecture remains. No feature implementation
is currently pending in this handoff. The next shortcut introduces the next task.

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
coverage. P01, P02, and P03 visible-improvement rework now each record all 180
entries across 11 categories, named outcomes, motion values/non-use, and
acceptance checks. P03 is complete for its rework pass; P04 Forms / Fill Out is
the next page and still needs its own rework assessment.
The user may switch to Luna manually. The P01, P02, and P03 visible-improvement
reworks are implemented in the workspace under the explicit request. P01–P04
have first-pass changes and checks recorded, but the user reported no meaningful
visible/interactive improvement and requested reworking everything from the top.
The current rework checkpoint is 3 of 28 pages: P01 My Dashboard, P02 HR
Overview, and P03 Admin View. Resume at P04 Forms / Fill Out only after the
user's explicit resume command; the former P05 continuation remains superseded.
P01/P02/P03 results, source/test evidence, rule coverage, and unverified rendered
checks are recorded in the plan. P01 now has equal-width Refresh/View Time Logs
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
reaches UserDashboard, Incident Review, and Incident Workflow; those pages are
not reviewed or complete. Preserve prior working changes. The user explicitly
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
The docs files are Git-ignored and must be transferred separately if changing
machines. This subsection updates the current task; older checkpoints below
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
