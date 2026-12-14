const crypto = require('node:crypto');
const { normalizeEmployeeId, employeeIdKey } = require('../utils/Validation');
const { httpError } = require('../utils/HttpError');

const REFERENCE_COLUMNS = [
  ['leave_accounts', 'employee_id'],
  ['leave_transactions', 'employee_id'],
  ['leave_eligibility_overrides', 'employee_id'],
  ['offset_leave_lots', 'employee_id'],
  ['incident_reports', 'reporter_employee_id'],
  ['incident_reports', 'reported_employee_id'],
  ['incident_participants', 'employee_record_id'],
  ['incident_case_subjects', 'employee_record_id'],
  ['user_roles', 'employee_record_id'],
  ['account_requests', 'employee_record_id'],
  ['employee_responsibility_queue', 'source_employee_id']
];
const OPTIONAL_REFERENCE_COLUMNS = new Set([
  'user_roles.employee_record_id',
  'account_requests.employee_record_id',
  'employee_responsibility_queue.source_employee_id'
]);

const EMPLOYEE_AUDIT_ACTIONS = [
  'CREATE',
  'UPDATE',
  'ARCHIVE',
  'RESTORE',
  'VIEW_SENSITIVE',
  'LEAVE_BALANCE_UPDATED',
  'EMPLOYEE_REGULARIZED'
];

function planCanonicalEmployeeIds(employees) {
  const keys = new Map();
  const targets = new Map();
  const moving = [];
  let held = 0;

  for (const employee of employees) {
    const sourceId = String(employee.record_id || '');
    const targetId = normalizeEmployeeId(employee.emp_no);
    if (!sourceId) {
      keys.set(sourceId, 'invalid_employee_key');
      continue;
    }
    if (!targetId) {
      held++;
      continue;
    }
    if (targetId.length > 191 || /[\u0000-\u001f\u007f]/.test(targetId)) {
      keys.set(sourceId, 'invalid_employee_id');
      continue;
    }
    const key = employeeIdKey(targetId);
    if (targets.has(key)) {
      targets.set(key, null);
      keys.set(sourceId, 'duplicate_employee_id');
      continue;
    }
    targets.set(key, sourceId);
    if (sourceId === targetId && String(employee.emp_no) === targetId) continue;
    moving.push({ sourceId, targetId });
  }

  const identityKey = (value) =>
    String(value ?? '')
      .trim()
      .toLocaleLowerCase();
  const movingSources = new Set(moving.map((row) => identityKey(row.sourceId)));
  const targetOwners = new Map(
    employees.map((employee) => [identityKey(employee.record_id), employee])
  );
  const mappings = [];
  for (const row of moving) {
    const targetOwner = targetOwners.get(identityKey(row.targetId));
    if (targetOwner && !movingSources.has(identityKey(targetOwner.record_id))) {
      keys.set(row.sourceId, 'target_key_in_use');
      continue;
    }
    mappings.push({ sourceId: row.sourceId, targetId: row.targetId });
  }

  const duplicateTargetCount = [...targets.values()].filter(
    (sourceId) => sourceId === null
  ).length;
  if (duplicateTargetCount) keys.set('*', 'duplicate_employee_id');
  return { mappings, held, issues: Object.fromEntries(keys) };
}

async function updateReference(connection, table, column, previous, next) {
  await connection.execute(
    `UPDATE \`${table}\` SET \`${column}\` = ? WHERE \`${column}\` = ?`,
    [next, previous]
  );
}

async function updateAssetOwner(connection, previous, next) {
  await connection.execute(
    `UPDATE user_forms
     SET form_data = JSON_SET(form_data, '$._assetEmployeeId', ?)
     WHERE JSON_UNQUOTE(JSON_EXTRACT(form_data, '$._assetEmployeeId')) = ?`,
    [next, previous]
  );
}

async function updateEmployeeAuditReferences(connection, previous, next) {
  const marks = EMPLOYEE_AUDIT_ACTIONS.map(() => '?').join(', ');
  await connection.execute(
    `UPDATE audit_logs SET record_id = ?, record_type = 'EMPLOYEE'
     WHERE record_id = ? AND (record_type = 'EMPLOYEE' OR
       (record_type = 'OTHER' AND action IN (${marks})))`,
    [next, previous, ...EMPLOYEE_AUDIT_ACTIONS]
  );
}

async function typeEmployeeAuditReferences(connection, employeeId) {
  const marks = EMPLOYEE_AUDIT_ACTIONS.map(() => '?').join(', ');
  await connection.execute(
    `UPDATE audit_logs SET record_type = 'EMPLOYEE'
     WHERE record_id = ? AND record_type = 'OTHER' AND action IN (${marks})`,
    [employeeId, ...EMPLOYEE_AUDIT_ACTIONS]
  );
}

