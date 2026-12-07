const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseArguments,
  planAccountLogins,
  inspectSchema
} = require('../scripts/MigrateAccountLogins');
const { assertAccountLoginSchemaReady } = require('../server/db/database');

function readinessDatabase(compositeLoginIndex = false) {
  return {
    execute: async (sql) => {
      if (sql.includes('information_schema.TABLES')) return [[{ total: 2 }]];
      if (sql.includes('information_schema.COLUMNS'))
        return [[
          { TABLE_NAME: 'user_roles', COLUMN_NAME: 'login_email', IS_NULLABLE: 'NO' },
          { TABLE_NAME: 'user_roles', COLUMN_NAME: 'employee_record_id', IS_NULLABLE: 'YES' },
          { TABLE_NAME: 'account_requests', COLUMN_NAME: 'employee_record_id', IS_NULLABLE: 'YES' }
        ]];
      const indexes = [
        ['user_roles', 'PRIMARY', 'email'],
        ['user_roles', 'uq_login', 'login_email'],
        ['user_roles', 'uq_employee', 'employee_record_id'],
        ['account_requests', 'PRIMARY', 'id'],
        ['account_requests', 'uq_employee', 'employee_record_id']
      ];
      if (compositeLoginIndex) indexes.push(['user_roles', 'uq_login', 'email']);
      return [indexes.map(([TABLE_NAME, INDEX_NAME, COLUMN_NAME]) => ({
        TABLE_NAME,
        COLUMN_NAME,
        NON_UNIQUE: 0,
        ...(sql.includes('INDEX_NAME') ? { INDEX_NAME } : {})
      }))];
    }
  };
}

test('startup accepts prepared login indexes alongside existing primary keys', async () => {
  await assertAccountLoginSchemaReady(readinessDatabase());
});

test('startup still rejects a composite index that does not make login email unique', async () => {
  await assert.rejects(
    assertAccountLoginSchemaReady(readinessDatabase(true)),
    /Account login migration is incomplete/
  );
});

test('account login migration requires an explicit database and reviewed apply value', () => {
  assert.throws(() => parseArguments([]), /--database/);
  assert.throws(
    () => parseArguments(['--apply', '--database', 'hr_dashboard']),
    /approval value/
  );
  assert.deepEqual(
    parseArguments([
      '--apply',
      '--database',
      'hr_dashboard',
      '--approval',
      'reviewed'
    ]),
    { mode: 'apply', database: 'hr_dashboard', approval: 'reviewed' }
  );
});

test('preferred corporate email switches safely and keeps the principal stable', () => {
  const plan = planAccountLogins(
    [
      {
        email: 'person@example.com',
        login_email: null,
        employee_record_id: null,
        role: 'USER'
      }
    ],
    [],
    [
      {
        record_id: '0123',
        personal_email: 'person@example.com',
        corp_email: 'person@company.com'
      }
    ]
  );
  assert.equal(plan.accountActions[0].email, 'person@example.com');
  assert.equal(plan.accountActions[0].employeeRecordId, '0123');
  assert.equal(plan.accountActions[0].loginEmail, 'person@company.com');
  assert.equal(plan.accountActions[0].held, false);
  assert.deepEqual(plan.blockers, []);
});

test('primary email remains the fallback and self-reservation does not hold it', () => {
  const plan = planAccountLogins(
    [{ email: 'person@example.com', role: 'USER' }],
    [],
    [
      {
        record_id: '0123',
        personal_email: 'person@example.com',
        corp_email: ''
      }
    ]
  );
  assert.equal(plan.accountActions[0].loginEmail, 'person@example.com');
  assert.equal(plan.accountActions[0].held, false);
});

test('a preferred email reserved by another account is held on the current login', () => {
  const plan = planAccountLogins(
    [
      { email: 'first@example.com', role: 'USER' },
      { email: 'second@example.com', role: 'USER' }
    ],
    [],
    [
      {
        record_id: '1',
        personal_email: 'first@example.com',
        corp_email: 'second@example.com'
      },
      {
        record_id: '2',
        personal_email: 'second@example.com',
        corp_email: 'other@company.com'
      }
    ]
  );
  assert.equal(plan.accountActions[0].loginEmail, 'first@example.com');
  assert.equal(plan.accountActions[0].held, true);
  assert.equal(plan.accountActions[1].loginEmail, 'other@company.com');
  assert.equal(plan.accountActions[1].held, false);
  assert.equal(plan.issues.preferred_email_conflict, 1);
});

test('only the existing setup ADMIN can remain unlinked', () => {
  const plan = planAccountLogins(
    [
      {
        email: 'setup@example.com',
        role: 'ADMIN',
        is_setup_admin: 1
      },
      { email: 'unlinked@example.com', role: 'USER' }
    ],
    [],
    []
  );
  assert.equal(plan.accountActions[0].held, false);
  assert.equal(plan.accountActions[1].held, true);
  assert.equal(plan.issues.no_primary_email_match, 1);
});

test('migration preview counts archived linked identities without enabling them', () => {
  const plan = planAccountLogins(
    [
      {
        email: 'person@example.com',
        login_email: 'person@example.com',
        employee_record_id: '0123',
        role: 'USER'
      }
    ],
    [],
    [
      {
        record_id: '0123',
        personal_email: 'person@example.com',
        corp_email: '',
        record_status: 'Archived'
      }
    ]
  );
  assert.equal(plan.issues.archived_employee_account, 1);
  assert.equal(plan.accountActions[0].held, false);
});

test('migration refuses an existing account-link column wider than the safe key size', async () => {
  const columns = [
    { TABLE_NAME: 'user_roles', COLUMN_NAME: 'login_email', COLUMN_TYPE: 'text', IS_NULLABLE: 'YES' },
    { TABLE_NAME: 'user_roles', COLUMN_NAME: 'employee_record_id', COLUMN_TYPE: 'varchar(191)', IS_NULLABLE: 'YES' },
    { TABLE_NAME: 'account_requests', COLUMN_NAME: 'employee_record_id', COLUMN_TYPE: 'varchar(191)', IS_NULLABLE: 'YES' }
  ];
  const schema = await inspectSchema(
    {
      execute: async (sql) =>
        sql.includes('information_schema.COLUMNS')
          ? [columns]
          : [[]]
    },
    'hr_dashboard'
  );
  assert.deepEqual(schema.incompatibleColumns, ['user_roles.login_email']);
  assert.ok(
    !schema.schemaChanges.some((statement) =>
      statement.includes('uq_user_roles_login_email')
    )
  );
});
