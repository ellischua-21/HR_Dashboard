const { pool } = require('../db/database');
const { isSeparationDue } = require('./Validation');
const {
  archiveDueSeparation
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
  const normalized = normalizeEmail(email);
  const lockClause = lock ? ' FOR UPDATE' : '';
  const [accounts] = await connection.execute(
    `SELECT employee_record_id FROM user_roles
     WHERE LOWER(TRIM(email)) = ? LIMIT 1${lockClause}`,
    [normalized]
  );
  let employeeId = accounts[0]?.employee_record_id || null;
  if (!employeeId) {
    const [requests] = await connection.execute(
      `SELECT employee_record_id FROM account_requests
       WHERE LOWER(TRIM(email)) = ? LIMIT 1${lockClause}`,
      [normalized]
    );
    employeeId = requests[0]?.employee_record_id || null;
  }
  if (!employeeId) return null;
  const [rows] = await connection.execute(
    `SELECT record_id, name, personal_email, emp_no, position, department,
            status, record_status, separation_date, date_employed, regularized_on, \`rank\`
     FROM employees
     WHERE record_id = ? AND COALESCE(record_status, 'Active') <> 'Archived'
     LIMIT 1${lock ? ' FOR UPDATE' : ''}`,
    [employeeId]
  );
  return rows[0] || null;
}

async function isArchivedEmployee(email, connection = pool) {
  const normalized = normalizeEmail(email);
  const [rows] = await connection.execute(
    `SELECT employee_record_id AS record_id FROM user_roles
     WHERE LOWER(TRIM(email)) = ? AND employee_record_id IS NOT NULL
     UNION ALL
     SELECT employee_record_id AS record_id FROM account_requests
     WHERE LOWER(TRIM(email)) = ? AND employee_record_id IS NOT NULL LIMIT 1`,
    [normalized, normalized]
  );
  if (!rows.length) return false;
  const [[employee]] = await connection.execute(
    "SELECT record_status FROM employees WHERE record_id = ? LIMIT 1",
    [rows[0].record_id]
  );
  return !employee || employee.record_status === 'Archived';
}

async function resolveAccountIdentity(account, connection = pool) {
  const rows = account?.employee_record_id
    ? (
        await connection.execute(
          `SELECT record_id, name, personal_email, emp_no, position, department,
                  status, record_status, separation_date, date_employed, regularized_on, \`rank\`
           FROM employees WHERE record_id = ? LIMIT 1`,
          [account.employee_record_id]
        )
      )[0]
    : [];
  if (
    rows.length === 1 &&
    isActiveEmployee(rows[0].record_status) &&
    isSeparationDue(rows[0])
  ) {
    await archiveDueSeparation(rows[0].record_id);
    const [currentRows] = await connection.execute(
      `SELECT record_id, name, personal_email, emp_no, position, department,
              status, record_status, separation_date, date_employed, regularized_on, \`rank\`
       FROM employees WHERE record_id = ? LIMIT 1`,
      [account.employee_record_id]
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
