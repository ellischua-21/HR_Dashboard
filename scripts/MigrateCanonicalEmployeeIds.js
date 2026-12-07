require('dotenv').config();
const crypto = require('node:crypto');
const {
  REFERENCE_COLUMNS,
  OPTIONAL_REFERENCE_COLUMNS,
  EMPLOYEE_AUDIT_ACTIONS,
  planCanonicalEmployeeIds,
  applyCanonicalEmployeeIdMappings,
  typeEmployeeAuditReferences,
  clearLegacyEmployeeNumbers
} = require('../server/services/CanonicalEmployeeIdService');
const {
  acquireEmployeeIdentityLock
} = require('../server/utils/EmployeeIdentityLock');
const { normalizeEmployeeId } = require('../server/utils/Validation');

const ID_COLUMNS = [
  ['employees', 'record_id'],
  ['attendance_employee_links', 'employee_id'],
  ...REFERENCE_COLUMNS,
  ['audit_logs', 'record_id']
];
const KNOWN_FOREIGN_KEY = ['attendance_employee_links', 'employee_id'];
const HISTORICAL_JSON = new Set([
  'incident_workflows.report',
  'incident_workflows.nte',
  'incident_workflows.receipt',
  'incident_workflows.explanation',
  'incident_workflows.explanation_draft',
  'incident_workflows.hr_review',
  'incident_workflows.management',
  'incident_workflows.decision',
  'incident_workflow_documents.snapshot'
]);

function parseArguments(args) {
  const options = { mode: 'preview' };
  for (let index = 0; index < args.length; index++) {
    const argument = args[index];
    if (argument === '--preview') options.mode = 'preview';
    else if (argument === '--prepare-schema') options.mode = 'prepare';
    else if (argument === '--apply') options.mode = 'apply';
    else if (argument === '--database' || argument === '--approval') {
      const value = args[++index];
      if (!value || value.startsWith('--'))
        throw new Error(`${argument} requires a value.`);
      options[argument === '--database' ? 'database' : 'approval'] = value;
    } else throw new Error(`Unknown option: ${argument}`);
  }
  if (!options.database)
    throw new Error('Name the intended database with --database.');
  if (options.mode !== 'preview' && !options.approval)
    throw new Error('Review the preview, then pass its approval value.');
  return options;
}

const digest = (value) =>
  crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const referenceKey = (value) =>
  String(value ?? '')
    .trim()
    .toLocaleLowerCase();
const canonicalKey = (value) => referenceKey(normalizeEmployeeId(value));
const quote = (value) => `\`${String(value).replaceAll('`', '``')}\``;

async function inspectSchema(connection, database) {
  const [columns] = await connection.execute(
    `SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT,
            CHARACTER_SET_NAME, COLLATION_NAME, DATA_TYPE
     FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ?
     ORDER BY TABLE_NAME, ORDINAL_POSITION`,
    [database]
  );
  // SHOW COLUMNS returns defaults without MariaDB's information_schema quoting.
  for (const table of new Set(ID_COLUMNS.map(([table]) => table))) {
    const tableColumns = columns.filter((column) => column.TABLE_NAME === table);
    if (!tableColumns.length) continue;
    const [defaults] = await connection.query(`SHOW COLUMNS FROM ${quote(table)}`);
    for (const column of tableColumns) {
      const definition = defaults.find((item) => item.Field === column.COLUMN_NAME);
      if (definition) column.COLUMN_DEFAULT = definition.Default;
    }
  }
  const [foreignKeys] = await connection.execute(
    `SELECT k.TABLE_NAME, k.COLUMN_NAME, k.CONSTRAINT_NAME,
            k.REFERENCED_TABLE_NAME, k.REFERENCED_COLUMN_NAME,
            r.UPDATE_RULE, r.DELETE_RULE
     FROM information_schema.KEY_COLUMN_USAGE k
     JOIN information_schema.REFERENTIAL_CONSTRAINTS r
       ON r.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA
      AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME
     WHERE k.TABLE_SCHEMA = ? AND k.REFERENCED_TABLE_NAME IS NOT NULL
     ORDER BY k.TABLE_NAME, k.CONSTRAINT_NAME, k.ORDINAL_POSITION`,
    [database]
  );
  return { columns, foreignKeys };
}