async function clearLegacyEmployeeNumbers(connection, nullable) {
  const [result] = await connection.execute(
    "UPDATE employees SET legacy_emp_no = ? WHERE emp_no IS NOT NULL AND REPLACE(TRIM(emp_no), '-', '') <> ''",
    [nullable ? null : '']
  );
  return result.affectedRows;
}

async function applyCanonicalEmployeeIdMappings(
  connection,
  mappings,
  availableReferences = null
) {
  const uniqueSources = new Set();
  const uniqueTargets = new Set();
  for (const mapping of mappings) {
    if (
      !mapping.sourceId ||
      !mapping.targetId ||
      mapping.targetId.length > 191 ||
      /[\u0000-\u001f\u007f]/.test(mapping.targetId) ||
      uniqueSources.has(mapping.sourceId) ||
      uniqueTargets.has(employeeIdKey(mapping.targetId))
    )
      throw new Error('Canonical EmployeeID migration mapping is invalid.');
    uniqueSources.add(mapping.sourceId);
    uniqueTargets.add(employeeIdKey(mapping.targetId));
  }

  if (!mappings.length) return 0;
  const [[column]] = await connection.execute(
    "SHOW COLUMNS FROM employees LIKE 'record_id'"
  );
  if (!/^varchar\(191\)$/i.test(column?.Type || ''))
    throw httpError(
      'Complete the reviewed EmployeeID migration before changing an EmployeeID. Other employee details and account roles can still be edited.',
      409
    );

  const staged = mappings.map((mapping) => ({
    ...mapping,
    temporaryId: `__CANONICAL_ID_${crypto.randomUUID()}`
  }));
  for (const row of staged) {
    const [result] = await connection.execute(
      'UPDATE employees SET record_id = ? WHERE record_id = ?',
      [row.temporaryId, row.sourceId]
    );
    if (result.affectedRows !== 1)
      throw new Error('An employee changed during the identity update.');
  }
  for (const row of staged) {
    for (const [table, column] of REFERENCE_COLUMNS) {
      const key = `${table}.${column}`;
      if (availableReferences && !availableReferences.has(key)) {
        if (OPTIONAL_REFERENCE_COLUMNS.has(key)) continue;
        throw new Error(`Employee reference column is missing: ${key}.`);
      }
      await updateReference(
        connection,
        table,
        column,
        row.sourceId,
        row.temporaryId
      );
    }
    await updateAssetOwner(connection, row.sourceId, row.temporaryId);
    await updateEmployeeAuditReferences(
      connection,
      row.sourceId,
      row.temporaryId
    );
  }
  for (const row of staged) {
    for (const [table, column] of REFERENCE_COLUMNS) {
      const key = `${table}.${column}`;
      if (availableReferences && !availableReferences.has(key)) {
        if (OPTIONAL_REFERENCE_COLUMNS.has(key)) continue;
        throw new Error(`Employee reference column is missing: ${key}.`);
      }
      await updateReference(
        connection,
        table,
        column,
        row.temporaryId,
        row.targetId
      );
    }
    await updateAssetOwner(connection, row.temporaryId, row.targetId);
    await updateEmployeeAuditReferences(
      connection,
      row.temporaryId,
      row.targetId
    );
    const [result] = await connection.execute(
      'UPDATE employees SET record_id = ?, emp_no = ? WHERE record_id = ?',
      [row.targetId, row.targetId, row.temporaryId]
    );
    if (result.affectedRows !== 1)
      throw new Error('An employee changed during the identity update.');
  }
  return staged.length;
}

async function rekeyEmployee(connection, previousId, nextId) {
  if (previousId === nextId) return false;
  const [[collision]] = await connection.execute(
    'SELECT 1 FROM employees WHERE record_id = ? LIMIT 1 FOR UPDATE',
    [nextId]
  );
  if (collision) {
    const error = new Error(
      'EmployeeID is already assigned to another employee.'
    );
    error.status = 409;
    throw error;
  }
  await applyCanonicalEmployeeIdMappings(connection, [
    { sourceId: previousId, targetId: nextId }
  ]);
  return true;
}

module.exports = {
  REFERENCE_COLUMNS,
  OPTIONAL_REFERENCE_COLUMNS,
  EMPLOYEE_AUDIT_ACTIONS,
  planCanonicalEmployeeIds,
  applyCanonicalEmployeeIdMappings,
  rekeyEmployee,
  typeEmployeeAuditReferences,
  clearLegacyEmployeeNumbers
};
