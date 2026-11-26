const {
  EMP_FIELDS,
  F,
  masterReportFields
} = require('../config/EmployeeSchema');
const { CFG } = require('../config/Config');
const { normalizePagination } = require('../utils/Pagination');
const { pool, getLists, nextSequence, quote } = require('../db/database');
const { requireEmployeeAccess, requirePerm } = require('../middleware/Auth');
const { httpError } = require('../utils/HttpError');
const { logAudit } = require('./AuditService');
const { sanitize, validateEmployee } = require('../utils/Validation');
const { withCalc, normalizeEmployee } = require('./DashboardService');
const { createEmployeeAccountRequest, getEmployeeAccountAccess } = require('./AccountService');
const { cleanEmployee, dbValue } = require('../utils/EmployeeData');
const { manilaDate } = require('../../shared/DateUtils');
const { acquireEmployeeIdentityLock } = require('../utils/EmployeeIdentityLock');
const { validateEmailChange } = require('./EmployeeEmailService');

const EMPLOYEE_LIST_FIELDS = EMP_FIELDS.filter(
  (field) => field[0] !== 'docs'
).map((field) => field[0]);

async function listEmployees(req, params = {}) {
  await requireEmployeeAccess(req, 'emp.read');
  const {
    page,
    pageSize: size,
    offset
  } = normalizePagination(params, {
    defaultPageSize: CFG.PAGE_SIZE,
    maxPageSize: 100,
    clampSize: true
  });
  const conditions = ["record_status <> 'Archived'"];
  const values = [];
  ['company', 'department', 'location', 'rank', 'status'].forEach((key) => {
    if (params[key]) {
      conditions.push(`BINARY ${quote(key)} = BINARY ?`);
      values.push(params[key]);
    }
  });
  const search = sanitize(params.search).toLowerCase();
  if (search) {
    conditions.push(
      "(LOWER(name) LIKE ? ESCAPE '!' OR LOWER(emp_no) LIKE ? ESCAPE '!')"
    );
    const term = '%' + search.replace(/[!%_]/g, '!$&') + '%';
    values.push(term, term);
  }
  const where = conditions.join(' AND ');
  const [[count]] = await pool.execute(
    `SELECT COUNT(*) AS total FROM employees WHERE ${where}`,
    values
  );
  const sortKey =
    EMPLOYEE_LIST_FIELDS.includes(params.sortKey) &&
    F.get(params.sortKey)[2] !== 'json'
      ? params.sortKey
      : 'seq_no';
  const direction = params.sortDir === 'desc' ? 'DESC' : 'ASC';
  const [rows] = await pool.execute(
    `SELECT ${EMPLOYEE_LIST_FIELDS.map(quote).join(', ')},
       EXISTS(SELECT 1 FROM user_roles account WHERE account.email = LOWER(TRIM(employees.personal_email))
         AND account.active = 1) AS account_active
     FROM employees WHERE ${where} ORDER BY ${quote(sortKey)} ${direction}${params.allRows === true ? '' : ' LIMIT ? OFFSET ?'}`,
    params.allRows === true ? values : [...values, size, offset]
  );
  return {
    total: Number(count.total),
    page: params.allRows === true ? 1 : page,
    pageSize: params.allRows === true ? Math.max(1, Number(count.total)) : size,
    rows: rows.map((row) => withCalc(normalizeEmployee(row)))
  };
}

async function getEmployee(req, recordId) {
  const user = await requireEmployeeAccess(req, 'emp.read');
  if (
    typeof recordId !== 'string' ||
    !recordId.trim() ||
    recordId.trim().length > 20
  )
    throw httpError('Choose a valid employee record.', 400);
  recordId = recordId.trim();
  const [rows] = await pool.execute(
    'SELECT * FROM employees WHERE record_id = ? LIMIT 1',
    [recordId]
  );
  if (!rows.length) throw httpError('Employee not found.', 404);
  const employee = normalizeEmployee(rows[0]);
  await logAudit(
    user.email,
    'VIEW_SENSITIVE',
    recordId,
    'Employee profile viewed'
  );
  return { ...withCalc(employee), accountAccess: await getEmployeeAccountAccess(employee) };
}

async function getFormOptions(req) {
  await requireEmployeeAccess(req, 'emp.read');
  return getLists();
}

