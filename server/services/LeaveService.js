const { pool } = require('../db/database');
const { requirePerm } = require('../middleware/Auth');
const { httpError } = require('../utils/HttpError');
const { normalizeEmployeeId } = require('../utils/Validation');
const { manilaDate } = require('../../shared/DateUtils');
const { getAccountEmployee } = require('../utils/EmployeeIdentity');
const { logAudit } = require('./AuditService');
const Rules = require('./LeaveRules');

const TYPES = Rules.LABELS;
const CUTOVER_SETTING = 'leave_accounting_cutover_date';
const round = (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;

async function employeeForEmail(connection, email, lock = false) {
  return getAccountEmployee(email, connection, lock);
}

function allocations(data = {}) {
  const totals = new Map();
  for (const period of Rules.periods(data)) {
    const start = String(period.dateFrom || '');
    const end = String(period.dateTo || '');
    const days = Number(period.days);
    const first = Number(start.slice(0, 4));
    const last = Number(end.slice(0, 4));
    if (!first || !last || last < first || last - first > 1 || !Number.isFinite(days))
      throw httpError('Enter a valid leave period.', 400);
    if (first === last) {
      totals.set(first, (totals.get(first) || 0) + days);
      continue;
    }
    const calendarDays = [
      (Date.UTC(first + 1, 0, 1) - Date.parse(`${start}T00:00:00Z`)) / 86400000,
      (Date.parse(`${end}T00:00:00Z`) - Date.UTC(last, 0, 1)) / 86400000 + 1
    ];
    let split = period.yearAllocation || data.yearAllocation;
    if (!split || !Object.keys(split).length) {
      const minimumFirst = Math.max(0, days - calendarDays[1]);
      const maximumFirst = Math.min(days, calendarDays[0]);
      if (minimumFirst === maximumFirst)
        split = { [first]: minimumFirst, [last]: days - minimumFirst };
    }
    const entries = [first, last].map((year, index) => ({ year, days: Number(split?.[year]), max: calendarDays[index] }));
    if (entries.some((entry) => !Number.isFinite(entry.days) || entry.days < 0 || entry.days > entry.max || !Number.isInteger(entry.days * 2)) ||
        Math.abs(entries[0].days + entries[1].days - days) > 0.001)
      throw httpError('Enter the leave days for each year so they add up to the requested days.', 400);
    for (const entry of entries)
      if (entry.days) totals.set(entry.year, (totals.get(entry.year) || 0) + entry.days);
  }
  return [...totals].map(([year, days]) => ({ year, days }));
}

async function syncHistoricalForms(connection, employee, email) {
  if (!employee) return;
  const [forms] = await connection.execute(
    "SELECT id, form_data FROM user_forms WHERE LOWER(user_email) = LOWER(?) AND template_key = 'leave-2026' AND status = 'APPROVED'",
    [email]
  );
  for (const form of forms) {
    const data = typeof form.form_data === 'string' ? JSON.parse(form.form_data) : form.form_data;
    const type = { 'Vacation Leave (VL)': 'VL', 'Sick Leave (SL)': 'SL' }[data?.leaveType];
    if (!type || data?.payType !== 'WITH_PAY') continue;
    let entries;
    try { entries = allocations(data); }
    catch {
      throw httpError(`An older approved leave request (ID ${form.id}) needs its days assigned to each year before balances can be calculated. Contact HR.`, 409);
    }
    for (const entry of entries)
      await connection.execute(
        "INSERT IGNORE INTO leave_transactions (employee_id, leave_year, leave_type, transaction_type, days, form_id, remarks) VALUES (?, ?, ?, 'DEDUCTION', ?, ?, 'Approved leave')",
        [employee.record_id, entry.year, type, -entry.days, form.id]
      );
  }
}

async function eligibilityOverrides(connection, employeeId) {
  const [rows] = await connection.execute(
    'SELECT leave_type, eligible FROM leave_eligibility_overrides WHERE employee_id = ?',
    [employeeId]
  );
  return Object.fromEntries(rows.map((row) => [row.leave_type, Boolean(row.eligible)]));
}

function typeEligible(employee, type, overrides, year) {
  if (!Rules.eligibleForTokens(employee)) return false;
  const defaultValue = Rules.defaultsFor(employee)[type] ?? false;
  if (overrides[type] ?? defaultValue) {
    if (type === 'SIL') {
      const due = Rules.silDueDate(employee);
      const end = Number(year) === Number(manilaDate().slice(0, 4))
        ? manilaDate()
        : `${year}-12-31`;
      return Boolean(due && due <= end);
    }
    return true;
  }
  return false;
}

async function offsetLots(connection, employeeId, lock = false) {
  const [rows] = await connection.execute(
    `SELECT id, amount, expires_on FROM offset_leave_lots
     WHERE employee_id = ? ORDER BY expires_on, id${lock ? ' FOR UPDATE' : ''}`,
    [employeeId]
  );
  if (!rows.length) return rows;
  const [allocations] = await connection.execute(
    `SELECT a.lot_id, SUM(a.amount) AS allocated FROM offset_leave_allocations a
     JOIN offset_leave_lots l ON l.id = a.lot_id
     WHERE l.employee_id = ? AND a.allocation_status IN ('RESERVED', 'CONSUMED')
     GROUP BY a.lot_id`,
    [employeeId]
  );
  const used = new Map(allocations.map((row) => [String(row.lot_id), Number(row.allocated)]));
  return rows.map((row) => ({ ...row, allocated: used.get(String(row.id)) || 0 }));
}

async function offsetAvailable(connection, employeeId, date = manilaDate()) {
  const rows = await offsetLots(connection, employeeId);
  return round(rows.reduce((sum, lot) =>
    sum + (String(lot.expires_on).slice(0, 10) >= date
      ? Math.max(0, Number(lot.amount) - Number(lot.allocated)) : 0), 0));
}

async function getBalances(connection, employee, email, year) {
  await syncHistoricalForms(connection, employee, email);
  const types = {};
  const overrides = employee ? await eligibilityOverrides(connection, employee.record_id) : {};
  const [rows] = employee ? await connection.execute(
    'SELECT leave_type, COALESCE(SUM(days), 0) AS balance FROM leave_transactions WHERE employee_id = ? AND leave_year = ? GROUP BY leave_type',
    [employee.record_id, year]
  ) : [[]];
  const values = Object.fromEntries(rows.map((row) => [row.leave_type, round(row.balance)]));
  for (const type of Rules.ANNUAL_TYPES) {
    const available = values[type] || 0;
    types[type] = { eligible: typeEligible(employee, type, overrides, year), balance: available, available };
  }
  const eligible = Rules.eligibleForTokens(employee);
  const offset = employee ? await offsetAvailable(connection, employee.record_id) : 0;
  types.OFFSET = { eligible, balance: offset, available: offset };
  return {
    year,
    eligible,
    balances: types,
    VL: types.VL.balance,
    SL: types.SL.balance,
    SIL: types.SIL.balance,
    EMERGENCY: types.EMERGENCY.balance,
    MATERNITY_PATERNITY: types.MATERNITY_PATERNITY.balance,
    OTHER: types.OTHER.balance,
    OFFSET: offset
  };
}

async function validatePaidLeave(connection, employee, email, data, deductFormId = null) {
  if (data.payType !== 'WITH_PAY') return;
  const type = TYPES[data.leaveType];
  if (!type) return;
  if (!Rules.eligibleForTokens(employee))
    throw httpError('Paid leave requires Regular status. Choose Without Pay.', 400);
  const overrides = await eligibilityOverrides(connection, employee.record_id);
  if (type !== 'OFFSET' && !typeEligible(employee, type, overrides, Number(String(Rules.periods(data)[0]?.dateFrom || '').slice(0, 4))))
    throw httpError('This leave type is not enabled for your account. Choose Without Pay or contact HR.', 400);
  if (employee.regularized_on && Rules.periods(data).some((period) => period.dateFrom < String(employee.regularized_on).slice(0, 10)))
    throw httpError('Paid leave must start on or after regularization.', 400);
  if (type === 'SIL') {
    const due = Rules.silDueDate(employee);
    if (!due || Rules.periods(data).some((period) => period.dateFrom < due))
      throw httpError('Paid Service Incentive Leave requires one year of employment.', 400);
  }
  if (type === 'OFFSET') return;
  await syncHistoricalForms(connection, employee, email);
  for (const entry of allocations(data)) {
    const [rows] = await connection.execute(
      'SELECT COALESCE(SUM(days), 0) AS balance FROM leave_transactions WHERE employee_id = ? AND leave_year = ? AND leave_type = ?',
      [employee.record_id, entry.year, type]
    );
    const available = Number(rows[0]?.balance || 0);
    if (entry.days > available + 0.001)
      throw httpError(`Insufficient ${type} balance for ${entry.year}. Reduce the requested days or choose Without Pay.`, 400);
  }
  if (deductFormId) {
    for (const entry of allocations(data))
      await connection.execute(
        "INSERT IGNORE INTO leave_transactions (employee_id, leave_year, leave_type, transaction_type, days, form_id, remarks) VALUES (?, ?, ?, 'DEDUCTION', ?, ?, 'Approved leave')",
        [employee.record_id, entry.year, type, -entry.days, deductFormId]
      );
  }
}

async function releaseOffsetReservation(connection, formId) {
  await connection.execute(
    "UPDATE offset_leave_allocations SET allocation_status = 'RELEASED' WHERE leave_form_id = ? AND allocation_status = 'RESERVED'",
    [formId]
  );
}

async function reserveOffset(connection, employee, formId, data) {
  await releaseOffsetReservation(connection, formId);
  if (data.leaveType !== 'Offset' || data.payType !== 'WITH_PAY') return;
  const requested = round(Rules.periods(data).reduce((sum, period) => sum + Number(period.days || 0), 0));
  const lots = await offsetLots(connection, employee.record_id, true);
  let remaining = requested;
  for (const lot of lots) {
    if (String(lot.expires_on).slice(0, 10) < manilaDate()) continue;
    const available = round(Number(lot.amount) - Number(lot.allocated));
    const amount = Math.min(available, remaining);
    if (amount <= 0) continue;
    await connection.execute(
      "INSERT INTO offset_leave_allocations (leave_form_id, lot_id, amount, allocation_status) VALUES (?, ?, ?, 'RESERVED')",
      [formId, lot.id, amount]
    );
    remaining = round(remaining - amount);
    if (remaining <= 0) break;
  }
  if (remaining > 0.001)
    throw httpError(`Insufficient Offset balance. ${requested - remaining} of ${requested} days could be reserved.`, 409);
}

async function consumeOffset(connection, formId, data) {
  if (data.leaveType !== 'Offset' || data.payType !== 'WITH_PAY') return;
  const requested = round(Rules.periods(data).reduce((sum, period) => sum + Number(period.days || 0), 0));
  const [rows] = await connection.execute(
    "SELECT id, amount FROM offset_leave_allocations WHERE leave_form_id = ? AND allocation_status = 'RESERVED' FOR UPDATE",
    [formId]
  );
  if (rows.reduce((sum, row) => sum + Number(row.amount), 0) + 0.001 < requested)
    throw httpError('The reserved Offset balance is incomplete. Reopen the request for correction.', 409);
  await connection.execute(
    "UPDATE offset_leave_allocations SET allocation_status = 'CONSUMED' WHERE leave_form_id = ? AND allocation_status = 'RESERVED'",
    [formId]
  );
}

async function awardOffset(connection, employee, formId, approvedOn = manilaDate()) {
  await connection.execute(
    'INSERT IGNORE INTO offset_leave_lots (employee_id, source_form_id, amount, awarded_on, expires_on) VALUES (?, ?, 1, ?, ?)',
    [employee.record_id, formId, approvedOn, Rules.offsetExpiry(approvedOn)]
  );
}

async function getMyLeaveBalances(req, requestedYear) {
  const user = await requirePerm(req, 'forms.self');
  const year = Number(requestedYear || manilaDate().slice(0, 4));
  if (!Number.isInteger(year) || year < 1900 || year > 9999)
    throw httpError('Enter a valid year.', 400);
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const employee = await employeeForEmail(connection, user.email, true);
    const result = await getBalances(connection, employee, user.email, year);
    await connection.commit();
    return result;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally { connection.release(); }
}

async function getReviewLeaveBalances(req, formId) {
  const user = await requirePerm(req, 'inbox.read');
  if (!['HR', 'ADMIN'].includes(user.role)) throw httpError('Access denied.', 403);
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [[form]] = await connection.execute(
      "SELECT f.*, applicant.role AS submitter_role FROM user_forms f LEFT JOIN user_roles applicant ON applicant.email = f.user_email WHERE f.id = ? AND f.template_key = 'leave-2026' AND f.status = 'PENDING'",
      [formId]
    );
    if (!form) throw httpError('Leave request is unavailable for review.', 404);
    if (form.review_stage !== 'HR' && !require('../../shared/FormStatus').canReviewHeadStage(user, form)) throw httpError('Access denied.', 403);
    const data = typeof form.form_data === 'string' ? JSON.parse(form.form_data) : form.form_data;
    const employee = await employeeForEmail(connection, form.user_email, true);
    const year = Number(String(Rules.periods(data)[0]?.dateFrom || '').slice(0, 4));
    const result = await getBalances(connection, employee, form.user_email, year);
    await connection.commit();
    return result;
  } catch (error) { await connection.rollback(); throw error; }
  finally { connection.release(); }
}