function schemaProblems(schema) {
  const columns = new Map(
    schema.columns.map((column) => [
      `${column.TABLE_NAME}.${column.COLUMN_NAME}`,
      column
    ])
  );
  const required = [
    ['employees', 'emp_no'],
    ...ID_COLUMNS,
    ['user_forms', 'form_data']
  ];
  const missing = required
    .filter(([table, column]) =>
      !OPTIONAL_REFERENCE_COLUMNS.has(`${table}.${column}`)
    )
    .filter(([table, column]) => !columns.has(`${table}.${column}`))
    .map(([table, column]) => `${table}.${column}`);
  const knownForeignKeys = schema.foreignKeys.filter(
    (key) => key.REFERENCED_TABLE_NAME === 'employees'
  );
  const unknownForeignKeys = knownForeignKeys.filter(
    (key) =>
      key.TABLE_NAME !== KNOWN_FOREIGN_KEY[0] ||
      key.COLUMN_NAME !== KNOWN_FOREIGN_KEY[1] ||
      key.REFERENCED_COLUMN_NAME !== 'record_id'
  );
  const attendanceForeignKey = knownForeignKeys.filter(
    (key) =>
      key.TABLE_NAME === KNOWN_FOREIGN_KEY[0] &&
      key.COLUMN_NAME === KNOWN_FOREIGN_KEY[1] &&
      key.REFERENCED_COLUMN_NAME === 'record_id'
  );
  if (attendanceForeignKey.length !== 1)
    missing.push('attendance_employee_links.employee_id foreign key');

  const knownColumns = new Set(
    ID_COLUMNS.map(([table, column]) => `${table}.${column}`)
  );
  knownColumns.add('employees.emp_no');
  knownColumns.add('employees.legacy_emp_no');
  knownColumns.add('user_forms.template_key');
  knownColumns.add('form_serial_sequences.template_key');
  const unknownEmployeeColumns = schema.columns
    .filter((column) =>
      /(?:employee|emp).*(?:id|no|number|key)|(^|_)record_id$/i.test(
        column.COLUMN_NAME
      )
    )
    .filter(
      (column) =>
        !knownColumns.has(`${column.TABLE_NAME}.${column.COLUMN_NAME}`)
    )
    .map((column) => `${column.TABLE_NAME}.${column.COLUMN_NAME}`);
  const unknownJsonColumns = schema.columns
    .filter((column) => column.DATA_TYPE === 'json')
    .filter(
      (column) =>
        ![
          'employees.siblings',
          'employees.children',
          'employees.orgs'
        ].includes(`${column.TABLE_NAME}.${column.COLUMN_NAME}`) &&
        !HISTORICAL_JSON.has(`${column.TABLE_NAME}.${column.COLUMN_NAME}`) &&
        `${column.TABLE_NAME}.${column.COLUMN_NAME}` !== 'user_forms.form_data'
    )
    .map((column) => `${column.TABLE_NAME}.${column.COLUMN_NAME}`);
  const legacyEmployeeId = columns.get('employees.legacy_emp_no');
  if (
    legacyEmployeeId &&
    !['char', 'varchar', 'tinytext', 'text', 'mediumtext', 'longtext'].includes(
      legacyEmployeeId.DATA_TYPE
    )
  )
    unknownEmployeeColumns.push('employees.legacy_emp_no');
  return {
    columns,
    missing,
    unknownForeignKeys,
    unknownEmployeeColumns,
    unknownJsonColumns,
    attendanceForeignKey: attendanceForeignKey[0] || null
  };
}

