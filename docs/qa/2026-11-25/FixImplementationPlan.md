# Approved QA fixes — implementation handoff

Prepared 11/26/2026 as the approved implementation handoff. The user approved
all eight findings. This plan was written before implementation; the completed
changes and retest evidence are recorded at the end. Preserve existing
uncommitted changes, including synchronized case results in
`FinalPreDeploymentManualTestCases.md`.

## Scope and working rules

- Fix the eight findings below, which span seven failed cases. Do not expand into
  the 60 unfinished cases, deployment work, role redesign, or a general cleanup.
- Start with `AGENTS.md`, this handoff, and the findings table in `Report.md`.
  Read each affected function's callers before editing. Paths below are relative
  to the repository root unless explicitly absolute.
- Use the existing architecture and helpers. No dependencies, schema migration,
  attachment storage redesign, broad formatting, or new testing framework.
- Mutating verification uses the isolated QA database and synthetic records only.
  Verify the running API's database before testing; never print credentials or
  overwrite the original launch database. Preserve private QA artifacts.
- For each fix, replay its recorded failure, implement the smallest correction,
  and repeat that same check. Reuse existing focused tests where useful. The user
  prefers direct behavior verification over writing large test suites. Do not
  alter established expectations just to obtain a pass.

## 1. Restricted incident task history — QA-20261125-06

**Priority:** first; confidentiality. **Case:** TASK-10.

**Trace:** `server/server.js` maps `getReviewTaskHistory` to
`server/services/PerformanceService.js:history`. This checks ADMIN permission but
reads `hr_task_events` without checking the task's incident scope. The dashboard
already uses `incidentAccessScope` from
`server/services/incident-management/Tracking.js` to redact restricted cases.
`public/js/HrPerformance.js` renders the history dialog, including actor names.

**Change:** load the requested task and, for INCIDENT tasks, enforce the existing
`incidentAccessScope` for its resource before returning any events. Return 403
for an existing restricted task and 404 for an absent task. Preserve authorized
incident history and ordinary FORM history. Do not broaden incident permissions
or modify audit/event records. Hide or disable restricted incident History using
the existing `canViewCase` value wherever that action is rendered; server-side
authorization remains mandatory. Keep aggregate performance metrics available.

**Acceptance:** an unrelated ADMIN cannot obtain actor names, emails, remarks,
or other history fields by requesting the restricted task ID directly. An
assigned/authorized ADMIN can still read history; FORM history still works.
Use `tests/LegacyIncidentConfidentiality.test.js` as a candidate for a focused
service regression; first inspect its mocks and neighboring coverage.

## 2. Import integrity — QA-20261125-03, -04, -05

**Cases:** IMP-05 and IMP-06. **Primary file:** `public/js/Employees.js`.
Keep these as one cohesive change because they share file reading and preview.

### Preserve text identifiers (-03)

The file-change handler calls `XLSX.read` without the CSV reader's raw-text
option. `sheet_to_json({ raw: true })` runs after CSV type inference, too late to
recover zeros. Check the installed browser SheetJS behavior, then use its reader
option to preserve CSV text (`raw: true` at read time). Keep numeric XLSX cells
and genuine Excel dates supported. Do not write a new CSV parser or pad employee
numbers with guessed zeros. Zeros already absent from the source cannot be
recovered reliably.

**Acceptance:** actual quoted and unquoted CSV employee numbers `00090225` stay
exactly that string in preview, the API payload, and a synthetic saved row.
XLSX text identifiers and numeric/date cells continue to behave correctly.

### Reject impossible dates (-04)

`isoDate` currently falls back to `new Date(text)`, which rolls `02/29/2025` to
March 1. Reuse `DateUtils.parseInput(value, 'date')` and `isValidDate` for the
supported ISO/MM/DD/YYYY text formats. Preserve real Date cells from XLSX after
checking validity. For a nonblank invalid date, retain a nonblank invalid value
so the existing API validator rejects it; do not convert it to an optional blank.
If source files use other formats, inspect the fixtures before deciding; do not
silently guess day/month order. `server/utils/Validation.js` already validates
canonical dates correctly; avoid changing that rule unnecessarily.

**Acceptance:** `02/29/2025`, `04/31/2025`, and invalid ISO dates are rejected in
preview and by direct API input; `02/29/2024`, ISO dates, blank optional dates,
and real XLSX date cells remain valid. No timezone shift of a calendar date.

### Invalidate old file state (-05)

Clear `IMP`, prior mapping/results, and commit eligibility immediately when file
selection changes, before metadata/file-reading awaits, including empty selection
and failed reads. Establish one current selection/version token and use it to
ignore stale asynchronous reads/validation results. Guard validation and commit
against missing, loading, changed, or unvalidated current data. Invalidate commit
eligibility when mappings change; after the confirmation dialog, recheck that
the same current file/mapping is still validated before sending writes. Keep
this within existing handlers rather than creating a new import subsystem.

**Acceptance:** valid file A -> Validate -> header-only/corrupt file B leaves
Import unavailable and never writes A. Rapid A/B selection, cancellation,
mapping change after validation, and a stale validation response cannot restore
old commit eligibility. A valid new file can still validate/import normally.

## 3. Employee lookup errors — QA-20261125-02

**Case:** SEC-03. **File:** `server/services/EmployeeService.js:getEmployee`.

Employee record IDs are strings such as `EMP-000001`, not positive numeric IDs.
After the existing permission check, reject missing, non-string, blank, and
oversized IDs with `httpError(..., 400)` before querying. Check existing/historical
ID shapes before imposing a stricter regex. Change the existing generic
Employee-not-found Error to `httpError(..., 404)`. Preserve parameterized SQL,
successful response shape, account access lookup, and successful-view auditing.

