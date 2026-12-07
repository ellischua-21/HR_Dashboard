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