function schemaPreparation(problems) {
  const columns = problems.columns;
  const employeeId = columns.get('employees.record_id');
  if (!employeeId?.CHARACTER_SET_NAME || !employeeId?.COLLATION_NAME) return [];
  const identityColumns = new Set(
    ID_COLUMNS.map(([table, column]) => `${table}.${column}`)
  );
  identityColumns.add('employees.emp_no');
  const ddl = [];
  if (
    columns.has('audit_logs.record_id') &&
    !columns.has('audit_logs.record_type')
  )
    ddl.push(
      "ALTER TABLE `audit_logs` ADD COLUMN `record_type` VARCHAR(16) NOT NULL DEFAULT 'OTHER' AFTER `record_id`"
    );
  for (const key of identityColumns) {
    const column = columns.get(key);
    if (!column) continue;
    const [table, name] = key.split('.');
    const nullable = column.IS_NULLABLE === 'YES' ? 'NULL' : 'NOT NULL';
    const defaultValue =
      column.COLUMN_DEFAULT === null || column.COLUMN_DEFAULT === undefined
        ? ''
        : ` DEFAULT '${String(column.COLUMN_DEFAULT).replaceAll("'", "''")}'`;
    if (
      column.DATA_TYPE !== 'varchar' ||
      !/^varchar\(191\)$/i.test(column.COLUMN_TYPE) ||
      column.CHARACTER_SET_NAME !== employeeId.CHARACTER_SET_NAME ||
      column.COLLATION_NAME !== employeeId.COLLATION_NAME
    ) {
      ddl.push(
        `ALTER TABLE ${quote(table)} MODIFY ${quote(name)} VARCHAR(191) CHARACTER SET ${employeeId.CHARACTER_SET_NAME} COLLATE ${employeeId.COLLATION_NAME} ${nullable}${defaultValue}`
      );
    }
  }
  const fk = problems.attendanceForeignKey;
  const linkedKeyChanges = ddl.some((statement) =>
    statement.startsWith('ALTER TABLE `employees` MODIFY `record_id`') ||
    statement.startsWith('ALTER TABLE `attendance_employee_links` MODIFY `employee_id`')
  );
  if (
    columns.has('employees.record_id') &&
    columns.has('attendance_employee_links.employee_id') &&
    (!fk || linkedKeyChanges || fk.UPDATE_RULE !== 'CASCADE')
  ) {
    if (fk)
      ddl.unshift(
        `ALTER TABLE ${quote(fk.TABLE_NAME)} DROP FOREIGN KEY ${quote(fk.CONSTRAINT_NAME)}`
      );
    const deleteRule = [
      'CASCADE',
      'RESTRICT',
      'SET NULL',
      'NO ACTION'
    ].includes(fk?.DELETE_RULE)
      ? fk.DELETE_RULE
      : 'RESTRICT';
    ddl.push(
      `ALTER TABLE ${quote(fk?.TABLE_NAME || KNOWN_FOREIGN_KEY[0])} ADD CONSTRAINT ${quote(fk?.CONSTRAINT_NAME || 'fk_attendance_employee')} FOREIGN KEY (${quote(fk?.COLUMN_NAME || KNOWN_FOREIGN_KEY[1])}) REFERENCES ${quote('employees')} (${quote('record_id')}) ON UPDATE CASCADE ON DELETE ${deleteRule}`
    );
  }
  return ddl;
}

async function getEmployeePlan(connection) {
  const [employees] = await connection.execute(
    'SELECT record_id, emp_no FROM employees ORDER BY record_id'
  );
  return { employees, ...planCanonicalEmployeeIds(employees) };
}

