const test = require('node:test');
const assert = require('node:assert/strict');
const { pool } = require('../server/db/database');
const { LISTS, EMP_FIELDS } = require('../server/config/EmployeeSchema');
const {
  getFormMeta,
  getEmployee,
  saveEmployee,
  listEmployees
} = require('../server/services/EmployeeService');
const { runReport } = require('../server/services/ReportService');
const { getDashboard } = require('../server/services/DashboardService');
const { getSession } = require('../server/middleware/Auth');
const { importEmployees } = require('../server/services/ImportService');
const { assignAccountHead } = require('../server/services/AccountService');
const {
  listIncidentViolations
} = require('../server/services/incident-management/Archive');
const { listFormsForReview } = require('../server/services/FormService');
const {
  listIncidentsForHistory,
  incidentWorkflowAction,
  searchIncidentEmployees
} = require('../server/services/IncidentWorkflowService');
const { incidentFixture } = require('./helpers/IncidentWorkflow');
const {
  getIncidentCodeGuide,
  saveIncidentMatrix,
  matrixActionForOccurrence
} = require('../server/services/incident-management/Conduct');

function identityRows(sql, values = [], role) {
  if (sql.includes('SELECT employee_record_id AS record_id FROM user_roles'))
    return [[{ record_id: `TEST-${String(values[0]).toLowerCase()}` }]];
  if (sql.includes('SELECT record_status FROM employees'))
    return [[{ record_status: 'Active' }]];
  if (sql.includes('FROM employees WHERE record_id = ?')) {
    const recordId = values[0];
    return [[{
      record_id: recordId,
      name: 'Synthetic Actor',
      personal_email: String(recordId).slice(5),
      emp_no: 'TEST-001',
      status: 'Regular',
      record_status: 'Active'
    }]];
  }
  if (sql.includes('FROM user_roles WHERE email = ? LIMIT 1')) {
    const email = values[0];
    return [[{
      email,
      login_email: email,
      employee_record_id: `TEST-${String(email).toLowerCase()}`,
      role,
      active: 1,
      extra_perms: 'emp.read,emp.write,emp.sensitive'
    }]];
  }
  return null;
}

test('employee reports return all sorted rows when requested and keep role checks and ordinary paging', async (t) => {
  let role = 'HR';
  t.mock.method(pool, 'execute', async (sql, values = []) => {
    const identity = identityRows(sql, values, role);
    if (identity) return identity;
    if (sql.includes('LOWER(TRIM(personal_email))'))
      return [[{ record_id: 'SYNTHETIC-ACTOR', name: 'Synthetic Actor' }]];
    if (sql.includes('FROM user_roles'))
      return [[{ email: 'reviewer@example.com', role, active: 1 }]];
    if (sql.includes('INSERT INTO audit_logs')) return [{ affectedRows: 1 }];
    throw new Error('Unexpected query: ' + sql);
  });
  const employees = Array.from({ length: 205 }, (_, index) => ({
    record_id: `EMP-${index}`,
    seq_no: index,
    name: `Employee ${String(index).padStart(3, '0')}`,
    emp_no: `E-${index}`,
    date_employed: '2025-01-01',
    record_status: 'Active',
    siblings: '[{"name":"Sibling"}]'
  }));
  t.mock.method(pool, 'query', async () => [employees]);
  const req = { session: { userEmail: 'reviewer@example.com' } };
  const page = await runReport(req, 'master', {}, { pageSize: 25 });
  assert.equal(page.rows.length, 25);
  const all = await runReport(
    req,
    'master',
    {},
    { allRows: true, sortCol: 2, sortDir: 'desc' }
  );
  assert.equal(all.rows.length, 205);
  assert.equal(all.columnKeys[0], 'record_id');
  assert.equal(all.rows[0][2], 'Employee 204');
  assert.equal(
    all.rows[0][all.columnKeys.indexOf('siblings')],
    '[{"name":"Sibling"}]'
  );
  role = 'USER';
  await assert.rejects(runReport(req, 'master', {}, { allRows: true }), {
    status: 403
  });
});

