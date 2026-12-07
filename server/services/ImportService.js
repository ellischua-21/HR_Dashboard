const { EMP_FIELDS, F } = require('../config/EmployeeSchema');
const {
  pool,
  getLists,
  nextSequence,
  syncCounter,
  quote
} = require('../db/database');
const { requireEmployeeAccess } = require('../middleware/Auth');
const { logAudit } = require('./AuditService');
const {
  validateEmployee,
  employeeIdKey,
  isSeparationDue
} = require('../utils/Validation');
const { manilaDate } = require('../../shared/DateUtils');
const { cleanEmployee, dbValue } = require('../utils/EmployeeData');
const { httpError } = require('../utils/HttpError');
const { normalizeEmail } = require('../utils/EmployeeIdentity');
const {
  acquireEmployeeIdentityLock
} = require('../utils/EmployeeIdentityLock');
const {
  DUPLICATE_EMAIL,
  preferredLoginEmail
} = require('./EmployeeEmailService');

function importedLoginIssue(employee, accounts, requests, seenLogins, allowSetupAttachment) {
  const login = preferredLoginEmail(employee);
  if (!login) return { setupAdmin: null, error: '' };
  if (seenLogins.has(login))
    return { setupAdmin: null, error: 'Duplicate login email in file.' };

  const setupMatches = [];
  for (const account of accounts) {
    const values = [
      normalizeEmail(account.email),
      normalizeEmail(account.login_email),
      preferredLoginEmail(account)
    ].filter(Boolean);
    const setupMatch =
      account.role === 'ADMIN' &&
      Number(account.is_setup_admin) === 1 &&
      !account.employee_record_id &&
      normalizeEmail(account.email) === normalizeEmail(employee.personal_email);
    if (setupMatch) {
      if (!allowSetupAttachment)
        return {
          setupAdmin: null,
          error: 'This login email is already reserved for another account or request.'
        };
      setupMatches.push(account);
      continue;
    }
    if (values.includes(login))
      return {
        setupAdmin: null,
        error: 'This login email is already reserved for another account or request.'
      };
  }
  for (const request of requests) {
    if (
      [
        normalizeEmail(request.email),
        preferredLoginEmail(request)
      ].filter(Boolean).includes(login)
    )
      return {
        setupAdmin: null,
        error: 'This login email is already reserved for another account or request.'
      };
  }
  if (setupMatches.length > 1)
    return { setupAdmin: null, error: 'More than one setup ADMIN matches this employee.' };
  return { setupAdmin: setupMatches[0] || null, error: '' };
}

