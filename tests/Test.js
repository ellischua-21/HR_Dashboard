const test = require('node:test');
const assert = require('node:assert/strict');
const { accountIdentityMock } = require('./helpers/AccountFixtures');
const {
  sanitize,
  normalizeEmployeeId,
  employeeIdKey,
  validateEmployee,
  cleanField,
  fullName,
  isValidDate
} = require('../server/utils/Validation');
const { EMP_FIELDS } = require('../server/config/EmployeeSchema');

test('EmployeeID values use the same dashless format as attendance', () => {
  assert.equal(normalizeEmployeeId(' 02-12345 '), '0212345');
  assert.equal(employeeIdKey('02-12345'), employeeIdKey('0212345'));
  assert.equal(
    cleanField(EMP_FIELDS.find(([key]) => key === 'emp_no'), '02-12345'),
    '0212345'
  );
});
const {
  ACCOUNT_ROLE_MAP,
  ROLE_PERMS
} = require('../server/config/Permissions');
const { hashPassword, verifyPassword } = require('../server/utils/Password');
const {
  validateHeadAssignment,
  requestAccount,
  reassignOrRejectPendingHrForms
} = require('../server/services/AccountService');
const { normalizeAuditFilters } = require('../server/services/AuditService');
const {
  normalizeAnnouncementText
} = require('../server/services/AnnouncementService');
const {
  validateLeaveForm,
  validateUserForm,
  validateApprovalSignature,
  formatSerialNumber,
  currentSerialYear,
  canEditForm,
  updateMyForm
} = require('../server/services/FormService');
const { buildReviewScope } = require('../server/services/FormReviewScope');
const { initializeTaskSchema } = require('../server/db/TaskSchema');
const FORM_TEMPLATES = require('../shared/FormTemplates');
const FormStatus = require('../shared/FormStatus');

test('form status labels use consistent title case and review-stage wording', () => {
  assert.equal(FormStatus.titleCase('REJECTED'), 'Rejected');
  assert.equal(FormStatus.titleCase('ACTION_REQUIRED'), 'Action Required');
  assert.equal(
    FormStatus.formatFormStatus('PENDING', 'HEAD', 'USER'),
    'Pending Officer Signature'
  );
  assert.equal(
    FormStatus.formatFormStatus('PENDING', 'HEAD', 'OFFICER'),
    'Pending Officer Signature'
  );
  assert.equal(
    FormStatus.formatFormStatus('PENDING', 'HEAD'),
    'Pending Head Signature'
  );
  assert.equal(
    FormStatus.formatFormStatus('PENDING', 'HR'),
    'Pending HR/Admin Review'
  );
});

test('review lists and summaries share role-specific visibility and pending scopes', () => {
  const hrScope = buildReviewScope(
    { role: 'HR', email: 'hr@example.com' },
    'HR'
  );
  assert.match(hrScope.whereSql, /review_stage = 'HR'/);
  assert.match(hrScope.whereSql, /user_email <> \?/);
  assert.match(hrScope.pendingSql, /status = 'PENDING'/);
  assert.deepEqual(hrScope.whereValues, ['hr@example.com']);
  assert.deepEqual(hrScope.pendingValues, hrScope.whereValues);

  const headScope = buildReviewScope(
    { role: 'HEAD', email: 'head@example.com' },
    'ALL'
  );
  assert.match(headScope.whereSql, /head_reviewer_email = \?/);
  assert.match(
    headScope.whereSql,
    /JSON_EXTRACT\(f\.form_data, '\$\._workflow\.submitterRole'\)/
  );
  assert.match(headScope.whereSql, /IN \('USER', 'OFFICER', 'HEAD'\)/);
  const supervisorScope = buildReviewScope(
    { role: 'OFFICER', email: 'supervisor@example.com' },
    'ALL'
  );
  assert.match(
    supervisorScope.whereSql,
    /JSON_EXTRACT\(f\.form_data, '\$\._workflow\.submitterRole'\)/
  );
  assert.match(supervisorScope.whereSql, /IN \('USER', 'OFFICER'\)/);
  assert.deepEqual(supervisorScope.whereValues, [
    'supervisor@example.com',
    'supervisor@example.com'
  ]);
  assert.match(headScope.pendingSql, /review_stage = 'HEAD'/);
  assert.deepEqual(headScope.whereValues, [
    'head@example.com',
    'head@example.com'
  ]);

  const hrHeadScope = buildReviewScope(
    {
      role: 'HR',
      is_hr_head: true,
      email: 'hrhead@example.com',
      perms: ['forms.review']
    },
    'ALL'
  );
  assert.match(
    hrHeadScope.whereSql,
    /JSON_EXTRACT\(f\.form_data, '\$\._workflow\.submitterRole'\)/
  );
  assert.match(hrHeadScope.whereSql, /IN \('HR'\)/);
  assert.match(hrHeadScope.whereSql, /review_stage = 'HR'/);
  assert.match(hrHeadScope.pendingSql, /review_stage = 'HEAD'/);
  assert.match(hrHeadScope.pendingSql, /review_stage = 'HR'/);
  // Head HR sees HR submissions without needing an explicit assignment.
  assert.deepEqual(hrHeadScope.whereValues, [
    'hrhead@example.com',
    'hrhead@example.com',
    'hrhead@example.com',
    'hrhead@example.com'
  ]);
  assert.deepEqual(hrHeadScope.pendingValues, hrHeadScope.whereValues);
});

