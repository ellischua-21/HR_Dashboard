const {
  EMP_FIELDS,
  F,
  masterReportFields,
  ACTIVE_STATUSES,
  SEPARATED_STATUSES
} = require('../config/EmployeeSchema');
const { CFG } = require('../config/Config');
const { normalizePagination } = require('../utils/Pagination');
const { pool, getLists, nextSequence, quote } = require('../db/database');
const { requireEmployeeAccess, requirePerm } = require('../middleware/Auth');
const { httpError } = require('../utils/HttpError');
const { logAudit } = require('./AuditService');
const {
  sanitize,
  validateEmployee,
  normalizeEmployeeId,
  fullName,
  isSeparationDue
} = require('../utils/Validation');
const { withCalc, normalizeEmployee } = require('./DashboardService');
const {
  createEmployeeAccountRequest,
  getEmployeeAccountAccess
} = require('./AccountService');
const { cleanEmployee, dbValue } = require('../utils/EmployeeData');
const { manilaDate } = require('../../shared/DateUtils');
const {
  acquireEmployeeIdentityLock
} = require('../utils/EmployeeIdentityLock');
const {
  validateEmailChange,
  validatePreferredLoginEmail,
  updateLinkedAccountLogin,
  preferredLoginEmail
} = require('./EmployeeEmailService');
const { archiveEmployeeRecord } = require('./EmployeeArchiveService');
const { rekeyEmployee } = require('./CanonicalEmployeeIdService');

const EMPLOYEE_LIST_FIELDS = EMP_FIELDS.filter(
  (field) => field[0] !== 'docs'
).map((field) => field[0]);

