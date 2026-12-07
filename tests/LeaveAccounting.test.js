const test = require('node:test');
const assert = require('node:assert/strict');
const { pool } = require('../server/db/database');
const Leave = require('../server/services/LeaveService');
const Rules = require('../server/services/LeaveRules');
const { run2026LeaveClosure } = require('../server/db/Close2026Leave');
const { reviewUserForm } = require('../server/services/FormService');
const { accountIdentityMock } = require('./helpers/AccountFixtures');
const { manilaDate } = require('../shared/DateUtils');

const EMAIL = 'employee@example.invalid';
const HR = 'hr@example.invalid';
const signature = 'data:image/png;base64,iVBORw0KGgo=';
const employee = {
  record_id: 'SYNTHETIC',
  status: 'Regular',
  rank: 'Supervisor',
  record_status: 'Active',
  date_employed: '2025-01-01',
  regularized_on: '2026-01-01'
};
const leave = {
  leaveType: 'Vacation Leave (VL)',
  payType: 'WITH_PAY',
  dateFrom: '2026-11-02',
  dateTo: '2026-11-04',
  days: 3
};

// Models SQL results and rollback only; it cannot prove MySQL lock isolation.
function fixture(t) {
  let state = {
    accounts: [],
    ledger: [],
    forms: [],
    tasks: [],
    audit: [],
    events: [],
    revision: 0,
    leave2026Closed: false,
    leaveCutover: null,
    overrides: [],
    offsetLots: [],
    offsetAllocations: []
  };
  let snapshot,
    actor = HR,
    failAudit = false;
  const calls = [];
  const counts = { commits: 0, rollbacks: 0, releases: 0 };
  const db = {
    beginTransaction: async () => {
      snapshot = structuredClone(state);
    },
    commit: async () => {
      counts.commits++;
    },
    rollback: async () => {
      state = snapshot;
      counts.rollbacks++;
    },
    release: () => {
      counts.releases++;
    },
    execute: async (sql, values = []) => {
      calls.push({ sql, values });
      if (sql.includes('FROM system_settings')) {
        if (values[0] === 'leave_closed_year_2026' && state.leave2026Closed)
          return [[{ setting_value: '1' }]];
        if (values[0] === 'leave_accounting_cutover_date' && state.leaveCutover)
          return [[{ setting_value: state.leaveCutover }]];
        return [[]];
      }
      if (sql.includes('FROM leave_eligibility_overrides'))
        return [[
          ...state.overrides
            .filter((row) => row.employee_id === values[0])
            .map(({ leave_type, eligible }) => ({ leave_type, eligible }))
        ]];
      if (sql.includes('SELECT e.record_id FROM user_roles u JOIN employees e'))
        return [[{ record_id: employee.record_id }]];
      if (
        sql.startsWith('SELECT * FROM employees WHERE record_id') ||
        (sql.includes('FROM employees') && sql.includes('COALESCE(record_status'))
      )
        return [[{ ...employee }]];
      if (sql.includes('SELECT employee_record_id FROM user_roles'))
        return [[{ employee_record_id: employee.record_id }]];
      if (sql.startsWith('SELECT template_key, user_email FROM user_forms WHERE id = ?')) {
        const form = state.forms.find((item) => item.id === values[0]);
        return [form ? [{ template_key: form.template_key, user_email: form.user_email }] : []];
      }
      if (sql.includes('FROM offset_leave_lots'))
        return [state.offsetLots.filter((lot) => lot.employee_id === values[0]).map((lot) => ({ ...lot }))];
      if (sql.includes('SUM(a.amount)') && sql.includes('offset_leave_allocations')) {
        const lotIds = state.offsetLots.filter((lot) => lot.employee_id === values[0]).map((lot) => lot.id);
        const grouped = new Map();
        state.offsetAllocations.filter((allocation) => ['RESERVED', 'CONSUMED'].includes(allocation.allocation_status) && lotIds.includes(allocation.lot_id))
          .forEach((allocation) => grouped.set(allocation.lot_id, (grouped.get(allocation.lot_id) || 0) + allocation.amount));
        return [[...grouped].map(([lot_id, allocated]) => ({ lot_id, allocated }))];
      }
      if (sql.includes('FROM offset_leave_allocations') && sql.includes('FOR UPDATE'))
        return [state.offsetAllocations.filter((allocation) => allocation.leave_form_id === values[0] && allocation.allocation_status === 'RESERVED').map((allocation) => ({ id: allocation.id, amount: allocation.amount }))];
      if (sql.startsWith('UPDATE offset_leave_allocations')) {
        const status = sql.includes("'RELEASED'") ? 'RELEASED' : 'CONSUMED';
        let affectedRows = 0;
        state.offsetAllocations.forEach((allocation) => {
          if (allocation.leave_form_id === values[0] && allocation.allocation_status === 'RESERVED') { allocation.allocation_status = status; affectedRows++; }
        });
        return [{ affectedRows }];
      }
      if (sql.startsWith('INSERT INTO offset_leave_allocations')) {
        state.offsetAllocations.push({ id: state.offsetAllocations.length + 1, leave_form_id: values[0], lot_id: values[1], amount: Number(values[2]), allocation_status: 'RESERVED' });
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('INSERT IGNORE INTO offset_leave_lots')) {
        const [employee_id, source_form_id, awarded_on, expires_on] = values;
        if (!state.offsetLots.some((lot) => lot.source_form_id === source_form_id))
          state.offsetLots.push({ id: state.offsetLots.length + 1, employee_id, source_form_id, amount: 1, awarded_on, expires_on });
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('INSERT INTO leave_eligibility_overrides')) {
        const [employee_id, leave_type, eligible, updated_by] = values;
        const existing = state.overrides.find(
          (row) => row.employee_id === employee_id && row.leave_type === leave_type
        );
        if (existing) Object.assign(existing, { eligible, updated_by });
        else state.overrides.push({ employee_id, leave_type, eligible, updated_by });
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('SELECT template_key FROM user_forms')) {
        const form = state.forms.find((item) => item.id === values[0]);
        return [form ? [{ template_key: form.template_key }] : []];
      }
      if (sql.includes("SELECT email FROM user_roles WHERE role = 'HR'"))
        return [[{ email: 'head-hr@example.invalid' }]];
      if (sql.includes('LOWER(TRIM(personal_email))'))
        return [[{ ...employee }]];
      if (sql.includes('FROM user_forms f'))
        return [[structuredClone(state.forms.find((f) => f.id === values[0]))]];
      if (sql.includes('FROM user_forms WHERE LOWER(user_email)'))
        return [
          state.forms
            .filter((f) => f.status === 'APPROVED')
            .map((f) => structuredClone(f))
        ];
      if (sql.startsWith('INSERT IGNORE INTO leave_accounts')) {
        assert.equal(values.length, (sql.match(/\?/g) || []).length);
        const [employee_id, leave_year, leave_type, allowance = 0] = values;
        const exists = state.accounts.some((account) =>
          account.employee_id === employee_id &&
          account.leave_year === leave_year &&
          account.leave_type === leave_type
        );
        if (!exists) state.accounts.push({ employee_id, leave_year, leave_type, allowance });
        return [{ affectedRows: exists ? 0 : 1 }];
      }
      if (sql.includes('INTO leave_transactions')) {
        const [id, year, type, days = 5, formId = null] = values;
        const duplicate =
          formId !== null &&
          state.ledger.some(
            (entry) =>
              entry.id === id &&
              entry.year === year &&
              entry.type === type &&
              entry.formId === formId
          );
        if (duplicate) {
          assert.match(sql, /INSERT IGNORE/);
          return [{ affectedRows: 0 }];
        }
        state.ledger.push({ id, year, type, days, formId });
        return [{ affectedRows: 1 }];
      }
      if (sql.includes('SUM(days)') && sql.includes('GROUP BY leave_type')) {
        const valuesByType = new Map();
        for (const entry of state.ledger)
          if (entry.id === values[0] && entry.year === values[1])
            valuesByType.set(entry.type, (valuesByType.get(entry.type) || 0) + entry.days);
        return [[...valuesByType].map(([leave_type, balance]) => ({ leave_type, balance }))];
      }
      if (sql.includes('SUM(days)'))
        return [
          [
            {
              balance: state.ledger
                .filter((entry) =>
                  [entry.id, entry.year, entry.type].every(
                    (value, i) => value === values[i]
                  )
                )
                .reduce((sum, entry) => sum + entry.days, 0)
            }
          ]
        ];
      if (sql.includes('SELECT * FROM hr_tasks'))
        return [
          [{ ...state.tasks.find((task) => task.resource_id === values[1]) }]
        ];
      if (sql.startsWith('UPDATE hr_tasks SET state')) {
        const task = state.tasks.find((task) => task.id === values[7]);
        Object.assign(task, {
          state: values[0],
          stage: values[1],
          waiting_reason: values[2],
          active_ms: task.active_ms + values[3],
          run_started_ms: values[4],
          completed_ms: values[5],
          updated_ms: values[6]
        });
      } else if (sql.startsWith('UPDATE user_forms SET status')) {
        const form = state.forms.find((form) => form.id === values.at(-1));
        form.status = values[0];
        if (sql.includes('form_data = ?')) form.form_data = values[4];
      } else if (sql.includes('INSERT INTO audit_logs')) {
        if (failAudit) throw new Error('Synthetic audit failure');
        state.audit.push(values);
      } else if (sql.includes('INSERT INTO hr_task_events'))
        state.events.push(values);
      else if (sql.startsWith('UPDATE hr_task_revision')) state.revision++;
      else assert.fail('Unexpected synthetic query: ' + sql);
      return [{ affectedRows: 1 }];
    }
  };
  t.mock.method(pool, 'execute', (...args) =>
    accountIdentityMock(() => ({ email: actor, role: 'HR', active: 1 }))(
      ...args
    )
  );
  t.mock.method(pool, 'query', async () =>
    assert.fail('Unexpected pool query')
  );
  t.mock.method(pool, 'getConnection', async () => db);
  return {
    db,
    calls,
    counts,
    state: () => state,
    req: (email = HR) => {
      actor = email;
      return { session: { userEmail: email } };
    },
    failAudit: () => {
      failAudit = true;
    },
    addForm: (id, data = leave) => {
      state.forms.push({
        id,
        control_no: `SYNTHETIC-${id}`,
        template_key: 'leave-2026',
        user_email: EMAIL,
        submitter_role: 'USER',
        review_stage: 'HR',
        status: 'PENDING',
        form_data: JSON.stringify(data)
      });
      state.tasks.push({
        id: id + 10,
        resource_id: id,
        phase: 'HR',
        stage: 'HR',
        state: 'READY',
        owner_email: HR,
        active_ms: 0,
        run_started_ms: null,
        waiting_reason: '',
        updated_ms: 1
      });
    },
    close2026: () => {
      state.leave2026Closed = true;
    }
  };
}