test('Admin review lists, totals, and Inbox exclude employees no longer reporting to that Admin', () => {
  const admin = {
    role: 'ADMIN',
    email: 'admin@example.com',
    perms: ['forms.view']
  };
  for (const stage of ['ALL', 'HEAD', 'HR']) {
    const scope = buildReviewScope(admin, stage);
    for (const [sql, values] of [
      [scope.whereSql, scope.whereValues],
      [scope.pendingSql, scope.pendingValues]
    ]) {
      assert.match(sql, /reporting_account\.email = f\.user_email/);
      assert.match(sql, /reporting_account\.assigned_head_email/);
      assert.match(sql, /reporting_account\.secondary_head_email/);
      assert.match(sql, /f\.user_email <> \?/);
      assert.equal((sql.match(/\?/g) || []).length, values.length);
      assert.ok(values.every((value) => value === admin.email));
    }
  }

  const hrScope = buildReviewScope(
    { role: 'HR', email: 'hr@example.com', perms: ['forms.review'] },
    'HR'
  );
  assert.doesNotMatch(hrScope.whereSql, /reporting_account/);
});

test('changing Head HR reassigns pending HR forms or blocks removing the reviewer', async () => {
  const calls = [];
  const connection = {
    execute: async (sql, values) => {
      calls.push({ sql, values });
      return [{ affectedRows: 2 }, []];
    }
  };
  await reassignOrRejectPendingHrForms(
    connection,
    'old-head@example.com',
    'new-head@example.com',
    'Pending forms need another Head HR.'
  );
  assert.match(calls[0].sql, /SET f\.head_reviewer_email = \?/);
  assert.match(calls[0].sql, /f\.status = 'PENDING'/);
  assert.match(
    calls[0].sql,
    /JSON_EXTRACT\(f\.form_data, '\$\._workflow\.policy'\)/
  );
  assert.deepEqual(calls[0].values, [
    'new-head@example.com',
    'old-head@example.com'
  ]);

  const pendingConnection = {
    execute: async (sql) => {
      assert.match(
        sql,
        /JSON_EXTRACT\(f\.form_data, '\$\._workflow\.policy'\)/
      );
      return [[{ total: 1 }], []];
    }
  };
  await assert.rejects(
    reassignOrRejectPendingHrForms(
      pendingConnection,
      'old-head@example.com',
      null,
      'Pending forms need another Head HR.'
    ),
    (error) =>
      error.status === 409 &&
      error.message === 'Pending forms need another Head HR.'
  );
});

test('task restart seeding leaves ADMIN assigned reviews unowned and seeds only eligible HR executive reviews', async () => {
  let formSeed;
  const db = {
    query: async (sql) =>
      sql.startsWith('SHOW TABLES')
        ? [[]]
        : sql.startsWith('SHOW INDEX')
          ? [[{ Key_name: 'existing' }]]
          : [[], []],
    execute: async (sql) => {
      if (sql.includes('SELECT t.id,t.resource_id FROM hr_tasks')) return [[]];
      if (sql.includes("SELECT 'FORM', f.id")) formSeed = sql;
      return [{ affectedRows: 0 }];
    }
  };
  await initializeTaskSchema(db);
  assert.match(formSeed, /'ADMIN_ASSIGNED', 'HR_HEAD_EXECUTIVE'/);
  const eligibility = formSeed.slice(formSeed.indexOf('WHERE f.status'));
  assert.doesNotMatch(eligibility, /ADMIN_ASSIGNED/);
  assert.match(eligibility, /HR_HEAD_EXECUTIVE/);
  assert.match(eligibility, /reviewer\.role = 'HR' AND reviewer\.active = 1/);
  assert.match(eligibility, /record_status, 'Active'\) = 'Archived'/);
});

test('sanitization removes markup and neutralizes formula input', () => {
  assert.equal(sanitize('<b>hello</b>'), 'bhello/b');
  assert.equal(sanitize('=1+1'), "'=1+1");
});

test('required fields and lookup values are validated', () => {
  const lists = { Company_List: ['Company A'] };
  const missing = validateEmployee({}, lists);
  assert.ok(
    !missing.some((error) => error.startsWith('EmployeeID is required'))
  );
  assert.ok(missing.includes('Company Name is required'));
  const invalid = validateEmployee({ company: 'Unknown' }, lists);
  assert.ok(invalid.includes('Company Name has an invalid value'));
  assert.ok(missing.includes('Birthday is required'));
});

