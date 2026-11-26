# Manual QA execution and fix retest — 11/25–26/2026

**Overall verdict: REQUEST REVISION.** The user approved and all eight fixes were implemented and targeted-retested on 11/26/2026. Latest case status is **126 Pass, 4 Fail, 1 Blocked, 59 Not Tested** (130 finished of 190). The four remaining failed cases are incomplete full-case runs; their specific reported defects passed retest. This is not a launch-readiness claim.

The [results CSV](../../FinalPreDeploymentManualTestResults.csv) preserves each original `Result` and records retests separately. The pre-fix checkpoint was **123 Pass, 7 Fail, 1 Blocked, 59 Not Tested**. Three previously failed cases now pass in full: **SEC-03, TASK-10 and IMP-06**. The other four affected cases remain Fail because the entire case was not rerun. [Observations](observations.json) records sanitized real-browser, API and SQL evidence.

## Approved fixes and targeted retests — 11/26/2026

- All eight findings passed their specific retests: restricted task-history access, employee-ID errors, CSV leading-zero preservation, impossible-date rejection, stale-import invalidation, MySQL upload capacity, mobile frozen columns and native Escape handling.
- Full-case retests passed for **SEC-03, TASK-10 and IMP-06**. **EMP-04, IMP-05, INC-29 and INC-32 remain Fail** because remaining search/filter/sort, lookup, selector/keyboard and attachment-family variants are incomplete. Their defect-specific checks passed; they are not counted as full-case passes.
- The API returned 400/404/403/200 for invalid, absent, unauthorized and permitted employee IDs as expected. Restricted ADMIN task history returned 403; an assigned ADMIN Head, the management reviewer and ordinary FORM history remained accessible. Real Chrome verified the restricted UI controls are hidden.
- Actual Chrome import checks preserved quoted and unquoted leading zeros through the API and database; impossible leap-day, April 31 and invalid ISO dates failed validation. Valid CSV and XLSX date cells remained correct. Stale files, mappings, delayed validation and file changes during confirmation did not restore commit eligibility. A valid retry imported only the selected synthetic row.
- The test-only MySQL setting in `C:\xampp\mysql\bin\my.ini` now sets `[mysqld] max_allowed_packet=32M`; global and new-session values were verified at 33,554,432 bytes. The real API accepted an 18 MiB JSON/base64 group, uploaded/downloaded an exact 8 MiB file with a matching SHA-256, and rejected 8 MiB + 1 byte and 18 MiB + 1 byte without changing attachments or revisions. MySQL and the Node API were restarted; the API now serves the changed source.
- Retest mutations were limited to `hr_dashboard_test`: two synthetic employee rows (including `00090228`) and four synthetic incident evidence files remain there. The launch database was not selected. The four evidence files were added to existing synthetic QA incidents; the API's current database guard and SQL readback confirmed the test database.
- `npm.cmd run check` and `git diff --check` pass. The focused Node run reports **30 passed, 1 failed**; the known failure is the startup mock that only permits `employees`/`user_roles` table creation and rejects the existing `attendance_employee_links` schema. The broader focused selection reports **39 passed, 4 failed**; its three additional `CleanupRegression.test.js` failures are unrelated expectation mismatches (stale report column, permission expectation and obsolete lookup fixture). No tests or assertions were changed.

**Remaining:** the four full cases above, 59 Not Tested, one Blocked case and the documented launch-perimeter/provider/clock fixtures remain outside this fix batch. No new application fix is pending approval.

## Original resumed priority checkpoint — before fix approval, 11/26/2026

**Finished: 130/190 cases (123 passed, 7 failed).** This batch adds 15 passed cases and one failed case to the paused checkpoint. Eight confirmed findings now span seven failed cases; two findings were established in this batch. Partial cases remain Not Tested. The full priority plan is not complete; no fixes were made and Netlify remains cancelled.

Completed cases: **EMP-01, LEAVE-01, LEAVE-02, LEAVE-08, LEAVE-09, REPORT-03, REPORT-06, ACC-07, ACC-08, ACC-09, ACC-12, FORM-18, TASK-01, TASK-08 and E2E-04**. Some completions reconcile earlier recorded executions with a missing variant, instead of repeating mutations. The CSV states which evidence is prior and which browser/API/SQL actions ran on 11/26.