function allowanceDueDate(employee, type, year) {
  let due = `${year}-01-01`;
  const regularized = String(employee.regularized_on || '').slice(0, 10);
  if (regularized.startsWith(`${year}-`) && regularized > due) due = regularized;
  if (type === 'SIL') {
    const anniversary = Rules.silDueDate(employee);
    if (anniversary?.startsWith(`${year}-`) && anniversary > due) due = anniversary;
  }
  return due;
}

async function grantCurrentAllowances(connection, employee, today = manilaDate()) {
  if (!Rules.eligibleForTokens(employee)) return;
  const year = Number(today.slice(0, 4));
  if (year === 2026) return;
  const [[cutover]] = await connection.execute(
    'SELECT setting_value FROM system_settings WHERE setting_key = ?', [CUTOVER_SETTING]
  );
  const cutoff = String(cutover?.setting_value || today).slice(0, 10);
  const overrides = await eligibilityOverrides(connection, employee.record_id);
  for (const type of ['SL', 'VL', 'SIL']) {
    const enabled = overrides[type] ?? Boolean(Rules.defaultsFor(employee)[type]);
    const amount = Rules.standardAllowance(employee, type);
    if (!amount) continue;
    const due = allowanceDueDate(employee, type, year);
    if (due > today) continue;
    if (!enabled || due < cutoff) {
      await connection.execute(
        'INSERT IGNORE INTO leave_accounts (employee_id, leave_year, leave_type, allowance) VALUES (?, ?, ?, 0)',
        [employee.record_id, year, type]
      );
      continue;
    }
    const [insert] = await connection.execute(
      'INSERT IGNORE INTO leave_accounts (employee_id, leave_year, leave_type, allowance) VALUES (?, ?, ?, ?)',
      [employee.record_id, year, type, amount]
    );
    if (insert.affectedRows)
      await connection.execute(
        "INSERT INTO leave_transactions (employee_id, leave_year, leave_type, transaction_type, days, remarks) VALUES (?, ?, ?, 'GRANT', ?, 'Annual rank allowance')",
        [employee.record_id, year, type, amount]
      );
  }
}