async function referenceCounts(connection, employees, mappings, available) {
  const validIds = new Set(employees.map((row) => referenceKey(row.record_id)));
  const canonicalIds = new Set(
    employees.map((row) => canonicalKey(row.emp_no)).filter(Boolean)
  );
  const mappingSources = new Set(
    mappings.map((row) => referenceKey(row.sourceId))
  );
  const result = {};
  const orphans = {};
  const fingerprint = [];
  for (const [table, column] of ID_COLUMNS.slice(1, -1)) {
    if (!available.has(`${table}.${column}`)) continue;
    const [rows] = await connection.execute(
      `SELECT ${quote(column)} AS ref, COUNT(*) AS total FROM ${quote(table)}
       WHERE ${quote(column)} IS NOT NULL AND ${quote(column)} <> ''
       GROUP BY ${quote(column)} ORDER BY ${quote(column)}`
    );
    result[`${table}.${column}`] = rows.reduce(
      (total, row) => total + Number(row.total),
      0
    );
    fingerprint.push([
      table,
      column,
      rows.map((row) => [row.ref, Number(row.total)])
    ]);
    const count = rows
      .filter(
        (row) =>
          !validIds.has(referenceKey(row.ref)) &&
          !canonicalIds.has(referenceKey(row.ref)) &&
          !mappingSources.has(referenceKey(row.ref))
      )
      .reduce((total, row) => total + Number(row.total), 0);
    if (count) orphans[`${table}.${column}`] = count;
  }
  if (available.has('user_forms.form_data')) {
    const [[assetOwners]] = await connection.execute(
      `SELECT COUNT(*) AS total FROM user_forms
       WHERE JSON_UNQUOTE(JSON_EXTRACT(form_data, '$._assetEmployeeId')) <> ''`
    );
    result['user_forms.form_data._assetEmployeeId'] = Number(assetOwners.total);
    const [assetValues] = await connection.execute(
      `SELECT JSON_UNQUOTE(JSON_EXTRACT(form_data, '$._assetEmployeeId')) AS ref,
              COUNT(*) AS total FROM user_forms
       WHERE JSON_UNQUOTE(JSON_EXTRACT(form_data, '$._assetEmployeeId')) IS NOT NULL
         AND JSON_UNQUOTE(JSON_EXTRACT(form_data, '$._assetEmployeeId')) <> ''
       GROUP BY JSON_UNQUOTE(JSON_EXTRACT(form_data, '$._assetEmployeeId'))
       ORDER BY ref`
    );
    fingerprint.push([
      'user_forms',
      'form_data._assetEmployeeId',
      assetValues.map((row) => [row.ref, Number(row.total)])
    ]);
    const assetOrphans = assetValues
      .filter(
        (row) =>
          !validIds.has(referenceKey(row.ref)) &&
          !canonicalIds.has(referenceKey(row.ref)) &&
          !mappingSources.has(referenceKey(row.ref))
      )
      .reduce((total, row) => total + Number(row.total), 0);
    if (assetOrphans)
      orphans['user_forms.form_data._assetEmployeeId'] = assetOrphans;
  }
  return { result, orphans, fingerprint };
}

async function legacyEmployeeIdCount(connection, employees, available) {
  if (!available.has('employees.legacy_emp_no')) return 0;
  const ids = employees
    .filter((employee) => normalizeEmployeeId(employee.emp_no))
    .map((employee) => employee.record_id);
  if (!ids.length) return 0;
  const marks = ids.map(() => '?').join(', ');
  const [[row]] = await connection.execute(
    `SELECT COUNT(*) AS total FROM employees WHERE record_id IN (${marks})
     AND legacy_emp_no IS NOT NULL AND TRIM(legacy_emp_no) <> ''`,
    ids
  );
  return Number(row.total);
}