test('employee outputs omit removed FTE data and keep grouped report columns aligned', async (t) => {
  t.mock.method(pool, 'execute', async (sql, values = []) => {
    const identity = identityRows(sql, values, 'HR');
    if (identity) return identity;
    if (sql.includes('LOWER(TRIM(personal_email))'))
      return [[{ record_id: 'SYNTHETIC-ACTOR', name: 'Synthetic Actor' }]];
    if (sql.includes('FROM user_roles'))
      return [[{ email: 'hr@example.com', role: 'HR', active: 1 }]];
    throw new Error('Unexpected query: ' + sql);
  });
  t.mock.method(pool, 'query', async () => [
    [
      {
        record_id: 'EMP-1',
        seq_no: 1,
        name: 'Example, Employee',
        emp_no: '01234567',
        company: 'Example Co',
        status: 'Regular',
        date_employed: '2020-01-01',
        record_status: 'Active',
        fte: 1
      }
    ]
  ]);
  const req = { session: { userEmail: 'hr@example.com' } };
  const master = await runReport(req, 'master', {}, { allRows: true });
  assert.equal(master.columnKeys.includes('fte'), false);
  const grouped = await runReport(req, 'hc_company');
  assert.deepEqual(grouped.columns, [
    'Company Name',
    'Headcount',
    'Active',
    'Inactive',
    '% of Total'
  ]);
  assert.deepEqual(grouped.rows[0], ['Example Co', 1, 1, 0, 100]);
  const dashboard = await getDashboard(req, {
    dateFrom: '2026-01-01',
    dateTo: '2026-12-04'
  });
  assert.equal(Object.hasOwn(dashboard.kpis, 'fte'), false);
});

test('employee list keeps filtered access while allowing all rows for scrolling', async (t) => {
  const calls = [];
  t.mock.method(pool, 'execute', async (sql, values) => {
    const identity = identityRows(sql, values, 'HR');
    if (identity) return identity;
    if (sql.includes('LOWER(TRIM(personal_email))'))
      return [[{ record_id: 'SYNTHETIC-ACTOR', name: 'Synthetic Actor' }]];
    calls.push({ sql, values });
    if (sql.includes('FROM user_roles'))
      return [[{ email: 'hr@example.com', role: 'HR', active: 1 }]];
    if (sql.includes('COUNT(*)')) return [[{ total: 205 }]];
    return [[{ record_id: 'EMP-1', date_employed: '2025-01-01' }]];
  });
  const result = await listEmployees(
    { session: { userEmail: 'hr@example.com' } },
    { allRows: true, department: 'IT' }
  );
  const query = calls.find((call) => call.sql.includes('ORDER BY'));
  assert.doesNotMatch(query.sql, /LIMIT/);
  assert.deepEqual(query.values, ['IT']);
  assert.equal(result.total, 205);
  assert.equal(result.pageSize, 205);
});

test('scrolling incident histories keeps case and employee access restrictions', async (t) => {
  const calls = [];
  t.mock.method(pool, 'execute', async (sql, values) => {
    const identity = identityRows(sql, values, 'USER');
    if (identity) return identity;
    if (sql.includes('LOWER(TRIM(personal_email))'))
      return [[{ record_id: 'SYNTHETIC-ACTOR', name: 'Synthetic Actor' }]];
    calls.push({ sql, values });
    if (sql.includes('FROM user_roles'))
      return [[{ email: 'staff@example.com', role: 'USER', active: 1 }]];
    if (sql.includes('SELECT COUNT(*)')) return [[{ total: 50 }]];
    if (sql.includes('INSERT INTO audit_logs')) return [{ affectedRows: 1 }];
    return [[]];
  });
  const req = { session: { userEmail: 'staff@example.com' } };
  const history = await listIncidentsForHistory(req, { allRows: true });
  const cases = calls.find((call) =>
    call.sql.includes('date_reported AS dateFiled')
  );
  assert.doesNotMatch(cases.sql, /LIMIT 25 OFFSET/);
  assert.match(cases.sql, /LOWER\(r.reported_employee_email\) = LOWER\(\?\)/);
  assert.equal(
    cases.values.filter((value) => value === 'staff@example.com').length,
    13
  );
  assert.equal((cases.sql.match(/\?/g) || []).length, cases.values.length);
  assert.equal(history.pages, 1);
  await listIncidentViolations(req, { allRows: true });
  const violations = calls.find((call) =>
    call.sql.includes('AS violationDate')
  );
  assert.doesNotMatch(violations.sql, /LIMIT 25 OFFSET/);
  assert.deepEqual(violations.values, ['staff@example.com']);
  await assert.rejects(
    listIncidentViolations(req, {
      employeeEmail: 'other@example.com',
      allRows: true
    }),
    { status: 403 }
  );
});