async function recalculateRankChange(connection, oldEmployee, nextEmployee) {
  if (!Rules.eligibleForTokens(nextEmployee)) return;
  const year = Number(manilaDate().slice(0, 4));
  const newDefaults = Rules.defaultsFor(nextEmployee);
  const overrides = await eligibilityOverrides(connection, nextEmployee.record_id);
  for (const type of ['SL', 'VL', 'SIL']) {
    const enabled = overrides[type] ?? Boolean(newDefaults[type]);
    if (!enabled || !newDefaults[type]) continue;
    const nextAllowance = Rules.standardAllowance(nextEmployee, type);
    if (!nextAllowance) continue;
    if (type === 'SIL' && (!Rules.silDueDate(nextEmployee) || Rules.silDueDate(nextEmployee) > manilaDate())) continue;
    const [[totals]] = await connection.execute(
      `SELECT COALESCE(SUM(CASE WHEN transaction_type = 'DEDUCTION' THEN -days ELSE 0 END), 0) AS used,
        COALESCE(SUM(CASE WHEN transaction_type = 'MANUAL_ADJUSTMENT' THEN days ELSE 0 END), 0) AS manual
       FROM leave_transactions WHERE employee_id = ? AND leave_year = ? AND leave_type = ?`,
      [nextEmployee.record_id, year, type]
    );
    const target = Math.max(0, round(nextAllowance - Number(totals.used) + Number(totals.manual)));
    const [[current]] = await connection.execute(
      'SELECT COALESCE(SUM(days), 0) AS balance FROM leave_transactions WHERE employee_id = ? AND leave_year = ? AND leave_type = ?',
      [nextEmployee.record_id, year, type]
    );
    const delta = round(target - Number(current.balance));
    const adjusted = year === 2026 ? Math.min(0, delta) : delta;
    if (adjusted)
      await connection.execute(
        "INSERT INTO leave_transactions (employee_id, leave_year, leave_type, transaction_type, days, remarks) VALUES (?, ?, ?, 'RANK_RECALC', ?, 'Rank allowance recalculation')",
        [nextEmployee.record_id, year, type, adjusted]
      );
    await connection.execute(
      'INSERT INTO leave_accounts (employee_id, leave_year, leave_type, allowance) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE allowance = VALUES(allowance)',
      [nextEmployee.record_id, year, type, year === 2026 ? 0 : nextAllowance]
    );
  }
}