- **Attachment finding QA-20261125-07 is confirmed:** exact8MiB upload again returned500; ten prior evidence files and revision2 were unchanged. MySQL `max_allowed_packet` is1MiB. Independent read-only prepared queries accept512KiB and reject2MiB with `ER_NET_PACKET_TOO_LARGE`; the HTTP upload logs `ECONNRESET`. The environment storage limit conflicts with the advertised8MiB allowance. No setting was changed. The18MiB grouped boundary and remaining file-family variants remain untested behind this limit.
- **New finding QA-20261126-08:** in actual Chrome Track search, Escape closes suggestions during `keydown`, but native search clearing emits `input` and immediately reopens them. The trace records keydown/hidden, input/empty/reopened, then keyup. Review role categories/counters/search/View passed; other selector variants remain partial.
- **Meaningful new checks:** all14 reports cleared and rerun; closed documentation/no-violation cases reopened from History with zero disciplinary rows; HR badge updated automatically in9115ms after another HR claimed the form; owning HR saved manual SIL with no unpaid leave ledger; later-year insufficient approval rolled back both-year effects; ambiguous synthetic historical allocation returned409, and its original pending fixture was restored. Actual SUP/assigned ADMIN browser profiles raced one HEAD stage, followed by two profiles of the legitimate HR owner racing one final approval: one stage audit and one final audit only.
- **Organization settings:** actual ADMIN save/reopen retained selected HR reviewer and Management approver. An uninvolved saved Head HR case remained actionable after designation changed; the former designated HR issued NTE on that saved assignment. Inactive reviewer rejected without changing configuration. Original configuration, designation, department and active flags were restored.

**Limits and next work:** scanner identities/punches/provider failure fixtures, approved legacy-version fixtures, controlled clock/year rollover/long idle expiry and the intended remote launch perimeter still need separate evidence. Other partial cases retain repeated route/UI/native-print variants that were deferred under the user's instruction to skip low-value repetition; they are not passed. These remaining cases are not all obvious or safely skippable. No launch-readiness claim is made.

The account-switch privacy attempt did **not** complete: global network throttling delayed startup assets after logout, causing the loader recovery screen before the harness could finish STAFF login. This is a harness limitation, not proof of a stale-data leak or a pass. Throttling was reset. A request-specific delay is needed if this variant is resumed. A prior safe same-browser own-profile switch remains recorded separately. Temporary scripts also corrected the employee search selector, leave template/fixture choice, current History-to-Track route and nested Management response assumption; completed mutations were not rerun to repair assertions.

At this earlier checkpoint, the user-facing app, test suite, dependencies and configuration had not yet been changed. Apache/MySQL and the QA API were restarted because they were stopped; the isolated headless Chrome profile was relaunched. All 54 original launch-database table checksums matched at that integrity checkpoint. QA state then contained an additional unpaid leave approval, cross-year rollback fixtures, a saved-HR incident and one completed browser-race form; it remains a test dataset. Private credentials, logs, PDFs and raw browser artifacts stay outside the repository.

This section records the pre-fix checkpoint only. The later implementation and retest disposition is recorded above. The successful ten-file upload was not repeated.

## Independent assessment

Execution uses installed Chrome through its DevTools protocol, the running Apache/Express application and real MariaDB `hr_dashboard_test`. No mocked application responses or database were used for these observations. Original `hr_dashboard` checksums were captured before execution; all 54 table checksums matched again after the session-security batch. A fresh private backup preserves the test database's starting state, including the user's existing incident. Only synthetic QA identities were created or edited. Existing copied employee credentials were not reset. Subscription usage is not exposed to the agent; the user initially paused at 20%, then explicitly removed that stop rule and requested continuation.

## Verified claims

