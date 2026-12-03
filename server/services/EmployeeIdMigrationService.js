const { createHash } = require('node:crypto');
const { pool: defaultPool } = require('../db/database');
const { httpError } = require('../utils/HttpError');
const {
  acquireEmployeeIdentityLock
} = require('../utils/EmployeeIdentityLock');
const { logAudit } = require('./AuditService');
const {
  normalizeIdentityName,
  sameAttendanceName
} = require('./AttendanceIdentityService');
const { normalizeEmployeeId } = require('../utils/Validation');

const CUTOVER_SETTING = 'HIKCONNECT_EMPLOYEE_ID_CUTOVER';

function snapshotEmployee(row) {
  return {
    record_id: String(row.record_id),
    emp_no: row.emp_no == null ? null : String(row.emp_no),
    legacy_emp_no: row.legacy_emp_no == null ? null : String(row.legacy_emp_no),
    modified_at: row.modified_at == null ? null : String(row.modified_at),
    record_status: String(row.record_status || ''),
    name: String(row.name || ''),
    first_name: String(row.first_name || ''),
    last_name: String(row.last_name || '')
  };
}

function snapshotLinks(links = []) {
  return links
    .map((link) => ({
      provider_account: String(link.provider_account || ''),
      scanner_no: String(link.scanner_no || ''),
      scanner_name: String(link.scanner_name || ''),
      employee_id: String(link.employee_id || '')
    }))
    .sort((a, b) =>
      `${a.provider_account}\0${a.scanner_no}\0${a.employee_id}`.localeCompare(
        `${b.provider_account}\0${b.scanner_no}\0${b.employee_id}`
      )
    );
}

function canonicalIdKey(value) {
  return normalizeEmployeeId(value)
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLocaleLowerCase();
}

function approvalHash(artifact) {
  const body = JSON.stringify({
    database: artifact.database,
    range: artifact.range,
    snapshots: artifact.snapshots,
    links: artifact.links,
    entries: artifact.entries
  });
  return createHash('sha256').update(body).digest('hex');
}

