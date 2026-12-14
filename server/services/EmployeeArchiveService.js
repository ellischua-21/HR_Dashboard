const { pool } = require('../db/database');
const { logAudit } = require('./AuditService');
const { manilaDate } = require('../../shared/DateUtils');
const { SEPARATED_STATUSES } = require('../config/EmployeeSchema');
const { isSeparationDue } = require('../utils/Validation');
const {
  acquireEmployeeIdentityLock
} = require('../utils/EmployeeIdentityLock');

let processing = false;
let reportedAdminBlock = false;

async function archiveEmployeeRecord(
  connection,
  recordId,
  actor,
  detail,
  options = {}
) {
  const [rows] = await connection.execute(
    'SELECT record_id, record_status, status, separation_date, name FROM employees WHERE record_id = ? FOR UPDATE',
    [recordId]
  );
  if (!rows.length) {
    const error = new Error('Employee not found.');
    error.status = 404;
    throw error;
  }
  const employee = rows[0];
  if (employee.record_status === 'Archived') return false;

  const [[account]] = await connection.execute(
    'SELECT role, active FROM user_roles WHERE employee_record_id = ? LIMIT 1 FOR UPDATE',
    [recordId]
  );
  if (account?.role === 'ADMIN' && account.active) {
    const [[admins]] = await connection.execute(
      `SELECT COUNT(*) AS total FROM user_roles a WHERE a.role = 'ADMIN' AND a.active = 1
        AND ((a.is_setup_admin = 1 AND a.employee_record_id IS NULL)
          OR (a.employee_record_id IS NOT NULL AND EXISTS (SELECT 1 FROM employees active_record
            WHERE active_record.record_id = a.employee_record_id
              AND COALESCE(active_record.record_status, 'Active') <> 'Archived')))`
    );
    if (Number(admins.total) <= 1) {
      const error = new Error(
        'This is the last administrator who can access the site. Restore or activate another administrator first.'
      );
      error.status = 409;
      throw error;
    }
  }

  if (!options.responsibilitiesCaptured) {
    const responsibilities = require('./EmployeeResponsibilityService');
    if (options.handover)
      await responsibilities.prepareArchiveInTransaction(
        connection,
        employee,
        actor,
        options.handover
      );
    else await responsibilities.captureAndClear(connection, employee, actor);
  }

  await connection.execute(
    'UPDATE employees SET record_status = ?, modified_at = CURRENT_TIMESTAMP, modified_by = ? WHERE record_id = ?',
    ['Archived', actor, recordId]
  );
  await logAudit(actor, 'ARCHIVE', recordId, detail, connection, 'EMPLOYEE');
  return true;
}

async function archiveDueSeparation(recordId, asOf = manilaDate()) {
  const connection = await pool.getConnection();
  let unlock;
  try {
    unlock = await acquireEmployeeIdentityLock(connection);
    await connection.beginTransaction();
    const [rows] = await connection.execute(
      'SELECT record_id, status, separation_date, record_status FROM employees WHERE record_id = ? FOR UPDATE',
      [recordId]
    );
    if (
      !rows.length ||
      rows[0].record_status === 'Archived' ||
      !isSeparationDue(rows[0], asOf)
    ) {
      await connection.commit();
      return false;
    }
    const archived = await archiveEmployeeRecord(
      connection,
      recordId,
      'system',
      'Automatically archived because the separation date was reached.'
    );
    await connection.commit();
    if (archived) reportedAdminBlock = false;
    return archived;
  } catch (error) {
    if (unlock) await connection.rollback();
    throw error;
  } finally {
    await unlock?.();
    connection.release();
  }
}

function reportAdminBlock() {
  if (reportedAdminBlock) return;
  reportedAdminBlock = true;
  console.warn(
    'A due employee archive is waiting until another usable administrator is available.'
  );
}

async function archiveDueSeparationForEmail(email) {
  const statuses = SEPARATED_STATUSES.map(() => '?').join(', ');
  const [rows] = await pool.execute(
    `SELECT record_id FROM employees
     WHERE LOWER(TRIM(personal_email)) = LOWER(TRIM(?))
       AND COALESCE(record_status, 'Active') <> 'Archived'
       AND status IN (${statuses}) AND separation_date <= ? LIMIT 2`,
    [email, ...SEPARATED_STATUSES, manilaDate()]
  );
  if (rows.length !== 1) return false;
  try {
    return await archiveDueSeparation(rows[0].record_id);
  } catch (error) {
    if (error.status !== 409) throw error;
    reportAdminBlock();
    return false;
  }
}

async function processDueSeparationArchives() {
  if (processing) return;
  processing = true;
  try {
    const statuses = SEPARATED_STATUSES.map(() => '?').join(', ');
    const [rows] = await pool.execute(
      `SELECT record_id FROM employees
       WHERE COALESCE(record_status, 'Active') <> 'Archived'
         AND status IN (${statuses}) AND separation_date <= ?
       ORDER BY separation_date, record_id`,
      [...SEPARATED_STATUSES, manilaDate()]
    );
    for (const row of rows) {
      try {
        await archiveDueSeparation(row.record_id);
      } catch (error) {
        if (error.status === 409) reportAdminBlock();
        else
          console.error(
            'Could not process a due employee archive:',
            error.code || 'database error'
          );
      }
    }
  } finally {
    processing = false;
  }
}

module.exports = {
  archiveEmployeeRecord,
  archiveDueSeparation,
  archiveDueSeparationForEmail,
  processDueSeparationArchives
};
