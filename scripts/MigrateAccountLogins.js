require('dotenv').config();

const crypto = require('node:crypto');
const {
  acquireEmployeeIdentityLock
} = require('../server/utils/EmployeeIdentityLock');
const { logAudit } = require('../server/services/AuditService');

const OPTIONAL_COLUMNS = new Set([
  'user_roles.login_email',
  'user_roles.employee_record_id',
  'account_requests.employee_record_id'
]);
const normalize = (value) => String(value ?? '').trim().toLowerCase();
const preferred = (employee) =>
  normalize(employee?.corp_email) || normalize(employee?.personal_email);
const emailValid = (value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
const digest = (value) =>
  crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const quote = (value) => `\`${String(value).replaceAll('`', '``')}\``;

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

function planAccountLogins(accounts, requests, employees) {
  const primaryMatches = new Map();
  const employeeById = new Map(
    employees.map((employee) => [String(employee.record_id), employee])
  );
  for (const employee of employees) {
    const key = normalize(employee.personal_email);
    if (key) primaryMatches.set(key, [...(primaryMatches.get(key) || []), employee]);
  }

  const issues = {};
  const countIssue = (reason) => (issues[reason] = (issues[reason] || 0) + 1);
  const findEmployee = (row, isAccount) => {
    if (row.employee_record_id) {
      const employee = employeeById.get(String(row.employee_record_id));
      if (!employee) countIssue('invalid_employee_link');
      return employee || null;
    }
    const matches = primaryMatches.get(normalize(row.email)) || [];
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) countIssue('ambiguous_primary_email');
    else if (isAccount && row.role === 'ADMIN' && Number(row.is_setup_admin))
      return null;
    else countIssue('no_primary_email_match');
    return null;
  };

  const accountLinks = accounts.map((account) => ({
    row: account,
    employee: findEmployee(account, true),
    currentLogin: normalize(account.login_email || account.email)
  }));
  const requestLinks = requests.map((request) => ({
    row: request,
    employee: findEmployee(request, false)
  }));
  for (const { employee } of accountLinks)
    if (employee?.record_status === 'Archived')
      countIssue('archived_employee_account');
  for (const { employee } of requestLinks)
    if (employee?.record_status === 'Archived')
      countIssue('archived_employee_request');
  const linkedAccounts = new Map();
  for (const item of accountLinks) {
    if (!item.employee) continue;
    const id = String(item.employee.record_id);
    linkedAccounts.set(id, (linkedAccounts.get(id) || 0) + 1);
  }
  if ([...linkedAccounts.values()].some((count) => count > 1))
    countIssue('multiple_accounts_for_employee');
  const requestCounts = new Map();
  for (const item of requestLinks) {
    if (!item.employee) continue;
    const id = String(item.employee.record_id);
    requestCounts.set(id, (requestCounts.get(id) || 0) + 1);
  }
  if ([...requestCounts.values()].some((count) => count > 1))
    countIssue('multiple_requests_for_employee');

  const reserved = [];
  for (const account of accounts) {
    reserved.push({ email: normalize(account.email), employeeId: account.employee_record_id || '', owner: account.email });
    if (account.login_email)
      reserved.push({ email: normalize(account.login_email), employeeId: account.employee_record_id || '', owner: account.email });
  }
  for (const request of requests)
    reserved.push({ email: normalize(request.email), employeeId: request.employee_record_id || '', owner: request.email });

  const accountTargets = new Map();
  for (const item of accountLinks) {
    if (!item.employee) continue;
    const target = preferred(item.employee);
    if (target) accountTargets.set(target, [...(accountTargets.get(target) || []), item]);
  }
  const requestTargets = new Map();
  for (const item of requestLinks) {
    if (!item.employee) continue;
    const target = preferred(item.employee);
    if (target) requestTargets.set(target, [...(requestTargets.get(target) || []), item]);
  }

  const accountActions = [];
  for (const item of accountLinks) {
    const { row, employee, currentLogin } = item;
    let targetLogin = currentLogin;
    let reason = '';
    if (employee) {
      const target = preferred(employee);
      if (!target || target.length > 191 || !emailValid(target))
        reason = 'invalid_preferred_email';
      else {
        const otherReserved = reserved.some(
          (entry) =>
            entry.email === target &&
            entry.owner !== row.email &&
            entry.employeeId !== String(employee.record_id)
        );
        const competingAccounts = (accountTargets.get(target) || []).filter(
          (candidate) => candidate !== item
        ).length;
        const competingRequests = (requestTargets.get(target) || []).some(
          (candidate) => String(candidate.employee?.record_id) !== String(employee.record_id)
        );
        if (otherReserved || competingAccounts || competingRequests)
          reason = 'preferred_email_conflict';
        else targetLogin = target;
      }
    } else if (!(row.role === 'ADMIN' && Number(row.is_setup_admin))) {
      reason = 'employee_link_unresolved';
    }
    if (!currentLogin || currentLogin.length > 191 || !emailValid(currentLogin))
      countIssue('invalid_current_login');
    if (reason) countIssue(reason);
    accountActions.push({
      email: row.email,
      employeeRecordId: employee?.record_id || null,
      loginEmail: targetLogin,
      changed:
        String(row.employee_record_id || '') !== String(employee?.record_id || '') ||
        normalize(targetLogin) !== normalize(row.login_email || row.email),
      held: Boolean(reason)
    });
  }
  const requestActions = requestLinks.map(({ row, employee }) => ({
    email: row.email,
    employeeRecordId: employee?.record_id || null
  }));

  const currentLogins = accounts.map((account) =>
    normalize(account.login_email || account.email)
  );
  if (new Set(currentLogins).size !== currentLogins.length)
    countIssue('duplicate_current_login');
  const blockers = Object.keys(issues).filter((reason) =>
    [
      'invalid_current_login',
      'duplicate_current_login',
      'invalid_employee_link',
      'multiple_accounts_for_employee',
      'multiple_requests_for_employee'
    ].includes(reason)
  );
  return { accountActions, requestActions, issues, blockers };
}