async function listLeaveAllowance(req, filters = {}) {
  if (!filters || typeof filters !== 'object' || Array.isArray(filters)) filters = {};
  const user = await requirePerm(req, 'emp.read');
  if (!['HR', 'ADMIN'].includes(user.role)) throw httpError('Access denied.', 403);
  const year = Number(filters.year || manilaDate().slice(0, 4));
  if (!Number.isInteger(year) || year < 1900 || year > Number(manilaDate().slice(0, 4))) throw httpError('Choose a valid current or past year.', 400);
  const where = ["(? = 'ARCHIVED' AND record_status = 'Archived') OR (? <> 'ARCHIVED' AND COALESCE(record_status, 'Active') <> 'Archived')"];
  const values = [filters.status === 'ARCHIVED' ? 'ARCHIVED' : 'ACTIVE', filters.status === 'ARCHIVED' ? 'ARCHIVED' : 'ACTIVE'];
  for (const [key, column] of [['company', 'company'], ['department', 'department'], ['rank', '`rank`']])
    if (filters[key]) { where.push(`${column} = ?`); values.push(String(filters[key]).slice(0, 191)); }
  const search = String(filters.search || '').trim().slice(0, 191);
  if (search) { where.push("(name LIKE ? OR REPLACE(emp_no, '-', '') LIKE ?)"); values.push(`%${search}%`, `%${normalizeEmployeeId(search)}%`); }
  const [employees] = await pool.execute(
    `SELECT record_id, name, emp_no, company, department, \`rank\`, record_status, status FROM employees WHERE ${where.map((part) => `(${part})`).join(' AND ')} ORDER BY name, record_id`, values
  );
  const ids = employees.map((row) => row.record_id);
  let ledger = [], overrides = [], lots = [];
  if (ids.length) {
    const marks = ids.map(() => '?').join(',');
    [ledger] = await pool.execute(
      `SELECT employee_id, leave_type, SUM(days) AS balance FROM leave_transactions WHERE leave_year = ? AND employee_id IN (${marks}) GROUP BY employee_id, leave_type`, [year, ...ids]
    );
    [overrides] = await pool.execute(
      `SELECT employee_id, leave_type, eligible FROM leave_eligibility_overrides WHERE employee_id IN (${marks})`, ids
    );
    [lots] = await pool.execute(
      `SELECT l.employee_id, l.amount, l.expires_on, COALESCE(SUM(CASE WHEN a.allocation_status IN ('RESERVED', 'CONSUMED') THEN a.amount ELSE 0 END), 0) AS allocated FROM offset_leave_lots l LEFT JOIN offset_leave_allocations a ON a.lot_id = l.id WHERE l.employee_id IN (${marks}) GROUP BY l.id`, ids
    );
  }
  const ledgerMap = new Map(ledger.map((row) => [`${row.employee_id}|${row.leave_type}`, round(row.balance)]));
  const overrideMap = new Map();
  overrides.forEach((row) => {
    if (!overrideMap.has(row.employee_id)) overrideMap.set(row.employee_id, {});
    overrideMap.get(row.employee_id)[row.leave_type] = Boolean(row.eligible);
  });
  const offsetMap = new Map();
  lots.forEach((row) => {
    if (String(row.expires_on).slice(0, 10) >= manilaDate())
      offsetMap.set(row.employee_id, round((offsetMap.get(row.employee_id) || 0) + Math.max(0, Number(row.amount) - Number(row.allocated))));
  });
  const [[companyRows], [departmentRows], [rankRows], [yearRows]] = await Promise.all([
    pool.execute('SELECT DISTINCT company AS value FROM employees WHERE TRIM(COALESCE(company, \'\')) <> \'\' ORDER BY company'),
    pool.execute('SELECT DISTINCT department AS value FROM employees WHERE TRIM(COALESCE(department, \'\')) <> \'\' ORDER BY department'),
    pool.execute('SELECT DISTINCT `rank` AS value FROM employees WHERE TRIM(COALESCE(`rank`, \'\')) <> \'\' ORDER BY `rank`'),
    pool.execute('SELECT DISTINCT leave_year AS value FROM leave_transactions WHERE leave_year <= ? ORDER BY leave_year DESC', [Number(manilaDate().slice(0, 4))])
  ]);
  const currentYear = Number(manilaDate().slice(0, 4));
  return {
    year,
    currentYear,
    filters: {
      companies: companyRows.map((row) => row.value),
      departments: departmentRows.map((row) => row.value),
      ranks: rankRows.map((row) => row.value),
      years: [...new Set([currentYear, year, ...yearRows.map((row) => Number(row.value))])].sort((a, b) => b - a)
    },
    employees: employees.map((person) => {
      const defaults = Rules.defaultsFor(person);
      const eligibility = {};
      for (const type of Rules.ANNUAL_TYPES) eligibility[type] = overrideMap.get(person.record_id)?.[type] ?? Boolean(defaults[type]);
      const balances = Object.fromEntries(Rules.ANNUAL_TYPES.map((type) => [type, ledgerMap.get(`${person.record_id}|${type}`) || 0]));
      return { ...person, emp_no: normalizeEmployeeId(person.emp_no), eligibility, balances, offset: offsetMap.get(person.record_id) || 0 };
    })
  };
}