function buildEmployeeIdPlan({ employees, links = [], evidence = [], range }) {
  employees = [...employees].sort((a, b) =>
    String(a.record_id).localeCompare(String(b.record_id))
  );
  const identities = new Map();
  const byScanner = new Map();
  for (const row of evidence) {
    const rawEmployeeNo = String(row.employeeNo || '').trim();
    const employeeNo = normalizeEmployeeId(rawEmployeeNo);
    if (
      !employeeNo ||
      employeeNo.length > 191 ||
      /[\u0000-\u001f\u007f]/.test(employeeNo)
    )
      continue;
    const identity = identities.get(employeeNo) || {
      employeeNo,
      rawCodes: new Set(),
      rows: [],
      names: new Set(),
      providers: new Set()
    };
    identity.rawCodes.add(rawEmployeeNo);
    identity.rows.push(row);
    const name = normalizeIdentityName(
      `${row.firstName || ''} ${row.lastName || ''}`
    );
    if (name) identity.names.add(name);
    identity.providers.add(row.providerAccount || '');
    identities.set(employeeNo, identity);
    byScanner.set(
      JSON.stringify([row.providerAccount || '', employeeNo]),
      identity
    );
  }
  const databaseIds = new Map();
  for (const identity of identities.values()) {
    if (identity.rawCodes.size > 1)
      identity.names.add('!database-id-collision!');
    const key = canonicalIdKey(identity.employeeNo);
    const codes = databaseIds.get(key) || new Set();
    codes.add(identity.employeeNo);
    databaseIds.set(key, codes);
  }
  for (const identity of identities.values())
    if ((databaseIds.get(canonicalIdKey(identity.employeeNo))?.size || 0) > 1)
      identity.names.add('!database-id-collision!');

  const employeeChoices = new Map();
  const nameChoices = new Map();
  const entryReasons = new Map();
  const blockedCodes = new Set();
  for (const link of links) {
    const identity = byScanner.get(
      JSON.stringify([link.provider_account, normalizeEmployeeId(link.scanner_no)])
    );
    if (
      identity &&
      (!normalizeIdentityName(link.scanner_name) ||
        !identity.names.has(normalizeIdentityName(link.scanner_name)))
    )
      blockedCodes.add(identity.employeeNo);
  }
  for (const employee of employees) {
    const matches = [...identities.values()]
      .filter((identity) =>
        identity.rows.some((row) => sameAttendanceName(row, employee))
      )
      .map((identity) => identity.employeeNo);
    const matchedCodes = [...new Set(matches)];
    nameChoices.set(employee.record_id, matchedCodes);
    const savedLinks = links.filter(
      (link) => link.employee_id === employee.record_id
    );
    const confirmedCodes = new Set();
    let invalidLink = false;
    for (const link of savedLinks) {
      const identity = byScanner.get(
        JSON.stringify([link.provider_account, normalizeEmployeeId(link.scanner_no)])
      );
      const savedName = normalizeIdentityName(link.scanner_name);
      if (!identity || !savedName || !identity.names.has(savedName)) {
        invalidLink = true;
        continue;
      }
      confirmedCodes.add(identity.employeeNo);
    }
    if (employee.record_status === 'Archived') {
      employeeChoices.set(employee.record_id, [
        ...new Set([...matches, ...confirmedCodes])
      ]);
      entryReasons.set(employee.record_id, 'Archived employee held for review');
      continue;
    }
    if (
      invalidLink ||
      confirmedCodes.size > 1 ||
      (confirmedCodes.size === 1 &&
        matchedCodes.some((code) => !confirmedCodes.has(code)))
    ) {
      employeeChoices.set(employee.record_id, []);
      entryReasons.set(
        employee.record_id,
        'Confirmed attendance link is stale or conflicts with other evidence'
      );
      continue;
    }
    if (confirmedCodes.size === 1) {
      employeeChoices.set(employee.record_id, [...confirmedCodes]);
      continue;
    }
    employeeChoices.set(employee.record_id, [...new Set(matches)]);
    if (matches.length > 1)
      entryReasons.set(
        employee.record_id,
        'Multiple Hik-Connect IDs match this employee'
      );
    else if (!matches.length)
      entryReasons.set(
        employee.record_id,
        'No unambiguous attendance identity was observed in the selected dates'
      );
  }

  const identityEmployees = new Map();
  for (const [recordId, codes] of employeeChoices) {
    for (const code of codes) {
      const owners = identityEmployees.get(code) || new Set();
      owners.add(recordId);
      identityEmployees.set(code, owners);
    }
  }
  for (const [recordId, codes] of nameChoices) {
    for (const code of codes) {
      const owners = identityEmployees.get(code) || new Set();
      owners.add(recordId);
      identityEmployees.set(code, owners);
    }
  }
  const assignedIds = new Set();
  const entries = employees.map((employee) => {
    const codes = employeeChoices.get(employee.record_id) || [];
    const code = codes.length === 1 ? codes[0] : '';
    const identity = code && identities.get(code);
    let reason = entryReasons.get(employee.record_id) || '';
    let newId = null;
    if (employee.record_status !== 'Archived' && code) {
      if (blockedCodes.has(code))
        reason =
          'A confirmed attendance link conflicts with this Hik-Connect ID';
      else if (identity.names.size > 1)
        reason = 'Conflicting names were returned for this Hik-Connect ID';
      else if ((identityEmployees.get(code)?.size || 0) !== 1)
        reason = 'The Hik-Connect ID matches more than one employee';
      else if (assignedIds.has(canonicalIdKey(code)))
        reason = 'The Hik-Connect ID conflicts under database comparison rules';
      else {
        newId = code;
        assignedIds.add(canonicalIdKey(code));
      }
    }
    const status = newId
      ? newId === String(employee.emp_no || '').trim()
        ? 'unchanged'
        : 'matched'
      : 'unresolved';
    return {
      recordId: employee.record_id,
      employeeName: employee.name || '',
      previousId: employee.emp_no || '',
      newId,
      status,
      reason: newId ? '' : reason || 'No unambiguous Hik-Connect ID match',
      providers: [
        ...new Set(
          codes.flatMap((candidate) => [
            ...(identities.get(candidate)?.providers || [])
          ])
        )
      ].sort()
    };
  });
  const snapshots = employees
    .map(snapshotEmployee)
    .sort((a, b) => a.record_id.localeCompare(b.record_id));
  const artifact = {
    version: 1,
    range,
    snapshots,
    links: snapshotLinks(links),
    entries,
    counts: {
      matched: entries.filter((entry) => entry.status === 'matched').length,
      unchanged: entries.filter((entry) => entry.status === 'unchanged').length,
      unresolved: entries.filter((entry) => entry.status === 'unresolved')
        .length
    }
  };
  artifact.approvalHash = approvalHash(artifact);
  return artifact;
}

