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
const { DUPLICATE_EMAIL } = require('./EmployeeEmailService');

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
    const seenEmails = new Set();
    const good = [];
    const errors = [];

    records.forEach((record, index) => {
      if (!record || typeof record !== 'object' || Array.isArray(record)) {
        errors.push({
          row: index + 2,
          errors: ['Enter a valid employee record.']
        });
        return;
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
      if (rowErrors.length)
        errors.push({ row: record._line || index + 2, errors: rowErrors });
      else {
        if (employeeNumber) seen.add(employeeNumber);
        if (email) seenEmails.add(email);
        good.push(clean);
      }
    });

    let imported = 0;
    if (commit && good.length) {
      const keys = F.keys();
      const now = new Date();
      const asOf = manilaDate();
      for (const clean of good) {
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

module.exports = { importEmployees };