test('HR and ADMIN can search another employee violation history while USER and HEAD cannot', async (t) => {
  let role = 'ADMIN';
  t.mock.method(pool, 'execute', async (sql, values = []) => {
    const identity = identityRows(sql, values, role);
    if (identity) return identity;
    if (sql.includes('LOWER(TRIM(personal_email))'))
      return [[{ record_id: 'SYNTHETIC-ACTOR', name: 'Synthetic Actor' }]];
    if (sql.includes('FROM user_roles'))
      return [
        [
          {
            email: 'reviewer@example.com',
            role,
            active: 1,
            extra_perms: 'emp.read'
          }
        ]
      ];
    if (sql.includes('SELECT COUNT(*)')) return [[{ total: 0 }]];
    return [[]];
  });
  const req = { session: { userEmail: 'reviewer@example.com' } };
  for (role of ['ADMIN', 'HR']) {
    assert.equal(
      (
        await listIncidentViolations(req, {
          employeeEmail: 'employee@example.com'
        })
      ).total,
      0
    );
    assert.deepEqual(
      await searchIncidentEmployees(req, 'Employee', 'violation-history'),
      []
    );
  }
  for (role of ['USER', 'HEAD']) {
    await assert.rejects(
      listIncidentViolations(req, { employeeEmail: 'employee@example.com' }),
      { status: 403 }
    );
    await assert.rejects(
      searchIncidentEmployees(req, 'Employee', 'violation-history'),
      { status: 403 }
    );
    assert.equal((await listIncidentViolations(req)).total, 0);
  }
});

test('HR and ADMIN share full employee fields, records and updates without a sensitive permission', async (t) => {
  let role = 'HR';
  const record = {
    record_id: 'T1',
    emp_no: 'T1',
    personal_email: 'employee@example.com',
    first_name: 'Test',
    last_name: 'Employee',
    company: LISTS.Company_List[0],
    location: LISTS.Location_List[0],
    position: 'Staff',
    department: 'IT',
    rank: 'Rank and File',
    status: 'Regular',
    date_employed: '2026-01-01',
    birthday: '2000-01-01',
    address: 'Current Address',
    salary_structure: 'Monthly',
    siblings: '[{"name":"Sibling"}]',
    emergency_name: 'Emergency Contact'
  };
  t.mock.method(pool, 'execute', async (sql, values = []) => {
    if (sql.startsWith('SELECT * FROM employees')) return [[record]];
    const identity = identityRows(sql, values, role);
    if (identity) return identity;
    if (sql.includes('LOWER(TRIM(personal_email))'))
      return [[{ record_id: 'SYNTHETIC-ACTOR', name: 'Synthetic Actor' }]];
    if (sql.includes('FROM user_roles WHERE employee_record_id = ?'))
      return [[]];
    if (sql.includes('FROM account_requests r LEFT JOIN employees e'))
      return [[]];
    if (sql.includes('FROM user_roles'))
      return [[{ email: 'employee@example.com', role, active: 1,
        extra_perms: 'emp.read,emp.write,emp.sensitive' }]];
    if (sql.startsWith('SELECT * FROM employees')) return [[record]];
    if (sql.includes('INSERT INTO audit_logs')) return [{ affectedRows: 1 }];
    throw new Error('Unexpected query: ' + sql);
  });
  t.mock.method(pool, 'query', async () => [
    Object.entries(LISTS).flatMap(([list_name, values]) =>
      values.map((value) => ({ list_name, value }))
    )
  ]);
  const updates = [];
  t.mock.method(pool, 'getConnection', async () => ({
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => {},
    release() {},
    execute: async (sql, values) => {
      if (sql.includes('GET_LOCK(')) return [[{ acquired: 1 }]];
      if (sql.includes('RELEASE_LOCK(')) return [[{ released: 1 }]];
      if (sql.startsWith('SELECT record_id')) return [[]];
      if (sql.includes('FROM user_roles u LEFT JOIN employees')) return [[]];
      if (sql.startsWith('SELECT email, login_email FROM user_roles')) return [[]];
      if (sql.startsWith('SELECT * FROM employees')) return [[record]];
      if (sql.startsWith('UPDATE employees')) {
        updates.push({ sql, values });
        return [{ affectedRows: 1 }];
      }
      if (sql.includes('INSERT INTO audit_logs')) return [{ affectedRows: 1 }];
      throw new Error('Unexpected transaction query: ' + sql);
    }
  }));
  const req = { session: { userEmail: 'employee@example.com' } };
  const expected = EMP_FIELDS.filter(
    (f) => !f[3].includes('C') && f[0] !== 'docs'
  ).map((f) => f[0]);
  for (role of ['HR', 'ADMIN']) {
    const metadata = await getFormMeta(req);
    assert.deepEqual(
      metadata.fields.map((f) => f.key),
      expected
    );
    const employee = await getEmployee(req, record.record_id);
    assert.equal(employee.birthday, record.birthday);
    assert.equal(employee.address, record.address);
    assert.equal(employee.salary_structure, record.salary_structure);
    assert.equal(employee.siblings, record.siblings);
    assert.equal(employee.emergency_name, record.emergency_name);
    const saved = await saveEmployee(req, {
      ...record,
      address: 'Updated Address'
    });
    assert.equal(saved.ok, true, JSON.stringify(saved));
    assert.ok(updates.at(-1).values.includes('Updated Address'));
    assert.ok(!(await getSession(req)).perms.includes('emp.sensitive'));
  }
  for (role of ['HEAD', 'USER']) {
    await assert.rejects(getFormMeta(req), { status: 403 });
    await assert.rejects(getEmployee(req, record.record_id), { status: 403 });
    await assert.rejects(saveEmployee(req, record), { status: 403 });
  }
});

