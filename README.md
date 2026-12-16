# NexSyncHR — XAMPP and MySQL

This version keeps the existing dashboard screens and browser behavior, serves the HTML/CSS/JavaScript through XAMPP Apache, and replaces Apps Script RPC and Google Sheets storage with a local Node.js API and MySQL.

## Using the dashboard

See the [NexSyncHR User Guide](docs/UserGuide.md) for plain-language instructions
for USER, OFFICER, HEAD, HR, and ADMIN, including forms, attendance, incidents, reports,
notifications, and account management.

## Requirements

- XAMPP with Apache and MySQL
- MySQL `max_allowed_packet` set to at least `32M` for the supported evidence upload limits
- Node.js 18 or newer
- The project folder located at `C:\xampp\htdocs\HR_Dashboard`

## Project layout

- `public/index.html` is the application shell. `public/js/ui-loader.js` loads view fragments and controllers in dependency order, using one asset version.
- `public/views/` contains page markup; `public/js/` contains page controllers; `public/css/Styles.css` contains the shared design system.
- `public/css/Theme.css` applies the shared visual theme across roles. It owns surface colors, accents, borders, shadows, and interaction states. Keep table dimensions, frozen-column offsets, cell alignment, scroll heights, form field order, and popup geometry in `Styles.css` and the existing views. Table color variables keep frozen and unfrozen cells consistent without changing their layout. Printable documents retain their existing formatting; incident progress retains its circular markers and state labels.
- `EmployeeDashboard.js` is the personal landing page for USER, OFFICER, HEAD, HR, and ADMIN. HR and ADMIN open it first and use the greeting-card switch to return to their existing HR Overview or Admin View. The Employee Profile card starts masked and can be revealed with its eye button. The dashboard uses the shared employee details renderer from `Employees.js` and `AttendanceUI.js` for time fields and scan popovers. Self-service endpoints derive the employee from the authenticated session; they accept no employee selector. Personal attendance matches the authenticated employee's current EmployeeID, ignoring hyphens; missing IDs and conflicting identities remain unavailable for review.
- `public/js/UI.js`, `AppConfirm.js`, `EmployeeSearch.js`, and `SignaturePad.js` provide reusable browser behavior. `Main.js` owns navigation, route setup, session initialization, and page action guards.
- **Version Changelog** is the final menu item for every role. ADMIN publishes dated entries under **Reports → Update Changelog**, selecting at least one audience role (all roles start checked). History, popups, badges, and acknowledgments enforce the reader's current role; older entries remain visible to everyone. Opening the history or acknowledging its popup clears the same unread entries. API startup adds the audience column once, preserving existing entries and reads.
- The Employees group for HR and ADMIN is ordered Registration, Master List, Attendance, Leave Allowance, Assigned Assets, and Archive.
- Resigned, Terminated, and Retired employees need a separation date. Their status changes when saved; a future-dated employee keeps access until midnight Manila time on that date, then is archived automatically. A date due today or earlier archives on save. HR/ADMIN can hand over assigned operational responsibilities before archive or repair them later; unresolved work remains in the Archive queue. Restore asks HR to choose an active employment status, does not enable a disabled account, and does not reclaim transferred responsibilities.
- Assets shows No., Name of Employee, EmployeeID, and No. of Assets. It sums currently held quantities from finally approved Company Property Accountability forms, including preserved historical Executive Approval records. Company Property Returns moves selected rows to returned history only after final approval; pending returns reserve the full row, and returned or archived history stays available. Each row has one required Tag # and can contain a quantity greater than one.
- Personal dashboards for USER, OFFICER, HEAD, HR, and ADMIN show each enabled leave balance and available Offset days, plus a read-only list of held assets. Items awaiting return approval remain marked Pending return; finally returned items stay in Assets history.
- Leave balances use employee rank and Regular status: Rank and File receive 5 SIL days after one year; Supervisors receive 3 SL and 3 VL days; Managers and Directors receive 5 SL and 5 VL days. HR/ADMIN can correct current-year balances and eligibility in Leave Allowance. Extra types are manually funded. Offset is awarded by finally approved business/travel forms marked For Offset?, expires after 60 counted days excluding Sundays, and is reserved when a paid Offset leave is submitted.
- Saved signing images are self-managed from **My Signature** and stored on the signed-in account in `user_roles`; signing pads fetch only that account's image and keep it in page memory. Document signatures remain snapshots of the image used when each document was submitted.
- `public/js/incident-management/Workflow.js` renders current filing and section-based actions using shared controls. `IncidentManagement.js` connects pages and supplies legacy document rendering; `Notice.js`, `Evaluation.js`, and `Investigation.js` retain read-only historical content. Track, Review, History, and Code of Conduct have separate controllers.
- Review supplies analytics, filters, and the case list. View buttons and inbox links select the case in Track for every role. Shared renderers provide the authorized actions and documents; History opens completed cases as read-only archives.
- `CodeOfConduct.js` owns the matrix, its configuration editor, and violation history. HR/ADMIN can search employee records; other roles see their own history. Authorized HR accounts edit the matrix and select Save. Captured historical policy references remain available.
- `shared/` contains browser/API form templates, status/edit rules, and Manila date/working-day calculations. New shared browser files must be added to the Apache allowlist and the asset loader.
- `server/server.js` wires API methods and evidence routes. `server/config/` defines employee fields and permissions, `server/middleware/Auth.js` enforces authentication and permissions, and `server/services/` owns domain workflows.
- `server/services/incident-management/` contains workflow services, section permissions, role-specific queues, case tracking, legacy timeline visibility, notification writers, matrix rules, and input validation. `IncidentWorkflowService.js` is the public facade; `IncidentService.js` is read-only legacy support.
- `server/utils/` contains shared sanitization, employee data conversion, pagination/filter validation, attachment responses, password hashing, and HTTP errors.
- `server/db/database.js` initializes the schema and compatibility migrations. Historical policy, signature, and case-subject records are retained.
- API startup closes remaining 2026 SL/VL balances once per database, before accepting requests or running annual grants. It preserves the original close while allowing validated HR corrections and approved deductions afterward. The existing explicit `DB_NAME` must match the connected database. Back up and stop all API/background writers before restarting; startup stops if reset validation fails. No 2026 automatic grants are added. The log reports `2026 leave closure: applied` on first success and `2026 leave closure: already closed` on later restarts.
- Overtime cutoff row marking adds four metadata columns to `user_forms`; only Overtime Requests inserted after the updated schema and submission code are deployed become eligible. Before rollout, back up the intended database and stop all API/form writers. Deploy the compatible code and use the existing additive schema initializer during the maintenance window before restarting writers. Do not backfill older overtime requests. This rollout is separate from verification; do not start the API or initializer to verify the feature.
- Deploy the canonical Hik-Connect EmployeeID migration before this leave update. Leave transactions remain linked through the central employee identity key and do not add a second ID mapping.
- First initialization with this version also removes the old employee FTE column and its saved values. Back up the intended database and stop existing writers before deploying; API startup, Setup, Sample Data, and Create User all initialize the schema and can apply this migration.
- `scripts/` contains setup, account/sample-data tools, and structural checks. `tests/` contains unit and controller regression tests, with mocked database/network access.
- [Codebase audit](docs/CodebaseAudit.md) records cleanup changes, verification coverage, and remaining engineering limits.
- `node_modules/` contains installed dependencies and can be recreated with `npm.cmd install`.