async function listEmployees(req, params = {}) {
  await requireEmployeeAccess(req, 'emp.read');
  if (params.archive !== undefined && typeof params.archive !== 'boolean')
    throw httpError('Choose a valid employee list.', 400);
  const {
    page,
    pageSize: size,
    offset
  } = normalizePagination(params, {
    defaultPageSize: CFG.PAGE_SIZE,
    maxPageSize: 100,
    clampSize: true
  });
  const conditions = [
    params.archive
      ? "record_status = 'Archived'"
      : "record_status <> 'Archived'"
  ];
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
      "(LOWER(name) LIKE ? ESCAPE '!' OR REPLACE(LOWER(emp_no), '-', '') LIKE ? ESCAPE '!')"
    );
    const term = '%' + search.replace(/[!%_]/g, '!$&') + '%';
    const idTerm =
      '%' + normalizeEmployeeId(search).replace(/[!%_]/g, '!$&') + '%';
    values.push(term, idTerm);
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
       EXISTS(SELECT 1 FROM user_roles account WHERE account.employee_record_id = employees.record_id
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
    recordId.trim().length > 191 ||
    /[\u0000-\u001f\u007f]/.test(recordId)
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
    'Employee profile viewed',
    'EMPLOYEE'
  );
  const detail = {
    ...withCalc(employee),
    accountAccess: await getEmployeeAccountAccess(employee)
  };
  delete detail.legacy_emp_no;
  return detail;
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
     LEFT JOIN employees e ON e.record_id = manager.employee_record_id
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
    directManager:
      managers
        .map((manager) => manager.name)
        .filter(Boolean)
        .join(' / ') ||
      profile.reports_to ||
      ''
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
  const lists = await getLists();
  if (!data.record_id) {
    const errors = validateEmployee(clean, lists);
    if (errors.length) return { ok: false, errors };
    const due = isSeparationDue(clean);
    if (due && data.accountAccess)
      return {
        ok: false,
        errors: [
          'A separation date on or before today cannot have new account access.'
        ]
      };
    if (!due && preferredLoginEmail(clean) && !data.accountAccess) {
      return {
        ok: false,
        errors: ['Complete the account access section for this employee.']
      };
    }
  }

  const connection = await pool.getConnection();
  let unlock;
  try {
    unlock = await acquireEmployeeIdentityLock(connection);
    await connection.beginTransaction();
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
      const next = { ...old };
      const changed = [];
      const updateFields = new Set();
      EMP_FIELDS.forEach((field) => {
        const key = field[0];
        if (
          F.has(field, 'C') ||
          !Object.prototype.hasOwnProperty.call(data, key)
        )
          return;
        next[key] = clean[key];
        updateFields.add(key);
      });
      if (
        Object.prototype.hasOwnProperty.call(data, 'status') &&
        !SEPARATED_STATUSES.includes(next.status) &&
        next.separation_date
      ) {
        next.separation_date = '';
        updateFields.add('separation_date');
      }
      if (
        ['last_name', 'first_name', 'middle_name'].some((key) =>
          Object.prototype.hasOwnProperty.call(data, key)
        )
      ) {
        next.name = fullName(next);
        updateFields.add('name');
      }
      const errors = validateEmployee(next, lists);
      if (errors.length) {
        await connection.rollback();
        return { ok: false, errors };
      }
      const due = isSeparationDue(next);
      if (due && data.accountAccess) {
        await connection.rollback();
        return {
          ok: false,
          errors: [
            'Account access cannot be changed when the separation date is due.'
          ]
        };
      }
      if (next.emp_no && Object.prototype.hasOwnProperty.call(data, 'emp_no')) {
        const [duplicates] = await connection.execute(
          "SELECT record_id FROM employees WHERE REPLACE(TRIM(emp_no), '-', '') = ? AND record_id <> ? LIMIT 1",
          [next.emp_no, old.record_id]
        );
        if (duplicates.length) {
          await connection.rollback();
          return { ok: false, errors: ['EmployeeID already exists'] };
        }
      }
      if (
        old.emp_no &&
        Object.prototype.hasOwnProperty.call(data, 'emp_no') &&
        !next.emp_no
      ) {
        await connection.rollback();
        return {
          ok: false,
          errors: [
            'An EmployeeID cannot be cleared. Enter the verified Hik-Connect ID.'
          ]
        };
      }
      if (
        Object.prototype.hasOwnProperty.call(data, 'personal_email') ||
        Object.prototype.hasOwnProperty.call(data, 'corp_email')
      ) {
        const emailError = await validateEmailChange(connection, next, old);
        if (emailError) {
          await connection.rollback();
          return { ok: false, errors: [emailError] };
        }
        const loginError = await validatePreferredLoginEmail(
          connection,
          next,
          old
        );
        if (loginError) {
          await connection.rollback();
          return { ok: false, errors: [loginError] };
        }
      }
      updateFields.forEach((key) => {
        if (String(old[key] ?? '') !== String(next[key] ?? ''))
          changed.push(key);
      });
      next.modified_at = new Date();
      next.modified_by = user.email;
      // Convert unchanged legacy keys through the reviewed migration, not a profile save.
      const recordId =
        next.emp_no && next.emp_no !== old.emp_no ? next.emp_no : old.record_id;
      if (recordId !== old.record_id)
        await rekeyEmployee(connection, old.record_id, recordId);
      next.record_id = recordId;
      const updateKeys = keys.filter((key) => updateFields.has(key));
      updateKeys.push('modified_at', 'modified_by');
      await connection.execute(
        `UPDATE employees SET ${updateKeys.map((key) => `${quote(key)} = ?`).join(', ')} WHERE record_id = ?`,
        [...updateKeys.map((key) => dbValue(F.get(key), next[key])), recordId]
      );
      if (updateFields.has('personal_email') || updateFields.has('corp_email'))
        await updateLinkedAccountLogin(connection, next, old);
      if (old.status !== 'Regular' && next.status === 'Regular')
        await connection.execute(
          'UPDATE employees SET regularized_on = ? WHERE record_id = ?',
          [manilaDate(), recordId]
        );
      else if (old.status === 'Regular' && next.status !== 'Regular')
        await connection.execute(
          'UPDATE employees SET regularized_on = NULL WHERE record_id = ?',
          [recordId]
        );
      if (String(old.rank || '') !== String(next.rank || ''))
        await require('./LeaveService').recalculateRankChange(
          connection,
          old,
          next
        );
      await logAudit(
        user.email,
        'UPDATE',
        recordId,
        'Fields changed: ' +
          changed.join(',') +
          (old.status !== next.status ||
          old.separation_date !== next.separation_date
            ? `; Employment status/separation date: ${old.status || 'blank'} (${old.separation_date || 'blank'}) -> ${next.status || 'blank'} (${next.separation_date || 'blank'}).`
            : ''),
        connection,
        'EMPLOYEE'
      );
      if (due && old.record_status !== 'Archived')
        await archiveEmployeeRecord(
          connection,
          recordId,
          user.email,
          'Automatically archived when the separation date was saved.'
        );
      const accountResult = data.accountAccess
        ? await createEmployeeAccountRequest(
            req,
            next,
            data.accountAccess,
            connection,
            true,
            old
          )
        : { accountRequestSubmitted: false, accountAccessApplied: false };
      await connection.commit();
      return {
        ok: true,
        record_id: recordId,
        archived: due || old.record_status === 'Archived',
        ...accountResult
      };
    }

    if (!clean.emp_no) {
      await connection.rollback();
      return {
        ok: false,
        errors: [
          'EmployeeID is required and must match the verified Hik-Connect ID.'
        ]
      };
    }
    if (clean.emp_no) {
      const [duplicates] = await connection.execute(
        "SELECT record_id FROM employees WHERE REPLACE(TRIM(emp_no), '-', '') = ? LIMIT 1",
        [clean.emp_no]
      );
      if (duplicates.length) {
        await connection.rollback();
        return { ok: false, errors: ['EmployeeID already exists'] };
      }
    }

    const emailError = await validateEmailChange(connection, clean);
    if (emailError) {
      await connection.rollback();
      return { ok: false, errors: [emailError] };
    }
    const loginError = await validatePreferredLoginEmail(connection, clean);
    if (loginError) {
      await connection.rollback();
      return { ok: false, errors: [loginError] };
    }
    const sequence = await nextSequence(connection);
    const recordId = clean.emp_no;
    const now = new Date();
    const record = {
      ...clean,
      record_id: recordId,
      seq_no: sequence,
      record_status: isSeparationDue(clean) ? 'Archived' : 'Active',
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
      connection,
      'EMPLOYEE'
    );
    const due = isSeparationDue(clean);
    if (due)
      await logAudit(
        user.email,
        'ARCHIVE',
        recordId,
        'Automatically archived at registration because the separation date was due.',
        connection,
        'EMPLOYEE'
      );
    const accountResult =
      preferredLoginEmail(clean) && !due
        ? await createEmployeeAccountRequest(
            req,
            record,
            data.accountAccess,
            connection
          )
        : { accountRequestSubmitted: false, accountAccessApplied: false };
    await connection.commit();
    return {
      ok: true,
      record_id: recordId,
      archived: due,
      ...accountResult,
      accountEmail: preferredLoginEmail(clean) || null
    };
  } catch (error) {
    if (unlock) await connection.rollback();
    if (error.code === 'ER_DUP_ENTRY')
      return { ok: false, errors: ['EmployeeID already exists'] };
    throw error;
  } finally {
    await unlock?.();
    connection.release();
  }
}

