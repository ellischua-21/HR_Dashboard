const Leave = require('../services/LeaveService');
const { logAudit } = require('../services/AuditService');

const YEAR = 2026;
const TYPES = ['SL', 'VL'];
const CLOSED_SETTING = 'leave_closed_year_2026';
const CUTOVER_SETTING = 'leave_2026_closure_cutover_at';
const LOCK = "CONCAT('hris:leave-close:', MD5(DATABASE()))";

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
  const periods = Array.isArray(data.periods) ? data.periods : [data];
  return (
    periods.some((period) => {
      const startYear = Number(String(period.dateFrom || '').slice(0, 4));
      const endYear = Number(String(period.dateTo || '').slice(0, 4));
      return startYear <= YEAR && endYear >= YEAR;
    }) || Object.hasOwn(data.yearAllocation || {}, YEAR)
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
  const [[cutover]] = await connection.execute(
    'SELECT setting_value FROM system_settings WHERE setting_key = ? FOR UPDATE',
    [CUTOVER_SETTING]
  );
  const [balances] = await connection.execute(
    `SELECT employee_id, leave_type, COALESCE(SUM(days), 0) AS balance
     FROM leave_transactions WHERE leave_year = ? AND leave_type IN (?, ?)
       AND (? IS NULL OR created_at < STR_TO_DATE(?, '%Y-%m-%d %H:%i:%s'))
     GROUP BY employee_id, leave_type FOR UPDATE`,
    [YEAR, ...TYPES, cutover?.setting_value || null, cutover?.setting_value || null]
  );
  if (balances.some((row) => Math.abs(Number(row.balance)) > 0.001))
    throw new Error('The 2026 closure flag exists but a balance is nonzero.');
  if (cutover?.setting_value) {
    const [[invalid]] = await connection.execute(
      `SELECT COUNT(*) AS total FROM leave_transactions t
       WHERE leave_year = ? AND leave_type IN (?, ?)
         AND created_at >= STR_TO_DATE(?, '%Y-%m-%d %H:%i:%s')
         AND (t.transaction_type NOT IN ('MANUAL_ADJUSTMENT', 'DEDUCTION', 'RANK_RECALC')
           OR (t.transaction_type = 'RANK_RECALC' AND (t.days > 0 OR t.form_id IS NOT NULL))
           OR (t.transaction_type = 'MANUAL_ADJUSTMENT' AND t.form_id IS NOT NULL)
           OR (t.transaction_type = 'DEDUCTION' AND (t.days >= 0 OR t.form_id IS NULL OR NOT EXISTS (
             SELECT 1 FROM user_forms f WHERE f.id = t.form_id
               AND f.template_key = 'leave-2026' AND f.status = 'APPROVED'
           ))))`,
      [YEAR, ...TYPES, cutover.setting_value]
    );
    if (Number(invalid.total))
      throw new Error('The 2026 ledger contains a post-closure transaction that is not allowed.');
    const [current] = await connection.execute(
      `SELECT employee_id, leave_type, SUM(days) AS balance FROM leave_transactions
       WHERE leave_year = ? AND leave_type IN (?, ?) GROUP BY employee_id, leave_type FOR UPDATE`,
      [YEAR, ...TYPES]
    );
    if (current.some((row) => Number(row.balance) < -0.001))
      throw new Error('A 2026 leave balance is negative after a manual correction or deduction.');
  }
  const [[row]] = await connection.execute(
    'SELECT COUNT(*) AS total FROM leave_accounts WHERE leave_year = ? AND leave_type IN (?, ?) AND allowance <> 0',
    [YEAR, ...TYPES]
  );
  if (Number(row.total))
    throw new Error('The 2026 closure flag exists but allowance metadata is nonzero.');
}

// Run once before accepting requests; DB_NAME identifies the deployment's database.
async function run2026LeaveClosure({ database, db }) {
  const expectedDatabase = String(database || '').trim();
  if (!expectedDatabase || expectedDatabase.length > 64)
    throw new Error('Set DB_NAME explicitly before the 2026 leave migration.');

  const connection = await db.getConnection();
  let locked = false;
  let inTransaction = false;
  let destroyed = false;
  try {
    const [[target]] = await connection.execute(
      'SELECT DATABASE() AS database_name'
    );
    if (target.database_name !== expectedDatabase)
      throw new Error('Connected database does not match DB_NAME.');

    const [[lock]] = await connection.execute(`SELECT GET_LOCK(${LOCK}, 5) AS acquired`);
    if (Number(lock.acquired) !== 1)
      throw new Error('Another 2026 leave closure is running.');
    locked = true;

    await connection.beginTransaction();
    inTransaction = true;
    const [[closed]] = await connection.execute(
      'SELECT setting_value FROM system_settings WHERE setting_key = ? FOR UPDATE',
      [CLOSED_SETTING]
    );
    if (closed) {
      if (closed.setting_value !== '1')
        throw new Error('The 2026 closure setting has an unexpected value.');
      await assertClosed(connection);
      await connection.execute(
        `INSERT IGNORE INTO system_settings (setting_key, setting_value, description)
         VALUES (?, DATE_FORMAT(DATE_ADD(NOW(), INTERVAL 2 SECOND), '%Y-%m-%d %H:%i:%s'), ?)`,
        [CUTOVER_SETTING, 'Timestamp after the original 2026 zero-out; later identified adjustments are allowed']
      );
      await connection.commit();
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
        `SELECT e.record_id FROM user_roles u JOIN employees e
           ON e.record_id = u.employee_record_id
         WHERE LOWER(TRIM(u.email)) = LOWER(TRIM(?)) LIMIT 2 FOR UPDATE`,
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
    await connection.execute(
      `INSERT INTO system_settings (setting_key, setting_value, description)
       VALUES (?, DATE_FORMAT(DATE_ADD(NOW(), INTERVAL 2 SECOND), '%Y-%m-%d %H:%i:%s'), ?)`,
      [CUTOVER_SETTING, 'Timestamp after the original 2026 zero-out; later identified adjustments are allowed']
    );
    await logAudit(
      'system',
      'LEAVE_YEAR_CLOSED',
      String(YEAR),
      `2026 SL/VL closure; ${balancesZeroed} balances reset; ${daysZeroed} days removed.`,
      connection
    );
    await assertClosed(connection);

    const result = {
      database: expectedDatabase,
      year: YEAR,
      result: 'applied',
      balancesZeroed,
      daysZeroed,
      SLDaysZeroed: byType.SL,
      VLDaysZeroed: byType.VL
    };
    await connection.commit();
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

module.exports = { run2026LeaveClosure };