**Acceptance:** `-1`, `{}`, `[]`, null/missing, and blank produce 400; a validly
shaped absent ID produces 404; a real permitted record loads normally. An
unauthorized role remains denied and failed reads create no success audit.

## 4. Upload capacity — QA-20261125-07

**Case:** INC-32. This is a confirmed environment limit, not a reason to lower
the approved 8 MiB/file, 18 MiB/group, ten-file application allowance.

`server/services/incident-management/Validation.js` owns those limits;
`WorkflowAccess.js:evidence` inserts each buffer into `incident_evidence` through
the transaction. The current `C:/xampp/mysql/bin/my.ini` has
`max_allowed_packet = 1M` in **[mysqld]**. A separate 16M setting later in the file
does not correct the running server limit. Tables use MEDIUMBLOB, which supports
an 8 MiB individual file; no schema change is indicated.

**Change:** document the requirement in the existing README setup instructions.
Set the server's [mysqld] `max_allowed_packet` to 32M, preserving other settings,
then restart MySQL and the API pool in a controlled local maintenance step.
This file is outside the writable repository: request tool escalation if needed.
Do not silently stop shared services or mutate database data; announce the
required interruption first. Do not issue automatic SET GLOBAL changes from
normal application startup. Verify effective GLOBAL and new-session values.

Check the existing Express 25mb JSON limit against a real 18 MiB total base64
request with metadata. Change that only if the approved boundary demonstrably
cannot fit; do not arbitrarily expand request limits. Retain transaction rollback
and ownership checks. If the environment cannot be configured now, record this
fix as pending rather than claiming completion from documentation alone.

**Acceptance:** upload and download/hash-check an exact 8 MiB file; reject
8 MiB + 1 byte. Accept a legal 18 MiB group with individual files <=8 MiB and
reject a group over 18 MiB. Confirm an over-limit rejection changes no prior
attachments or workflow revision. Reuse existing QA evidence safely instead of
rerunning the already successful ten-file upload blindly.

## 5. Mobile table and Escape — QA-20261125-01, QA-20261126-08

**Mobile / EMP-04:** in `public/css/Styles.css`, the <=600px frozen columns
currently consume essentially the whole 375px viewport. At that breakpoint,
keep Account Status and No. frozen and let Name and Employee Number scroll.
Preserve all four frozen columns on larger screens. Reset the corresponding
mobile sticky positioning/left offsets and frozen-edge shadow consistently for
headers and body cells. Preserve widths, centered status/No., row alignment,
colors, export exclusion, and print rules. No JavaScript layout replacement.

**Acceptance:** at 375px, horizontal scrolling exposes later employee columns;
header/body align and the two retained frozen columns do not overlap content.
At 768/1440px all four identity columns remain frozen and aligned. Printing and
CSV continue to exclude Account Status.

**Escape / INC-29:** in `public/js/incident-management/Track.js`, prevent the
native search Escape default before `closeOptions()` so its generated clearing
input event cannot immediately reopen suggestions. Keep focus and the current
query/selection; retain normal typing, deliberate clear, arrows, Enter, blur,
and outside-click behavior. Use real Chrome key events to verify native behavior,
not only a synthetic handler call.

## Completion and handoff report

1. Record targeted existing-test baseline before changing relevant behavior.
   Run only relevant test files plus `npm.cmd run check` after code/asset changes;
   separate known stale failures from regressions. Use small focused checks where
   existing tests do not catch the reported symptom. No broad test expansion.
2. Bump the existing `ui-loader.js?v=...` asset version in `public/index.html`
   once for the frontend changes. Format touched files only. Run diff checks.
3. Preserve original execution results/evidence in the CSV. Fill Retest date and
   Retest result and append concise observations/defect disposition. Mirror the
   latest verified outcome in the Markdown case labels with its retest date.
   Close each finding only after its own failure is retested. A repaired defect
   does not make an incompletely executed full case Pass; record that distinction.
4. Update `Report.md` to record approval, fixes, retest evidence, unresolved
   prerequisites, and accurate cumulative counts. Do not increase completion
   counts just because the code looks fixed. No claim of full launch readiness.
5. Report changed files, verified behavior, and remaining limitations. Suggest a
   one-line commit message after a coherent verified group; do not commit or push
   automatically. Stop after these approved fixes and targeted retests.

Suggested groups: confidentiality; import/API validation; environment upload
capacity; UI. No additional approval is required for the already approved
in-repository fixes. Required filesystem escalation or a new destructive action
still follows the workspace rules.

## Implementation and retest outcome — 11/26/2026

- Implemented all eight approved findings across the seven failed cases. No test
  files, assertions, dependencies, schema, or workflow rules were changed.
- Live retests passed for all eight defects. Full-case retests passed for
  `SEC-03`, `TASK-10`, and `IMP-06`; `EMP-04`, `IMP-05`, `INC-29`, and `INC-32`
  remain case-level Fail because their other variants were not completed. The
  CSV keeps the original `Result` values and records the separate retest result.
- `npm.cmd run check` and `git diff --check` passed. The focused Node run was 30
  pass / 1 known stale startup-mock failure; the broader focused selection was
  39 pass / 4 failures, including that same failure and three unrelated stale
  expectations in `CleanupRegression.test.js`.
- The isolated QA database is `hr_dashboard_test`. Retesting left two synthetic
  employee rows and four synthetic evidence files there. The local XAMPP
  `[mysqld] max_allowed_packet` setting is now `32M`; global and new-session
  values were verified. MySQL and the Node API were restarted. The launch
  database was not selected.
- No full launch-readiness claim is made. The four incomplete cases, one blocked
  case, and 59 Not Tested cases remain outside this approved fix batch.