async function auditProblems(connection, mappings, employees) {
  const knownActions = new Set(EMPLOYEE_AUDIT_ACTIONS);
  const ids = [...new Set(mappings.map((mapping) => mapping.sourceId))];
  let rows = [];
  if (ids.length) {
    const marks = ids.map(() => '?').join(', ');
    [rows] = await connection.execute(
      `SELECT record_id, action, record_type FROM audit_logs WHERE record_id IN (${marks})`,
      ids
    );
  }
  const auditIds = [
    ...new Set([...ids, ...mappings.map((mapping) => mapping.targetId)])
  ];
  let fingerprint = [];
  if (auditIds.length) {
    const marks = auditIds.map(() => '?').join(', ');
    const [fingerprintRows] = await connection.execute(
      `SELECT record_id, action, record_type, COUNT(*) AS total FROM audit_logs
       WHERE record_id IN (${marks}) GROUP BY record_id, action, record_type
       ORDER BY record_id, record_type, action`,
      auditIds
    );
    fingerprint = fingerprintRows.map((row) => [
      row.record_id,
      row.record_type,
      row.action,
      Number(row.total)
    ]);
  }
  const employeeIds = new Set([
    ...employees.map((employee) => referenceKey(employee.record_id)),
    ...employees.map((employee) => canonicalKey(employee.emp_no))
  ]);
  const actionMarks = EMPLOYEE_AUDIT_ACTIONS.map(() => '?').join(', ');
  const [historicalRows] = await connection.execute(
    `SELECT record_id, record_type, action, COUNT(*) AS total FROM audit_logs
     WHERE action IN (${actionMarks}) AND record_type IN ('EMPLOYEE', 'OTHER')
     GROUP BY record_id, record_type, action ORDER BY record_id, record_type, action`,
    EMPLOYEE_AUDIT_ACTIONS
  );
  fingerprint = fingerprint.concat(
    historicalRows.map((row) => [
      row.record_id,
      row.record_type,
      row.action,
      Number(row.total)
    ])
  );
  return {
    unresolved: rows.filter(
      (row) =>
        row.record_type !== 'EMPLOYEE' &&
        row.record_type !== 'FORM' &&
        !(row.record_type === 'OTHER' && knownActions.has(row.action))
    ).length,
    unmatchedHistorical: historicalRows
      .filter((row) => !employeeIds.has(referenceKey(row.record_id)))
      .reduce((total, row) => total + Number(row.total), 0),
    fingerprint
  };
}