async function inspectSchema(connection, database) {
  const [columns] = await connection.execute(
    `SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE,
            CHARACTER_SET_NAME, COLLATION_NAME
     FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ?
       AND TABLE_NAME IN ('user_roles', 'account_requests')`,
    [database]
  );
  const [indexes] = await connection.execute(
    `SELECT TABLE_NAME, INDEX_NAME, COLUMN_NAME, NON_UNIQUE
     FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = ?
       AND TABLE_NAME IN ('user_roles', 'account_requests')
     ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX`,
    [database]
  );
  const columnMap = new Map(
    columns.map((column) => [
      `${column.TABLE_NAME}.${column.COLUMN_NAME}`,
      column
    ])
  );
  const grouped = new Map();
  for (const index of indexes) {
    const key = `${index.TABLE_NAME}.${index.INDEX_NAME}`;
    grouped.set(key, [...(grouped.get(key) || []), index]);
  }
  const uniqueColumns = new Set();
  for (const group of grouped.values())
    if (group.length === 1 && Number(group[0].NON_UNIQUE) === 0)
      uniqueColumns.add(`${group[0].TABLE_NAME}.${group[0].COLUMN_NAME}`);

  const incompatibleColumns = [];
  for (const key of [
    'user_roles.login_email',
    'user_roles.employee_record_id',
    'account_requests.employee_record_id'
  ]) {
    const column = columnMap.get(key);
    if (
      column &&
      (!/^varchar\(191\)$/i.test(column.COLUMN_TYPE) ||
        (key !== 'user_roles.login_email' && column.IS_NULLABLE !== 'YES'))
    )
      incompatibleColumns.push(key);
  }
  const incompatibleSet = new Set(incompatibleColumns);

  const schemaChanges = [];
  if (!columnMap.has('user_roles.login_email'))
    schemaChanges.push(
      'ALTER TABLE `user_roles` ADD COLUMN `login_email` VARCHAR(191) NULL AFTER `email`'
    );
  if (!columnMap.has('user_roles.employee_record_id'))
    schemaChanges.push(
      'ALTER TABLE `user_roles` ADD COLUMN `employee_record_id` VARCHAR(191) NULL AFTER `login_email`'
    );
  if (!columnMap.has('account_requests.employee_record_id'))
    schemaChanges.push(
      'ALTER TABLE `account_requests` ADD COLUMN `employee_record_id` VARCHAR(191) NULL AFTER `email`'
    );
  for (const [column, index] of [
    ['user_roles.login_email', 'uq_user_roles_login_email'],
    ['user_roles.employee_record_id', 'uq_user_roles_employee'],
    ['account_requests.employee_record_id', 'uq_account_request_employee']
  ])
    if (!uniqueColumns.has(column) && !incompatibleSet.has(column)) {
      const [table, name] = column.split('.');
      schemaChanges.push(
        `ALTER TABLE ${quote(table)} ADD UNIQUE KEY ${quote(index)} (${quote(name)})`
      );
    }

  const missingTables = ['user_roles', 'account_requests'].filter(
    (table) => !columns.some((column) => column.TABLE_NAME === table)
  );
  return {
    columns: columnMap,
    indexes,
    uniqueColumns,
    incompatibleColumns,
    schemaChanges,
    missingTables,
    schemaFingerprint: columns.map((column) => [
      column.TABLE_NAME,
      column.COLUMN_NAME,
      column.COLUMN_TYPE,
      column.IS_NULLABLE,
      column.CHARACTER_SET_NAME,
      column.COLLATION_NAME
    ])
  };
}