async function saveLeaveAllowances(req, changes) {
  const user = await requirePerm(req, 'emp.write');
  if (!['HR', 'ADMIN'].includes(user.role)) throw httpError('Access denied.', 403);
  const year = Number(changes?.year);
  if (year !== Number(manilaDate().slice(0, 4)) || !Array.isArray(changes?.rows) || !changes.rows.length || changes.rows.length > 1000) throw httpError('Save current-year leave balances only.', 400);
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    for (const item of changes.rows) {
      if (!item || typeof item.employeeId !== 'string' || !item.employeeId.trim() || item.employeeId.length > 191 || /[\u0000-\u001f\u007f]/.test(item.employeeId) || !Rules.ANNUAL_TYPES.includes(item.type) || typeof item.eligible !== 'boolean' || typeof item.expectedEligible !== 'boolean' || !Number.isFinite(Number(item.expectedBalance))) throw httpError('Choose valid leave allowance changes.', 400);
      const [[employee]] = await connection.execute('SELECT * FROM employees WHERE record_id = ? FOR UPDATE', [item.employeeId]);
      if (!employee || employee.record_status === 'Archived') throw httpError('Archived employees are read-only.', 409);
      const [[balanceRow]] = await connection.execute('SELECT COALESCE(SUM(days), 0) AS balance FROM leave_transactions WHERE employee_id = ? AND leave_year = ? AND leave_type = ?', [item.employeeId, year, item.type]);
      const before = round(balanceRow.balance);
      const overrides = await eligibilityOverrides(connection, item.employeeId);
      const beforeEligible = overrides[item.type] ?? Boolean(Rules.defaultsFor(employee)[item.type]);
      if (Math.abs(before - Number(item.expectedBalance)) > 0.001 || beforeEligible !== item.expectedEligible) throw httpError('A leave balance changed while you were editing. Reload the list before saving.', 409);
      const after = Number(item.balance);
      if (!Number.isFinite(after) || after < 0 || after > 9999.5 || !Number.isInteger(after * 2)) throw httpError('Balances must be nonnegative half-day values.', 400);
      const delta = round(after - before);
      if (delta)
        await connection.execute("INSERT INTO leave_transactions (employee_id, leave_year, leave_type, transaction_type, days, remarks) VALUES (?, ?, ?, 'MANUAL_ADJUSTMENT', ?, 'HR manual balance correction')", [item.employeeId, year, item.type, delta]);
      if (delta && Rules.standardAllowance(employee, item.type))
        await connection.execute(
          'INSERT IGNORE INTO leave_accounts (employee_id, leave_year, leave_type, allowance) VALUES (?, ?, ?, 0)',
          [item.employeeId, year, item.type]
        );
      await connection.execute('INSERT INTO leave_eligibility_overrides (employee_id, leave_type, eligible, updated_by) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE eligible = VALUES(eligible), updated_by = VALUES(updated_by)', [item.employeeId, item.type, item.eligible ? 1 : 0, user.email]);
      if (delta || beforeEligible !== item.eligible)
        await logAudit(
          user.email,
          'LEAVE_BALANCE_UPDATED',
          item.employeeId,
          `${item.type} ${year}: ${before} -> ${after}; eligibility ${beforeEligible} -> ${item.eligible}.`,
          connection,
          'EMPLOYEE'
        );
    }
    await connection.commit();
    return { ok: true };
  } catch (error) { await connection.rollback(); throw error; }
  finally { connection.release(); }
}

module.exports = {
  TYPES, allocations, employeeForEmail, getBalances, validatePaidLeave,
  getMyLeaveBalances, getReviewLeaveBalances, grantCurrentAllowances,
  recalculateRankChange, reserveOffset, releaseOffsetReservation,
  consumeOffset, awardOffset, offsetAvailable, listLeaveAllowance, saveLeaveAllowances,
  offsetExpiry: Rules.offsetExpiry
};