test('COC matrix selects the matching offense count and caps at the final configured row', () => {
  const matrix = [
    { severity: 'Light', occurrence: 1, correctiveAction: 'Written Warning' },
    { severity: 'Light', occurrence: 2, correctiveAction: '4 days Suspension' }
  ];
  assert.equal(
    matrixActionForOccurrence(matrix, 'Light', 2).correctiveAction,
    '4 days Suspension'
  );
  assert.equal(
    matrixActionForOccurrence(matrix, 'Light', 5).correctiveAction,
    '4 days Suspension'
  );
  assert.equal(matrixActionForOccurrence(matrix, 'Grave', 1), null);
});

test('form review date filters preserve the authorized queue and badge totals without hiding older forms', async (t) => {
  const calls = [];
  let role = 'HR';
  t.mock.method(pool, 'execute', async (sql, values) => {
    const identity = identityRows(sql, values, role);
    if (identity) return identity;
    if (sql.includes('LOWER(TRIM(personal_email))'))
      return [[{ record_id: 'SYNTHETIC-ACTOR', name: 'Synthetic Actor' }]];
    calls.push({ sql, values });
    if (/^SELECT email, full_name, role/.test(sql))
      return [[{ email: 'hr@example.com', role, active: 1 }]];
    if (sql.includes('SELECT COUNT(*) AS total'))
      return [[{ total: 12, pending: 8, approved: 3, rejected: 1 }]];
    if (sql.includes('SELECT f.id, f.control_no')) return [[]];
    if (sql.includes('INSERT INTO audit_logs')) return [{ affectedRows: 1 }];
    throw new Error('Unexpected query');
  });
  const req = { session: { userEmail: 'hr@example.com' } };
  const result = await listFormsForReview(req, 'ALL', {
    dateFrom: '2026-10-01',
    dateTo: '2026-10-29'
  });
  const list = calls.find((call) =>
    call.sql.includes('SELECT f.id, f.control_no')
  );
  assert.ok(list.sql.includes('f.user_email <> ?'));
  assert.match(
    list.sql,
    /f.submitted_at >= \?[\s\S]*f.submitted_at < DATE_ADD\(\?, INTERVAL 1 DAY\)/
  );
  assert.doesNotMatch(list.sql, /LIMIT 500/);
  assert.deepEqual(list.values, [
    'hr@example.com',
    'hr@example.com',
    'hr@example.com',
    'hr@example.com',
    '2026-10-01 00:00:00',
    '2026-10-29 00:00:00'
  ]);
  assert.equal(result.summary.pending, 8);
  const summary = calls.find((call) =>
    call.sql.includes('SELECT COUNT(*) AS total')
  );
  assert.ok(!summary.values.includes('2026-10-01 00:00:00'));
  await assert.rejects(
    listFormsForReview(req, 'ALL', {
      dateFrom: '2026-10-30',
      dateTo: '2026-10-01'
    }),
    { status: 400 }
  );
  role = 'USER';
  await assert.rejects(
    listFormsForReview(req, 'ALL', { dateFrom: '2026-10-01' }),
    { status: 403 }
  );
});