test('date validation rejects malformed and impossible dates', () => {
  assert.equal(isValidDate('2024-02-29'), true);
  assert.equal(isValidDate('2025-02-29'), false);
  assert.equal(isValidDate('2025-2-09'), false);
});

test('structured employee fields are allowlisted and bounded', () => {
  const field = EMP_FIELDS.find((item) => item[0] === 'siblings');
  assert.equal(
    cleanField(field, [{ name: 'A', other: 'ignored' }]),
    '[{"name":"A","address":"","contact":"","occupation":""}]'
  );
});

test('employee display name uses the original surname-first format', () => {
  assert.equal(
    fullName({ last_name: 'Rivera', first_name: 'Alex', middle_name: 'M' }),
    'Rivera, Alex M'
  );
  assert.equal(
    EMP_FIELDS.some((field) => field[0] === 'nexus_email'),
    false
  );
  assert.equal(
    EMP_FIELDS.find((field) => field[0] === 'personal_email')[1],
    'Primary Email'
  );
  assert.equal(
    EMP_FIELDS.some((field) => field[0] === 'email'),
    false
  );
  assert.equal(
    EMP_FIELDS.find((field) => field[0] === 'corp_email')[1],
    'Corporate Email'
  );
});

test('requested account roles map to the intended permission profiles', () => {
  assert.equal(requestAccount, undefined);
  assert.equal(ACCOUNT_ROLE_MAP.USER, 'USER');
  assert.deepEqual(ROLE_PERMS.USER, [
    'employee.self',
    'forms.self',
    'announcements.read',
    'changelog.read',
    'inbox.read',
    'account.password'
  ]);
  assert.deepEqual(ROLE_PERMS.HEAD, [
    'employee.self',
    'forms.self',
    'forms.review',
    'announcements.read',
    'changelog.read',
    'inbox.read',
    'account.password'
  ]);
  assert.ok(ROLE_PERMS.USER.includes('forms.self'));
  assert.ok(
    Object.values(ROLE_PERMS).every(
      (perms) => !perms.includes('forms.head-review')
    )
  );
  assert.equal(ROLE_PERMS.MANAGER, undefined);
  assert.equal(ROLE_PERMS.EXECUTIVE, undefined);
  assert.ok(!ROLE_PERMS.USER.includes('dash.view'));
  assert.ok(!ROLE_PERMS.USER.includes('emp.read'));
  assert.ok(ROLE_PERMS.HR.includes('forms.review'));
  assert.ok(ROLE_PERMS.HR.includes('emp.write'));
  assert.ok(ROLE_PERMS.ADMIN.includes('emp.write'));
  Object.values(ROLE_PERMS).forEach((permissions) =>
    assert.ok(permissions.includes('account.password'))
  );
  assert.equal(ACCOUNT_ROLE_MAP.HR, 'HR');
  assert.equal(ACCOUNT_ROLE_MAP.ADMIN, 'ADMIN');
  assert.ok(ROLE_PERMS.ADMIN.includes('admin.manage'));
  assert.ok(ROLE_PERMS.ADMIN.includes('announcements.manage'));
  assert.ok(ROLE_PERMS.ADMIN.includes('changelog.manage'));
  assert.ok(ROLE_PERMS.ADMIN.includes('changelog.read'));
  assert.ok(ROLE_PERMS.ADMIN.includes('inbox.read'));
  assert.ok(ROLE_PERMS.HR.includes('announcements.manage'));
  assert.ok(ROLE_PERMS.HR.includes('changelog.read'));
  assert.ok(ROLE_PERMS.HR.includes('inbox.read'));
  assert.ok(!ROLE_PERMS.HR.includes('admin.manage'));
  assert.ok(ROLE_PERMS.HEAD.includes('forms.review'));
  assert.deepEqual(ROLE_PERMS.OFFICER, ROLE_PERMS.HEAD);
  assert.equal(ACCOUNT_ROLE_MAP.OFFICER, 'OFFICER');
});

