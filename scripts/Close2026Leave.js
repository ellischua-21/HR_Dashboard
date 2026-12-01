require('dotenv').config();

const { pool } = require('../server/db/database');
const Leave = require('../server/services/LeaveService');
const { logAudit } = require('../server/services/AuditService');
const { normalizeEmail } = require('../server/utils/EmployeeIdentity');

const YEAR = 2026;
const TYPES = ['SL', 'VL'];
const CLOSED_SETTING = 'leave_closed_year_2026';
const LOCK = "CONCAT('hris:leave-close:', MD5(DATABASE()))";

function argumentsFrom(argv) {
  const options = { apply: false };
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index];
    if (argument === '--apply') {
      options.apply = true;
      continue;
    }
    if (!['--database', '--actor'].includes(argument) || options[argument])
      throw new Error(usage());
    const value = argv[++index];
    if (!value || value.startsWith('--')) throw new Error(usage());
    options[argument] = value;
  }
  if (!options['--database'] || !options['--actor'])
    throw new Error(usage());
  return {
    database: options['--database'],
    actor: options['--actor'],
    apply: options.apply
  };
}

function usage() {
  return 'Usage: node scripts/Close2026Leave.js --database <exact-name> --actor <admin-email> [--apply]';
}

function parseForm(form) {
  try {
    return typeof form.form_data === 'string'
      ? JSON.parse(form.form_data)
      : form.form_data;
  } catch {
    throw new Error(`Approved leave form ${form.id} contains invalid data.`);
  }
}

function mentions2026(data) {
  const startYear = Number(String(data.dateFrom || '').slice(0, 4));
  const endYear = Number(String(data.dateTo || '').slice(0, 4));
  return (
    (startYear <= YEAR && endYear >= YEAR) ||
    Object.hasOwn(data.yearAllocation || {}, YEAR)
  );
}

async function readBalances(connection) {
  const [rows] = await connection.execute(
    `SELECT employee_id, leave_type, days FROM leave_transactions
     WHERE leave_year = ? AND leave_type IN (?, ?) FOR UPDATE`,
    [YEAR, ...TYPES]
  );
  const balances = new Map();
  for (const row of rows) {
    const key = `${row.employee_id}|${row.leave_type}`;
    balances.set(key, (balances.get(key) || 0) + Number(row.days));
  }
  return balances;
}

async function assertClosed(connection) {
  const balances = await readBalances(connection);
  if ([...balances.values()].some((value) => Math.abs(value) > 0.001))
    throw new Error('The 2026 closure flag exists but a balance is nonzero.');
  const [[row]] = await connection.execute(
    'SELECT COUNT(*) AS total FROM leave_accounts WHERE leave_year = ? AND leave_type IN (?, ?) AND allowance <> 0',
    [YEAR, ...TYPES]
  );
  if (Number(row.total))
    throw new Error('The 2026 closure flag exists but allowance metadata is nonzero.');
}