test('leave allowance returns dashless EmployeeIDs and searches them without changing ledger keys', async (t) => {
  const people = [
    { ...employee, record_id: 'EMP-SYNTHETIC', emp_no: '04-06092', name: 'Sample One' },
    { ...employee, record_id: '00123456', emp_no: '00123456', name: 'Sample Two' },
    { ...employee, record_id: 'EMP-UNMATCHED', emp_no: null, name: 'Sample Three' }
  ];
  const calls = [];
  const authenticate = accountIdentityMock(() => ({ email: HR, role: 'HR', active: 1 }));
  t.mock.method(pool, 'execute', async (sql, values = []) => {
    if (
      sql.includes('FROM user_roles') ||
      sql.includes('LOWER(TRIM(personal_email))') ||
      sql.includes('FROM employees WHERE record_id')
    )
      return authenticate(sql, values);
    calls.push({ sql, values });
    if (sql.startsWith('SELECT record_id, name, emp_no')) return [people];
    if (sql.startsWith('SELECT employee_id, leave_type, SUM(days)'))
      return [[{ employee_id: 'EMP-SYNTHETIC', leave_type: 'VL', balance: 2.5 }]];
    return [[]];
  });

  const result = await Leave.listLeaveAllowance(
    { session: { userEmail: HR } }, { year: 2026, search: '0406092' }
  );
  assert.deepEqual(result.employees.map((person) => person.emp_no), ['0406092', '00123456', '']);
  assert.equal(result.employees[0].record_id, 'EMP-SYNTHETIC');
  assert.equal(result.employees[0].balances.VL, 2.5);
  const search = calls.find(({ sql }) => sql.startsWith('SELECT record_id, name, emp_no'));
  assert.match(search.sql, /REPLACE\(emp_no, '-', ''\) LIKE \?/);
  assert.deepEqual(search.values.slice(-2), ['%0406092%', '%0406092%']);
  const ledger = calls.find(({ sql }) => sql.startsWith('SELECT employee_id, leave_type, SUM(days)'));
  assert.deepEqual(ledger.values, [2026, ...people.map((person) => person.record_id)]);
  assert.ok(calls.every(({ sql }) => sql.startsWith('SELECT')));
});

