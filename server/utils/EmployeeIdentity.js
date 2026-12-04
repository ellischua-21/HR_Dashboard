const { pool } = require('../db/database');
const { isSeparationDue } = require('./Validation');
const {
  archiveDueSeparationForEmail
} = require('../services/EmployeeArchiveService');

const normalizeEmail = (value) =>
  String(value ?? '')
    .trim()
    .toLowerCase();

// Account credentials remain separate; employee identity comes from employees.
// Only the first setup ADMIN may sign in without an employee profile.
function isSetupAdministrator(account) {
  return account?.role === 'ADMIN' && Number(account.is_setup_admin) === 1;
}
async function getAccountEmployee(email, connection = pool, lock = false) {
  const [rows] = await connection.execute(
    `SELECT record_id, name, personal_email, emp_no, position, department,
            status, record_status, date_employed, regularized_on, \`rank\`
     FROM employees
     WHERE LOWER(TRIM(personal_email)) = LOWER(TRIM(?))
       AND COALESCE(record_status, 'Active') <> 'Archived'
     LIMIT 2${lock ? ' FOR UPDATE' : ''}`,
    [normalizeEmail(email)]
  );
  // An ambiguous match must not sign somebody in as the wrong employee.
  return rows.length === 1 ? rows[0] : null;
}

async function isArchivedEmployee(email, connection = pool) {
  const [rows] = await connection.execute(
    `SELECT record_id FROM employees
     WHERE LOWER(TRIM(personal_email)) = LOWER(TRIM(?))
       AND COALESCE(record_status, 'Active') = 'Archived' LIMIT 1`,
    [normalizeEmail(email)]
  );
  return rows.length > 0;
}

async function resolveAccountIdentity(account, connection = pool) {
  const [rows] = await connection.execute(
    `SELECT record_id, name, personal_email, emp_no, position, department,
            status, record_status, separation_date, date_employed, regularized_on, \`rank\`
     FROM employees WHERE LOWER(TRIM(personal_email)) = LOWER(TRIM(?)) LIMIT 2`,
    [normalizeEmail(account?.email)]
  );
  if (
    rows.length === 1 &&
    isActiveEmployee(rows[0].record_status) &&
    isSeparationDue(rows[0])
  ) {
    await archiveDueSeparationForEmail(account.email);
    const [currentRows] = await connection.execute(
      `SELECT record_id, name, personal_email, emp_no, position, department,
              status, record_status, separation_date, date_employed, regularized_on, \`rank\`
       FROM employees WHERE LOWER(TRIM(personal_email)) = LOWER(TRIM(?)) LIMIT 2`,
      [normalizeEmail(account?.email)]
    );
    if (
      currentRows.length === 1 &&
      isActiveEmployee(currentRows[0].record_status)
    )
      return { authorized: true, employee: currentRows[0] };
    if (!currentRows.length && isSetupAdministrator(account))
      return { authorized: true, employee: null };
    return { authorized: false, employee: null };
  }
  if (rows.length === 1 && isActiveEmployee(rows[0].record_status))
    return { authorized: true, employee: rows[0] };
  if (!rows.length && isSetupAdministrator(account))
    return { authorized: true, employee: null };
  return { authorized: false, employee: null };
}

function isActiveEmployee(recordStatus) {
  return (recordStatus || 'Active') !== 'Archived';
}

module.exports = {
  getAccountEmployee,
  isArchivedEmployee,
  isSetupAdministrator,
  resolveAccountIdentity,
  normalizeEmail
};