async function preview(connection, database) {
  const [schema, employeePlan] = await Promise.all([
    inspectSchema(connection, database),
    getEmployeePlan(connection)
  ]);
  const problems = schemaProblems(schema);
  const employeeFingerprint = employeePlan.employees.map((employee) => [
    employee.record_id,
    normalizeEmployeeId(employee.emp_no)
  ]);
  const ddl = schemaPreparation(problems);
  const available = new Set(
    schema.columns.map((column) => `${column.TABLE_NAME}.${column.COLUMN_NAME}`)
  );
  const {
    result: references,
    orphans,
    fingerprint: referenceFingerprint
  } = await referenceCounts(
    connection,
    employeePlan.employees,
    employeePlan.mappings,
    available
  );
  const legacyEmployeeIdsToClear = await legacyEmployeeIdCount(
    connection,
    employeePlan.employees,
    available
  );
  const audit = available.has('audit_logs.record_type')
    ? await auditProblems(
        connection,
        employeePlan.mappings,
        employeePlan.employees
      )
    : { unresolved: 0, unmatchedHistorical: 0, fingerprint: [] };
  const auditReferencesNeedingReview = audit.unresolved;
  const issueCounts = {};
  for (const reason of Object.values(employeePlan.issues))
    issueCounts[reason] = (issueCounts[reason] || 0) + 1;
  const blockers = [
    ...problems.missing.map((item) => `schema_missing:${item}`),
    ...problems.unknownForeignKeys.map(() => 'unknown_employee_foreign_key'),
    ...problems.unknownEmployeeColumns.map(
      () => 'unknown_employee_reference_column'
    ),
    ...problems.unknownJsonColumns.map(() => 'unknown_employee_json_column'),
    ...(Object.keys(orphans).length ? ['orphan_employee_references'] : []),
    ...(auditReferencesNeedingReview ? ['ambiguous_audit_references'] : []),
    ...(Object.keys(employeePlan.issues).length
      ? ['employee_id_mapping_conflict']
      : [])
  ];
  const schemaFingerprint = schema.columns.map((column) => [
    column.TABLE_NAME,
    column.COLUMN_NAME,
    column.COLUMN_TYPE,
    column.IS_NULLABLE,
    column.CHARACTER_SET_NAME,
    column.COLLATION_NAME
  ]);
  const foreignKeyFingerprint = schema.foreignKeys.map((key) => [
    key.TABLE_NAME,
    key.COLUMN_NAME,
    key.CONSTRAINT_NAME,
    key.REFERENCED_TABLE_NAME,
    key.REFERENCED_COLUMN_NAME,
    key.UPDATE_RULE,
    key.DELETE_RULE
  ]);
  const ddlApproval = `PREPARE-${digest({ database, schemaFingerprint, foreignKeyFingerprint, ddl })}`;
  const applyApproval =
    ddl.length === 0 && blockers.length === 0
      ? digest({
          database,
          schemaFingerprint,
          foreignKeyFingerprint,
          employeeFingerprint,
          mappings: employeePlan.mappings,
          references,
          orphans,
          auditReferencesNeedingReview,
          unmatchedHistoricalAuditReferences: audit.unmatchedHistorical,
          legacyEmployeeIdsToClear,
          referenceFingerprint,
          auditFingerprint: audit.fingerprint
        })
      : null;
  return {
    database,
    employees: employeePlan.employees.length,
    toConvert: employeePlan.mappings.length,
    alreadyCanonical: employeePlan.employees.filter(
      (row) => String(row.record_id) === String(row.emp_no || '').trim()
    ).length,
    heldWithoutVerifiedId: employeePlan.held,
    mappingIssues: issueCounts,
    referenceRows: references,
    orphanReferences: orphans,
    auditReferencesNeedingReview,
    unmatchedHistoricalAuditReferences: audit.unmatchedHistorical,
    legacyEmployeeIdsToClear,
    unknownEmployeeForeignKeys: problems.unknownForeignKeys.length,
    unknownEmployeeReferenceColumns: problems.unknownEmployeeColumns.length,
    unknownEmployeeJsonColumns: problems.unknownJsonColumns.length,
    schemaReady: ddl.length === 0 && problems.missing.length === 0,
    schemaChangesRequired: ddl.length,
    schemaChanges: ddl,
    legacyEmployeeIdPresent: available.has('employees.legacy_emp_no'),
    legacyEmployeeIdNullable:
      problems.columns.get('employees.legacy_emp_no')?.IS_NULLABLE === 'YES',
    blockers: [...new Set(blockers)],
    schemaApproval: ddlApproval,
    applyApproval,
    mappings: employeePlan.mappings
  };
}

async function verifyDatabase(connection, intendedDatabase) {
  const [[row]] = await connection.execute('SELECT DATABASE() AS name');
  if (row?.name !== intendedDatabase)
    throw new Error('The connected database does not match --database.');
}

async function applySchema(connection, report, approval) {
  const current = await preview(connection, report.database);
  if (approval !== current.schemaApproval)
    throw new Error('Schema approval does not match the current preview.');
  if (
    current.unknownEmployeeForeignKeys ||
    current.unknownEmployeeReferenceColumns ||
    current.unknownEmployeeJsonColumns
  )
    throw new Error(
      'Review unknown employee references before preparing schema.'
    );
  for (const statement of current.schemaChanges)
    await connection.query(statement);
}

