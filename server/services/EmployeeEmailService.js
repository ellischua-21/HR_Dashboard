const { normalizeEmail } = require('../utils/EmployeeIdentity');

const DUPLICATE_EMAIL = 'Primary Email already exists on another employee record.';
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function preferredLoginEmail(employee) {
  return (
    normalizeEmail(employee?.corp_email) ||
    normalizeEmail(employee?.personal_email)
  );
}
async function hasDuplicateEmployeeEmail(connection, value, recordId = '') {
  const email = normalizeEmail(value);
  if (!email) return false;
  const [duplicates] = await connection.execute(
    `SELECT record_id FROM employees WHERE LOWER(TRIM(personal_email)) = ?
     AND record_id <> ? LIMIT 1`,
    [email, recordId]
  );
  return duplicates.length > 0;
}

async function validateEmailChange(connection, next, previous = null) {
  const email = normalizeEmail(next.personal_email);
  const oldEmail = normalizeEmail(previous?.personal_email);
  if (previous && email === oldEmail) {
    // Preserve stored spelling so existing downstream email joins stay unchanged.
    next.personal_email = previous.personal_email;
    return null;
  }
  return (await hasDuplicateEmployeeEmail(
    connection,
    email,
    previous?.record_id || ''
  ))
    ? DUPLICATE_EMAIL
    : null;
}

async function validatePreferredLoginEmail(connection, next, previous = null) {
  const email = preferredLoginEmail(next);
  if (!email) {
    const [[linked]] = await connection.execute(
      `SELECT 1 FROM user_roles WHERE employee_record_id = ?
       UNION ALL SELECT 1 FROM account_requests WHERE employee_record_id = ? LIMIT 1`,
      [next.record_id, next.record_id]
    );
    return linked
      ? 'A linked account must keep a valid Primary or Corporate Email.'
      : null;
  }
  if (email.length > 191 || !EMAIL_PATTERN.test(email))
    return 'Enter a valid Corporate Email or Primary Email for account login.';
  if (previous && email === preferredLoginEmail(previous)) return null;
  const employeeId = String(next.record_id || '');
  const [conflicts] = await connection.execute(
    `SELECT 1 FROM user_roles u
     LEFT JOIN employees ue ON ue.record_id = u.employee_record_id
     WHERE (LOWER(TRIM(u.login_email)) = ? OR LOWER(TRIM(u.email)) = ? OR
       LOWER(TRIM(COALESCE(NULLIF(TRIM(ue.corp_email), ''), ue.personal_email))) = ?)
       AND (? = '' OR COALESCE(u.employee_record_id, '') <> ?)
     UNION ALL
     SELECT 1 FROM account_requests r
     LEFT JOIN employees e ON e.record_id = r.employee_record_id
     WHERE (LOWER(TRIM(r.email)) = ? OR
       LOWER(TRIM(COALESCE(NULLIF(e.corp_email, ''), e.personal_email))) = ?)
       AND (? = '' OR COALESCE(r.employee_record_id, '') <> ?)
     LIMIT 1`,
    [email, email, email, employeeId, employeeId, email, email, employeeId, employeeId]
  );
  return conflicts.length
    ? 'This login email is already reserved for another account or request.'
    : null;
}

async function updateLinkedAccountLogin(connection, employee, previous) {
  const email = preferredLoginEmail(employee);
  const [accounts] = await connection.execute(
    'SELECT email, login_email FROM user_roles WHERE employee_record_id = ? FOR UPDATE',
    [employee.record_id]
  );
  if (!accounts.length) return false;
  if (!email || email.length > 191 || !EMAIL_PATTERN.test(email))
    throw new Error('A linked account must keep a valid login email.');
  if (email === preferredLoginEmail(previous)) return false;
  const conflict = await validatePreferredLoginEmail(
    connection,
    employee,
    previous
  );
  if (conflict) {
    const error = new Error(conflict);
    error.status = 409;
    throw error;
  }
  await connection.execute(
    'UPDATE user_roles SET login_email = ? WHERE employee_record_id = ?',
    [email, employee.record_id]
  );
  return true;
}

module.exports = {
  validateEmailChange,
  validatePreferredLoginEmail,
  updateLinkedAccountLogin,
  preferredLoginEmail,
  hasDuplicateEmployeeEmail,
  DUPLICATE_EMAIL
};