test('saving the COC matrix immediately changes the guide for all roles', async (t) => {
  let role = 'HR';
  let matrix = [];
  t.mock.method(pool, 'getConnection', async () => ({
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => {},
    release() {},
    execute: (...args) => pool.execute(...args)
  }));
  t.mock.method(pool, 'execute', async (sql, values) => {
    const identity = identityRows(sql, values, role);
    if (identity) return identity;
    if (sql.includes('LOWER(TRIM(personal_email))'))
      return [[{ record_id: 'SYNTHETIC-ACTOR', name: 'Synthetic Actor' }]];
    if (sql.includes('FROM user_roles'))
      return [[{ email: 'user@example.com', role, active: 1 }]];
    if (sql.startsWith('UPDATE incident_code_policy_draft')) {
      matrix = JSON.parse(values[0]);
      return [{ affectedRows: 1 }];
    }
    if (sql.includes('SELECT matrix FROM incident_code_policy_draft'))
      return [[{ matrix: JSON.stringify(matrix) }]];
    if (sql.startsWith('INSERT INTO audit_logs')) return [{ affectedRows: 1 }];
    throw new Error(`Unexpected query: ${sql}`);
  });
  const req = { session: { userEmail: 'user@example.com' } };
  const rows = [
    { severity: 'Light', occurrence: 1, correctiveAction: 'Written Warning' }
  ];
  await saveIncidentMatrix(req, rows);
  for (role of ['USER', 'HEAD', 'HR', 'ADMIN']) {
    const guide = await getIncidentCodeGuide(req);
    assert.deepEqual(guide.matrix, rows);
    assert.equal(guide.canManage, role === 'HR');
  }
});

test('COC matrix saves still reject invalid rows and unauthorized users', async (t) => {
  let role = 'HR';
  let writes = 0;
  t.mock.method(pool, 'getConnection', async () => ({
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => {},
    release() {},
    execute: (...args) => pool.execute(...args)
  }));
  t.mock.method(pool, 'execute', async (sql, values = []) => {
    const identity = identityRows(sql, values, role);
    if (identity) return identity;
    if (sql.includes('LOWER(TRIM(personal_email))'))
      return [[{ record_id: 'SYNTHETIC-ACTOR', name: 'Synthetic Actor' }]];
    if (sql.includes('FROM user_roles'))
      return [[{ email: 'user@example.com', role, active: 1 }]];
    if (sql.startsWith('UPDATE incident_code_policy_draft')) ++writes;
    return [{ affectedRows: 1 }];
  });
  const req = { session: { userEmail: 'user@example.com' } };
  const row = {
    severity: 'Light',
    occurrence: 1,
    correctiveAction: 'Written Warning'
  };
  await assert.rejects(saveIncidentMatrix(req, [row, row]), { status: 400 });
  await assert.rejects(
    saveIncidentMatrix(req, [{ ...row, correctiveAction: 'A'.repeat(192) }]),
    {
      status: 400,
      message: 'Corrective actions must be 191 characters or fewer.'
    }
  );
  role = 'USER';
  await assert.rejects(saveIncidentMatrix(req, [row]), { status: 403 });
  assert.equal(writes, 0);
  role = 'HR';
  await saveIncidentMatrix(req, [
    { ...row, correctiveAction: 'A'.repeat(191) }
  ]);
  assert.equal(writes, 1);
});