The verified Hik-Connect EmployeeID is the canonical employee key: `employees.record_id` and `employees.emp_no` use the same value, including leading zeros. New registrations and imports require an EmployeeID; existing records without one stay linked under their current key until HR corrects them. Run `npm.cmd run migrate-employee-ids -- --database hr_dashboard` for the read-only preview. Review the preview and back up the intended database, stop the API and background writers, prepare the reviewed schema changes, then run a fresh preview and use only its approval value for `--apply`. Do not apply the data conversion until the migration scope and backup are approved. Signed incident snapshots and historical form contents remain unchanged; they are preserved as history, not used as employee links.

Before the first restart after deploying the account-login update, manually export a fresh backup of the intended database and stop other API processes and background writers. `npm.cmd start` automatically runs the existing canonical EmployeeID migration first, then the account-login migration, before accepting requests. Startup checks both previews for unsafe conflicts before preparing schema, holds the employee identity lock, refreshes each preview before applying it, and verifies the result. Missing verified IDs and held logins remain listed by count for correction; unsafe conflicts stop startup. Passwords, signed history, and leave balances are preserved. Once the account schema is ready, later restarts skip these migrations. An interrupted migration can resume from its current schema on the next restart.

The read-only previews remain available through `npm.cmd run migrate-employee-ids -- --database hr_dashboard` and `npm.cmd run migrate-account-logins -- --database hr_dashboard` (replace the database name with the intended database). The explicit CLI schema/apply commands still require their reviewed approval values. Startup cannot verify a phpMyAdmin export; the operator must save the backup before restarting production. Setup, Create User, and Sample Data also call this initializer and require the same backup and stopped writers if migrations are pending.

Saving profile details or account roles with an unchanged EmployeeID preserves the stored employee key. It does not run the canonical ID migration. Changing an EmployeeID requires the prepared `VARCHAR(191)` key schema; older schemas receive a migration-required message before any identity writes.

Apache uses the root `.htaccess` file to redirect `http://localhost/HR_Dashboard/` to `public/` and block access to server-side code and dependencies.

## Code organization

Keep page structure in its matching `public/views/` fragment and page-specific behavior in the matching `public/js/` controller. Put reusable browser behavior in a shared controller or module rather than duplicating it across pages. Keep form definitions shared when they are consumed by both the browser and API; forms with distinct workflows may keep dedicated markup and behavior. Put business rules and data validation on the server, with reusable logic in `server/services/` and authoritative field/permission definitions in `server/config/`. Incident Report tables are added by the existing database initialization, and the shared signature pad is in `public/js/SignaturePad.js`. Use `npm.cmd run format` to format first-party JavaScript, HTML, and CSS consistently.

Wrap data tables in `.tablewrap` and use a `<thead>` for the shared scrolling and sticky headers. Label required controls and use the native `required` attribute when it reflects the existing validation; `RequiredFields.js` adds their visible indicators. For requirements enforced by workflow logic without native validation, use `data-required-indicator="true"` on the associated control, updating it when the requirement changes. Use `data-required-label` for required signature headings.

Dialogs support outside-click dismissal through `OutsideDismiss.js`. Use `data-outside-dismiss="never"` when explicit acknowledgment or confirmation is required, and `data-outside-dismiss-target` when dismissal must invoke an existing cancel or close button. Dialogs with unsaved input or signatures stay open until the user saves or cancels them.

