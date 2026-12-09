const test = require('node:test');
const assert = require('node:assert/strict');
const { pool, migrateAccountRoles } = require('../server/db/database');
const {
  getCurrentUser,
  getSession,
  requirePerm
} = require('../server/middleware/Auth');
const { accountIdentityMock } = require('./helpers/AccountFixtures');
const { resolveAccountIdentity } = require('../server/utils/EmployeeIdentity');
const database = require('../server/db/database');
const { hashPassword } = require('../server/utils/Password');
const dashboard = require('../server/services/DashboardService');
const accounts = require('../server/services/AccountService');
const { getAuditLogs } = require('../server/services/AuditService');
const { getFormOptions } = require('../server/services/EmployeeService');
const announcements = require('../server/services/AnnouncementService');
const changelog = require('../server/services/ChangelogService');
const performance = require('../server/services/PerformanceService');
const tasks = require('../server/services/TaskService');
const configuration = require('../server/services/incident-management/WorkflowConfiguration');
const assets = require('../server/services/AssetService');
const inbox = require('../server/services/InboxService');

const privileged = [
  'admin.manage',
  'audit.read',
  'exec.view',
  'dash.view',
  'emp.read',
  'emp.write',
  'emp.export',
  'emp.archive',
  'report.run',
  'announcements.manage',
  'changelog.manage',
  'forms.review',
  'forms.view',
  'incidents.coc.manage'
];

test('pending account requests appear in Admin Inbox with independent read state and leave after resolution', async (t) => {
  const { req, account } = fixture(t, 'ADMIN');
  const identity = pool.execute.bind(pool);
  const seenBy = new Set();
  let pending = true;
  t.mock.method(pool, 'execute', async (sql, values) => {
    if (sql.includes('FROM account_requests r')) {
      assert.doesNotMatch(sql, /password_hash|r\.email/);
      assert.match(sql, /v\.user_email = \?/);
      assert.match(sql, /v\.item_type = 'ACCOUNT_REQUEST'/);
      return [
        pending
          ? [
              {
                id: 21,
                requested_at: '2026-12-09 10:00:00',
                applicant_name: 'Pending Employee',
                unseen: seenBy.has(values[0]) ? 0 : 1
              }
            ]
          : []
      ];
    }
    if (sql.startsWith('INSERT IGNORE INTO inbox_views')) {
      assert.match(sql, /'ACCOUNT_REQUEST'/);
      assert.deepEqual(values, [account.email, 21]);
      seenBy.add(values[0]);
      return [{ affectedRows: 1 }];
    }
    if (/FROM (hr_announcements|user_forms f|incident_notifications)/.test(sql))
      return [[]];
    return identity(sql, values);
  });

  const [item] = await inbox.getInbox(req);
  assert.equal(item.type, 'ACCOUNT_REQUEST');
  assert.equal(item.status, 'ACTION_REQUIRED');
  assert.equal(item.accountRequestId, 21);
  assert.equal(item.message, 'Pending Employee requested an account.');
  assert.equal(await inbox.getInboxNotificationCount(req), 1);
  await inbox.markInboxSeen(req);
  await inbox.markInboxSeen(req);
  assert.equal(await inbox.getInboxNotificationCount(req), 0);
  assert.equal((await inbox.getInbox(req))[0].status, 'ACTION_REQUIRED');

  account.email = 'second-admin@example.invalid';
  req.session.userEmail = account.email;
  assert.equal(await inbox.getInboxNotificationCount(req), 1);
  pending = false;
  assert.equal((await inbox.getInbox(req)).length, 0);
  assert.equal(await inbox.getInboxNotificationCount(req), 0);
});

for (const role of ['USER', 'OFFICER', 'HEAD', 'HR']) {
  test(`${role} Inbox never queries or returns account requests`, async (t) => {
    const { req } = fixture(t, role);
    const identity = pool.execute.bind(pool);
    t.mock.method(pool, 'execute', async (sql, values) => {
      assert.doesNotMatch(sql, /FROM account_requests/);
      if (
        /FROM (hr_announcements|user_forms f|incident_notifications)/.test(sql)
      )
        return [[]];
      return identity(sql, values);
    });
    assert.deepEqual(await inbox.getInbox(req), []);
    await inbox.markInboxSeen(req);
    assert.equal(await inbox.getInboxNotificationCount(req), 0);
  });
}

function fixture(t, role, extra = privileged.join(',')) {
  const account = {
    email: 'reviewer@example.com',
    employee_record_id: 'TEST-REVIEWER',
    role,
    active: 1,
    extra_perms: extra
  };
  const identity = accountIdentityMock(() => account);
  const denied = [];
  t.mock.method(pool, 'execute', async (sql, values) => {
    if (sql.startsWith('INSERT INTO audit_logs')) {
      denied.push(values);
      return [{ affectedRows: 1 }];
    }
    return identity(sql, values);
  });
  t.mock.method(pool, 'query', async (sql) => {
    throw new Error('Unauthorized business query reached: ' + sql);
  });
  t.mock.method(pool, 'getConnection', async () => {
    throw new Error('Unauthorized transaction reached');
  });
  return { account, denied, req: { session: { userEmail: account.email } } };
}

for (const role of ['USER', 'OFFICER', 'HEAD']) {
  test(`${role} cannot gain privileged permissions from residual extras`, async (t) => {
    const { req } = fixture(t, role);
    const user = await getCurrentUser(req);
    const permitted = [
      'changelog.read',
      ...(role === 'USER' ? [] : ['forms.review'])
    ];
    for (const permission of privileged) {
      assert.equal(
        user.perms.includes(permission),
        permitted.includes(permission),
        permission
      );
      if (!permitted.includes(permission))
        await assert.rejects(requirePerm(req, permission), { status: 403 });
    }
    for (const permission of [
      'employee.self',
      'forms.self',
      'announcements.read',
      'changelog.read',
      'inbox.read',
      'account.password'
    ])
      assert.ok(user.perms.includes(permission), permission);
    assert.deepEqual((await getSession(req)).perms, user.perms);
  });

  test(`${role} direct privileged service calls reject before business queries`, async (t) => {
    const { req, denied } = fixture(t, role);
    const operations = [
      () => dashboard.getFilterOptions(req),
      () => dashboard.getDashboard(req),
      () => dashboard.getExecutiveSummary(req),
      () => accounts.getAccountManagement(req),
      () => accounts.saveAccountChanges(req, {}),
      () => accounts.approveAccountRequest(req, 1),
      () => accounts.rejectAccountRequest(req, 1),
      () =>
        accounts.assignAccountHead(
          req,
          'staff@example.com',
          'head@example.com'
        ),
      () => accounts.listAssignableHeads(req),
      () => getAuditLogs(req),
      () => getFormOptions(req),
      () => assets.listEmployeeAssets(req),
      () => assets.getEmployeeAssets(req, 'EMP-000001'),
      () => announcements.createAnnouncement(req, 'Title', 'Message'),
      () => changelog.publish(req, 'Update'),
      () => announcements.listAnnouncementsForManagement(req),
      () => performance.getDashboard(req),
      () => tasks.assignees(req, 'FORM', 1),
      () => configuration.get(req),
      () => configuration.save(req, {})
    ];
    for (const operation of operations)
      await assert.rejects(operation(), { status: 403 });
    assert.equal(denied.length, operations.length);
    assert.ok(
      denied.every(
        ([email, action]) =>
          email === req.session.userEmail && action === 'ACCESS_DENIED'
      )
    );
  });
}

test('employee filters reproduce the residual emp.read access path', async (t) => {
  const { req } = fixture(t, 'USER', 'emp.read');
  let reads = 0;
  t.mock.method(pool, 'query', async () => {
    reads++;
    return [[{ list_name: 'Department_List', value: 'Sample Department' }]];
  });
  await assert.rejects(dashboard.getFilterOptions(req), { status: 403 });
  assert.equal(reads, 0);
});

for (const role of ['HR', 'ADMIN']) {
  test(`${role} retains authorized employee and role-specific access`, async (t) => {
    const { req } = fixture(t, role);
    const common = [
      'employee.self',
      'emp.read',
      'emp.write',
      'emp.export',
      'emp.archive',
      'report.run',
      'announcements.manage',
      'announcements.read',
      'changelog.read',
      'inbox.read',
      'account.password'
    ];
    const allowed =
      role === 'HR'
        ? [
            ...common,
            'dash.view',
            'forms.self',
            'forms.review',
            'incidents.coc.manage'
          ]
        : [
            ...common,
            'admin.manage',
            'audit.read',
            'exec.view',
            'forms.view',
            'forms.self',
            'changelog.manage'
          ];
    for (const permission of allowed)
      assert.equal((await requirePerm(req, permission)).role, role);
    const forbidden =
      role === 'HR'
        ? ['admin.manage', 'audit.read', 'exec.view', 'forms.view', 'changelog.manage']
        : ['dash.view', 'forms.review', 'incidents.coc.manage'];
    for (const permission of forbidden)
      await assert.rejects(requirePerm(req, permission), { status: 403 });

    t.mock.method(pool, 'query', async () => [[]]);
    assert.deepEqual((await dashboard.getFilterOptions(req)).department, []);
    assert.ok(await getFormOptions(req));
    if (role === 'HR') {
      assert.ok((await dashboard.getDashboard(req)).kpis);
      await assert.rejects(accounts.getAccountManagement(req), { status: 403 });
      await assert.rejects(getAuditLogs(req), { status: 403 });
    } else {
      assert.ok((await dashboard.getExecutiveSummary(req)).current.kpis);
      assert.deepEqual(
        (await accounts.getAccountManagement(req)).accounts.admins,
        []
      );
      t.mock.method(pool, 'execute', async (sql, values) =>
        sql.includes('FROM audit_logs')
          ? [[]]
          : accountIdentityMock(() => ({
              email: req.session.userEmail,
              employee_record_id: 'TEST-REVIEWER',
              role,
              active: 1
            }))(sql, values)
      );
      assert.deepEqual(await getAuditLogs(req), []);
    }
  });
}

test('employee.self cannot be granted to a role outside its named role grants', async (t) => {
  const { req } = fixture(t, 'UNKNOWN', 'employee.self');
  const user = await getCurrentUser(req);
  assert.equal(user.perms.includes('employee.self'), false);
  await assert.rejects(requirePerm(req, 'employee.self'), { status: 403 });
});

test('employee audit references use current EmployeeID while other record references stay intact', async (t) => {
  const { req, account } = fixture(t, 'ADMIN', '');
  const identity = accountIdentityMock(() => account);
  t.mock.method(pool, 'execute', async (sql, values) => {
    if (!sql.includes('FROM audit_logs')) return identity(sql, values);
    return [
      [
        { record_id: '00123456', record_type: 'EMPLOYEE', employee_id: '00123456', action: 'VIEW_SENSITIVE' },
        { record_id: '0212345', record_type: 'EMPLOYEE', employee_id: '02-12345', action: 'ARCHIVE' },
        { record_id: 'HOLD-3', record_type: 'EMPLOYEE', employee_id: '', action: 'UPDATE' },
        { record_id: 'HOLD-4', record_type: 'EMPLOYEE', employee_id: null, action: 'UPDATE' },
        { record_id: 'IR-2026-00001', record_type: 'OTHER', action: 'READ' },
        { record_id: '2', record_type: 'FORM', action: 'FORM_SUBMITTED' },
        { record_id: '', record_type: 'OTHER', action: 'LOGIN' }
      ]
    ];
  });
  const rows = await getAuditLogs(req, 300, { allRows: true });
  assert.deepEqual(
    rows.map((row) => row[3]),
    ['00123456', '0212345', '', '', 'IR-2026-00001', '2', '']
  );
});

test('archived accounts lose existing sessions while only setup ADMIN may have no employee', async (t) => {
  const { account, req } = fixture(t, 'ADMIN', '');
  account.archived = true;
  assert.equal(await getCurrentUser(req), null);

  account.is_setup_admin = 1;
  account.noEmployee = true;
  account.employee_record_id = null;
  assert.equal((await getCurrentUser(req)).role, 'ADMIN');

  account.noEmployee = false;
  account.archived = true;
  account.employee_record_id = 'TEST-REVIEWER';
  assert.equal(await getCurrentUser(req), null);

  account.is_setup_admin = 0;
  account.noEmployee = true;
  account.employee_record_id = null;
  assert.equal(await getCurrentUser(req), null);
});

test('login route rejects an archived setup ADMIN but permits setup ADMIN with no employee', async (t) => {
  const originalInitialize = database.initializeDatabase;
  const originalExecute = database.pool.execute;
  const originalSecret = process.env.SESSION_SECRET;
  const state = { account: null, employee: null };
  database.initializeDatabase = () => new Promise(() => {});
  database.pool.execute = async (sql, values = []) => {
    if (sql.includes('FROM user_roles'))
      return state.account?.login_email === values[0] ? [[state.account]] : [[]];
    if (sql.includes('FROM employees'))
      return [state.employee ? [state.employee] : []];
    throw new Error('Unexpected login query: ' + sql);
  };
  process.env.SESSION_SECRET = 'authorization-route-test-secret-123456';
  t.after(() => {
    database.initializeDatabase = originalInitialize;
    database.pool.execute = originalExecute;
    if (originalSecret === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = originalSecret;
  });

  const { app } = require('../server/server');
  const login = app._router.stack
    .find((layer) => layer.route?.path === '/api/login')
    .route.stack[0].handle;
  const account = {
    email: 'setup-admin@example.invalid',
    login_email: 'setup-admin@example.invalid',
    employee_record_id: 'TEST-SETUP-ADMIN',
    full_name: 'Setup Admin',
    role: 'ADMIN',
    active: 1,
    password_hash: hashPassword('correct horse battery staple'),
    is_setup_admin: 1,
    extra_perms: '',
    is_hr_head: 0
  };
  const callLogin = async (email = account.login_email) => {
    const req = {
      body: { email, password: 'correct horse battery staple' },
      session: { regenerate: (callback) => callback() }
    };
    let status = 200;
    let body;
    const res = {
      status(code) { status = code; return this; },
      json(value) { body = value; return value; }
    };
    await login(req, res, (error) => { throw error; });
    return { status, body };
  };

  state.account = account;
  state.employee = { record_id: 'EMP-ARCHIVED', record_status: 'Archived' };
  assert.equal((await callLogin()).status, 403);

  state.employee = null;
  const setupLogin = await callLogin();
  assert.equal(setupLogin.status, 200);
  assert.equal(setupLogin.body.role, 'ADMIN');
  assert.equal(setupLogin.body.employee_id, null);

  state.account = {
    ...account,
    email: 'primary@example.invalid',
    login_email: 'corporate@example.invalid',
    employee_record_id: 'EMP-CORP',
    role: 'USER',
    is_setup_admin: 0
  };
  state.employee = { record_id: 'EMP-CORP', record_status: 'Active' };
  assert.equal((await callLogin('primary@example.invalid')).status, 401);
  assert.equal((await callLogin('corporate@example.invalid')).status, 200);

  state.employee.record_status = 'Archived';
  assert.equal((await callLogin('corporate@example.invalid')).status, 403);
  assert.equal((await callLogin('primary@example.invalid')).status, 401);
});

test('non-privileged extras survive while retired permissions remain ignored', async (t) => {
  const { req } = fixture(
    t,
    'HR',
    'announcements.read,forms.head-review,emp.sensitive'
  );
  const user = await getCurrentUser(req);
  assert.ok(user.perms.includes('announcements.read'));
  assert.ok(!user.perms.includes('forms.head-review'));
  assert.ok(!user.perms.includes('emp.sensitive'));
});

test('authorization follows current account role, not client-supplied roles or prior grants', async (t) => {
  const { req, account } = fixture(t, 'ADMIN');
  req.body = { role: 'ADMIN', perms: privileged };
  req.session.role = 'ADMIN';
  assert.equal((await requirePerm(req, 'admin.manage')).role, 'ADMIN');
  account.role = 'USER';
  await assert.rejects(requirePerm(req, 'admin.manage'), { status: 403 });
  account.role = 'UNKNOWN';
  await assert.rejects(requirePerm(req, 'admin.manage'), { status: 403 });
  account.active = 0;
  await assert.rejects(requirePerm(req, 'inbox.read'), { status: 401 });
  await assert.rejects(requirePerm({ session: {} }, 'admin.manage'), {
    status: 401
  });
});

test('startup migrates stored and pending account roles to canonical names idempotently', async () => {
  const legacyRoles = [
    'STAFF', 'USER', 'MANAGER', 'EXECUTIVE', 'SUPERVISOR', 'OFFICER',
    'HR_STAFF', 'HR_ADMIN', 'SYSTEM_ADMIN', 'HEAD', 'HR', 'ADMIN', 'UNKNOWN'
  ];
  const expected = [
    'USER', 'USER', 'USER', 'USER', 'OFFICER', 'OFFICER',
    'HR', 'ADMIN', 'ADMIN', 'HEAD', 'HR', 'ADMIN', 'UNKNOWN'
  ];
  const state = {
    user_roles: legacyRoles.map((role, index) => ({
      role,
      active: index % 2,
      password_hash: 'synthetic-hash',
      saved_signature: 'synthetic-signature'
    })),
    account_requests: legacyRoles.map((assigned_role) => ({ assigned_role }))
  };
  const before = structuredClone(state);
  let assignedRoleDefault = 'STAFF';
  let changed = 0;
  const db = {
    query: async (sql) => {
      if (sql.startsWith('SHOW COLUMNS'))
        return [[{ Field: 'assigned_role', Default: assignedRoleDefault }]];
      if (sql.startsWith('ALTER TABLE account_requests')) {
        assignedRoleDefault = 'USER';
        return [{ affectedRows: 0 }];
      }
      assert.fail('Unexpected migration schema query: ' + sql);
    },
    getConnection: async () => ({
      beginTransaction: async () => {},
      commit: async () => {},
      rollback: async () => assert.fail('Migration unexpectedly rolled back'),
      release() {},
      execute: async (sql) => {
        const match = /^UPDATE (user_roles|account_requests) SET (role|assigned_role) = '([^']+)' WHERE \2 (?:= '([^']+)'|IN \(([^)]+)\))$/.exec(sql);
        assert.ok(match, 'Unexpected role migration query: ' + sql);
        const [, table, field, destination, single, list] = match;
        const sources = single
          ? [single]
          : [...list.matchAll(/'([^']+)'/g)].map((item) => item[1]);
        for (const row of state[table])
          if (sources.includes(row[field])) {
            row[field] = destination;
            changed++;
          }
        return [{ affectedRows: changed }];
      }
    })
  };

  await migrateAccountRoles(db);
  assert.deepEqual(state.user_roles.map((row) => row.role), expected);
  assert.deepEqual(state.account_requests.map((row) => row.assigned_role), expected);
  assert.equal(assignedRoleDefault, 'USER');
  assert.deepEqual(
    state.user_roles.map(({ active, password_hash, saved_signature }) => ({
      active, password_hash, saved_signature
    })),
    before.user_roles.map(({ active, password_hash, saved_signature }) => ({
      active, password_hash, saved_signature
    }))
  );

  const migrated = structuredClone(state);
  changed = 0;
  await migrateAccountRoles(db);
  assert.deepEqual(state, migrated);
  assert.equal(changed, 0);
});