test('USER and OFFICER accounts can report to their allowed reviewer roles', () => {
  const accounts = [
    { email: 'staff@example.com', role: 'USER', active: 1 },
    { email: 'supervisor@example.com', role: 'OFFICER', active: 1 },
    { email: 'head@example.com', role: 'HEAD', active: 1 },
    { email: 'admin@example.com', role: 'ADMIN', active: 1 },
    { email: 'hr@example.com', role: 'HR', active: 1 },
    { email: 'inactive@example.com', role: 'OFFICER', active: 0 }
  ];
  assert.deepEqual(
    validateHeadAssignment(
      'staff@example.com',
      'USER',
      'supervisor@example.com',
      accounts
    ),
    { headEmail: 'supervisor@example.com' }
  );
  assert.deepEqual(
    validateHeadAssignment(
      'supervisor@example.com',
      'OFFICER',
      'head@example.com',
      accounts
    ),
    { headEmail: 'head@example.com' }
  );
  assert.deepEqual(
    validateHeadAssignment(
      'staff@example.com',
      'USER',
      'head@example.com',
      accounts
    ),
    { headEmail: 'head@example.com' }
  );
  assert.match(
    validateHeadAssignment(
      'staff@example.com',
      'USER',
      'hr@example.com',
      accounts
    ).error,
    /Choose an active OFFICER, HEAD, ADMIN account/
  );
  assert.match(
    validateHeadAssignment(
      'staff@example.com',
      'USER',
      'inactive@example.com',
      accounts
    ).error,
    /active OFFICER/
  );
  assert.match(
    validateHeadAssignment(
      'supervisor@example.com',
      'OFFICER',
      'supervisor@example.com',
      accounts
    ).error,
    /itself/
  );
  assert.match(
    validateHeadAssignment('supervisor@example.com', 'OFFICER', '', accounts)
      .error,
    /Assign a reviewer/
  );
  assert.match(
    validateHeadAssignment(
      'head@example.com',
      'HEAD',
      'staff@example.com',
      accounts
    ).error,
    /Choose an active HEAD, ADMIN account/
  );
});

test('form review enforces reviewer role and assigned account', async (t) => {
  const { pool } = require('../server/db/database');
  const { reviewUserForm } = require('../server/services/FormService');
  let reviewerRole = 'OFFICER';
  let submitterRole = 'USER';
  let assignedEmail = 'reviewer@example.com';
  t.mock.method(
    pool,
    'execute',
    accountIdentityMock(() => ({
      email: 'reviewer@example.com',
      role: reviewerRole,
      active: 1,
      extra_perms: ''
    }))
  );
  t.mock.method(pool, 'getConnection', async () => {
    const form = {
      id: 1,
      control_no: 'TEST-1',
      status: 'PENDING',
      review_stage: 'HEAD',
      head_reviewer_email: assignedEmail,
      user_email: 'submitter@example.com',
      submitter_role: submitterRole,
      template_key: 'leave-2026',
      form_data: '{}'
    };
    return {
      beginTransaction: async () => {},
      commit: async () => {},
      rollback: async () => {},
      release() {},
      execute: async (sql, values) => {
        if (sql.startsWith('SELECT template_key, user_email FROM user_forms WHERE id = ?'))
          return [[{ template_key: form.template_key, user_email: form.user_email }]];
        if (sql.includes('SELECT e.record_id FROM user_roles u JOIN employees e'))
          return [[{ record_id: 'TEST-SUBMITTER' }]];
        if (sql.startsWith('SELECT template_key FROM user_forms'))
          return [[{ template_key: form.template_key }]];
        // FormService locks this row; TaskService reads it again after review.
        if (sql.includes('FROM user_forms f')) {
          assert.deepEqual(values, [1]);
          return [[{ ...form }]];
        }
        if (sql.includes('UPDATE user_forms SET status = ?')) {
          assert.equal(values.at(-1), 1);
          form.status = values[0];
          return [{ affectedRows: 1 }];
        }
        if (sql.includes('INSERT INTO audit_logs'))
          return [{ affectedRows: 1 }];
        throw new Error('Unexpected form review query: ' + sql);
      }
    };
  });
  const req = { session: { userEmail: 'reviewer@example.com' } };
  assert.equal(
    (await reviewUserForm(req, 1, 'REJECTED', 'Reason')).status,
    'REJECTED'
  );
  reviewerRole = 'HEAD';
  assert.equal(
    (await reviewUserForm(req, 1, 'REJECTED', 'Reason')).status,
    'REJECTED'
  );
  submitterRole = 'OFFICER';
  assert.equal(
    (await reviewUserForm(req, 1, 'REJECTED', 'Reason')).status,
    'REJECTED'
  );
  reviewerRole = 'HR';
  await assert.rejects(reviewUserForm(req, 1, 'REJECTED', 'Reason'), {
    status: 403
  });
  submitterRole = 'USER';
  assignedEmail = 'other@example.com';
  await assert.rejects(reviewUserForm(req, 1, 'REJECTED', 'Reason'), {
    status: 403
  });
});

test('leave requests validate required dates, leave type, duration, and pay type', () => {
  const valid = {
    position: 'Staff',
    department: 'Operations',
    employeeNo: '00042',
    leaveType: 'Vacation Leave (VL)',
    dateFrom: '2026-11-02',
    dateTo: '2026-11-03',
    days: '2',
    reason: 'Family matter',
    payType: 'WITH_PAY',
    signature: 'data:image/png;base64,iVBORw0KGgo='
  };
  assert.deepEqual(validateLeaveForm(valid), []);
  assert.deepEqual(validateLeaveForm({ ...valid, employeeNo: '' }), [
    'Your EmployeeID is not set. Contact HR before submitting this form.'
  ]);
  assert.ok(
    validateLeaveForm({ ...valid, signature: '' }).includes(
      'Add your signature before submitting.'
    )
  );
  assert.ok(
    validateLeaveForm({ ...valid, dateFrom: '2026-11-04' }).includes(
      'Duration row 1 ends before it starts.'
    )
  );
  assert.ok(
    validateLeaveForm({ ...valid, days: '0' }).some((message) =>
      message.startsWith('Duration row 1 days must be positive')
    )
  );
  assert.ok(
    validateLeaveForm({ ...valid, leaveType: 'Unsupported' }).includes(
      'Choose a valid leave type.'
    )
  );
});

