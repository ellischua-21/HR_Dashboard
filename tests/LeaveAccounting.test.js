const test = require('node:test');
const assert = require('node:assert/strict');
const { pool } = require('../server/db/database');
const Leave = require('../server/services/LeaveService');
const { run2026LeaveClosure } = require('../server/db/Close2026Leave');
const { reviewUserForm } = require('../server/services/FormService');
const { accountIdentityMock } = require('./helpers/AccountFixtures');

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
    leave2026Closed: false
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
      if (sql.includes('FROM system_settings'))
        return [state.leave2026Closed ? [{ setting_value: '1' }] : []];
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
        const key = values.join('|'),
          exists = state.accounts.includes(key);
        if (!exists) state.accounts.push(key);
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

test('closed 2026 leave stays at zero while 2027 allowance remains normal', async (t) => {
  const f = fixture(t);
  f.close2026();
  assert.deepEqual(await Leave.getBalances(f.db, employee, EMAIL, 2026), {
    year: 2026,
    eligible: true,
    SL: 0,
    VL: 0
  });
  assert.equal(f.state().ledger.length, 0);
  assert.ok(f.calls.some((call) => call.values[1] === 2026 && call.values[3] === 0));
  await assert.rejects(
    Leave.validatePaidLeave(f.db, employee, EMAIL, leave),
    /Insufficient VL balance for 2026/
  );

  assert.deepEqual(await Leave.getBalances(f.db, employee, EMAIL, 2027), {
    year: 2027,
    eligible: true,
    SL: 5,
    VL: 5
  });
});

function closureFixture({ database = 'qa_hris', auditFails = false } = {}) {
  const employeeRow = { record_id: 'EMP-1', personal_email: EMAIL };
  const state = {
    setting: null,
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
        return [state.setting ? [{ setting_value: state.setting }] : []];
      if (sql.includes('FROM employees WHERE LOWER(TRIM(personal_email))'))
        return [[{ record_id: employeeRow.record_id }]];
      if (sql.includes('LEFT JOIN employees')) return [[]];
      if (sql.includes("template_key = 'leave-2026'"))
        return [[{
          id: 77,
          user_email: EMAIL,
          form_data: JSON.stringify({
            leaveType: 'Vacation Leave (VL)', payType: 'WITH_PAY',
            dateFrom: '2026-05-01', dateTo: '2026-05-01', days: 1
          })
        }]];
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
      if (sql.startsWith('INSERT INTO system_settings')) { state.setting = values[1]; return [{ affectedRows: 1 }]; }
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

test('allowances and historical deductions are idempotent and remain separate by year and leave type', async (t) => {
  const f = fixture(t);
  f.addForm(1, { ...leave, days: 1.5 });
  f.state().forms[0].status = 'APPROVED';
  for (let read = 0; read < 2; read++)
    assert.deepEqual(await Leave.getBalances(f.db, employee, EMAIL, 2026), {
      year: 2026,
      eligible: true,
      SL: 5,
      VL: 3.5
    });
  assert.equal(f.state().ledger.length, 3);
  assert.deepEqual(await Leave.getBalances(f.db, employee, EMAIL, 2027), {
    year: 2027,
    eligible: true,
    SL: 5,
    VL: 5
  });
  assert.equal(
    f.state().ledger.filter((entry) => entry.formId === 1).length,
    1
  );
  assert.deepEqual(await Leave.getBalances(f.db, employee, EMAIL, 2025), {
    year: 2025,
    eligible: true,
    SL: 0,
    VL: 0
  });
});

test('paid leave preflight does not deduct; ineligible and pre-regularization requests cannot use allowances', async (t) => {
  const f = fixture(t);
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
    assert.deepEqual(await Leave.getBalances(f.db, person, EMAIL, 2026), {
      year: 2026,
      eligible: false,
      SL: 0,
      VL: 0
    });
    await assert.rejects(
      Leave.validatePaidLeave(f.db, person, EMAIL, leave),
      /Regular status/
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
    call.sql.includes('LOWER(TRIM(personal_email))')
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

test('a later-year balance failure rolls back the earlier-year deduction and grant', async (t) => {
  const f = fixture(t);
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
  assert.ok(
    f.calls.some(
      (call) =>
        call.sql.includes('INSERT INTO leave_transactions') &&
        call.values[4] === 1
    )
  );
  assert.deepEqual(f.state(), before);
  assert.equal(f.counts.rollbacks, 1);
  assert.equal(f.counts.commits, 0);
});

test('audit failure rolls back leave approval, deductions, grants and task changes', async (t) => {
  const f = fixture(t);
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