- Five-role login/landing pages and four navigation rounds per role work; role denial, ambiguous/archived identity rejection and immediate account-state revalidation were exercised live.
- Real Chrome registration distinguishes HR pending requests from immediate ADMIN access; new forms reset, edits return to the master list and both reviewer identities survive role-selector changes.
- Eight permitted first-stage form reviewer combinations, including ADMIN, forward to HR. ADMIN cannot finalize at HR stage. Actual competing HR claims/final reviews produce one winner and one committed outcome.
- The synthetic incident progressed through filing, NTE, explanation, HR ownership, information requests, hearing, Management return/reapproval, final decision and closure. HR gets no evaluation task before explanation submission; outside-card Take Task works in Chrome.
- Private/Git path variants are denied by Apache. Invalid employee/account combined requests roll back employee/request/success-audit writes.

Further live checks verified the 300-row import boundary (300 retained, one duplicate rejected), stale prior-offense rejection and reevaluation, and a no-violation decision without disciplinary history. Paid-leave deductions and cross-year allocation were checked against real ledger writes. The competing paid-approval server race passed, while its prescribed two-browser variant remains incomplete. Synthetic incident-reviewer role changes retained compatible assignments and cleared incompatible assignments without manual unassignment. A later real Chrome XLSX import verified blank identities, optional/required hyphens, duplicate rejection, text-number preservation and preview-only repeat-import reconciliation. A competing edit/import email claim produced exactly one owner through live API sessions; its two-browser variant remains incomplete.

Announcement publishing and mandatory acknowledgment passed in Chrome for STAFF, SUPERVISOR and HEAD. Attendance range/role checks and own-employee selector isolation passed on real reads; controlled scanner fixtures remain unavailable. Linked Primary Email protection covered active/inactive accounts and pending requests. Chrome archive cancellation/confirmation preserved historical forms/incidents and denied the archived employee session. Audit filters/order matched SQL. Password changes intentionally leave another browser session authorized, and the API accepts a same-value password; these documented behaviors require an organizational policy decision if stronger controls are expected.

## Disputed claims and findings

| Defect | Severity / confidence | Expected and observed | Reproduction / location |
| --- | --- | --- | --- |
| QA-20261125-01 | Medium / High | At 375 CSS px, frozen identity columns leave no visible area for later employee columns. Header/body alignment itself is correct at 1440, 768 and 375 px. | EMP-04: filter synthetic employees, set viewport 375, horizontally scroll 700 px. Frozen right edge 367; container right edge 365. [Synthetic-only screenshot](EMP-04-table-375.png). `public/css/Styles.css` employee frozen-column rules. |
| QA-20261125-02 | Medium / High | Invalid/missing employee IDs should produce validation/not-found responses; `getEmployee(-1)` and `getEmployee({})` return HTTP 500. | SEC-03: authenticated HR POST `/api/getEmployee`, args `[-1]` or `[{}]`. `EmployeeService.getEmployee` / generic error path. No record changes. |
| QA-20261125-03 | High / High | A text employee number must retain its leading zeros; actual CSV upload parses `00090225` as `90225`. XLSX string cells preserve the value. | IMP-05: upload quoted synthetic CSV through Employee Master List Import and inspect preview payload. `Employees.js` SheetJS reader options. CSV variant was not committed. |
| QA-20261125-04 | High / High | An impossible date must be rejected; `02/29/2025` becomes `2025-03-01` and validation accepts the row. | IMP-05: synthetic CSV with impossible past employment date. Actual preview reports both valid and invalid-date rows valid. Reader/date normalization in `Employees.js`. Invalid-date row was not committed. |
| QA-20261125-05 | High / High | Selecting an invalid new file must invalidate prior import state; header-only upload errors but retains prior rows and enabled Import. Confirming imports the old file. | IMP-06: valid synthetic file → Validate → select header-only file → Import → confirm. One `QA25-STALE-IMPORT` row proves the stale write. `Employees.js` file-change handler does not clear prior state before a read failure. |
| QA-20261125-06 | High / High | Restricted incident identity must remain hidden from an unrelated ADMIN. The overview redacts it and direct case access returns 403, but task history returns the reported employee's name/email as the REGISTERED event actor. | TASK-10: ADMIN-U obtains the redacted task ID from HR Performance, then POSTs `/api/getReviewTaskHistory`. HTTP 200 exposes actor identity associated with that restricted incident. Reproduced on synthetic case 2 only. `PerformanceService.history` checks ADMIN permission without checking case scope or redacting actor identities. |