Keep page components inside the isolated `#main` stacking context and use the shared `--layer-*` values for floating menus, the sidebar, and feedback. Scrollable tables isolate their frozen headers locally. Keep native modal dialogs and popovers in the browser's top layer, and avoid raising individual table headers above navigation.

## First-time setup

Login uses Corporate Email when present and Primary Email otherwise. Once Corporate Email is active, Primary Email cannot be used as an alternate login. Each account points to one central employee record; archived employees cannot sign in and existing sessions are blocked. The sole unlinked exception is the first setup ADMIN created by `create-user` when the accounts table is empty. That account can sign in without an employee record to import the master list and set up the system. The exception is stored on that specific account and applies only while its role is ADMIN; creating other accounts never grants it.

Credentials and permissions stay in `user_roles`; Master List, HR Reports, form autofill and leave eligibility use the central employee records. Setup does not create a placeholder employee. If a matching employee record is imported later, the setup ADMIN uses that employee's details automatically. All subsequent accounts, including additional ADMIN and HR accounts, need a genuine employee record first. Importing a profile does not replace its account password or role.

Nonblank Primary Emails remain unique across current and archived employees,
ignoring case and surrounding whitespace. Corporate Email takes priority for
login. If a new login conflicts with another account or pending request, the
existing account keeps its current login until HR corrects the conflict. See
[Employee Email Integrity](docs/EmployeeEmailIntegrity.md) for locking limits
and isolated QA scenarios.

1. Start **Apache** and **MySQL** in the XAMPP Control Panel.
   In `C:\xampp\mysql\bin\my.ini`, set `max_allowed_packet=32M` under `[mysqld]`
   before uploading evidence up to 8 MiB per file. Restart MySQL after changing
   this setting, then restart the Node API so its new database connections use it.
2. The current workspace already has an empty `hr_dashboard` database and its tables. On a different XAMPP installation, create a database named `hr_dashboard` using `utf8mb4`; the Node setup command creates the tables and default lookup values.
3. If Node.js is installed in the default location but PowerShell cannot find `node`, add it to this terminal's PATH:

   ```powershell
   $env:Path = 'C:\Program Files\nodejs;' + $env:Path
   ```

4. From PowerShell in this project folder, install the Node dependencies:

   ```powershell
   npm.cmd install
   ```

   Use `npm.cmd` in PowerShell if `npm install` reports that `npm.ps1` cannot be loaded because script execution is disabled. This avoids changing your machine's PowerShell execution policy. Use the same `.cmd` launcher for the remaining npm commands below.

5. Review the existing `.env` file and update the MySQL credentials if needed. If `.env` is missing, copy `.env.example` to `.env` and set `SESSION_SECRET` to a random value:

   ```powershell
   node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
   ```

6. Initialize the MySQL schema:

   ```powershell
   npm.cmd run setup
   ```

7. Create the first local administrator account. The generated password is printed once; save it securely:

   ```powershell
   npm.cmd run create-user -- hr-admin@example.com ADMIN
   ```

   On an empty accounts table, this creates the first setup ADMIN without requiring an employee record. Sign in with it to import employees. Other supported roles are `USER`, `OFFICER`, `HEAD`, and `HR`; subsequent accounts require a matching employee record. Run this command again to reset a user's password or role. The original setup ADMIN can also have its password reset without an employee record while keeping its ADMIN role.

8. Start the API in a PowerShell window and leave it running:

   ```powershell
   npm.cmd start
   ```

9. Open **http://localhost/HR_Dashboard/** and sign in with the email and temporary password printed by the account command.

## Account registration and management

There is no public account-request option on the sign-in screen. HR and ADMIN request first account access through **Registration** using Corporate Email when present, otherwise Primary Email, plus the role and initial password. USER requires an assigned OFFICER, HEAD, or ADMIN, OFFICER may report to another OFFICER, HEAD, or ADMIN, and HEAD requires another HEAD or ADMIN. Accounts requested by HR need ADMIN approval; accounts requested by ADMIN are available immediately. HR and ADMIN edits to an existing Master List account apply immediately after validation. Editing a pending first account request as HR keeps it pending for ADMIN approval. Registration without either login email saves the employee record without account access. Secondary Email is contact information only. Imports can also save employees without login email.

All users can change their own password by entering the current password and a new password (12–128 characters) in **Change Password**. ADMIN manages registration requests and accounts in **Manage Accounts**.

Privileged capabilities follow the role grants in `server/config/Permissions.js`.
Residual `extra_perms` cannot grant account management, audit, executive, analytics,
employee management, reports, announcement management, form review/view, or COC
management outside those role grants. Other extras retain their existing behavior;
form assignments and incident case permissions are still enforced separately.

Only an account with the `ADMIN` role sees **Manage Accounts** and can approve or reject requests. The role and assigned Head appear in each request and are fixed when approved:

- **USER**: a personal dashboard for submitted-form history and status, plus form templates. USER cannot access employee records or the HR dashboard.
- **OFFICER** and **HEAD**: the USER dashboard and form templates, plus **Review Requests** for assigned forms. Officers review assigned USER forms, while Heads review assigned HEAD forms. Stored Head assignments on older OFFICER submissions remain reviewable. Both can sign and forward a request or reject it with a reason.
- **HR**: dashboard, full employee registration and record read/write, and reports, plus **Manage Forms** for assigned HR reviews and final decisions. HR and ADMIN can use the scoped employee-responsibility handover and existing pending HR form correction tools in **Employees → Archive**. HR and ADMIN have the same complete employee fields; no separate sensitive-data permission is required.
- **ADMIN**: account management, full employee-record access, form self-service and **Review Requests**, and HR performance monitoring. Review Requests, their counts, and form Inbox items include only employees who currently report to that ADMIN as primary or secondary; an ADMIN's own forms stay in My Submissions. A saved form reviewer does not retain access after reporting assignments change. An assigned Reports To ADMIN reviews an ADMIN's form before HR; an ADMIN without a linked reviewer sends forms directly to HR. Department-assigned ADMIN HEADs can file/review incidents; designated Management approvers approve recommendations. Other incident access is view-only and limited to available cases.

The searchable Reports To field offers active or pending OFFICER/HEAD/ADMIN accounts for USER, OFFICER/HEAD/ADMIN for OFFICER, and HEAD/ADMIN for HEAD. Approve the assigned reviewer before approving their subordinate's account. ADMIN can change saved assignments in Manage Accounts. USER forms go to their assigned Officer, Head, or ADMIN then HR; OFFICER forms go to their assigned Officer, Head, or ADMIN then HR; HEAD forms go to another assigned Head or ADMIN then HR. At API startup, existing STAFF accounts migrate to USER, SUPERVISOR to OFFICER, MANAGER and EXECUTIVE to USER, HR_STAFF to HR, and HR_ADMIN and SYSTEM_ADMIN to ADMIN. Bootstrap the initial administrator with the `create-user` command above. Grant **ADMIN** only to trusted administrators.

ADMIN accounts may optionally report to one or two other ADMIN accounts. Set or clear these assignments during registration, employee editing, or **Manage Accounts → ADMINS**. Self-assignment and non-ADMIN heads are blocked; an optional second head needs a primary head first.

HR accounts may optionally have one or two other HR/ADMIN accounts in Reports To. Registration, employee editing, and **Manage Accounts → HR** support these assignments. New assigned HR forms require the saved primary or secondary reviewer to sign and forward first; an HR account then makes a separate final decision. The same HR account may perform both actions after taking the HR task. An assigned ADMIN may sign and forward but cannot own the HR task or make the final HR decision. There is no Head HR fallback. Company Property Accountability and Returns retain their direct-HR template exceptions and do not gain reviewer signature blocks. A job title such as HR Supervisor is not a separate role.

The Employee Master List and HR master report default to No. ascending. The
employee list has a separate screen-only account-status strip, outside its data
table: Active indicates an active linked account; employees without one show
Inactive. The status strip is excluded from employee fields, CSV exports, print,
and HR reports.

## User forms and leave requests

Paid SL/VL eligibility is centralized in `LeaveService.js`: employment status must
be Regular, and employee rank must be present and above Rank and File. The same
rule gates annual grants, visible balances, paid submissions, and final approval.
Existing ledger records are retained; an ineligible employee's available balance
is zero. Six-month automatic regularization changes employment status but grants
allowances only when the employee also meets the rank requirement.

USER, OFFICER and HEAD sign in to a personal dashboard, review submission status, filter by status or form type, and open the **Forms** tab. A USER, OFFICER or HEAD account can edit a submitted form only while it is pending with its assigned reviewer; saving changes requires a new electronic signature. Forms rejected by the assigned reviewer or already forwarded to HR/Admin cannot be edited. Available templates include **Company Property Accountability** and **Company Property Returns**, alongside the leave, time, business, and overtime forms. Forms collect the applicant's required details, their electronic signature, and their approved account name automatically. New submissions receive a serial number in `PREFIX-YEAR-SEQUENCE` format, with a separate sequence per form type and Manila calendar year. Each form type starts at `000001` in a new year. Prefixes and sequence widths are configured on each template in `shared/FormTemplates.js`. Previously assigned serial numbers are retained. Submitting a form does not open the print dialog; users can print or save a PDF later from their dashboard.

A USER form goes to its assigned Officer or ADMIN; an OFFICER form goes to another assigned Officer, Head, or ADMIN; a HEAD form goes to another assigned Head or ADMIN. The assigned reviewer can sign and forward it to HR or reject it with a reason. ADMINs can also submit forms: a linked Reports To ADMIN signs and forwards the request to HR, while an ADMIN without a linked reviewer goes directly to HR. New HR forms use the saved HR/ADMIN reviewer assignment for the first signature and a separate HR decision at the final stage. The same HR reviewer may take and perform both stages separately; an assigned ADMIN may sign and forward only. Head HR follows the same routing as other HR accounts. Existing completed Executive Approval documents remain historical records. Direct-HR property templates keep their template signature rules. All reviewers use **Manage Forms**; the API limits each account to the forms and review actions allowed by its role, saved reviewer and stage. Other signature requirements follow their templates; all rejections require a reason. Form lists are ordered by submission date/time, newest first, and can be filtered by status and form type. Users can view their submitted forms, including signatures and approver names.