test('HR imports validate the same complete employee fields as ADMIN', async (t) => {
  t.mock.method(pool, 'execute', async (sql, values = []) => {
    const identity = identityRows(sql, values, 'HR');
    if (identity) return identity;
    if (sql.includes('LOWER(TRIM(personal_email))'))
      return [[{ record_id: 'SYNTHETIC-ACTOR' }]];
    assert.match(sql, /FROM user_roles/);
    return [[{ email: 'hr@example.com', role: 'HR', active: 1 }]];
  });
  t.mock.method(pool, 'query', async () => [
    Object.entries(LISTS).flatMap(([list_name, values]) =>
      values.map((value) => ({ list_name, value }))
    )
  ]);
  t.mock.method(pool, 'getConnection', async () => ({
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => {},
    release() {},
    execute: async (sql) => {
      if (sql.includes('GET_LOCK(')) return [[{ acquired: 1 }]];
      if (sql.includes('RELEASE_LOCK(')) return [[{ released: 1 }]];
      if (sql.includes('FROM user_roles u LEFT JOIN employees e')) return [[]];
      if (sql.includes('FROM account_requests r LEFT JOIN employees e')) return [[]];
      if (sql.startsWith('SELECT personal_email FROM employees')) return [[]];
      assert.match(sql, /SELECT (record_id, emp_no|personal_email) FROM employees/);
      return [[]];
    }
  }));
  const result = await importEmployees(
    { session: { userEmail: 'hr@example.com' } },
    [
      {
        emp_no: 'T-1',
        first_name: 'Test',
        last_name: 'Employee',
        position: 'Staff',
        company: LISTS.Company_List[0],
        department: 'IT',
        location: LISTS.Location_List[0],
        rank: 'Rank and File',
        status: 'Regular',
        date_employed: '2026-01-01',
        birthday: '2000-01-01',
        salary_structure: 'monthly'
      },
      null
    ],
    false
  );
  assert.equal(result.valid, 1);
  assert.equal(result.imported, 0);
  assert.equal(result.errors.length, 1);
  assert.equal(result.errors[0].row, 3);

  const invalidSalary = await importEmployees(
    { session: { userEmail: 'hr@example.com' } },
    [
      {
        emp_no: 'T-2',
        first_name: 'Test',
        last_name: 'Employee',
        position: 'Staff',
        company: LISTS.Company_List[0],
        department: 'IT',
        location: LISTS.Location_List[0],
        rank: 'Rank and File',
        status: 'Regular',
        date_employed: '2026-01-01',
        birthday: '2000-01-01',
        salary_structure: 'Hourly'
      }
    ],
    false
  );
  assert.equal(invalidSalary.valid, 0);
  assert.match(invalidSalary.errors[0].errors.join(' '), /Salary Structure/);
});

test('single Head assignments reuse bulk assignment validation and preserve HR designation', async (t) => {
  const calls = [];
  t.mock.method(pool, 'execute', async (sql, values = []) => {
    const identity = identityRows(sql, values, 'ADMIN');
    if (identity) return identity;
    if (sql.includes('LOWER(TRIM(personal_email))'))
      return [[{ record_id: 'SYNTHETIC-ACTOR' }]];
    assert.match(sql, /FROM user_roles/);
    return [[{ email: 'admin@example.com', role: 'ADMIN', active: 1 }]];
  });
  t.mock.method(pool, 'getConnection', async () => ({
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => {},
    release() {},
    query: async () => [
      [
        { email: 'staff@example.com', role: 'USER', active: 1 },
        { email: 'head@example.com', role: 'OFFICER', active: 1 }
      ]
    ],
    execute: async (sql, values) => {
      calls.push({ sql, values });
      if (sql.includes('FROM hr_tasks t JOIN user_forms')) return [[]];
      return [{ affectedRows: 1 }];
    }
  }));
  const result = await assignAccountHead(
    { session: { userEmail: 'admin@example.com' } },
    'staff@example.com',
    'HEAD@example.com'
  );
  assert.deepEqual(result, {
    ok: true,
    email: 'staff@example.com',
    headEmail: 'head@example.com'
  });
  assert.ok(calls.some((call) => /SET assigned_head_email/.test(call.sql)));
  assert.ok(calls.every((call) => !/SET is_hr_head/.test(call.sql)));
});

test('current HR assessment computes the action without retired evaluation fields', async (t) => {
  const f = incidentFixture(t);
  await incidentWorkflowAction(f.req(), 7, 'SAVE_REVIEW', {
    finding: 'SUBSTANTIATED',
    findings: 'Synthetic findings reviewed.',
    severity: 'Light',
    recommendedAction: 'Wrong client suggestion'
  });
  const saved = JSON.parse(f.state().row.hr_review);
  assert.equal(f.counts().commits, 1);
  assert.equal(saved.correctiveAction, '4 days Suspension');
  assert.equal(saved.previousOffenses, 1);
  for (const retired of ['violations', 'reference', 'justification'])
    assert.ok(!(retired in saved));
  assert.equal(saved.findings, 'Synthetic findings reviewed.');
});