async function preview(connection, database) {
  const schema = await inspectSchema(connection, database);
  if (schema.missingTables.length)
    return {
      database,
      blockers: ['missing_account_tables'],
      schemaChangesRequired: 0,
      safeAccounts: 0,
      heldAccounts: 0,
      accountCount: 0,
      requestCount: 0,
      issues: { missing_account_tables: schema.missingTables.length },
      schemaApproval: null,
      applyApproval: null,
      accountActions: [],
      requestActions: []
    };

  const has = (key) => schema.columns.has(key);
  const accountsSql = `SELECT u.email,
      ${has('user_roles.login_email') ? 'u.login_email' : 'NULL'} AS login_email,
      ${has('user_roles.employee_record_id') ? 'u.employee_record_id' : 'NULL'} AS employee_record_id,
      u.role, u.is_setup_admin
    FROM user_roles u ORDER BY u.email`;
  const requestsSql = `SELECT r.email,
      ${has('account_requests.employee_record_id') ? 'r.employee_record_id' : 'NULL'} AS employee_record_id
    FROM account_requests r ORDER BY r.email`;
  const [accounts] = await connection.execute(accountsSql);
  const [requests] = await connection.execute(requestsSql);
  const [employees] = await connection.execute(
    'SELECT record_id, personal_email, corp_email, record_status FROM employees ORDER BY record_id'
  );
  const plan = planAccountLogins(accounts, requests, employees);
  if (schema.incompatibleColumns.length)
    plan.issues.incompatible_account_columns = schema.incompatibleColumns.length;
  const principalKeys = accounts.map((row) => normalize(row.email));
  const duplicatePrincipals =
    new Set(principalKeys).size !== principalKeys.length;
  if (duplicatePrincipals) plan.issues.duplicate_account_principal = 1;
  const blockers = [...new Set([
    ...plan.blockers,
    ...(duplicatePrincipals ? ['duplicate_account_principal'] : []),
    ...(schema.incompatibleColumns.length ? ['incompatible_account_columns'] : [])
  ])];
  const accountFingerprint = accounts.map((row) => [
    row.email,
    row.login_email,
    row.employee_record_id,
    row.role,
    Number(row.is_setup_admin)
  ]);
  const requestFingerprint = requests.map((row) => [
    row.email,
    row.employee_record_id
  ]);
  const employeeFingerprint = employees.map((row) => [
    row.record_id,
    normalize(row.personal_email),
    normalize(row.corp_email),
    row.record_status
  ]);
  const schemaApproval = `PREPARE-${digest({ database, schema: schema.schemaFingerprint, changes: schema.schemaChanges })}`;
  const schemaReady =
    schema.schemaChanges.length === 0 && schema.incompatibleColumns.length === 0;
  const applyApproval = schemaReady && !blockers.length
    ? digest({
        database,
        schema: schema.schemaFingerprint,
        accountFingerprint,
        requestFingerprint,
        employeeFingerprint,
        accountActions: plan.accountActions,
        requestActions: plan.requestActions,
        issues: plan.issues
      })
    : null;
  return {
    database,
    accountCount: accounts.length,
    requestCount: requests.length,
    safeAccounts: plan.accountActions.filter((item) => !item.held).length,
    heldAccounts: plan.accountActions.filter((item) => item.held).length,
    linksToApply:
      plan.accountActions.filter((item) => item.employeeRecordId).length +
      plan.requestActions.filter((item) => item.employeeRecordId).length,
    issues: plan.issues,
    blockers,
    schemaReady,
    schemaChangesRequired: schema.schemaChanges.length,
    schemaChanges: schema.schemaChanges,
    incompatibleColumns: schema.incompatibleColumns,
    schemaApproval,
    applyApproval,
    accountActions: plan.accountActions,
    requestActions: plan.requestActions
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
  if (current.blockers.length)
    throw new Error('Resolve account-link blockers before preparing the schema.');
  for (const statement of current.schemaChanges) await connection.query(statement);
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

async function applyData(connection, report, approval) {
  if (!approval || approval !== report.applyApproval)
    throw new Error('Apply approval does not match a clean current preview.');
  if (report.blockers.length || !report.schemaReady)
    throw new Error('Resolve blockers and prepare the schema before applying.');
  let releaseLock;
  try {
    releaseLock = await acquireEmployeeIdentityLock(connection);
    const current = await preview(connection, report.database);
    if (current.applyApproval !== approval)
      throw new Error('Database data changed after preview; preview it again.');
    await inTransaction(connection, async () => {
      for (const item of current.accountActions)
        await connection.execute(
          `UPDATE user_roles SET employee_record_id = ?, login_email = ?
           WHERE email = ?`,
          [item.employeeRecordId, item.loginEmail, item.email]
        );
      for (const item of current.accountActions)
        if (item.changed)
          await logAudit(
            'system',
            'ACCOUNT_LOGIN_MIGRATED',
            '',
            'Account login and employee link updated during approved migration.',
            connection
          );
      for (const item of current.requestActions)
        if (item.employeeRecordId)
          await connection.execute(
            'UPDATE account_requests SET employee_record_id = ? WHERE email = ?',
            [item.employeeRecordId, item.email]
          );
    });
    const [[missing]] = await connection.execute(
      "SELECT COUNT(*) AS total FROM user_roles WHERE login_email IS NULL OR TRIM(login_email) = ''"
    );
    if (Number(missing.total))
      throw new Error('Every account needs a stored login email before startup.');
    if (current.schemaReady) {
      const [columns] = await connection.execute(
        "SHOW COLUMNS FROM user_roles LIKE 'login_email'"
      );
      if (columns[0]?.Null === 'YES')
        await connection.query(
          'ALTER TABLE user_roles MODIFY login_email VARCHAR(191) NOT NULL'
        );
    }
    return current.accountActions.length;
  } finally {
    await releaseLock?.();
  }
}

async function main(args = process.argv.slice(2)) {
  const options = parseArguments(args);
  const { pool } = require('../server/db/database');
  const connection = await pool.getConnection();
  try {
    await verifyDatabase(connection, options.database);
    const report = await preview(connection, options.database);
    if (options.mode === 'preview') {
      const { accountActions, requestActions, schemaChanges, ...summary } = report;
      process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
      return;
    }
    if (options.mode === 'prepare') {
      await applySchema(connection, report, options.approval);
      process.stdout.write(
        'Schema prepared. Run a fresh preview before applying account links and login changes.\n'
      );
      return;
    }
    const count = await applyData(connection, report, options.approval);
    process.stdout.write(
      `Updated ${count} account login records. ${report.heldAccounts} account(s) remain on their current login pending correction.\n`
    );
  } finally {
    connection.release();
    await require('../server/db/database').pool.end();
  }
}

if (require.main === module)
  main().catch((error) => {
    process.stderr.write(
      error.code
        ? `Account login migration stopped (${error.code}). Rerun the read-only preview before retrying.\n`
        : `${error.message}\n`
    );
    process.exitCode = 1;
  });

module.exports = {
  parseArguments,
  planAccountLogins,
  inspectSchema,
  preview,
  applySchema,
  applyData,
  inTransaction
};
