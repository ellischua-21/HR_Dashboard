require('dotenv').config();

const crypto = require('crypto');
const { pool, initializeDatabase } = require('../server/db/database');
const { ROLE_PERMS } = require('../server/config/Permissions');
const { hashPassword } = require('../server/utils/Password');
const { getAccountEmployee, isSetupAdministrator } = require('../server/utils/EmployeeIdentity');
const { acquireEmployeeIdentityLock } = require('../server/utils/EmployeeIdentityLock');
const {
  hasDuplicateEmployeeEmail,
  validatePreferredLoginEmail,
  preferredLoginEmail,
  DUPLICATE_EMAIL
} = require('../server/services/EmployeeEmailService');
const { isSeparationDue } = require('../server/utils/Validation');

async function main() {
  const email = String(process.argv[2] || '')
    .trim()
    .toLowerCase();
  const role = String(process.argv[3] || 'ADMIN')
    .trim()
    .toUpperCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error(
      'Usage: npm run create-user -- person@example.com [USER|OFFICER|HEAD|HR|ADMIN]'
    );
  }
  if (!ROLE_PERMS[role]) throw new Error('Unsupported role: ' + role);

  await initializeDatabase();
  const password = crypto.randomBytes(18).toString('base64url');
  const connection = await pool.getConnection();
  let firstSetupAdmin = false;
  let unlock;
  try {
    unlock = await acquireEmployeeIdentityLock(connection);
    await connection.beginTransaction();
    // Lock account creation so concurrent setup commands cannot both be first.
    const [accounts] = await connection.query(
      'SELECT email, login_email, employee_record_id, full_name, role, is_setup_admin FROM user_roles FOR UPDATE'
    );
    const existing = accounts.find(
      (account) => account.login_email.toLowerCase() === email
    ) || accounts.find(
      (account) =>
        account.email.toLowerCase() === email &&
        Number(account.is_setup_admin) === 1
    );
    let employee = existing
      ? await getAccountEmployee(existing.email, connection, true)
      : null;
    if (existing?.employee_record_id && !employee)
      throw new Error('This account is linked to an archived or unavailable employee.');
    if (!existing) {
      const [matches] = await connection.execute(
        `SELECT record_id, name, personal_email, corp_email, status, record_status,
                separation_date
         FROM employees
         WHERE LOWER(TRIM(COALESCE(NULLIF(TRIM(corp_email), ''), personal_email))) = ?
         ORDER BY record_id LIMIT 2 FOR UPDATE`,
        [email]
      );
      if (matches.length > 1)
        throw new Error('More than one employee record uses this login email. Correct the records first.');
      employee = matches[0] || null;
      if (employee?.record_status === 'Archived')
        throw new Error('Archived employees cannot have a login account.');
      if (employee && isSeparationDue(employee))
        throw new Error('This employee is due to be archived and cannot have a login account.');
    }
    if (employee && await hasDuplicateEmployeeEmail(connection, employee.personal_email, employee.record_id))
      throw new Error(DUPLICATE_EMAIL);
    if (employee && isSeparationDue(employee))
      throw new Error('This employee is due to be archived and cannot have a login account.');
    if (employee && !existing) {
      const loginError = await validatePreferredLoginEmail(connection, employee);
      if (loginError) throw new Error(loginError);
      const [[accountForEmployee]] = await connection.execute(
        'SELECT login_email FROM user_roles WHERE employee_record_id = ? FOR UPDATE',
        [employee.record_id]
      );
      if (accountForEmployee)
        throw new Error('This employee already has an account. Use its current login email.');
      const [[pendingRequest]] = await connection.execute(
        'SELECT id FROM account_requests WHERE employee_record_id = ? OR LOWER(TRIM(email)) = ? LIMIT 1 FOR UPDATE',
        [employee.record_id, email]
      );
      if (pendingRequest)
        throw new Error('This employee already has a pending account request.');
    }
    firstSetupAdmin = !employee && role === 'ADMIN' && accounts.length === 0;
    const resettingSetupAdmin = role === 'ADMIN' && isSetupAdministrator(existing);
    if (!employee && !firstSetupAdmin && !resettingSetupAdmin) {
      throw new Error(
        'Create or import one non-archived employee record with this current login email before creating the account. Only the first ADMIN on an empty accounts table can be created without an employee record.'
      );
    }
    const principalEmail = existing?.email || email;
    const loginEmail = existing?.login_email || preferredLoginEmail(employee) || email;
    await connection.execute(
      `INSERT INTO user_roles (email, login_email, employee_record_id, full_name, role, active, extra_perms, password_hash, is_setup_admin)
       VALUES (?, ?, ?, ?, ?, 1, '', ?, ?)
       ON DUPLICATE KEY UPDATE full_name = VALUES(full_name), role = VALUES(role), active = 1, password_hash = VALUES(password_hash)`,
      [
        principalEmail,
        loginEmail,
        existing?.employee_record_id || employee?.record_id || null,
        employee?.name || existing?.full_name || email,
        role,
        hashPassword(password),
        firstSetupAdmin ? 1 : 0
      ]
    );
    await connection.commit();
  } catch (error) {
    if (unlock) await connection.rollback();
    throw error;
  } finally {
    await unlock?.();
    connection.release();
  }
  if (firstSetupAdmin) {
    console.log('First-time setup ADMIN created without an employee record.');
  }
  console.log(`NexSyncHR account created.
Email: ${email}
Role: ${role}
Temporary password (shown once): ${password}`);
}

main()
  .catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });
