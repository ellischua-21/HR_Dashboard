const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseArguments,
  planAccountLogins,
  inspectSchema
} = require('../scripts/MigrateAccountLogins');
const { assertAccountLoginSchemaReady } = require('../server/db/database');
const {
  ensureStartupIdentityReady
} = require('../server/db/StartupIdentityMigration');

function readinessDatabase(compositeLoginIndex = false) {
  return {
    execute: async (sql) => {
      if (sql.includes('information_schema.TABLES')) return [[{ total: 2 }]];
      if (sql.includes('information_schema.COLUMNS'))
        return [
          [
            {
              TABLE_NAME: 'user_roles',
              COLUMN_NAME: 'login_email',
              IS_NULLABLE: 'NO'
            },
            {
              TABLE_NAME: 'user_roles',
              COLUMN_NAME: 'employee_record_id',
              IS_NULLABLE: 'YES'
            },
            {
              TABLE_NAME: 'account_requests',
              COLUMN_NAME: 'employee_record_id',
              IS_NULLABLE: 'YES'
            }
          ]
        ];
      const indexes = [
        ['user_roles', 'PRIMARY', 'email'],
        ['user_roles', 'uq_login', 'login_email'],
        ['user_roles', 'uq_employee', 'employee_record_id'],
        ['account_requests', 'PRIMARY', 'id'],
        ['account_requests', 'uq_employee', 'employee_record_id']
      ];
      if (compositeLoginIndex)
        indexes.push(['user_roles', 'uq_login', 'email']);
      return [
        indexes.map(([TABLE_NAME, INDEX_NAME, COLUMN_NAME]) => ({
          TABLE_NAME,
          COLUMN_NAME,
          NON_UNIQUE: 0,
          ...(sql.includes('INDEX_NAME') ? { INDEX_NAME } : {})
        }))
      ];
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

test('already migrated startup skips identity previews and writes', async () => {
  await ensureStartupIdentityReady(readinessDatabase());
});

function startupMigration(t) {
  const employeeIds = require('../scripts/MigrateCanonicalEmployeeIds');
  const accountLogins = require('../scripts/MigrateAccountLogins');
  const events = [];
  const state = {
    ready: false,
    canonical: false,
    blockers: [],
    accountBlockers: []
  };
  const connection = {
    execute: async (sql) => {
      if (sql.includes('GET_LOCK')) {
        events.push('lock');
        return [[{ acquired: 1 }]];
      }
      if (sql.includes('RELEASE_LOCK')) {
        events.push('unlock');
        return [[{ released: 1 }]];
      }
      assert.equal(sql, 'SELECT DATABASE() AS name');
      return [[{ name: 'isolated_fixture' }]];
    },
    release: () => events.push('release'),
    destroy: () => events.push('destroy')
  };
  const db = { getConnection: async () => connection };
  t.mock.method(
    require('../server/db/database'),
    'assertAccountLoginSchemaReady',
    async () => {
      if (!state.ready)
        throw Object.assign(new Error('Migration required'), {
          code: 'ACCOUNT_LOGIN_MIGRATION_REQUIRED'
        });
    }
  );
  t.mock.method(console, 'log', () => {});
  t.mock.method(employeeIds, 'preview', async (received, database) => {
    assert.equal(received, connection);
    assert.equal(database, 'isolated_fixture');
    events.push('employee-preview');
    return {
      database,
      blockers: state.blockers,
      schemaApproval: 'employee-schema',
      applyApproval: 'employee-data',
      schemaReady: true,
      toConvert: state.canonical ? 0 : 2,
      heldWithoutVerifiedId: 1
    };
  });
  for (const [method, approval, event] of [
    ['applySchema', 'employee-schema', 'employee-schema'],
    ['applyData', 'employee-data', 'employee-data']
  ])
    t.mock.method(employeeIds, method, async (received, report, value) => {
      assert.equal(received, connection);
      assert.equal(value, approval);
      events.push(event);
      if (method === 'applyData') state.canonical = true;
      return 2;
    });
  t.mock.method(accountLogins, 'preview', async (received, database) => {
    assert.equal(received, connection);
    assert.equal(database, 'isolated_fixture');
    events.push('account-preview');
    return {
      database,
      blockers: state.accountBlockers,
      schemaApproval: 'account-schema',
      applyApproval: 'account-data',
      heldAccounts: 1
    };
  });
  for (const [method, approval, event] of [
    ['applySchema', 'account-schema', 'account-schema'],
    ['applyData', 'account-data', 'account-data']
  ])
    t.mock.method(accountLogins, method, async (received, report, value) => {
      assert.equal(received, connection);
      assert.equal(value, approval);
      assert.ok(state.canonical);
      events.push(event);
      if (method === 'applyData') state.ready = true;
    });
  return { db, state, events, employeeIds };
}

test('startup migrates EmployeeIDs before account logins and skips the next restart', async (t) => {
  const { db, events } = startupMigration(t);
  await ensureStartupIdentityReady(db);
  assert.deepEqual(events, [
    'lock',
    'employee-preview',
    'account-preview',
    'employee-schema',
    'employee-preview',
    'employee-data',
    'employee-preview',
    'account-preview',
    'account-schema',
    'account-preview',
    'account-data',
    'unlock',
    'release'
  ]);
  const completed = [...events];
  await ensureStartupIdentityReady(db);
  assert.deepEqual(events, completed);
});

test('startup refuses unsafe employee and account conflicts before schema or data writes', async (t) => {
  const { db, state, events } = startupMigration(t);
  state.blockers = ['employee_id_mapping_conflict'];
  await assert.rejects(
    ensureStartupIdentityReady(db),
    /employee_id_mapping_conflict/
  );
  assert.deepEqual(events, ['lock', 'employee-preview', 'unlock', 'release']);
  events.length = 0;
  state.blockers = [];
  state.accountBlockers = ['duplicate_current_login'];
  await assert.rejects(
    ensureStartupIdentityReady(db),
    /duplicate_current_login/
  );
  assert.deepEqual(events, [
    'lock',
    'employee-preview',
    'account-preview',
    'unlock',
    'release'
  ]);
});

test('startup releases the identity lock after failure and can resume on the next restart', async (t) => {
  const { db, state, events, employeeIds } = startupMigration(t);
  const applySchema = employeeIds.applySchema;
  t.mock.method(employeeIds, 'applySchema', async () => {
    throw new Error('Interrupted DDL');
  });
  await assert.rejects(ensureStartupIdentityReady(db), /Interrupted DDL/);
  assert.deepEqual(events.slice(-2), ['unlock', 'release']);
  assert.equal(state.canonical, false);
  t.mock.method(employeeIds, 'applySchema', applySchema);
  await ensureStartupIdentityReady(db);
  assert.equal(state.ready, true);
});

test('startup propagates database outages instead of treating them as migration requests', async () => {
  const outage = Object.assign(new Error('Database unavailable'), {
    code: 'ECONNREFUSED'
  });
  await assert.rejects(
    ensureStartupIdentityReady({
      execute: async () => {
        throw outage;
      }
    }),
    (error) => error === outage
  );
});

test('startup can restore the known attendance foreign key after interrupted schema preparation', async (t) => {
  const { db, state, employeeIds } = startupMigration(t);
  state.blockers = [
    'schema_missing:attendance_employee_links.employee_id foreign key'
  ];
  const applySchema = employeeIds.applySchema;
  t.mock.method(employeeIds, 'applySchema', async (...args) => {
    await applySchema(...args);
    state.blockers = [];
  });
  await ensureStartupIdentityReady(db);
  assert.equal(state.ready, true);
});

test('startup verifies employee conversion before writing account logins', async (t) => {
  const { db, employeeIds, events } = startupMigration(t);
  t.mock.method(employeeIds, 'applyData', async () => 0);
  await assert.rejects(ensureStartupIdentityReady(db), /verification failed/);
  assert.ok(!events.includes('account-schema'));
  assert.deepEqual(events.slice(-2), ['unlock', 'release']);
});

test('a startup waiting for the identity lock skips migration when another startup finishes first', async (t) => {
  const { db, events } = startupMigration(t);
  let checks = 0;
  t.mock.method(
    require('../server/db/database'),
    'assertAccountLoginSchemaReady',
    async () => {
      if (++checks === 1)
        throw Object.assign(new Error('Migration required'), {
          code: 'ACCOUNT_LOGIN_MIGRATION_REQUIRED'
        });
    }
  );
  await ensureStartupIdentityReady(db);
  assert.deepEqual(events, ['lock', 'unlock', 'release']);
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
    {
      TABLE_NAME: 'user_roles',
      COLUMN_NAME: 'login_email',
      COLUMN_TYPE: 'text',
      IS_NULLABLE: 'YES'
    },
    {
      TABLE_NAME: 'user_roles',
      COLUMN_NAME: 'employee_record_id',
      COLUMN_TYPE: 'varchar(191)',
      IS_NULLABLE: 'YES'
    },
    {
      TABLE_NAME: 'account_requests',
      COLUMN_NAME: 'employee_record_id',
      COLUMN_TYPE: 'varchar(191)',
      IS_NULLABLE: 'YES'
    }
  ];
  const schema = await inspectSchema(
    {
      execute: async (sql) =>
        sql.includes('information_schema.COLUMNS') ? [columns] : [[]]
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