API startup does not convert or silently rewrite existing pending HR forms. **Employees → Archive → Existing pending HR form corrections** can inspect eligible legacy, rolled-back, or stale-reviewer requests and apply an explicitly confirmed per-form correction. Saving Reports To assignments reports affected pending HR forms and can open the same correction list. The selected primary and optional secondary reviewer, restored stage, policy, task state, audit event and inbox unread state are saved together. Valid signatures and completed history remain unchanged; ambiguous evidence stays held. This per-form flow does not approve a form or finalize leave, Offset or property transactions.

For a reviewed bulk conversion, back up the identified database and stop the API and background writers. Deploy the compatible code while the site remains unavailable, then run the existing schema initializer during the maintenance window. `npm.cmd run setup` invokes `initializeDatabase`, which prepares the additive review revision and responsibility queue schema and may apply other pending project compatibility changes. Keep form writers stopped; schema preparation does not convert pending requests. Then preview and review the target database:

```powershell
npm.cmd run migrate-hr-form-review -- --database hr_dashboard --preview
```

Apply only with the approval value from that reviewed preview:

```powershell
npm.cmd run migrate-hr-form-review -- --database hr_dashboard --apply --approval "<approval value>"
```

The converter preserves valid first-stage signatures, returns unsigned forms to the assigned-review stage, and holds ambiguous signature evidence or missing assignments for correction. Use **Employees → Archive → Existing pending HR form corrections** to confirm an actual reviewer for eligible requests; unknown signature evidence requires reviewed resolution before the form can continue. Reconcile converted, held and task-phase counts before reopening form writes and starting normal API access.

Time In/Out, Time-In/Out Correction, and Company Property Accountability forms let
the user select Add or Delete; deleting a populated row requires confirmation and
each form keeps at least one row. Each accountability row requires a Tag # and can
record a whole-number quantity from 1 to 1,000,000 under that tag. Company Property Returns lists the signed-in
employee's held assets for selection. The assets stay current until the final approver
approves the return; pending returns reserve the selected items. Signature pads lock after a saved signature loads
or the signature is saved/submitted; **Clear** unlocks the pad. Drawing needs no separate acceptance step. Archived employees
appear in **Employees → Archive** and cannot sign in or continue using an
existing session. Restoring returns the record to the master list without changing
the linked account's active/disabled setting.

## Moving employee records from Google Sheets

Employee fields reflect the 63 headers in the supplied Employee Master List
workbook. Registration keeps its existing section layout and field order, with
generated record information available in the master list and HR reports instead.
The Employee Master List, HR Reports master list and master CSV use those
63 original headers with Email renamed Primary Email, Landline Number removed,
and HMO Details and Secondary Email added, for 64 columns.
Tenure follows Date of Employment, Age follows Birthday, and the internal
Record ID is excluded from the report columns. Employee details remain accessible
through the row action.
**Primary Email** is the former **Personal Email** / **Email** label and continues using `personal_email`.
**Corporate Email** is a separate optional validated address stored in `corp_email`.
It becomes the account login when present; otherwise Primary Email is used. Email
changes update the same account and keep its password and history. Once Corporate
Email is active, Primary Email is not a second login. Archived employees and their
existing sessions cannot access the site.
Secondary Email is optional, email-validated, and stored in `secondary_email`;
it is not used for login or account linking. Landline Number is removed from the
field definitions and database; startup drops the legacy `landline_no` column.
Mobile Number remains text, allowing multiple contact numbers in one cell.
The existing initializer adds missing email columns and preserves stored
addresses. Its older `corp_email`-to-login compatibility migration is retained
for installations predating `personal_email`, then a separate corporate field is
added. This code change does not itself run the initializer or import workbook rows.

Age and Tenure remain calculated from Birthday and Date of Employment. Only Age
appears in registration. Name of Employee, Tenure, No., Record Status, Date Created,
Created By, Modified By and Last Modified do not appear in registration or editing;
they remain available in the master list and HR reports and controlled by the
server. Internal record IDs,
legacy supporting-document storage and existing audit/history columns are retained. Import mapping recognizes Primary Email, Secondary Email and
Corporate Email separately; calculated and audit columns are not writable imports.
HMO Details is an optional text field immediately after HMO Provider in the form,
master list, HR master report, HMO enrollment report, import template, and exports.
It has no allowed-value list or field-specific validation; standard text sanitizing
and the existing 500-character limit apply. HMO Provider keeps its configured list.
Existing databases receive the nullable `hmo_details` column on startup.
Import destination choices and the downloaded template use the same 64 master-list
headers, in the same order. Automatic fields are labeled as automatic instead of
appearing as unexplained skipped columns; structured family/membership fields are
labeled for editing in the employee form. Neither can overwrite generated data
through import. Selecting a file or downloading the template fetches fresh field
metadata from the API.

Export the current employee rows from the source spreadsheet to CSV or Excel, then use **Employee master list → Import** in the local dashboard. Map the spreadsheet headers to the matching employee fields, validate, and import. The normal validation, duplicate employee-number check, permissions, and audit logging apply. Company, work location, department, and employee rank dropdowns use the approved lists in `server/config/EmployeeSchema.js`. Startup seeds missing defaults without replacing saved choices. ADMIN can add companies, work locations and departments from Manage Accounts > Organization Settings; additions persist across restarts and are available in employee dropdowns. Other lookup groups, including HMO Provider, retain their existing configuration. Imports normalize capitalization and repeated spaces to the configured spelling.