At this original checkpoint, no application fix or established-test modification had been made. The findings below are the original reproduced failures; their implementation and retest outcomes are recorded at the top of this report.

## Broader testing scope and remaining checks

The user cancelled Netlify deployment, paused the broad run, then authorized a narrower priority-first continuation. Do not work through all 190 cases mechanically. Defer cosmetic repetition, exhaustive filter combinations and repeated browser variants where existing evidence already covers the same rule. Deferred cases remain Not Tested; obvious behavior is not a passing result.

The user authorized this bounded fix batch after priority testing. It is complete. Continue only with the user's next testing direction; preserve the incomplete case statuses and reuse existing fixtures rather than rerunning passed mutations.

The latest bounded batch completed ACC-04: eight invalid reviewer variants and unauthorized HR replay, followed by an actual Chrome reload comparing both reviewer slots for 25 synthetic accounts with SQL. No assignments or success-audit counts changed. SEC-07 remains partial: three invalid logins returned 401 without session cookies, and unapproved-origin preflight/direct HTTP requests returned no credentialed CORS headers. A direct authenticated HTTP read still executes server-side; this does not prove browser cross-origin mutation protection or a launch perimeter. No deployment target is currently selected.

Earlier isolated fault-copy checks restored all 54 source table checksums and exercised real transactional failures for registration, paid approval and incident recommendation. Those observations do not prove every restore/provider path. The temporary fault API was stopped; its separate database and private backup were retained. Full scanner-provider fixtures, second physical computer/browser engine, eight-hour idle expiry, clock/year rollover and remaining literal browser variants are unverified. See the CSV for exact case-level limits.

## Findings confirmed on 11/26/2026

| Defect | Severity / confidence | Expected and observed | Reproduction / location |
| --- | --- | --- | --- |
| QA-20261125-07 | High / High | Advertised8MiB evidence upload returns500 because the current MySQL packet limit is1MiB; prior files/revision remain unchanged. | INC-32: existing synthetic attachment case, exact8MiB text `SAVE_NTE`. Independent512KiB/2MiB read-only parameter probes establish packet boundary. XAMPP MySQL configuration versus workflow evidence allowance; no change made. |
| QA-20261126-08 | Low / High | Escape should dismiss Track suggestions; native search clearing immediately reopens them. | INC-29: enter nonempty Track search, press actual Escape. `Track.js` keydown closes options, native input event invokes `showOptions` again. No change made. |

## Latest leave priority batch

**Finished cases: 77 / 190 (72 Pass + 5 Fail).** Partial and deferred cases are excluded from the finished count. Report this cumulative count after each completed case.

- **LEAVE-03 passed:** all five eligibility fixtures checked through real balances and Chrome pay defaults. Ineligible rank/status combinations reject paid SL/VL; eligible Supervisor employee rank under a STAFF login submits a paid half-day through Chrome without premature deduction. Existing ledger retained; temporary employee rank/status restored. Count after completion: 76 / 190.
- **E2E-02 passed:** a separate existing synthetic HR applicant submitted paid leave, old Head HR claimed, ADMIN replaced Head HR, old owner was released/denied, replacement claimed/approved. Same task identity, prior owner earned time and ADMIN history retained. Transfer leaves balance unchanged; final approval deducts 0.5 SL once in 2026; duplicate approval denied. Actual Chrome applicant history/document agrees. Original test Head HR designation restored. Count after completion: 77 / 190.

Two harness assumptions were corrected without application changes: the ledger column is `employee_id`; task release events use `RELEASED`, with earnings attributed through `credit_owner`. The completed approval was not repeated after the event-name assertion failed; a read-only follow-up verified history and the saved browser document. One STAFF leave request remains pending for reuse, and the HR leave request is approved. No new defect was confirmed.

## Latest bounded priority batch