async function archiveEmployee(req, recordId, handover = {}) {
  const user = await requireEmployeeAccess(req, 'emp.archive');
  if (
    typeof recordId !== 'string' ||
    !recordId.trim() ||
    recordId.trim().length > 191 ||
    /[\u0000-\u001f\u007f]/.test(recordId)
  )
    throw httpError('Choose a valid employee record.', 400);
  recordId = recordId.trim();
  const connection = await pool.getConnection();
  let unlock;
  try {
    unlock = await acquireEmployeeIdentityLock(connection);
    await connection.beginTransaction();
    await archiveEmployeeRecord(
      connection,
      recordId,
      user.email,
      'Record archived by ' +
        user.email +
        (handover?.reason
          ? '; handover: ' + String(handover.reason).trim().slice(0, 500)
          : ''),
      { handover: handover || {} }
    );
    await connection.commit();
    return { ok: true, archived: true };
  } catch (error) {
    if (unlock) await connection.rollback();
    throw error;
  } finally {
    await unlock?.();
    connection.release();
  }
}

async function restoreEmployee(req, recordId, activeStatus) {
  const user = await requireEmployeeAccess(req, 'emp.archive');
  if (
    typeof recordId !== 'string' ||
    !recordId.trim() ||
    recordId.trim().length > 191 ||
    /[\u0000-\u001f\u007f]/.test(recordId)
  )
    throw httpError('Choose a valid employee record.', 400);
  recordId = recordId.trim();
  const connection = await pool.getConnection();
  let unlock;
  try {
    unlock = await acquireEmployeeIdentityLock(connection);
    await connection.beginTransaction();
    const [rows] = await connection.execute(
      'SELECT record_id, personal_email, emp_no, record_status, status, separation_date FROM employees WHERE record_id = ? FOR UPDATE',
      [recordId]
    );
    if (!rows.length) throw httpError('Employee not found.', 404);
    const employee = rows[0];
    if (employee.record_status !== 'Archived') {
      if (activeStatus !== undefined && !ACTIVE_STATUSES.includes(activeStatus))
        throw httpError('Choose a valid active employment status.', 400);
      await connection.commit();
      return { ok: true, archived: false };
    }
    const requiresActiveStatus = SEPARATED_STATUSES.includes(employee.status);
    if (
      (requiresActiveStatus && !ACTIVE_STATUSES.includes(activeStatus)) ||
      (activeStatus !== undefined && !ACTIVE_STATUSES.includes(activeStatus))
    )
      throw httpError(
        'Choose an active employment status before restoring.',
        400
      );
    if (employee.personal_email) {
      const [duplicates] = await connection.execute(
        `SELECT record_id FROM employees WHERE LOWER(TRIM(personal_email)) = LOWER(TRIM(?))
          AND record_id <> ? LIMIT 1`,
        [employee.personal_email, recordId]
      );
      if (duplicates.length)
        throw httpError(
          'Another employee record uses this Primary Email. Resolve the duplicate before restoring.',
          409
        );
    }
    if (employee.emp_no) {
      const [duplicates] = await connection.execute(
        "SELECT record_id FROM employees WHERE REPLACE(TRIM(emp_no), '-', '') = ? AND record_id <> ? LIMIT 1",
        [normalizeEmployeeId(employee.emp_no), recordId]
      );
      if (duplicates.length)
        throw httpError(
          'Another employee record uses this EmployeeID. Resolve the duplicate before restoring.',
          409
        );
    }
    await require('./EmployeeResponsibilityService').captureAndClear(
      connection,
      employee,
      user.email
    );
    if (requiresActiveStatus) {
      await connection.execute(
        'UPDATE employees SET record_status = ?, status = ?, separation_date = NULL, regularized_on = ?, modified_at = CURRENT_TIMESTAMP, modified_by = ? WHERE record_id = ?',
        [
          'Active',
          activeStatus,
          activeStatus === 'Regular' ? manilaDate() : null,
          user.email,
          recordId
        ]
      );
    } else {
      await connection.execute(
        'UPDATE employees SET record_status = ?, modified_at = CURRENT_TIMESTAMP, modified_by = ? WHERE record_id = ?',
        ['Active', user.email, recordId]
      );
    }
    await logAudit(
      user.email,
      'RESTORE',
      recordId,
      requiresActiveStatus
        ? `Separated employee restored: ${employee.status} (${employee.separation_date || 'blank'}) -> ${activeStatus} (separation date cleared).`
        : 'Employee record restored',
      connection,
      'EMPLOYEE'
    );
    await connection.commit();
    return { ok: true, archived: false };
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
  restoreEmployee,
  cleanEmployee,
  dbValue
};
