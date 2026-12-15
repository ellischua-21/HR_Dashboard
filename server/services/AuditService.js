const { httpError } = require('../utils/HttpError');
const { pool } = require('../db/database');
const { isValidDate, normalizeEmployeeId } = require('../utils/Validation');
const { normalizePagination } = require('../utils/Pagination');

const PASSIVE_AUDIT_ACTIONS = ['READ', 'VIEW', 'VIEW_SENSITIVE'];
const LEGACY_DOWNLOAD_DETAIL_PREFIXES = [
  'Downloaded NTE attachment ',
  'Downloaded explanation attachment ',
  'Downloaded draft explanation attachment ',
  'Downloaded statement attachment ',
  'Downloaded incident evidence '
];

function normalizeAuditAction(action) {
  return String(action || '')
    .trim()
    .toUpperCase();
}

function isPassiveAuditAction(action) {
  return PASSIVE_AUDIT_ACTIONS.includes(normalizeAuditAction(action));
}

function isLegacyDownloadAudit(action, detail) {
  return (
    normalizeAuditAction(action) === 'READ' &&
    LEGACY_DOWNLOAD_DETAIL_PREFIXES.some((prefix) =>
      String(detail || '').startsWith(prefix)
    )
  );
}

function legacyDownloadSql(alias = 'a') {
  const prefixes = LEGACY_DOWNLOAD_DETAIL_PREFIXES.map(
    (prefix) => `BINARY ${alias}.detail LIKE BINARY '${prefix}%'`
  );
  return `(UPPER(TRIM(${alias}.action)) = 'READ' AND (${prefixes.join(' OR ')}))`;
}

function auditVisibilitySql(alias = 'a') {
  const passiveActions = PASSIVE_AUDIT_ACTIONS.map(
    (action) => `'${action}'`
  ).join(', ');
  return `(UPPER(TRIM(${alias}.action)) NOT IN (${passiveActions}) OR ${legacyDownloadSql(alias)})`;
}

function normalizeAuditDateTime(value, label) {
  if (value === undefined || value === null || value === '') return '';
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d$/.test(value) ||
    !isValidDate(value.slice(0, 10))
  ) {
    throw httpError(`Enter a valid ${label} date and time.`, 400);
  }
  return value.replace('T', ' ');
}

function normalizeAuditFilters(filters = {}) {
  if (!filters || typeof filters !== 'object' || Array.isArray(filters)) {
    throw httpError('Audit filters must be an object.', 400);
  }
  const from = normalizeAuditDateTime(filters.from, 'start');
  const to = normalizeAuditDateTime(filters.to, 'end');
  const user = String(filters.user || '')
    .trim()
    .toLowerCase();
  if (user.length > 191 || (user && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(user))) {
    throw httpError('Enter a valid user email address.', 400);
  }
  if (from && to && from > to) {
    throw httpError(
      'The start date and time must be before the end date and time.',
      400
    );
  }

  const conditions = [];
  const values = [];
  if (from) {
    conditions.push('event_time >= ?');
    values.push(`${from}:00`);
  }
  if (to) {
    conditions.push('event_time <= ?');
    values.push(`${to}:59`);
  }
  if (user) {
    conditions.push('user_email = ?');
    values.push(user);
  }
  return {
    where: conditions.length ? `WHERE ${conditions.join(' AND ')}` : '',
    values
  };
}

async function logAudit(
  userEmail,
  action,
  recordId,
  detail,
  connection = pool,
  recordType = 'OTHER'
) {
  if (typeof connection === 'string') {
    recordType = connection;
    connection = pool;
  }
  if (isPassiveAuditAction(action)) return;
  await connection.execute(
    'INSERT INTO audit_logs (user_email, action, record_id, record_type, detail) VALUES (?, ?, ?, ?, ?)',
    [
      userEmail || 'unknown',
      action,
      recordId || '',
      recordType,
      String(detail || '').slice(0, 500)
    ]
  );
}

async function getAuditLogs(req, limit, filters) {
  await require('../middleware/Auth').requirePerm(req, 'audit.read');
  const { pageSize: take } = normalizePagination(
    { pageSize: limit ?? 200 },
    {
      defaultPageSize: 200,
      maxPageSize: 1000,
      clampSize: true
    }
  );
  const normalizedFilters = normalizeAuditFilters(filters);
  const filterConditions = normalizedFilters.where.replace(/^WHERE\s*/, '');
  const whereConditions = [auditVisibilitySql(), filterConditions]
    .filter(Boolean)
    .join(' AND ');
  const [rows] = await pool.execute(
    `SELECT a.event_time, a.user_email, a.action, a.record_id, a.record_type, a.detail,
            e.emp_no AS employee_id
     FROM audit_logs a
     LEFT JOIN employees e ON a.record_type = 'EMPLOYEE' AND e.record_id = a.record_id
     WHERE ${whereConditions} ORDER BY a.id DESC${filters?.allRows === true ? '' : ` LIMIT ${take}`}`,
    normalizedFilters.values
  );
  return rows.map((row) => [
    row.event_time,
    row.user_email,
    isLegacyDownloadAudit(row.action, row.detail) ? 'DOWNLOAD' : row.action,
    row.record_type === 'EMPLOYEE'
      ? normalizeEmployeeId(row.employee_id || '')
      : row.record_id,
    row.detail
  ]);
}

module.exports = { logAudit, getAuditLogs, normalizeAuditFilters };