async function run2026LeaveClosure({
  database,
  actor,
  apply = false,
  db = pool
}) {
  const expectedDatabase = String(database || '').trim();
  const actorEmail = normalizeEmail(actor);
  if (!expectedDatabase || expectedDatabase.length > 64)
    throw new Error('Provide the exact target database name.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(actorEmail))
    throw new Error('Provide the active ADMIN email.');

  const connection = await db.getConnection();
  let locked = false;
  let inTransaction = false;
  let destroyed = false;
  try {
    const [[target]] = await connection.execute(
      'SELECT DATABASE() AS database_name'
    );
    if (target.database_name !== expectedDatabase)
      throw new Error('Connected database does not match --database.');

    const [[lock]] = await connection.execute(`SELECT GET_LOCK(${LOCK}, 5) AS acquired`);
    if (Number(lock.acquired) !== 1)
      throw new Error('Another 2026 leave closure is running.');
    locked = true;

    await connection.beginTransaction();
    inTransaction = true;
    const [[admin]] = await connection.execute(
      'SELECT role, active FROM user_roles WHERE LOWER(email) = LOWER(?) LIMIT 1 FOR UPDATE',
      [actorEmail]
    );
    if (!admin || admin.role !== 'ADMIN' || Number(admin.active) !== 1)
      throw new Error('The specified actor is not an active ADMIN.');

    const [[closed]] = await connection.execute(
      'SELECT setting_value FROM system_settings WHERE setting_key = ? FOR UPDATE',
      [CLOSED_SETTING]
    );
    if (closed) {
      if (closed.setting_value !== '1')
        throw new Error('The 2026 closure setting has an unexpected value.');
      await assertClosed(connection);
      await connection.rollback();
      inTransaction = false;
      return { database: expectedDatabase, year: YEAR, result: 'already closed' };
    }

    const [orphans] = await connection.execute(
      `SELECT DISTINCT t.employee_id FROM leave_transactions t
       LEFT JOIN employees e ON e.record_id = t.employee_id
       WHERE t.leave_year = ? AND t.leave_type IN (?, ?) AND e.record_id IS NULL`,
      [YEAR, ...TYPES]
    );
    if (orphans.length)
      throw new Error('A 2026 leave ledger row has no matching employee.');

    const [forms] = await connection.execute(
      "SELECT id, user_email, form_data FROM user_forms WHERE template_key = 'leave-2026' AND status = 'APPROVED'"
    );
    for (const form of forms) {
      const data = parseForm(form);
      const type = Leave.TYPES[data?.leaveType];
      if (!type || data?.payType !== 'WITH_PAY' || !mentions2026(data))
        continue;
      let allocations;
      try {
        allocations = Leave.allocations(data);
      } catch {
        throw new Error(`Approved leave form ${form.id} has invalid year allocations.`);
      }
      const allocation = allocations.find((entry) => entry.year === YEAR);
      if (!allocation) continue;
      const [matches] = await connection.execute(
        'SELECT record_id FROM employees WHERE LOWER(TRIM(personal_email)) = LOWER(TRIM(?)) LIMIT 2 FOR UPDATE',
        [form.user_email]
      );
      if (matches.length !== 1)
        throw new Error(`Approved leave form ${form.id} does not match one employee.`);
      for (const entry of allocations)
        await connection.execute(
          `INSERT IGNORE INTO leave_transactions
           (employee_id, leave_year, leave_type, transaction_type, days, form_id, remarks)
           VALUES (?, ?, ?, 'DEDUCTION', ?, ?, 'Approved leave')`,
          [matches[0].record_id, entry.year, type, -entry.days, form.id]
        );
    }

    const balances = await readBalances(connection);
    let balancesZeroed = 0;
    let daysZeroed = 0;
    const byType = { SL: 0, VL: 0 };
    for (const [key, balance] of balances) {
      if (balance < -0.001)
        throw new Error('A 2026 leave balance is negative; resolve it before closure.');
      if (balance <= 0.001) continue;
      const [employeeId, type] = key.split('|');
      await connection.execute(
        `INSERT INTO leave_transactions
         (employee_id, leave_year, leave_type, transaction_type, days, remarks)
         VALUES (?, ?, ?, 'YEAR_END_RESET', ?, '2026 year-end leave closure')`,
        [employeeId, YEAR, type, -balance]
      );
      balancesZeroed++;
      daysZeroed += balance;
      byType[type] += balance;
    }

    await connection.execute(
      'UPDATE leave_accounts SET allowance = 0 WHERE leave_year = ? AND leave_type IN (?, ?)',
      [YEAR, ...TYPES]
    );
    await connection.execute(
      'INSERT INTO system_settings (setting_key, setting_value, description) VALUES (?, ?, ?)',
      [CLOSED_SETTING, '1', '2026 Sick Leave and Vacation Leave closed through year-end']
    );
    await logAudit(
      actorEmail,
      'LEAVE_YEAR_CLOSED',
      String(YEAR),
      `2026 SL/VL closure; ${balancesZeroed} balances reset; ${daysZeroed} days removed.`,
      connection
    );
    await assertClosed(connection);

    const result = {
      database: expectedDatabase,
      year: YEAR,
      result: apply ? 'applied' : 'dry run; rolled back',
      balancesZeroed,
      daysZeroed,
      SLDaysZeroed: byType.SL,
      VLDaysZeroed: byType.VL
    };
    if (apply) await connection.commit();
    else await connection.rollback();
    inTransaction = false;
    return result;
  } catch (error) {
    if (inTransaction) await connection.rollback();
    throw error;
  } finally {
    if (locked) {
      try {
        const [[released]] = await connection.execute(
          `SELECT RELEASE_LOCK(${LOCK}) AS released`
        );
        if (Number(released.released) !== 1) {
          connection.destroy();
          destroyed = true;
        }
      } catch {
        connection.destroy();
        destroyed = true;
      }
    }
    if (!destroyed) connection.release();
  }
}

async function main() {
  try {
    console.log(
      JSON.stringify(
        await run2026LeaveClosure(argumentsFrom(process.argv.slice(2))),
        null,
        2
      )
    );
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`2026 leave closure stopped: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { argumentsFrom, run2026LeaveClosure };