async function checkTargetAndActor(connection, database, actorEmail) {
  const [[target]] = await connection.execute(
    'SELECT DATABASE() AS database_name'
  );
  if (!database || target?.database_name !== database)
    throw httpError(
      'The connected database does not match the selected target.',
      409
    );
  const email = String(actorEmail || '')
    .trim()
    .toLowerCase();
  if (!email || email.length > 191)
    throw httpError('Enter an authorized ADMIN actor email.', 400);
  const [[account]] = await connection.execute(
    'SELECT email, role, active, is_setup_admin FROM user_roles WHERE LOWER(email) = ? FOR UPDATE',
    [email]
  );
  if (!account || account.role !== 'ADMIN' || Number(account.active) !== 1)
    throw httpError('The selected actor must be an active ADMIN account.', 403);
  const [profiles] = await connection.execute(
    'SELECT record_status FROM employees WHERE LOWER(TRIM(personal_email)) = ? LIMIT 2 FOR UPDATE',
    [email]
  );
  if (
    !(profiles.length === 1 && profiles[0].record_status !== 'Archived') &&
    !(profiles.length === 0 && Number(account.is_setup_admin) === 1)
  )
    throw httpError(
      'The selected ADMIN actor has no active employee identity.',
      403
    );
  return email;
}

async function createEmployeeIdPreview({
  database,
  actorEmail,
  dateFrom,
  dateTo,
  pool = defaultPool,
  collectEvidence
}) {
  let connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const actor = await checkTargetAndActor(connection, database, actorEmail);
    await connection.commit();
    connection.release();
    connection = null;
    const evidence = await collectEvidence({ dateFrom, dateTo });
    connection = await pool.getConnection();
    await connection.beginTransaction();
    const currentActor = await checkTargetAndActor(
      connection,
      database,
      actorEmail
    );
    const [employees] = await connection.execute(
      'SELECT record_id, emp_no, legacy_emp_no, modified_at, record_status, name, first_name, last_name FROM employees ORDER BY record_id'
    );
    const [links] = await connection.execute(
      'SELECT provider_account, scanner_no, scanner_name, employee_id FROM attendance_employee_links'
    );
    await connection.commit();
    const artifact = buildEmployeeIdPlan({
      employees,
      links,
      evidence,
      range: { dateFrom, dateTo }
    });
    artifact.database = database;
    artifact.actor = currentActor || actor;
    artifact.createdAt = new Date().toISOString();
    artifact.approvalHash = approvalHash(artifact);
    return artifact;
  } catch (error) {
    await connection?.rollback().catch(() => {});
    throw error;
  } finally {
    connection?.release();
  }
}