async function getMyEmployeeProfile(req) {
  const user = await requirePerm(req, 'employee.self');
  const [rows] = await pool.execute(
    "SELECT * FROM employees WHERE record_id = ? AND COALESCE(record_status, 'Active') <> 'Archived' LIMIT 1",
    [user.employee_id]
  );
  if (!rows.length)
    throw httpError('Your employee record is unavailable. Contact HR.', 404);
  const fields = EMP_FIELDS.filter(
    (field) => !F.has(field, 'C') && field[0] !== 'docs'
  ).concat([
    ['name', 'Name Of Employee', 'text'],
    ['age', 'Age', 'number']
  ]);
  const profile = withCalc(normalizeEmployee(rows[0]));
  const [managers] = await pool.execute(
    `SELECT COALESCE(NULLIF(e.name, ''), NULLIF(manager.full_name, ''), manager.email) AS name
     FROM user_roles account JOIN user_roles manager
       ON manager.email IN (account.assigned_head_email, account.secondary_head_email)
     LEFT JOIN employees e ON LOWER(TRIM(e.personal_email)) = LOWER(TRIM(manager.email))
       AND COALESCE(e.record_status, 'Active') <> 'Archived'
     WHERE account.email = ?
     ORDER BY manager.email = account.assigned_head_email DESC`,
    [user.email]
  );
  return {
    employee: Object.fromEntries(
      fields.map(([key]) => [key, profile[key] ?? ''])
    ),
    fields: fields
      .filter(([key]) => key !== 'name')
      .map(([key, label, type]) => ({ key, label, type })),
    directManager: managers.map(manager => manager.name).filter(Boolean).join(' / ') || profile.reports_to || ''
  };
}

async function getFormMeta(req) {
  await requireEmployeeAccess(req, 'emp.read');
  return {
    reportFields: masterReportFields().map((field) => ({
      key: field[0],
      label: field[1],
      type: field[2]
    })),
    readOnlyFields: EMP_FIELDS.filter(
      (field) => F.has(field, 'C') && field[0] !== 'record_id'
    ).map((field) => ({
      key: field[0],
      label: field[1],
      type: field[2],
      readOnly: true
    })),
    fields: EMP_FIELDS.filter(
      (field) => !F.has(field, 'C') && field[0] !== 'docs'
    ).map((field) => ({
      key: field[0],
      label: field[1],
      type: field[2],
      required: F.has(field, 'R'),
      sensitive: F.has(field, 'S'),
      list: field[4] || ''
    })),
    lists: await getLists()
  };
}