test('all supplied non-leave form templates accept valid field data', () => {
  const values = {
    text: 'Operations',
    textarea: 'Business requirement',
    date: '2026-10-19',
    time: '09:00',
    'datetime-local': '2026-10-19T09:00',
    number: '1'
  };
  const templates = FORM_TEMPLATES.filter(
    (template) => template.key !== 'leave-2026'
  );
  assert.equal(templates.length, 7);
  templates.forEach((template) => {
    const data = Object.fromEntries(
      template.fields.map((field) => [
        field.name,
        field.type === 'checkbox'
          ? true
          : field.type === 'number'
            ? String(field.min)
            : values[field.type]
      ])
    );
    if (template.key === 'ot-slip') data.timeTo = '09:15';
    for (const field of template.fields.filter(
      (item) => item.type === 'time-records'
    )) {
      data[field.name] = [
        Object.fromEntries(
          field.columns.map((column) => [
            column.name,
            column.type === 'number'
              ? String(column.min ?? 1)
              : values[column.type] || ''
          ])
        )
      ];
    }
    for (const field of template.fields.filter(
      (item) => item.type === 'asset-selection'
    ))
      data[field.name] = [{ formId: 1, rowIndex: 0 }];
    data.signature = 'data:image/png;base64,iVBORw0KGgo=';
    const result = validateUserForm(template.key, data);
    assert.deepEqual(result.errors, [], template.title);
    assert.equal(Object.hasOwn(result.data, 'unrecognizedField'), false);
  });
});

test('Returns validation accepts only unique source references and requires both declarations', () => {
  const valid = {
    name: 'Alex Employee',
    department: 'Operations',
    returnDate: '2026-12-03',
    propertyRecords: [{ formId: 12, rowIndex: 0, returnRemarks: 'Accessories complete' }],
    confirmation: true,
    undamagedAcknowledgment: true,
    signature: 'data:image/png;base64,iVBORw0KGgo='
  };
  const result = validateUserForm('nexus-returns', valid);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.data.propertyRecords, valid.propertyRecords);

  const blankRemarks = validateUserForm('nexus-returns', {
    ...valid, propertyRecords: [{ formId: 12, rowIndex: 0 }]
  });
  assert.deepEqual(blankRemarks.errors, []);
  assert.equal(blankRemarks.data.propertyRecords[0].returnRemarks, '');
  const sanitizedRemarks = validateUserForm('nexus-returns', {
    ...valid, propertyRecords: [{ formId: 12, rowIndex: 0, returnRemarks: '<b>Returned</b>' }]
  });
  assert.equal(sanitizedRemarks.data.propertyRecords[0].returnRemarks, 'bReturned/b');
  for (const returnRemarks of ['x'.repeat(501), { text: 'Invalid' }]) {
    const invalid = validateUserForm('nexus-returns', {
      ...valid, propertyRecords: [{ formId: 12, rowIndex: 0, returnRemarks }]
    });
    assert.ok(invalid.errors.includes('Return remarks must be text of 500 characters or fewer.'));
  }

  const forgedSnapshot = validateUserForm('nexus-returns', {
    ...valid,
    propertyRecords: [
      { formId: 12, rowIndex: 0, tagNumber: 'CLIENT-SUPPLIED' }
    ]
  });
  assert.ok(forgedSnapshot.errors.includes('Choose valid, unique company assets to return.'));
  const duplicateReference = validateUserForm('nexus-returns', {
    ...valid,
    propertyRecords: [
      { formId: 12, rowIndex: 0 },
      { formId: 12, rowIndex: 0 }
    ]
  });
  assert.ok(duplicateReference.errors.includes('Choose valid, unique company assets to return.'));
  const missingDeclarations = validateUserForm('nexus-returns', {
    ...valid,
    confirmation: false,
    undamagedAcknowledgment: false
  });
  assert.equal(missingDeclarations.errors.length, 2);
});

test('serial numbers use configurable form prefixes and sequence widths', () => {
  const leave = FORM_TEMPLATES.find(
    (template) => template.key === 'leave-2026'
  );
  const overtime = FORM_TEMPLATES.find(
    (template) => template.key === 'ot-slip'
  );
  const travel = FORM_TEMPLATES.find(
    (template) => template.key === 'official-business-trip'
  );
  assert.equal(formatSerialNumber(leave, 2026, 1), 'LEAVE-2026-000001');
  assert.equal(formatSerialNumber(overtime, 2026, 1), 'OT-2026-000001');
  assert.equal(formatSerialNumber(travel, 2026, 12), 'TRV-2026-000012');
  assert.equal(
    formatSerialNumber(
      { ...leave, prefix: 'CUSTOM', sequenceWidth: 4 },
      2027,
      12
    ),
    'CUSTOM-2027-0012'
  );
  assert.equal(
    new Set(FORM_TEMPLATES.map((template) => template.prefix)).size,
    FORM_TEMPLATES.length
  );
});

test('serial number year follows the Manila calendar year at New Year', () => {
  assert.equal(currentSerialYear(new Date('2026-12-31T15:59:59.000Z')), 2026);
  assert.equal(currentSerialYear(new Date('2026-12-31T16:00:00.000Z')), 2027);
  const authorityToDeduct = FORM_TEMPLATES.find(
    (template) => template.key === 'authority-to-deduct'
  );
  assert.equal(
    formatSerialNumber(
      authorityToDeduct,
      currentSerialYear(new Date('2026-12-31T16:00:00.000Z')),
      1
    ),
    'ATD-2027-000001'
  );
});

test('USER, HEAD, and HR can edit forms pending with an assigned Head', () => {
  const pendingForHead = {
    status: 'PENDING',
    review_stage: 'HEAD',
    head_reviewer_email: 'head@example.com'
  };
  assert.equal(canEditForm('USER', pendingForHead), true);
  assert.equal(canEditForm('HEAD', pendingForHead), true);
  assert.equal(canEditForm('HR', pendingForHead), true);
  assert.equal(
    canEditForm('USER', { ...pendingForHead, review_stage: 'HR' }),
    false
  );
  assert.equal(
    canEditForm('USER', { ...pendingForHead, status: 'REJECTED' }),
    false
  );
  assert.equal(
    canEditForm('USER', { ...pendingForHead, status: 'APPROVED' }),
    false
  );
  assert.equal(
    canEditForm('HEAD', { ...pendingForHead, head_reviewer_email: null }),
    false
  );
});

test('audit log filters validate time range and exact user email', () => {
  assert.deepEqual(
    normalizeAuditFilters({
      from: '2026-10-22T09:30',
      to: '2026-10-22T10:45',
      user: 'Admin@example.com'
    }),
    {
      where: 'WHERE event_time >= ? AND event_time <= ? AND user_email = ?',
      values: [
        '2026-10-22 09:30:00',
        '2026-10-22 10:45:59',
        'admin@example.com'
      ]
    }
  );
  assert.deepEqual(normalizeAuditFilters({}), { where: '', values: [] });
  assert.throws(() => normalizeAuditFilters({ from: '2026-02-30T09:30' }), {
    status: 400
  });
  assert.throws(
    () =>
      normalizeAuditFilters({
        from: '2026-10-22T10:00',
        to: '2026-10-22T09:59'
      }),
    { status: 400 }
  );
  assert.throws(() => normalizeAuditFilters({ user: 'not-an-email' }), {
    status: 400
  });
});

test('announcement text is required, bounded, and stripped of HTML delimiters', () => {
  assert.equal(
    normalizeAnnouncementText('  <Update>  ', 'title', 160),
    'Update'
  );
  assert.throws(() => normalizeAnnouncementText(' ', 'title', 160), {
    status: 400
  });
  assert.throws(
    () => normalizeAnnouncementText('x'.repeat(161), 'title', 160),
    { status: 400 }
  );
});

test('user forms require a bounded PNG electronic signature', () => {
  const valid = {
    name: 'Alex Employee',
    employeeNo: 'E-1001',
    department: 'Operations',
    date: '2026-10-19',
    particulars: 'Replacement uniform deduction',
    amount: '10',
    employeeAcknowledgment: true,
    signature: 'data:image/png;base64,iVBORw0KGgo='
  };
  assert.deepEqual(validateUserForm('authority-to-deduct', valid).errors, []);
  assert.ok(
    validateUserForm('authority-to-deduct', {
      ...valid,
      employeeAcknowledgment: false
    }).errors.some((message) => message.includes('must be acknowledged'))
  );
  assert.ok(
    validateUserForm('authority-to-deduct', {
      ...valid,
      signature: 'data:image/svg+xml;base64,PHN2Zz4='
    }).errors.includes('Add your signature before submitting.')
  );
  assert.ok(
    validateUserForm('authority-to-deduct', {
      ...valid,
      signature: `data:image/png;base64,iVBORw0KGgo${'A'.repeat(200000)}`
    }).errors.includes('Add your signature before submitting.')
  );
});

test('accountability forms reject duplicate Tag # values after case and outside-space normalization', () => {
  const form = {
    name: 'Alex Employee',
    department: 'Operations',
    date: '2026-12-01',
    propertyAcknowledgment: true,
    propertyRecords: [
      { particulars: 'Laptop', quantity: 1, tagNumber: ' 0000123 ' },
      { particulars: 'Dock', quantity: 1, tagNumber: '0000123' },
      { particulars: 'Unnumbered item', quantity: 2, tagNumber: '' }
    ],
    signature: 'data:image/png;base64,iVBORw0KGgo='
  };
  const duplicate = validateUserForm('nexus-accountability', form);
  assert.ok(
    duplicate.errors.some((message) => message.includes('Tag # must be unique'))
  );
  const distinct = validateUserForm('nexus-accountability', {
    ...form,
    propertyRecords: [
      { ...form.propertyRecords[0], tagNumber: '0000123' },
      { ...form.propertyRecords[1], tagNumber: '0000124' },
      { ...form.propertyRecords[2], quantity: 1, tagNumber: '0000125' }
    ]
  });
  assert.deepEqual(distinct.errors, []);
  const singleItem = validateUserForm('nexus-accountability', {
    ...form,
    propertyRecords: [{ particulars: 'Mouse', tagNumber: 'MOUSE-1' }]
  });
  assert.deepEqual(singleItem.errors, []);
  assert.equal(singleItem.data.propertyRecords[0].quantity, 1);
  const missingTag = validateUserForm('nexus-accountability', {
    ...form,
    propertyRecords: [{ particulars: 'Mouse', quantity: 1, tagNumber: '' }]
  });
  assert.ok(missingTag.errors.includes('Row 1: Tag # is required.'));
  const multipleItems = validateUserForm('nexus-accountability', {
    ...form,
    propertyRecords: [
      { particulars: 'Chair set', quantity: 2, tagNumber: 'CHAIR-1' }
    ]
  });
  assert.deepEqual(multipleItems.errors, []);
  assert.equal(multipleItems.data.propertyRecords[0].quantity, 2);
});

test('Head and HR/Admin approvals require a valid electronic signature', () => {
  assert.throws(() => validateApprovalSignature(false, 'APPROVED', ''), {
    message: 'Add your signature before approving this form.',
    status: 400
  });
  assert.throws(() => validateApprovalSignature(true, 'APPROVED', ''), {
    message: 'Add your signature before forwarding this form.',
    status: 400
  });
  assert.doesNotThrow(() =>
    validateApprovalSignature(
      false,
      'APPROVED',
      'data:image/png;base64,iVBORw0KGgo='
    )
  );
  ['authority-to-deduct', 'time-in-out', 'official-business-trip'].forEach(
    (templateKey) => {
      assert.doesNotThrow(() =>
        validateApprovalSignature(false, 'APPROVED', '', templateKey)
      );
      assert.throws(
        () => validateApprovalSignature(true, 'APPROVED', '', templateKey),
        { status: 400 }
      );
    }
  );
  assert.doesNotThrow(() => validateApprovalSignature(false, 'REJECTED', ''));
});

test('non-leave form submissions enforce required fields and date/time relationships', () => {
  assert.ok(
    validateUserForm('authority-to-deduct', {}).errors.includes(
      'Date is required.'
    )
  );
  assert.ok(
    validateUserForm('time-in-out', { date: '2026-10-19' }).errors.includes(
      'Enter at least one time-in, break, or time-out value.'
    )
  );
  const invalidTrip = validateUserForm('official-business-trip', {
    department: 'Operations',
    position: 'Staff',
    destination: 'Manila',
    purpose: 'Meeting',
    departure: '2026-10-20T10:00',
    return: '2026-10-20T09:00'
  });
  assert.ok(
    invalidTrip.errors.includes(
      'Date/time of return must not be before departure.'
    )
  );
  const overtime = validateUserForm('ot-slip', {
    department: 'Operations',
    regularShiftTime: '8:00 AM - 5:00 PM',
    overtimeDate: '2026-10-19',
    timeFrom: '17:00',
    timeTo: '18:00',
    overtimeHours: '1.1',
    reason: 'Support'
  });
  assert.equal(overtime.data.overtimeHours, 1);
  assert.ok(!overtime.errors.includes('Overtime Hours has an invalid increment.'));
});