async function importEmployees(req, records, commit) {
  const user = await requireEmployeeAccess(req, 'emp.write');
  if (!Array.isArray(records) || records.length > 500)
    throw httpError('Import at most 500 rows per request.', 400);
  const lists = await getLists();
  const connection = await pool.getConnection();
  let unlock;
  try {
    unlock = await acquireEmployeeIdentityLock(connection);
    await connection.beginTransaction();
    const asOf = manilaDate();
    const [existingRows] = await connection.execute(
      'SELECT record_id, emp_no FROM employees FOR UPDATE'
    );
    const existing = new Set(
      existingRows.flatMap((row) =>
        [row.record_id, row.emp_no]
          .map((value) => employeeIdKey(value))
          .filter(Boolean)
      )
    );
    const seen = new Set();
    const [emailRows] = await connection.execute(
      'SELECT personal_email FROM employees WHERE personal_email IS NOT NULL'
    );
    const existingEmails = new Set(
      emailRows.map((row) => normalizeEmail(row.personal_email)).filter(Boolean)
    );
    const [accounts] = await connection.execute(
      `SELECT u.email, u.login_email, u.employee_record_id, u.role,
              u.is_setup_admin, e.personal_email, e.corp_email
       FROM user_roles u LEFT JOIN employees e ON e.record_id = u.employee_record_id
       FOR UPDATE`
    );
    const [requests] = await connection.execute(
      `SELECT r.email, r.employee_record_id, e.personal_email, e.corp_email
       FROM account_requests r LEFT JOIN employees e ON e.record_id = r.employee_record_id
       FOR UPDATE`
    );
    const seenEmails = new Set();
    const seenLogins = new Set();
    const good = [];
    const errors = [];

    for (const [index, record] of records.entries()) {
      if (!record || typeof record !== 'object' || Array.isArray(record)) {
        errors.push({
          row: index + 2,
          errors: ['Enter a valid employee record.']
        });
        continue;
      }
      const values = Object.fromEntries(
        Object.entries(record).map(([key, value]) => [
          key,
          typeof value === 'string' && value.trim() === '-' ? '' : value
        ])
      );
      const clean = cleanEmployee(values);
      EMP_FIELDS.forEach((field) => {
        const value = clean[field[0]];
        if (field[2] === 'list' && value) {
          const match = (lists[field[4]] || []).find(
            (item) =>
              item.toLowerCase().replace(/\s+/g, ' ') ===
              value.toLowerCase().replace(/\s+/g, ' ')
          );
          if (match) clean[field[0]] = match;
        }
      });
      const rowErrors = validateEmployee(clean, lists);
      const employeeNumber = employeeIdKey(clean.emp_no);
      if (!employeeNumber) rowErrors.push('EmployeeID is required');
      const email = normalizeEmail(clean.personal_email);
      if (email && existingEmails.has(email)) rowErrors.push(DUPLICATE_EMAIL);
      if (email && seenEmails.has(email))
        rowErrors.push('Duplicate Primary Email in file.');
      if (employeeNumber && existing.has(employeeNumber))
        rowErrors.push('EmployeeID already exists');
      if (employeeNumber && seen.has(employeeNumber))
        rowErrors.push('Duplicate EmployeeID in file');
      const login = preferredLoginEmail(clean);
      const loginResult = importedLoginIssue(
        clean,
        accounts,
        requests,
        seenLogins,
        !isSeparationDue(clean, asOf)
      );
      if (loginResult.error) rowErrors.push(loginResult.error);
      if (rowErrors.length)
        errors.push({ row: record._line || index + 2, errors: rowErrors });
      else {
        if (employeeNumber) seen.add(employeeNumber);
        if (email) seenEmails.add(email);
        if (login) seenLogins.add(login);
        good.push({ clean, setupAdmin: loginResult.setupAdmin });
      }
    }

    let imported = 0;
    if (commit && good.length) {
      const keys = F.keys();
      const now = new Date();
      for (const { clean, setupAdmin } of good) {
        const sequence = await nextSequence(connection);
        const record = {
          ...clean,
          record_id: clean.emp_no,
          seq_no: sequence,
          record_status: isSeparationDue(clean, asOf) ? 'Archived' : 'Active',
          created_at: now,
          created_by: user.email,
          modified_at: now,
          modified_by: user.email
        };
        await connection.execute(
          `INSERT INTO employees (${keys.map(quote).join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`,
          keys.map((key) => dbValue(F.get(key), record[key]))
        );
        if (setupAdmin) {
          const [attached] = await connection.execute(
            `UPDATE user_roles SET employee_record_id = ?, login_email = ?
             WHERE email = ? AND role = 'ADMIN' AND is_setup_admin = 1
               AND employee_record_id IS NULL`,
            [record.record_id, preferredLoginEmail(record), setupAdmin.email]
          );
          if (attached.affectedRows !== 1)
            throw new Error('The setup ADMIN could not be safely linked to the imported employee.');
          await logAudit(
            user.email,
            'ACCOUNT_LINKED',
            '',
            'First setup ADMIN linked to its imported employee.',
            connection
          );
        }
        if (record.record_status === 'Archived')
          await logAudit(
            user.email,
            'ARCHIVE',
            record.record_id,
            'Automatically archived at import because the separation date was due.',
            connection,
            'EMPLOYEE'
          );
      }
      imported = good.length;
      await logAudit(
        user.email,
        'CREATE',
        '',
        'Bulk import: ' + imported + ' employee(s)',
        connection
      );
      await syncCounter(connection);
    }
    await connection.commit();
    return { total: records.length, valid: good.length, errors, imported };
  } catch (error) {
    if (unlock) await connection.rollback();
    throw error;
  } finally {
    await unlock?.();
    connection.release();
  }
}

module.exports = { importEmployees, importedLoginIssue };
