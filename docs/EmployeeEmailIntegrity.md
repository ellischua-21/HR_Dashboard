# Employee Email Integrity

## Rules

Nonblank Primary Emails (`personal_email`) stay unique across current and archived
employee records. Comparisons ignore surrounding whitespace and case. Corporate
Email (`corp_email`) is the account login when present; Primary Email is used
when Corporate Email is blank. Secondary Email is contact information only. A
registration with either login email can request an account. With neither,
registration saves the employee record without account access.

Employee records and accounts use an explicit employee link. Editing Corporate
or Primary Email updates the same account login and keeps its password, role,
active state, forms, signatures, and history. An unchanged, conflict-held login
stays usable while HR corrects the other record; an edit that would create a new
conflict is rejected. Primary Email is not an alternate login after an account
switches to Corporate Email. Archived employees cannot sign in through any
email, and their existing sessions are blocked. The first-setup ADMIN exception
remains unchanged.

The account-login migration is separate from startup. Deploy canonical EmployeeID
keys first, preview the account migration with an explicit database, back up the
intended database, stop API/background writers, prepare the reviewed schema, then
apply only with the fresh preview's approval value. Existing databases stay
unavailable to the new login flow until migration is complete. Historical
ownership, signed documents, signatures, decisions, notifications, and audit
records continue using their original account principal and are not rewritten.

## Transactions and limits

Employee save/archive, imports, account approval, CLI account creation and sample
archiving acquire the same database-scoped MySQL/MariaDB named lock before their
transaction. Employee registration creates its account request inside the locked
save transaction. Sample generation reuses the locked import service. The lock
uses `GET_LOCK` with a five-second acquisition timeout and is released after
commit or rollback. Uncertain acquisition/release errors destroy the connection
instead of returning potentially held locks to the pool. Contention returns a
retryable error; the five-second limit applies to lock acquisition, not total
transaction duration.

This coordinates participating writers on the same database server and database.
It is not a database uniqueness constraint. Direct SQL, old application versions,
external tools, or writers that omit the lock can bypass it. Deploy the updated
API and CLI files together. The migration reports conflicts without changing
them; held accounts keep their current login until HR corrects the records.

## Imports

Valid rows continue to import while invalid rows receive individual errors.
Nonblank duplicate Primary Emails are checked against all stored employees and
valid rows in the request. Preferred login conflicts are checked against linked
accounts and pending requests. Each committed 300-row chunk is visible to checks in later
chunks. A preview is not a reservation: separate preview chunks do not persist
their candidate emails, and every committed chunk revalidates against current
data. Earlier committed chunks are not undone if a later chunk has errors.

## Verification

`tests/EmployeeEmailIntegrity.test.js` exercises the real services with synthetic
database responses and a simulated connection lock. It covers duplicate/archived
emails, blanks, account-link protection, existing duplicates, 300-row chunks,
competing writes, approval conflicts, rollback and lock failures. The simulation
does not establish actual MySQL locking, collation, or HTTP-session behavior.

## Independent QA in an isolated database

1. Create/edit/import case and whitespace variants of one email, including an
   archived owner and a duplicate in a later 300-row chunk. Verify errors and
   valid partial imports. Confirm multiple blank emails remain permitted.
2. Change Corporate/Primary Email for active and inactive accounts. Confirm safe
   changes keep the account and password, new conflicts are rejected, and existing
   held conflicts keep their current login. Confirm Primary Email no longer works
   as an alternate after a Corporate Email switch.
3. Submit competing registrations, edits and imports from separate connections
   or API processes. Verify only one record claims the email. Race account
   approval against editing and verify the pending/account link survives.
4. Hold the named lock from another connection using
   `SELECT GET_LOCK(CONCAT('hris:employee-email:', MD5(DATABASE())), 0)`.
   Verify a write times out without changes. Release it with `RELEASE_LOCK` using
   the same name, then verify retry, rollback and connection reuse.
5. Verify first-time ADMIN creation, normal account approval, archive behavior,
   form/incident access, task ownership and notifications. Compare historical
   attribution before/after. Test the deployed database's actual email collation
   and confirm all participating application instances use the updated files.