test('overtime totals derive from same-day times and ignore client-supplied hours', () => {
  const valid = {
    name: 'Sample Employee',
    employeeNo: '00123456',
    department: 'Operations',
    regularShiftTime: '8:00 AM - 5:00 PM',
    overtimeDate: '2026-10-19',
    timeFrom: '17:00',
    timeTo: '18:15',
    reason: 'Prepare the payroll release',
    signature: 'data:image/png;base64,iVBORw0KGgo='
  };
  const missingClientTotal = validateUserForm('ot-slip', valid);
  assert.deepEqual(missingClientTotal.errors, []);
  assert.equal(missingClientTotal.data.overtimeHours, 1.25);

  for (const overtimeHours of ['0.25', '999', '0.3', 'not-a-number']) {
    const result = validateUserForm('ot-slip', { ...valid, overtimeHours });
    assert.deepEqual(
      result.errors,
      [],
      `ignored client total ${overtimeHours}`
    );
    assert.equal(result.data.overtimeHours, 1.25);
  }

  for (const [timeFrom, timeTo, minutes] of [
    ['18:31', '23:45', 314],
    ['17:00', '18:10', 70],
    ['17:00', '17:01', 1],
    ['00:00', '23:59', 1439]
  ]) {
    const result = validateUserForm('ot-slip', {
      ...valid,
      timeFrom,
      timeTo,
      overtimeHours: '999'
    });
    assert.deepEqual(result.errors, [], `${minutes}-minute duration is valid`);
    assert.equal(result.data.overtimeHours, minutes / 60);
  }

  for (const [timeFrom, timeTo, expectedError] of [
    ['', '18:15', 'Authorized Time From is required.'],
    ['25:00', '18:15', 'Authorized Time From must be a valid time.'],
    ['17:00', '', 'Authorized Time To is required.'],
    ['17:00', '25:00', 'Authorized Time To must be a valid time.'],
    [
      '18:00',
      '17:00',
      'Authorized Time To must be later than Authorized Time From.'
    ],
    [
      '17:00',
      '17:00',
      'Authorized Time To must be later than Authorized Time From.'
    ],
    [
      '23:45',
      '00:01',
      'Authorized Time To must be later than Authorized Time From.'
    ],
    ['17:00:30', '18:15', 'Authorized Time From must be a valid time.']
  ]) {
    const result = validateUserForm('ot-slip', {
      ...valid,
      timeFrom,
      timeTo,
      overtimeHours: '3'
    });
    assert.equal(result.data.overtimeHours, '');
    assert.ok(result.errors.includes(expectedError), expectedError);
  }
});

test('permitted pending overtime edits persist recalculated hours', async (t) => {
  const { pool } = require('../server/db/database');
  const account = {
    email: 'user@example.invalid',
    role: 'USER',
    active: 1,
    extra_perms: ''
  };
  const identityExecute = accountIdentityMock(() => account);
  t.mock.method(pool, 'execute', async (sql, values) => {
    const result = await identityExecute(sql, values);
    if (
      sql.includes('FROM employees') &&
      !sql.includes('SELECT record_status')
    ) {
      if (result[0][0]) {
        result[0][0].position = 'Staff';
        result[0][0].department = 'Operations';
      }
    }
    return result;
  });

  const employeeId = `TEST-${account.email}`;
  const savedForm = {
    id: 44,
    control_no: 'OT-2026-000044',
    template_key: 'ot-slip',
    status: 'PENDING',
    review_stage: 'HEAD',
    head_reviewer_email: 'officer@example.invalid',
    secondary_head_reviewer_email: null,
    task_taken: 0,
    form_data: JSON.stringify({
      name: 'Sample Employee',
      employeeNo: 'TEST001',
      department: 'Operations',
      regularShiftTime: '8:00 AM - 5:00 PM',
      overtimeDate: '2026-10-19',
      timeFrom: '17:00',
      timeTo: '18:00',
      overtimeHours: 1,
      reason: 'Prepare the payroll release',
      signature: 'data:image/png;base64,iVBORw0KGgo='
    })
  };
  let updatedData;
  const connection = {
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => {},
    release() {},
    execute: async (sql, values) => {
      if (sql.startsWith('SELECT template_key FROM user_forms'))
        return [[{ template_key: 'ot-slip' }]];
      if (sql.includes('SELECT e.record_id FROM user_roles u JOIN employees e'))
        return [[{ record_id: employeeId }]];
      if (sql.startsWith('SELECT id, control_no, template_key, form_data'))
        return [[savedForm]];
      if (sql.startsWith('UPDATE user_forms SET form_data = ?')) {
        updatedData = JSON.parse(values[0]);
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('INSERT INTO audit_logs'))
        return [{ affectedRows: 1 }];
      throw new Error(`Unexpected edit query: ${sql}`);
    }
  };
  t.mock.method(pool, 'getConnection', async () => connection);

  const result = await updateMyForm(
    { session: { userEmail: account.email } },
    savedForm.id,
    'ot-slip',
    {
      timeFrom: '18:31',
      timeTo: '23:45',
      overtimeHours: '0.25',
      regularShiftTime: '8:00 AM - 5:00 PM',
      overtimeDate: '2026-10-19',
      reason: 'Prepare the payroll release',
      signature: 'data:image/png;base64,iVBORw0KGgo='
    }
  );
  assert.equal(result.status, 'PENDING');
  assert.equal(updatedData.overtimeHours, 314 / 60);
});

test('account passwords are stored as verifiable hashes, never plaintext', () => {
  const password = 'a-long-test-password';
  const hash = hashPassword(password);
  assert.notEqual(hash, password);
  assert.equal(verifyPassword(password, hash), true);
  assert.equal(verifyPassword('wrong-password', hash), false);
});