async function applyEmployeeIdPreview({
  artifact,
  approvalHash: approvedHash,
  database,
  actorEmail,
  pool = defaultPool,
  lock = acquireEmployeeIdentityLock,
  audit = logAudit,
  now = () => new Date()
}) {
  if (
    !artifact ||
    artifact.version !== 1 ||
    artifact.database !== database ||
    artifact.approvalHash !== approvalHash(artifact) ||
    approvedHash !== artifact.approvalHash ||
    !Array.isArray(artifact.snapshots) ||
    !Array.isArray(artifact.links) ||
    !Array.isArray(artifact.entries) ||
    artifact.snapshots.length !== artifact.entries.length
  )
    throw httpError(
      'The reviewed EmployeeID mapping does not match this preview.',
      409
    );
  const ids = artifact.entries
    .filter((entry) => entry.newId)
    .map((entry) => String(entry.newId));
  if (
    ids.some(
      (id) =>
        !id.trim() ||
        id !== id.trim() ||
        id !== normalizeEmployeeId(id) ||
        id.length > 191 ||
        /[\u0000-\u001f\u007f]/.test(id)
    ) ||
    new Set(ids.map(canonicalIdKey)).size !== ids.length
  )
    throw httpError(
      'The reviewed mapping contains invalid or duplicate EmployeeIDs.',
      409
    );

  const connection = await pool.getConnection();
  let unlock;
  let inTransaction = false;
  try {
    const [[target]] = await connection.execute(
      'SELECT DATABASE() AS database_name'
    );
    if (!database || target?.database_name !== database)
      throw httpError(
        'The connected database does not match the selected target.',
        409
      );
    await checkTargetAndActor(connection, database, actorEmail);
    unlock = await lock(connection);
    await connection.beginTransaction();
    inTransaction = true;
    const actor = await checkTargetAndActor(connection, database, actorEmail);
    const [[cutover]] = await connection.execute(
      'SELECT setting_value FROM system_settings WHERE setting_key = ? FOR UPDATE',
      [CUTOVER_SETTING]
    );
    if (cutover?.setting_value) {
      await connection.commit();
      inTransaction = false;
      return { alreadyCompleted: true };
    }
    const [currentRows] = await connection.execute(
      'SELECT record_id, emp_no, legacy_emp_no, modified_at, record_status, name, first_name, last_name FROM employees ORDER BY record_id FOR UPDATE'
    );
    const current = currentRows
      .map(snapshotEmployee)
      .sort((a, b) => a.record_id.localeCompare(b.record_id));
    if (JSON.stringify(current) !== JSON.stringify(artifact.snapshots))
      throw httpError(
        'Employee records changed after preview. Prepare a new preview.',
        409
      );
    const [currentLinkRows] = await connection.execute(
      'SELECT provider_account, scanner_no, scanner_name, employee_id FROM attendance_employee_links ORDER BY provider_account, scanner_no, employee_id FOR UPDATE'
    );
    if (
      JSON.stringify(snapshotLinks(currentLinkRows)) !==
      JSON.stringify(artifact.links)
    )
      throw httpError(
        'Attendance identity links changed after preview. Prepare a new preview.',
        409
      );
    if (current.some((row) => row.legacy_emp_no))
      throw httpError(
        'Legacy EmployeeID values already exist. Review the database before conversion.',
        409
      );

    const byRecord = new Map(
      artifact.entries.map((entry) => [entry.recordId, entry])
    );
    if (current.some((row) => !byRecord.has(row.record_id)))
      throw httpError(
        'The reviewed mapping does not include every employee.',
        409
      );
    await connection.execute(
      'UPDATE employees SET emp_no = NULL WHERE emp_no IS NOT NULL'
    );
    for (const row of current) {
      const entry = byRecord.get(row.record_id);
      await connection.execute(
        'UPDATE employees SET legacy_emp_no = ?, emp_no = ?, modified_at = ?, modified_by = ? WHERE record_id = ?',
        [row.emp_no, entry.newId, now(), actor, row.record_id]
      );
      await audit(
        actor,
        'EMPLOYEE_ID_MIGRATION',
        row.record_id,
        'Hik-Connect EmployeeID cutover',
        connection
      );
    }
    const completedAt = now().toISOString();
    await connection.execute(
      'INSERT INTO system_settings (setting_key, setting_value, description) VALUES (?, ?, ?)',
      [
        CUTOVER_SETTING,
        completedAt,
        'One-time Hik-Connect EmployeeID conversion completed'
      ]
    );
    await connection.commit();
    inTransaction = false;
    return { alreadyCompleted: false, counts: artifact.counts, completedAt };
  } catch (error) {
    if (inTransaction) await connection.rollback();
    throw error;
  } finally {
    await unlock?.();
    connection.release();
  }
}

module.exports = {
  CUTOVER_SETTING,
  approvalHash,
  buildEmployeeIdPlan,
  createEmployeeIdPreview,
  applyEmployeeIdPreview
};