For manual account provisioning, bootstrap or recovery administrators can use `npm.cmd run create-user`; routine USER/OFFICER/HEAD/HR account creation should use Registration so an ADMIN can approve it. Google account roles are not copied automatically. The existing import/export feature does not carry supporting-document files, matching the original report behavior.

## Configuration and data

- `.env` contains local MySQL connection settings, the API port, allowed Apache origins, and the session secret. Do not commit it.
- The API listens on `127.0.0.1:3001` by default. If Apache uses a nonstandard host/port, add its origin (for example `http://localhost:8080`) to `CORS_ORIGINS`.
- Pages opened on `localhost` or `127.0.0.1` send API requests to port 3001 on that host. Public websites use `/api` through their existing proxy. Set `window.HR_API_BASE` before `Main.js` to override either default, including a custom API port.
- The Node API runs separately from Apache. XAMPP's MySQL stores employees, user roles, lookup values, audit events, and system settings.
- ADMIN Audit Logs can be filtered by a start/end time and exact user email. Employee references display the current Hik-Connect EmployeeID, including older log entries; form and incident references retain their own numbers. The feed hides passive READ, VIEW, and VIEW_SENSITIVE events without deleting stored rows; recognized legacy attachment/evidence downloads remain visible as DOWNLOAD. The API enforces permissions, filter validation, and SQL parameterization.
- Incident reviewer/Management configuration saves and HR corrective-action matrix
  saves record audit events in the same transaction as their changes. An audit
  failure rolls back the save. Event details contain assignment/row counts and
  approver-selection status, without copying employee details or policy text.
- Only HR and ADMIN can create accounts, using Registration. Corporate Email is the login when present; otherwise Primary Email is used. HR/ADMIN select USER, OFFICER, HEAD, or HR and set an initial password. ADMIN can also assign ADMIN during registration or editing; HR cannot submit an ADMIN role request. ADMIN account saves apply immediately; HR account saves remain pending until an ADMIN approves them. USER needs an Officer or ADMIN; OFFICER needs another Officer, Head, or ADMIN; HEAD needs another Head or ADMIN selected in Reports To; pending reviewers must be approved first.
- HR and ADMIN can publish announcements from the Announcements tab. New Admin posts pop up for every other role, including HR and ADMIN; the author is excluded. HR-created and older announcements keep their existing popup audience. Acknowledging records the announcement as seen for that account.
- All roles have an Inbox. USER, OFFICER and HEAD see new and previously acknowledged announcements. HR and ADMIN retain their existing Inbox access. Officers, Heads and assigned HR/ADMIN first reviewers see only forms assigned to their current stage; HR handles the final HR stage. A designated Head HR does not receive a general review shortcut. After a final HR approval, the designated Head HR captured for that approval may receive one informational Inbox notice, with no popup or new approval task; historical read markers remain intact. Reviewed form notifications remain in the Inbox. Inbox filters support item type and status, and form items open the shared Manage Forms tab.
- Existing report, import, export, employee privacy, audit, and role-permission rules are enforced by the API, not by the browser.

## Incident Management workflow

- `IncidentWorkflowService.js` is the API facade. `incident-management/WorkflowReports.js`
  handles grouped filing and document reads; `WorkflowActions.js` enforces transitions;
  `WorkflowAccess.js` centralizes case authorization, evidence, activity, and transaction
  handling. `WorkflowQueries.js` owns role-specific lists, badges, and daily reminders.
- `IncidentWorkflowSchema.js` adds versioned section records and case groups through
  the existing startup initializer. Existing incidents remain version 1 and read-only;
  `IncidentService.js` retains their document readers, without retired write logic.
  For legacy records, only HR has internal review visibility. ADMIN participants
  receive participant access, and assigned ADMIN HEADs receive assigned-HEAD access;
  neither assignment nor ADMIN status grants draft NTEs, internal evaluations,
  disciplinary context, or other recipients' confidential request attachments.
  Reported employees retain issued documents and their own explanation attachments.
  Current-workflow HEAD and Management assignments keep their existing rules.
- Configure department HEAD/ADMIN reviewers and a Management approver in Manage
  Accounts using its existing Save button. Startup seeds the supplied
  department defaults only when matching active accounts exist; missing HEAD accounts
  stay unassigned. HR and Human Resources employee department labels route to ADMIN 2.
  The Heads department supports two ADMIN reviewers, who alone can
  claim cases involving a HEAD or a HEAD's filing against USER in their own department.
  Reporters, reported employees, and witnesses cannot take those reviews. Any active
  ADMIN can be selected as Management approver.
- Only the designated Head HR can file as HR. Their reports route to the ADMIN assigned
  to the HR department; an uninvolved HR account handles the later evaluation.
- New cases share IR Filed, NTE Issued, and Closed circles across roles. Multiple IRs
  from one filing session share case progress but retain separate notices and outcomes.
- The sample NTE's sections I–VIII define the forms. The issuer signs VI; the reported
  employee signs receipt in VI and their explanation in VII. Five calendar days start
  from receipt. Read models and attachment endpoints enforce section-level access.
- HR tasks begin only after explanation submission. Hearings, employee information
  requests, and Management approval pause HR working-time clocks. Final action requires
  recorded Management approval. Finalized outcomes reuse the existing disciplinary
  history and configurable matrix; document snapshots preserve prior recommendations.
- `shared/IncidentWorkflow.js` supplies the same classifications, evidence choices,
  review indicators, and directive to browser and server. The existing signature pad,
  employee search, Inbox, popup, feedback, and task timing components are reused.