- **INC-13 passed:** actual employee browser explanation submission after notification acknowledgment; one shared acknowledgment signature, one receipt/explanation, unchanged deadline and immutable submission. Earlier saved-receipt/draft-attachment API evidence supplies the complementary variant.
- **INC-31 passed:** raw payload checks for reported employee, filer, other participant, assigned HEAD, two HR reviewers and Management, plus the stored assigned ADMIN. Actual Chrome document tabs preserve filer/reported/HR boundaries. Other-recipient private request text, response and attachment filenames/bytes remain inaccessible. An unsubmitted draft was visible only to its author.
- **SEC-04 and INC-35 remain partial:** current evidence bytes, safe download headers, signed-out/unrelated denials, private recipient-file isolation, adversarial Unicode/quote/path/control-character names and direct case/version denials passed. Legacy attachment/mutation variants were deferred rather than claimed complete.
- At that earlier checkpoint, existing QA case 8 had progressed to HR-owned review with two answered information requests and two private synthetic attachments. No new defect had been confirmed; the original findings remained open at that time.

## Adversarial checks

Executed negative role replays; prototype/unknown API names; malformed input and SQL-like searches; archived/duplicate email identities; invalid registration/account combinations; password boundaries; unassigned/self reviews; real concurrent claims/decisions; unissued NTE evidence access; wrong employee response; duplicate requests/extension reviews; hearing ownership; premature/stale Management and final actions. Outcomes are recorded individually rather than inferred from source.

## Regression assessment

Production code and the local MySQL setting changed only within the approved eight-fix scope. No tests, expectations or dependencies changed. README and QA records were updated, and existing uncommitted documentation work was preserved. Live browser/API/SQL retests are recorded separately from automated checks; the known automated failures above remain visible.

## Verification limitations and harness corrections

The original browser response signature attempt was stopped after three automation failures caused by an intervening notification dialog. A later priority batch used existing QA case 8, explicitly acknowledged pending notifications, then submitted through actual Chrome controls and real mouse signature input. SQL confirmed one receipt and explanation with the same acknowledgment signature, unchanged deadline and cleared draft; overwrite was denied. INC-13 now passes. INC-12 is partial rather than blocked because its controlled year-boundary clock variant remains deferred.

Harness mistakes were corrected without changing the application: the audit event for first-stage signing is `FORM_HEAD_SIGNED`; denied unissued evidence may return 409; the initial NAC boundary fixture omitted its required Date; initial leap/future birthday fixtures violated the independent no-future-birthday rule. The CSV-date defect was repeated with past dates and independently reproduced. Report filters cached before fixture creation were reloaded and the filtered browser row counts were then asserted against API results. MySQL aggregate numeric strings and absent-email NULL values were normalized for comparison; the 300-row import was not repeated. The authenticated shell removes login markup, so the browser helper was corrected to handle its absence. Logout replay was corrected to capture the actual browser cookie rather than a separate API session. The browser import harness initially expected the Excel reader before file selection; fixture preparation was corrected to load the existing reader, then the actual upload/validation/commit was executed. No import occurred during that setup failure. The initial one-row audit minute could not demonstrate allRows behavior; a later 161-row actor filter did. These setup errors are not application findings.

Published observation checks found no current synthetic account passwords/cookies and no non-synthetic email addresses. Raw browser artifacts, database backups and account credentials remain private. The synthetic-only mobile screenshot is the sole published browser capture. The test database now includes QA rows, announcements, archived fixtures, forms and incidents; it is not a clean launch dataset.

An assigned non-HR reviewer can forward a leave request while an extra `hrFields` object is ignored. The attempted HR-only values are not stored. This is recorded as an API-contract observation, not a balance-edit privilege escalation; strict request rejection was an unproven harness assumption. The owning-HR tests did reject calculated SL/VL, identity and oversized SIL fields.

## Recommended decision

Keep the isolated QA data and private artifacts local. The eight approved fixes are implemented and their targeted retests pass; four case-level failures remain because broader variants were not completed. Resume broader testing only when requested. No Netlify work is planned. Never copy QA records over the launch database.
