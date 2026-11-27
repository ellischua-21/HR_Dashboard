# Saved signatures and attendance updates — verification

**Date:** 11/27/2026
**Status:** Implemented and targeted checks passed; not deployed.

## What changed

- Added **My Signature** for STAFF, SUPERVISOR, HEAD, HR, and ADMIN. Each account can save, replace, or delete its own PNG signature. Signing pads fetch it from the authenticated server account when opened; no signature is stored in browser storage. Existing acknowledgments, approval confirmations, and signed-document snapshots remain in place.
- Added server-side PNG validation, self-only signature methods, no-store responses, and audit events that do not contain the image. Added nullable `user_roles.saved_signature` and `saved_signature_updated_at` columns with an additive startup migration.
- Replaced Attendance's single status selector with checkboxes. No selection means All; one selection matches that condition, including Late/Early departure composite rows; multiple selections use AND. Overtime remains a separate condition, and the legacy single-status API is retained.
- Added the selected day's calculated status and overtime badge to the employee attendance card, moved Refresh beside Time Logs, aligned day arrows with the date/calendar controls, placed the weekday bar above Time In, and moved the schedule-hours disclaimer to small italic text at the card bottom. Leave-token eligibility, grants, balances, and routing were not changed.

## Verification

| Check | Result |
| --- | --- |
| `npm.cmd run check` | Passed: 117 JavaScript files, browser assets, module paths, and HTML IDs checked. |
| `node --test tests/Attendance.test.js tests/SignatureService.test.js` | Passed: 60 tests, including combined filters, personal/HR status agreement, ownership, audit privacy, and delayed-image cancellation. |
| `node --test tests/IncidentSecurity.test.js tests/IncidentTracking.test.js` | Passed: 21 tests. |
| Targeted signature tests in `tests/Test.js` | Passed: 2 tests. |
| Targeted browser workflow checks | Passed: 2 tests for asset initialization order and attendance time-log controls. |
| `node --check` on touched JavaScript files | Passed. |

`git diff --check` reports two trailing-space lines in the already-modified
`docs/FinalPreDeploymentManualTestCases.md` (lines 2099–2100); those spaces are
Markdown hard line breaks. The check passes when scoped to this feature's files.
Git also reports existing LF-to-CRLF working-copy notices.

A previous broader run of `tests/Test.js` and `tests/BrowserWorkflow.test.js`
had nine failures in unrelated/stale expectations (including registration
landline, old spreadsheet headers, NTE text formatting, and older role/email
requirements). That broad run was not repeated here; those expectations were
not changed except for the two signature prompt assertions updated to the new
user-facing wording.

## Not verified / rollout requirement

- No real browser session, scanner provider, responsive visual review, or
  screen-reader/touch check was run for this change.
- No database was modified during verification. The additive columns will be
  created by the server's existing database initialization on startup; verify
  this migration on an isolated copy before production rollout, then restart
  the deployed backend. Do not run setup or sample-data generation on the live
  database.
- Before release, manually save a signature with a test account, verify it
  autofills an ordinary form and an incident signing action, then replace it
  and confirm an already-signed document remains unchanged. Also check one
  combined Attendance filter and the employee status card against a known day.

## Draft What's New (publish only after deployment)

- Save your signature to your account and reuse it when signing forms.
- Combine attendance status filters to find employees matching multiple conditions.
- See daily attendance status more clearly, with Refresh beside Time Logs and a note about schedule-specific status accuracy.