## Checks and sample records

Run `npm.cmd run check` for structural checks and `npm.cmd test` for regression
tests. Incident tests exercise the current workflow facade and browser controller;
legacy tracking and confidential-document tests remain covered. Leave approval
tests cover balance deductions, duplicate approvals and transaction rollback.
Service tests use synthetic SQL responses, and browser tests use a minimal DOM.
See [Regression coverage](docs/RegressionCoverage.md) for the baseline, changed
expectations and checks still requiring an isolated MySQL database or real browser.

### HR review ownership and performance

- ADMIN opens **Admin View** from the personal Dashboard switch for HR performance: completed reviews, current queues,
  trends, task reassignment, and ownership history. `PerformanceService.js` owns
  the analytics; `TaskService.js` owns claiming, authorization, and timing.
- Total Backlog counts all unfinished HR tasks; Unassigned Backlog is its subset
  without an owner. Both include employee-response waits, exclude completed work,
  and respect Request Type independently of Reviewer, date range, and Task List
  Status filters.
- Current Workload and Reviewer Performance count each HR's unfinished owned tasks
  as Tasks Assigned, including the Tasks Waiting for Employee Response subset.
- Review Tasks retain the Reviewer, Stage and Status / Waiting Reason columns.
  Completed form reviews show the verified HR completer even when task ownership
  is missing. Only HR accounts contribute to HR performance; signing a form does
  not establish that a HEAD or ADMIN is HR. Missing timing is not inferred.
- ADMIN's **Admin View** uses HR Performance; HR Reports stays inside Reports.
  The HR overview analytics endpoint remains unavailable to ADMIN. Executive
  Summary is ADMIN-only, and HR retains its analytics Dashboard and HR Reports.
- Incidents Reviewed counts distinct case IDs per HR with recorded review work
  in the selected period. Repeated actions or multiple stages on one case do not
  increase this count. The summary and review trends deduplicate reports across
  HR accounts; reviewer comparisons count each report once for each HR involved.
  Incident Task Assignments lists recorded HR claims and assignments, one row per
  HR/report in the selected period, with its latest assignment time and current
  ownership state. Internal case activity stays in the existing audit history.
- `server/db/TaskSchema.js` runs through the existing database initializer on the
  next API restart. It creates task/event/revision tables and reporting
  indexes, and registers existing unresolved work as unassigned. It does not
  invent historical ownership or timing and does not delete existing records.
- Only HR can take a task and process HR-stage form reviews or HR incident
  actions. Assigned ADMINs can submit their own forms and review only their assigned first stage. Claims lock the underlying request row and enforce a unique task
  identity in the same transaction. Employee and assigned Officer/Head
  signature permissions remain separate. Head HR form reviews also use claims.
- Timer timestamps come from the server. `shared/WorkTime.js` supplies the same
  Monday–Friday, Manila 08:00–18:30 calculation to server and display clocks.
  Employee-response waits, hearings, and Management approval pause incident timing;
  completion and reassignment checkpoint
  earned time transactionally. Browser presence is not required. Public holidays
  are not excluded automatically. Durations measure turnaround, not effort.
- ADMIN uses `forms.self` for personal submissions and `forms.view` to review
  assigned requests; HR-stage processing remains HR-only. Incident access follows
  assigned cases; ADMINs acting as department HEADs may file/review and designated
  Management approvers may approve recommendations.
  Performance statistics exclude ADMIN; old task activity remains in the audit
  history. Open tasks previously taken by ADMIN are released at API startup.
- Task ownership and earnings are retained per reviewer across transfers. ADMIN
  reassignment requires a reason. Changing the Head HR designation does not
  rewrite saved form reviewer assignments; use the scoped handover for designated
  responsibilities. The explicit pending-form conversion handles old
  Executive Approval requests; completed documents and signatures stay historical.
- `TaskUI.js` checks a lightweight revision every 10 seconds while an HR/ADMIN
  tab is visible. It refreshes ownership and actionable badge counts without
  deleting inbox history. Backend ownership checks also reject stale actions.
- Duration targets, target statistics, their endpoint, and their configuration
  are removed. The startup migration preserves the revision counter and drops
  the obsolete configuration table. Historical completion counts reuse existing
  form and incident records; timing
  statistics include only tracked tasks. Current workload is independent of the
  completion date filter.

### Existing maintenance commands

Run the structural checks and JavaScript regression tests with:

```powershell
npm.cmd run check
npm.cmd test
```

Optional synthetic data commands (use an active account with the indicated permission):

```powershell
npm.cmd run sample-data -- generate hr-admin@example.com 60
npm.cmd run sample-data -- archive hr-admin@example.com
```

### Two assigned form reviewers

USER can have one or two OFFICER/HEAD/ADMIN reviewers; OFFICER can choose
OFFICER, HEAD, or ADMIN reviewers; HEAD can choose other HEAD/ADMIN reviewers. Manage Accounts and new registration support an
optional second reviewer. Either may approve or reject; the existing row lock
serializes decisions, and the first approval advances the form to HR. Only the
acting reviewer's signature and identity are recorded for that stage. Both
reviewers receive queue/inbox access; unrelated accounts retain no access.