async function applyData(connection, report, approval) {
  if (!approval || approval !== report.applyApproval)
    throw new Error('Apply approval does not match a clean current preview.');
  if (report.blockers.length || !report.schemaReady)
    throw new Error(
      'Resolve preview blockers and prepare the schema before applying.'
    );
  let releaseLock;
  try {
    releaseLock = await acquireEmployeeIdentityLock(connection);
    return await inTransaction(connection, async () => {
      const current = await preview(connection, report.database);
      if (current.applyApproval !== approval)
        throw new Error(
          'Database data changed after preview; preview it again.'
        );
      const schema = await inspectSchema(connection, report.database);
      const availableReferences = new Set(
        schema.columns.map(
          (column) => `${column.TABLE_NAME}.${column.COLUMN_NAME}`
        )
      );
      await applyCanonicalEmployeeIdMappings(
        connection,
        current.mappings,
        availableReferences
      );
      if (current.legacyEmployeeIdPresent)
        await clearLegacyEmployeeNumbers(
          connection,
          current.legacyEmployeeIdNullable
        );
      if (current.legacyEmployeeIdPresent) {
        const [[remaining]] = await connection.execute(
          "SELECT COUNT(*) AS total FROM employees WHERE REPLACE(TRIM(emp_no), '-', '') <> '' AND legacy_emp_no IS NOT NULL AND TRIM(legacy_emp_no) <> ''"
        );
        if (Number(remaining.total))
          throw new Error('Legacy employee numbers remain after conversion.');
      }
      const [employees] = await connection.execute(
        'SELECT record_id, emp_no FROM employees'
      );
      for (const employee of employees)
        await typeEmployeeAuditReferences(connection, employee.record_id);
      if (employees.some((employee) => {
        const targetId = normalizeEmployeeId(employee.emp_no);
        return targetId && String(employee.record_id) !== targetId;
      }))
        throw new Error('Canonical employee identity verification failed.');
      const finalSchema = await inspectSchema(connection, report.database);
      const { orphans } = await referenceCounts(
        connection,
        employees,
        [],
        new Set(finalSchema.columns.map((column) => `${column.TABLE_NAME}.${column.COLUMN_NAME}`))
      );
      if (Object.keys(orphans).length)
        throw new Error('Employee reference verification failed after conversion.');
      return current.mappings.length;
    });
  } finally {
    await releaseLock?.();
  }
}

async function inTransaction(connection, work) {
  await connection.beginTransaction();
  try {
    const result = await work();
    await connection.commit();
    return result;
  } catch (error) {
    await connection.rollback();
    throw error;
  }
}

async function main(args = process.argv.slice(2)) {
  const options = parseArguments(args);
  require('dotenv').config();
  const { pool } = require('../server/db/database');
  const connection = await pool.getConnection();
  try {
    await verifyDatabase(connection, options.database);
    const report = await preview(connection, options.database);
    if (options.mode === 'preview') {
      const { mappings, ...safeReport } = report;
      process.stdout.write(`${JSON.stringify(safeReport, null, 2)}\n`);
      return;
    }
    if (options.mode === 'prepare') {
      await applySchema(connection, report, options.approval);
      process.stdout.write(
        'Schema preparation complete. Run a fresh preview before data apply.\n'
      );
      return;
    }
    const count = await applyData(connection, report, options.approval);
    const unresolved =
      report.heldWithoutVerifiedId + report.unmatchedHistoricalAuditReferences;
    process.stdout.write(
      unresolved
        ? `Converted ${count} employee identity records. ${report.heldWithoutVerifiedId} employees without verified IDs and ${report.unmatchedHistoricalAuditReferences} historical audit references remain held for review. Conversion is partial.\n`
        : `Converted ${count} employee identity records.\n`
    );
  } finally {
    connection.release();
    await pool.end();
  }
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(
      error.code
        ? `Migration stopped (${error.code}). Rerun the read-only preview before retrying.\n`
        : `${error.message}\n`
    );
    process.exitCode = 1;
  });
}

module.exports = {
  parseArguments,
  inspectSchema,
  schemaProblems,
  schemaPreparation,
  referenceCounts,
  auditProblems,
  preview,
  applySchema,
  applyData,
  inTransaction
};