async function saveEmployee(req, data = {}) {
  const user = await requireEmployeeAccess(req, 'emp.write');
  const clean = cleanEmployee(data);
  const errors = validateEmployee(clean, await getLists());
  if (errors.length) return { ok: false, errors };
  if (!data.record_id && clean.personal_email && !data.accountAccess) {
    return {
      ok: false,
      errors: [
        'Complete the account access section for this employee.'
      ]
    };
  }

  const connection = await pool.getConnection();
  let unlock;
  try {
    unlock = await acquireEmployeeIdentityLock(connection);
    await connection.beginTransaction();
    if (clean.emp_no) {
      const [duplicates] = await connection.execute(
        'SELECT record_id FROM employees WHERE emp_no = ? AND record_id <> ? LIMIT 1',
        [clean.emp_no, data.record_id || '']
      );
      if (duplicates.length) {
        await connection.rollback();
        return { ok: false, errors: ['Employee Number already exists'] };
      }
    }

    const keys = F.keys();
    if (data.record_id) {
      const [found] = await connection.execute(
        'SELECT * FROM employees WHERE record_id = ? FOR UPDATE',
        [data.record_id]
      );
      if (!found.length) {
        await connection.rollback();
        return { ok: false, errors: ['Record not found'] };
      }
      const old = normalizeEmployee(found[0]);
      if (Object.prototype.hasOwnProperty.call(data, 'personal_email')) {
        const emailError = await validateEmailChange(connection, clean, old);
        if (emailError) {
          await connection.rollback();
          return { ok: false, errors: [emailError] };
        }
      }
      const changed = [];
      const next = { ...old };
      EMP_FIELDS.forEach((field) => {
        const key = field[0];
        if (key === 'name') next.name = clean.name;
        else if (!Object.prototype.hasOwnProperty.call(data, key)) return;
        else if (!F.has(field, 'C')) {
          if (String(old[key]) !== String(clean[key])) changed.push(key);
          next[key] = clean[key];
        }
      });
      next.modified_at = new Date();
      next.modified_by = user.email;
      const updateKeys = keys.filter(
        (key) =>
          key !== 'record_id' &&
          (Object.prototype.hasOwnProperty.call(data, key) ||
            ['name', 'modified_at', 'modified_by'].includes(key))
      );
      await connection.execute(
        `UPDATE employees SET ${updateKeys.map((key) => `${quote(key)} = ?`).join(', ')} WHERE record_id = ?`,
        [
          ...updateKeys.map((key) => dbValue(F.get(key), next[key])),
          old.record_id
        ]
      );
      if (old.status !== 'Regular' && next.status === 'Regular')
        await connection.execute(
          'UPDATE employees SET regularized_on = ? WHERE record_id = ?',
          [manilaDate(), old.record_id]
        );
      else if (old.status === 'Regular' && next.status !== 'Regular')
        await connection.execute(
          'UPDATE employees SET regularized_on = NULL WHERE record_id = ?',
          [old.record_id]
        );
      await logAudit(
        user.email,
        'UPDATE',
        old.record_id,
        'Fields changed: ' + changed.join(','),
        connection
      );
      const accountResult = data.accountAccess
        ? await createEmployeeAccountRequest(
            req,
            next,
            data.accountAccess,
            connection,
            true
          )
        : { accountRequestSubmitted: false, accountAccessApplied: false };
      await connection.commit();
      return { ok: true, record_id: old.record_id, ...accountResult };
    }

    const emailError = await validateEmailChange(connection, clean);
    if (emailError) {
      await connection.rollback();
      return { ok: false, errors: [emailError] };
    }
    const sequence = await nextSequence(connection);
    const recordId = 'EMP-' + String(sequence).padStart(6, '0').slice(-6);
    const now = new Date();
    const record = {
      ...clean,
      record_id: recordId,
      seq_no: sequence,
      record_status: 'Active',
      created_at: now,
      created_by: user.email,
      modified_at: now,
      modified_by: user.email
    };
    await connection.execute(
      `INSERT INTO employees (${keys.map(quote).join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`,
      keys.map((key) => dbValue(F.get(key), record[key]))
    );
    if (record.status === 'Regular')
      await connection.execute(
        'UPDATE employees SET regularized_on = ? WHERE record_id = ?',
        [manilaDate(), recordId]
      );
    await logAudit(
      user.email,
      'CREATE',
      recordId,
      'Employee created',
      connection
    );
    const accountResult = clean.personal_email
      ? await createEmployeeAccountRequest(
          req,
          clean,
          data.accountAccess,
          connection
        )
      : { accountRequestSubmitted: false, accountAccessApplied: false };
    await connection.commit();
    return {
      ok: true,
      record_id: recordId,
      ...accountResult,
      accountEmail: clean.personal_email || null
    };
  } catch (error) {
    if (unlock) await connection.rollback();
    if (error.code === 'ER_DUP_ENTRY')
      return { ok: false, errors: ['Employee Number already exists'] };
    throw error;
  } finally {
    await unlock?.();
    connection.release();
  }
}

async function archiveEmployee(req, recordId) {
  const user = await requireEmployeeAccess(req, 'emp.archive');
  const connection = await pool.getConnection();
  let unlock;
  try {
    unlock = await acquireEmployeeIdentityLock(connection);
    await connection.beginTransaction();
    const [rows] = await connection.execute(
      'SELECT record_id FROM employees WHERE record_id = ? FOR UPDATE',
      [recordId]
    );
    if (!rows.length) throw new Error('Employee not found.');
    await connection.execute(
      'UPDATE employees SET record_status = ? WHERE record_id = ?',
      ['Archived', recordId]
    );
    await logAudit(
      user.email,
      'ARCHIVE',
      recordId,
      'Record archived by ' + user.email,
      connection
    );
    await connection.commit();
    return { ok: true };
  } catch (error) {
    if (unlock) await connection.rollback();
    throw error;
  } finally {
    await unlock?.();
    connection.release();
  }
}

module.exports = {
  listEmployees,
  getEmployee,
  getMyEmployeeProfile,
  getFormOptions,
  getFormMeta,
  saveEmployee,
  archiveEmployee,
  cleanEmployee,
  dbValue
};