test('balance reads do not seed 2026 or future-year allowances', async (t) => {
  const f = fixture(t);
  f.close2026();
  await Leave.grantCurrentAllowances(f.db, employee);
  assert.equal(f.state().ledger.length, 0);
  assert.deepEqual(await Leave.getBalances(f.db, employee, EMAIL, 2026), {
    year: 2026,
    eligible: true,
    balances: {
      VL: { eligible: true, balance: 0, available: 0 },
      SL: { eligible: true, balance: 0, available: 0 },
      SIL: { eligible: false, balance: 0, available: 0 },
      EMERGENCY: { eligible: false, balance: 0, available: 0 },
      MATERNITY_PATERNITY: { eligible: false, balance: 0, available: 0 },
      OFFSET: { eligible: true, balance: 0, available: 0 }
    },
    SL: 0,
    VL: 0,
    SIL: 0,
    EMERGENCY: 0,
    MATERNITY_PATERNITY: 0,
    OFFSET: 0
  });
  assert.equal(f.state().ledger.length, 0);
  await assert.rejects(
    Leave.validatePaidLeave(f.db, employee, EMAIL, leave),
    /Insufficient VL balance for 2026/
  );

  assert.deepEqual(await Leave.getBalances(f.db, employee, EMAIL, 2027), {
    year: 2027,
    eligible: true,
    balances: {
      VL: { eligible: true, balance: 0, available: 0 },
      SL: { eligible: true, balance: 0, available: 0 },
      SIL: { eligible: false, balance: 0, available: 0 },
      EMERGENCY: { eligible: false, balance: 0, available: 0 },
      MATERNITY_PATERNITY: { eligible: false, balance: 0, available: 0 },
      OFFSET: { eligible: true, balance: 0, available: 0 }
    },
    SL: 0,
    VL: 0,
    SIL: 0,
    EMERGENCY: 0,
    MATERNITY_PATERNITY: 0,
    OFFSET: 0
  });
});

test('HR can correct current balances with half days, including disabled leave types', async (t) => {
  const f = fixture(t);
  f.state().ledger.push(
    { id: employee.record_id, year: 2026, type: 'SL', days: 3, formId: null },
    { id: employee.record_id, year: 2026, type: 'EMERGENCY', days: 0, formId: null }
  );
  await Leave.saveLeaveAllowances(f.req(), {
    year: 2026,
    rows: [
      {
        employeeId: employee.record_id,
        type: 'SL',
        eligible: true,
        expectedEligible: true,
        expectedBalance: 3,
        balance: 2.5
      },
      {
        employeeId: employee.record_id,
        type: 'EMERGENCY',
        eligible: false,
        expectedEligible: false,
        expectedBalance: 0,
        balance: 1
      }
    ]
  });
  assert.equal(f.state().ledger.at(-2).days, -0.5);
  assert.equal(f.state().ledger.at(-1).days, 1);
  assert.equal(f.state().overrides.find((row) => row.leave_type === 'EMERGENCY').eligible, 0);
  assert.ok(f.state().accounts.some((account) =>
    account.leave_year === 2026 && account.leave_type === 'SL' && account.allowance === 0
  ));
  assert.equal(f.state().audit.length, 2);
  assert.equal(f.counts.commits, 1);
});

test('a disabled or manually corrected standard balance does not receive a later catch-up grant', async (t) => {
  const f = fixture(t);
  const supervisor = { ...employee, rank: 'Supervisor' };
  f.state().leaveCutover = '2027-01-01';
  f.state().overrides.push({ employee_id: supervisor.record_id, leave_type: 'SL', eligible: 0 });

  await Leave.grantCurrentAllowances(f.db, supervisor, '2027-01-02');
  assert.deepEqual(f.state().ledger.map(({ type, days }) => [type, days]), [['VL', 3]]);
  assert.ok(f.state().accounts.some((account) =>
    account.leave_year === 2027 && account.leave_type === 'SL' && account.allowance === 0
  ));

  f.state().overrides[0].eligible = 1;
  await Leave.grantCurrentAllowances(f.db, supervisor, '2027-01-03');
  assert.deepEqual(f.state().ledger.map(({ type, days }) => [type, days]), [['VL', 3]]);

  await Leave.grantCurrentAllowances(f.db, supervisor, '2028-01-01');
  assert.deepEqual(f.state().ledger.slice(-2).map(({ year, type, days }) => [year, type, days]), [
    [2028, 'SL', 3],
    [2028, 'VL', 3]
  ]);
});

function closureFixture({ database = 'qa_hris', auditFails = false } = {}) {
  const employeeRow = { record_id: 'EMP-1', personal_email: EMAIL };
  const state = {
    setting: null,
    cutover: null,
    accounts: [{ employee_id: 'EMP-1', leave_year: 2026, leave_type: 'VL', allowance: 5 }],
    transactions: [
      { employee_id: 'EMP-1', leave_year: 2026, leave_type: 'VL', transaction_type: 'GRANT', days: 5, form_id: null }
    ],
    audits: []
  };
  const counts = { commits: 0, rollbacks: 0, releases: 0 };
  let snapshot;
  const connection = {
    beginTransaction: async () => { snapshot = structuredClone(state); },
    commit: async () => { counts.commits++; },
    rollback: async () => { Object.assign(state, structuredClone(snapshot)); counts.rollbacks++; },
    release: () => { counts.releases++; },
    execute: async (sql, values = []) => {
      if (sql.includes('SELECT DATABASE()')) return [[{ database_name: database }]];
      if (sql.includes('GET_LOCK')) return [[{ acquired: 1 }]];
      if (sql.includes('RELEASE_LOCK')) return [[{ released: 1 }]];
      if (sql.includes('SELECT setting_value FROM system_settings'))
        return values[0] === 'leave_closed_year_2026'
          ? [state.setting ? [{ setting_value: state.setting }] : []]
          : [state.cutover ? [{ setting_value: state.cutover }] : []];
      if (sql.includes('FROM employees WHERE LOWER(TRIM(personal_email))'))
        return [[{ record_id: employeeRow.record_id }]];
      if (sql.includes('SELECT e.record_id FROM user_roles u JOIN employees e'))
        return [[{ record_id: employeeRow.record_id }]];
      if (sql.includes('LEFT JOIN employees')) return [[]];
      if (sql.includes("FROM user_forms WHERE template_key = 'leave-2026'"))
        return [[{
          id: 77,
          user_email: EMAIL,
          form_data: JSON.stringify({
            leaveType: 'Vacation Leave (VL)', payType: 'WITH_PAY',
            dateFrom: '2026-05-01', dateTo: '2026-05-01', days: 1
          })
        }]];
      if (sql.includes('COUNT(*) AS total FROM leave_transactions')) {
        assert.equal(
          (sql.match(/\(/g) || []).length,
          (sql.match(/\)/g) || []).length,
          'Startup closure validation SQL must have balanced parentheses'
        );
        const invalid = state.transactions.some((row) => row.created_at === 'post-cutover' && (!['MANUAL_ADJUSTMENT', 'DEDUCTION', 'RANK_RECALC'].includes(row.transaction_type) || (row.transaction_type === 'RANK_RECALC' && (row.days > 0 || row.form_id !== null)) || (row.transaction_type === 'MANUAL_ADJUSTMENT' && row.form_id !== null) || (row.transaction_type === 'DEDUCTION' && (row.days >= 0 || row.form_id === null))));
        return [[{ total: invalid ? 1 : 0 }]];
      }
      if (sql.includes('COALESCE(SUM(days), 0) AS balance') && sql.includes('GROUP BY employee_id, leave_type')) {
        const grouped = new Map();
        for (const row of state.transactions) {
          if (values[3] && row.created_at === 'post-cutover') continue;
          if (row.leave_year !== values[0] || !values.slice(1, 3).includes(row.leave_type)) continue;
          const key = `${row.employee_id}|${row.leave_type}`;
          grouped.set(key, (grouped.get(key) || 0) + Number(row.days));
        }
        return [[...grouped].map(([key, balance]) => {
          const [employee_id, leave_type] = key.split('|');
          return { employee_id, leave_type, balance };
        })];
      }
      if (sql.includes('FROM leave_transactions') && sql.includes('FOR UPDATE'))
        return [state.transactions.filter((row) => row.leave_year === values[0] && values.slice(1).includes(row.leave_type))];
      if (sql.includes('COUNT(*) AS total FROM leave_accounts'))
        return [[{ total: state.accounts.filter((row) => row.leave_year === values[0] && values.slice(1).includes(row.leave_type) && row.allowance !== 0).length }]];
      if (sql.startsWith('INSERT IGNORE INTO leave_transactions')) {
        const [employee_id, leave_year, leave_type, days, form_id] = values;
        if (!state.transactions.some((row) => row.form_id === form_id && row.leave_year === leave_year && row.leave_type === leave_type && row.transaction_type === 'DEDUCTION'))
          state.transactions.push({ employee_id, leave_year, leave_type, transaction_type: 'DEDUCTION', days, form_id });
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('INSERT INTO leave_transactions')) {
        const [employee_id, leave_year, leave_type, days] = values;
        state.transactions.push({ employee_id, leave_year, leave_type, transaction_type: 'YEAR_END_RESET', days, form_id: null });
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('UPDATE leave_accounts')) {
        for (const account of state.accounts)
          if (account.leave_year === values[0] && values.slice(1).includes(account.leave_type)) account.allowance = 0;
        return [{ affectedRows: 1 }];
      }
      if (sql.includes('INTO system_settings')) {
        if (values[0] === 'leave_closed_year_2026') state.setting = values[1];
        else state.cutover = '2000-01-01 00:00:02';
        return [{ affectedRows: 1 }];
      }
      if (sql.includes('INSERT INTO audit_logs')) {
        if (auditFails) throw new Error('Synthetic audit failure');
        state.audits.push(values);
        return [{ affectedRows: 1 }];
      }
      assert.fail(`Unexpected closure query: ${sql}`);
    }
  };
  return {
    state,
    counts,
    db: { getConnection: async () => connection }
  };
}

test('startup closure applies once, preserves other years, and rejects a conflicting rerun', async () => {
  const f = closureFixture();
  const options = { database: 'qa_hris', db: f.db };
  f.state.transactions.push({ employee_id: 'EMP-1', leave_year: 2027, leave_type: 'VL', transaction_type: 'DEDUCTION', days: -1, form_id: 78 });
  const nextYear = structuredClone(f.state.transactions.filter((row) => row.leave_year === 2027));
  const applied = await run2026LeaveClosure(options);
  assert.deepEqual(f.state.transactions.filter((row) => row.leave_year === 2027), nextYear);
  assert.equal(applied.result, 'applied');
  assert.equal(f.state.setting, '1');
  assert.equal(f.state.accounts[0].allowance, 0);
  assert.equal(f.state.audits.length, 1);
  assert.equal(f.state.audits[0][0], 'system');
  assert.equal(f.state.transactions.filter((row) => row.leave_year === 2026).reduce((sum, row) => sum + row.days, 0), 0);
  assert.equal((await run2026LeaveClosure(options)).result, 'already closed');
  assert.equal(f.state.transactions.filter((row) => row.transaction_type === 'YEAR_END_RESET').length, 1);
  assert.equal(f.state.audits.length, 1);
  f.state.transactions[0].days = 6;
  await assert.rejects(run2026LeaveClosure(options), /closure flag exists but a balance is nonzero/);
});

test('an existing 2026 closure records its rollout cutover before accepting later corrections', async () => {
  const f = closureFixture();
  f.state.setting = '1';
  f.state.accounts[0].allowance = 0;
  f.state.transactions.push({
    employee_id: 'EMP-1', leave_year: 2026, leave_type: 'VL',
    transaction_type: 'YEAR_END_RESET', days: -5, form_id: null
  });

  assert.equal((await run2026LeaveClosure({ database: 'qa_hris', db: f.db })).result, 'already closed');
  assert.equal(f.state.cutover, '2000-01-01 00:00:02');
  assert.equal(f.counts.commits, 1);
  assert.equal(f.counts.rollbacks, 0);
});

test('2026 close permits post-cutover balance corrections but rejects a new automatic grant', async () => {
  const f = closureFixture();
  const options = { database: 'qa_hris', db: f.db };
  await run2026LeaveClosure(options);
  f.state.transactions.push({ employee_id: 'EMP-1', leave_year: 2026, leave_type: 'VL', transaction_type: 'MANUAL_ADJUSTMENT', days: 2, form_id: null, created_at: 'post-cutover' });
  assert.equal((await run2026LeaveClosure(options)).result, 'already closed');
  f.state.transactions.push({ employee_id: 'EMP-1', leave_year: 2026, leave_type: 'VL', transaction_type: 'GRANT', days: 5, form_id: null, created_at: 'post-cutover' });
  await assert.rejects(run2026LeaveClosure(options), /post-closure transaction that is not allowed/);
});

test('2026 closure rejects an unlinked post-cutover deduction', async () => {
  const f = closureFixture();
  const options = { database: 'qa_hris', db: f.db };
  await run2026LeaveClosure(options);
  f.state.transactions.push(
    { employee_id: 'EMP-1', leave_year: 2026, leave_type: 'VL', transaction_type: 'MANUAL_ADJUSTMENT', days: 1, form_id: null, created_at: 'post-cutover' },
    { employee_id: 'EMP-1', leave_year: 2026, leave_type: 'VL', transaction_type: 'DEDUCTION', days: -1, form_id: null, created_at: 'post-cutover' }
  );
  await assert.rejects(run2026LeaveClosure(options), /post-closure transaction that is not allowed/);
});

test('2026 closure rolls back every write if audit logging fails', async () => {
  const f = closureFixture({ auditFails: true });
  const before = structuredClone(f.state);
  await assert.rejects(
    run2026LeaveClosure({ database: 'qa_hris', db: f.db }),
    /Synthetic audit failure/
  );
  assert.deepEqual(f.state, before);
  assert.equal(f.counts.commits, 0);
  assert.equal(f.counts.rollbacks, 1);
});

test('startup closure rejects missing or mismatched database identity without writes', async () => {
  const f = closureFixture();
  const before = structuredClone(f.state);
  await assert.rejects(run2026LeaveClosure({ db: f.db }), /Set DB_NAME explicitly/);
  await assert.rejects(run2026LeaveClosure({ database: 'wrong_db', db: f.db }), /does not match DB_NAME/);
  assert.deepEqual(f.state, before);
  assert.equal(f.counts.commits, 0);
});

test('cross-year leave requires a valid half-day allocation with matching totals and calendar capacity', () => {
  const data = {
    ...leave,
    dateFrom: '2026-12-31',
    dateTo: '2027-01-02',
    days: 2
  };
  assert.deepEqual(
    Leave.allocations({ ...data, yearAllocation: { 2026: 0.5, 2027: 1.5 } }),
    [
      { year: 2026, days: 0.5 },
      { year: 2027, days: 1.5 }
    ]
  );
  assert.deepEqual(Leave.allocations({ ...data, days: 3 }), [
    { year: 2026, days: 1 },
    { year: 2027, days: 2 }
  ]);
  for (const input of [
    data,
    { ...data, yearAllocation: { 2026: 1.5, 2027: 0.5 } },
    { ...data, yearAllocation: { 2026: 0.25, 2027: 1.75 } },
    { ...data, yearAllocation: { 2026: 0.5, 2027: 0.5 } },
    { ...data, dateTo: '2028-01-02' }
  ])
    assert.throws(() => Leave.allocations(input), { status: 400 });
});

test('Offset reserves earliest-expiring lots, survives approval after expiry, and releases on rejection', async (t) => {
  const f = fixture(t);
  const today = manilaDate();
  const future = new Date(`${today}T00:00:00Z`);
  future.setUTCDate(future.getUTCDate() + 4);
  const expires = future.toISOString().slice(0, 10);
  f.state().offsetLots.push(
    { id: 1, employee_id: employee.record_id, source_form_id: 10, amount: 1, expires_on: '2000-01-01' },
    { id: 2, employee_id: employee.record_id, source_form_id: 11, amount: 1, expires_on: expires },
    { id: 3, employee_id: employee.record_id, source_form_id: 12, amount: 1, expires_on: `${expires.slice(0, 4)}-12-31` }
  );
  const data = { leaveType: 'Offset', payType: 'WITH_PAY', periods: [
    { dateFrom: today, dateTo: today, days: 1.5 }
  ] };
  await Leave.reserveOffset(f.db, employee, 50, data);
  assert.deepEqual(f.state().offsetAllocations.map(({ lot_id, amount }) => [lot_id, amount]), [[2, 1], [3, 0.5]]);
  assert.equal(await Leave.offsetAvailable(f.db, employee.record_id), 0.5);
  f.state().offsetLots.find((row) => row.id === 2).expires_on = '2000-01-01';
  await Leave.consumeOffset(f.db, 50, data);
  assert.equal(f.state().offsetAllocations.filter((row) => row.leave_form_id === 50).every((row) => row.allocation_status === 'CONSUMED'), true);
  await Leave.reserveOffset(f.db, employee, 51, {
    ...data,
    periods: [{ dateFrom: today, dateTo: today, days: 0.5 }]
  });
  await Leave.releaseOffsetReservation(f.db, 51);
  assert.equal(f.state().offsetAllocations.find((row) => row.leave_form_id === 51).allocation_status, 'RELEASED');
  await Leave.awardOffset(f.db, employee, 99, today);
  await Leave.awardOffset(f.db, employee, 99, today);
  assert.equal(f.state().offsetLots.filter((row) => row.source_form_id === 99).length, 1);
});

test('final approval of a business form marked For Offset awards one token', async (t) => {
  const f = fixture(t);
  f.addForm(1, { forOffset: true });
  f.state().forms[0].template_key = 'official-business-trip';
  f.state().forms[0].form_data = JSON.stringify({ forOffset: true });

  await reviewUserForm(f.req(), 1, 'APPROVED', '', signature);

  assert.equal(f.state().forms[0].status, 'APPROVED');
  assert.equal(f.state().offsetLots.length, 1);
  assert.equal(f.state().offsetLots[0].source_form_id, 1);
});

test('allowances and historical deductions are idempotent and remain separate by year and leave type', async (t) => {
  const f = fixture(t);
  f.state().ledger.push(
    { id: employee.record_id, year: 2026, type: 'SL', days: 5, formId: null },
    { id: employee.record_id, year: 2026, type: 'VL', days: 5, formId: null },
    { id: employee.record_id, year: 2027, type: 'SL', days: 5, formId: null },
    { id: employee.record_id, year: 2027, type: 'VL', days: 5, formId: null }
  );
  f.addForm(1, { ...leave, days: 1.5 });
  f.state().forms[0].status = 'APPROVED';
  for (let read = 0; read < 2; read++) {
    const result = await Leave.getBalances(f.db, employee, EMAIL, 2026);
    assert.equal(result.SL, 5);
    assert.equal(result.VL, 3.5);
  }
  assert.equal(f.state().ledger.length, 5);
  assert.equal((await Leave.getBalances(f.db, employee, EMAIL, 2027)).VL, 5);
  assert.equal(
    f.state().ledger.filter((entry) => entry.formId === 1).length,
    1
  );
  assert.equal((await Leave.getBalances(f.db, employee, EMAIL, 2025)).VL, 0);
});

test('paid leave preflight does not deduct; ineligible and pre-regularization requests cannot use allowances', async (t) => {
  const f = fixture(t);
  f.state().ledger.push({ id: employee.record_id, year: 2026, type: 'VL', days: 5, formId: null });
  await Leave.validatePaidLeave(f.db, employee, EMAIL, leave);
  assert.equal(
    f.state().ledger.filter((entry) => entry.formId !== null).length,
    0
  );
  for (const changed of [
    { status: 'Probationary' },
    { rank: 'Rank & File' },
    { record_status: 'Archived' },
    { rank: '' }
  ]) {
    const person = { ...employee, ...changed };
    const balances = await Leave.getBalances(f.db, person, EMAIL, 2026);
    if (changed.rank === 'Rank & File') {
      assert.equal(balances.balances.VL.eligible, false);
      assert.equal(balances.balances.SIL.eligible, true);
    } else if (changed.rank !== undefined) {
      assert.equal(balances.balances.VL.eligible, false);
      assert.equal(balances.balances.SL.eligible, false);
      assert.equal(balances.balances.SIL.eligible, false);
    } else assert.equal(balances.eligible, false);
    await assert.rejects(
      Leave.validatePaidLeave(f.db, person, EMAIL, leave),
      /(Regular status|not enabled)/
    );
  }
  await assert.rejects(
    Leave.validatePaidLeave(f.db, employee, EMAIL, {
      ...leave,
      dateFrom: '2025-12-31'
    }),
    /on or after regularization/
  );
  const before = structuredClone(f.state());
  await Leave.validatePaidLeave(f.db, null, EMAIL, {
    ...leave,
    payType: 'WITHOUT_PAY'
  });
  assert.deepEqual(f.state(), before);
});

test('final HR approval locks employee identity, deducts once, persists balances and prevents overdraw', async (t) => {
  const f = fixture(t);
  f.state().ledger.push(
    { id: employee.record_id, year: 2026, type: 'VL', days: 5, formId: null },
    { id: employee.record_id, year: 2026, type: 'SL', days: 5, formId: null }
  );
  f.addForm(1);
  assert.equal(
    (await reviewUserForm(f.req(), 1, 'APPROVED', '', signature)).status,
    'APPROVED'
  );
  assert.equal(
    f.state().ledger.filter((entry) => entry.formId === 1).length,
    1
  );
  assert.equal(JSON.parse(f.state().forms[0].form_data).vlBalance, 2);
  assert.equal(JSON.parse(f.state().forms[0].form_data).slBalance, 5);
  assert.equal(f.state().tasks[0].state, 'COMPLETED');
  const locks = f.calls.filter((call) =>
    call.sql.includes('SELECT e.record_id FROM user_roles u JOIN employees e')
  );
  assert.ok(
    locks.length > 0 && locks.every((call) => call.sql.endsWith('FOR UPDATE'))
  );
  await assert.rejects(reviewUserForm(f.req(), 1, 'APPROVED', '', signature), {
    status: 409
  });
  f.addForm(2);
  const before = structuredClone(f.state());
  await assert.rejects(
    reviewUserForm(f.req(), 2, 'APPROVED', '', signature),
    /Insufficient VL balance/
  );
  assert.deepEqual(f.state(), before);
  assert.equal(f.counts.commits, 1);
});