`user_roles.secondary_head_email` and `account_requests.secondary_head_email`
store the optional second assignment. New submissions snapshot it into
`user_forms.secondary_head_reviewer_email`; older submissions retain their
original assignments. Startup adds missing nullable columns without backfilling
reviewers or changing historical decisions. The existing primary columns remain
compatible with single-reviewer accounts and API callers. Head HR and incident
department review assignments retain their existing routing.

### Manage Accounts tabs and organization settings

Manage Accounts shows USER, OFFICER, HEAD, HR and ADMINS as role tabs, with
one full-width list visible at a time. Switching tabs preserves staged reviewer
and Head HR assignments until Save is selected.

Organization Settings lets ADMIN add a Company Name, Work Location or Department.
Add saves the name immediately through the ADMIN-only `addEmployeeLookupValue`
API, with server validation, case-insensitive duplicate handling, parameterized
SQL, a transaction and audit logging. Choices are stored in `lookup_values` and
remain available after restart. Registration and master-list options refresh;
report and dashboard filter options refresh within the current browser too.

Department Heads and the Management Approver are configured in this tab through
the existing incident configuration service and Save. Departments include
configured choices plus existing employee/assignment departments for compatibility.
The Heads group retains its two ADMIN reviewer slots and existing case routing.
Adding a department preserves unsaved department Head and Management Approver
selections. Historical case assignments are unchanged.

### EmployeeID

EmployeeID is the employee's actual Hik-Connect person code, stored as text in
the existing `emp_no` field. HR/ADMIN enter the verified value through the existing
employee editor. Leading zeros are preserved; spaces at the edges and hyphens
are removed. Supplied IDs must be unique. Leave the field blank when no verified
value is available.

Personal attendance matches this ID directly, ignoring hyphens in older stored
values. It requires no conversion command, preview, completion flag, name match,
or manual attendance link. Missing IDs and conflicting identities are unavailable
for review; a blank ID is not an absence. Primary Email, internal record IDs,
account links, signed forms, and historical records are unchanged. Existing
legacy ID values remain stored for history but are not displayed as EmployeeID.

Employee Number remains an accepted import-heading alias for EmployeeID. Imports
create records and do not update existing employees. Store IDs as text; the
importer preserves available formatted values but never guesses missing zeros.
Rows missing both EmployeeID and Primary Email have no reliable repeated-import
duplicate identifier. A standalone `-` is treated as blank. Embedded hyphens in
other fields are preserved.

### Account edits and Salary Structure

Employee editing loads safe role/reviewer metadata from the saved account first,
while identifying any queued update separately. HR and ADMIN changes to an
existing account's role, password, or reviewers apply immediately in the same
employee transaction. A blank password preserves the saved hash, and a disabled
account stays disabled. A confirmed account edit replaces only that employee's
older queued update; a profile-only save does not apply it. HR first-account
requests remain pending for ADMIN approval, including when the employee profile
or pending request is edited. The same account validation and audit safeguards
apply, and no password hash is returned to the browser.

Approval preserves existing activation state and preserves extra permissions for
same-role changes. Role changes clear extra permissions and reject removal of the
last active ADMIN, current Head HR changes, and unresolved reviewer or pending-form
responsibilities. Only ADMIN can request ADMIN access during registration or
editing; approval still requires a unique employee record and does not extend
the first-setup exception. Salary Structure is optional and offers Daily or
Monthly. Older saved values remain visible and are kept when an unrelated field
is edited; choose a new value to replace them.

### ADMIN as an assigned form reviewer

Active and pending ADMIN accounts appear in Reports To and optional second-reviewer
choices for USER, OFFICER, and HEAD. Manage Accounts permits the same assignments.
Approval requires the reviewer account to be active. Submitted forms capture both
reviewers; an assigned ADMIN may sign/forward or reject the first stage, with the
same signature and transaction guards as other assigned reviewers. Only one
reviewer decision can advance that stage. ADMIN uses forms.view for this narrowly
assigned action; forms.review, HR-stage processing, and HR task ownership remain
restricted to their existing roles. The combined form queue and inbox include
these assigned forms, without duplicating inbox entries after forwarding.

### Account approval notifications

ADMIN sees a number beside Account Requests and the shared yellow notification
indicator on the collapsed Manage Accounts group while first-account requests
are pending. Immediate edits to existing accounts do not create a new request.
The count refreshes on sign-in, every 60 seconds while visible, on returning to
the tab, and after request decisions or employee account saves. The count-only
endpoint requires admin.manage. ADMIN first-account saves apply immediately in
the employee transaction; HR first-account saves remain pending. HR and ADMIN
edits to existing accounts also apply immediately and leave no newly pending
update. Assigned reviewer accounts must already be active for immediate saves.
Any account-validation or audit failure rolls back the employee and account
save. Reports To edits affect new submissions; submitted forms retain their
reviewer snapshots until handled through the separate pending-form correction
flow.

Reports To uses the shared FormStatus reviewer-role rule across registration,
editing, account approval, and new form submission: USER selects OFFICER, HEAD, or ADMIN; OFFICER selects another OFFICER, HEAD,
or ADMIN; HEAD selects another HEAD or ADMIN. Either distinct assigned
reviewer may decide the first stage. Self-assignment is rejected. Existing account
assignments are not rewritten; incompatible or missing assignments must be
corrected in Manage Accounts before new submissions. Existing submitted forms
retain their reviewers, including older OFFICER-to-HEAD snapshots.