test('a later-year balance failure does not write a partial deduction', async (t) => {
  const f = fixture(t);
  f.state().ledger.push(
    { id: employee.record_id, year: 2026, type: 'VL', days: 5, formId: null },
    { id: employee.record_id, year: 2027, type: 'VL', days: 5, formId: null }
  );
  f.addForm(1, {
    ...leave,
    dateFrom: '2026-12-30',
    dateTo: '2027-01-06',
    days: 8,
    yearAllocation: { 2026: 2, 2027: 6 }
  });
  const before = structuredClone(f.state());
  await assert.rejects(
    reviewUserForm(f.req(), 1, 'APPROVED', '', signature),
    /Insufficient VL balance for 2027/
  );
  assert.equal(f.calls.some((call) => call.sql.includes('INSERT IGNORE INTO leave_transactions')), false);
  assert.deepEqual(f.state(), before);
  assert.equal(f.counts.rollbacks, 1);
  assert.equal(f.counts.commits, 0);
});

test('audit failure rolls back leave approval, deductions, grants and task changes', async (t) => {
  const f = fixture(t);
  f.state().ledger.push({ id: employee.record_id, year: 2026, type: 'VL', days: 5, formId: null });
  f.addForm(1);
  const before = structuredClone(f.state());
  f.failAudit();
  await assert.rejects(
    reviewUserForm(f.req(), 1, 'APPROVED', '', signature),
    /Synthetic audit failure/
  );
  assert.deepEqual(f.state(), before);
  assert.equal(f.counts.releases, 1);
  assert.equal(f.counts.commits, 0);
});

test('another owner or missing approval signature blocks deductions; rejection consumes no leave', async (t) => {
  const f = fixture(t);
  f.addForm(1);
  await assert.rejects(
    reviewUserForm(
      f.req('other@example.invalid'),
      1,
      'APPROVED',
      '',
      signature
    ),
    { status: 409 }
  );
  await assert.rejects(reviewUserForm(f.req(), 1, 'APPROVED'), /signature/i);
  assert.equal(f.state().ledger.length, 0);
  await reviewUserForm(f.req(), 1, 'REJECTED', 'Synthetic documented reason');
  assert.equal(f.state().ledger.length, 0);
  assert.equal(f.state().forms[0].status, 'REJECTED');
});

test('malformed historical year allocation rolls back a balance read and releases the connection', async (t) => {
  const f = fixture(t);
  f.addForm(1, {
    ...leave,
    dateFrom: '2026-12-31',
    dateTo: '2027-01-02',
    days: 2
  });
  f.state().forms[0].status = 'APPROVED';
  const before = structuredClone(f.state());
  await assert.rejects(
    Leave.getMyLeaveBalances(f.req(), 2026),
    /older approved leave request/
  );
  assert.deepEqual(f.state(), before);
  assert.deepEqual(f.counts, { commits: 0, rollbacks: 1, releases: 1 });
});

test('assigned HR final approval at HEAD stage deducts paid leave once and records the Head HR notice', async (t) => {
  const f = fixture(t);
  f.state().ledger.push({ id: employee.record_id, year: 2026, type: 'VL', days: 5, formId: null });
  f.addForm(1);
  Object.assign(f.state().forms[0], { submitter_role: 'HR', review_stage: 'HEAD', head_reviewer_email: HR });
  f.state().tasks[0].stage = 'HEAD';
  await reviewUserForm(f.req(), 1, 'APPROVED', '', signature);
  assert.equal(f.state().forms[0].status, 'APPROVED');
  assert.equal(f.state().ledger.filter((entry) => entry.formId === 1).length, 1);
  assert.deepEqual(JSON.parse(f.state().forms[0].form_data).hrApprovalNoticeTo, ['head-hr@example.invalid']);
  const ledger = structuredClone(f.state().ledger);
  await assert.rejects(reviewUserForm(f.req(), 1, 'APPROVED', '', signature), { status: 409 });
  assert.deepEqual(f.state().ledger, ledger);
});

test('rank defaults and annual amounts use employee rank', () => {
  assert.deepEqual(Rules.defaultsFor({ rank: 'Rank and File' }), { SIL: true, SL: false, VL: false });
  assert.equal(Rules.standardAllowance({ rank: 'Supervisor' }, 'SL'), 3);
  assert.equal(Rules.standardAllowance({ rank: 'Manager' }, 'VL'), 5);
  assert.equal(Rules.standardAllowance({ rank: 'Officer' }, 'VL'), 0);
});

test('SIL eligibility date is the exact first anniversary', () => {
  assert.equal(Rules.silDueDate({ date_employed: '2025-03-01' }), '2026-03-01');
  assert.equal(Rules.silDueDate({ date_employed: '2024-02-29' }), '2025-02-28');
  assert.equal(Rules.defaultsFor({ rank: 'Rank & File' }).SIL, true);
});

test('duration validation rejects overlapping ranges and accepts half-days', () => {
  assert.deepEqual(Rules.validatePeriods({ periods: [
    { dateFrom: '2026-12-01', dateTo: '2026-12-02', days: 1.5 },
    { dateFrom: '2026-12-02', dateTo: '2026-12-02', days: 0.5 }
  ] }), ['Duration date ranges cannot overlap.']);
  assert.deepEqual(Rules.validatePeriods({ periods: [
    { dateFrom: '2026-12-01', dateTo: '2026-12-02', days: 1.5 }
  ] }), []);
});

test('Offset counts approval day unless Sunday and skips Sundays', () => {
  assert.equal(Rules.offsetExpiry('2026-12-07'), '2027-02-13');
  assert.equal(Rules.offsetExpiry('2026-12-06'), '2027-02-13');
});
