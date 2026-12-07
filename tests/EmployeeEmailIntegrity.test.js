const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { pool } = require('../server/db/database');
const { EMP_FIELDS, F, LISTS } = require('../server/config/EmployeeSchema');
const {
  saveEmployee,
  listEmployees,
  archiveEmployee,
  restoreEmployee
} = require('../server/services/EmployeeService');
const { importEmployees } = require('../server/services/ImportService');
const { processDueSeparationArchives } = require('../server/services/EmployeeArchiveService');
const { validateEmployee, isSeparationDue } = require('../server/utils/Validation');
const { approveAccountRequest } = require('../server/services/AccountService');
const { getCurrentUser } = require('../server/middleware/Auth');
const {
  acquireEmployeeIdentityLock
} = require('../server/utils/EmployeeIdentityLock');

const normalized = (value) =>
  String(value || '')
    .trim()
    .toLowerCase();
const admin = {
  email: 'setup@example.invalid',
  login_email: 'setup@example.invalid',
  employee_record_id: null,
  role: 'ADMIN',
  active: 1,
  is_setup_admin: 1
};
const req = { session: { userEmail: admin.email } };
function employee(number, email = '') {
  const row = { personal_email: email };
  for (const field of EMP_FIELDS) {
    if (!F.has(field, 'R') || F.has(field, 'C')) continue;
    row[field[0]] =
      field[2] === 'email'
        ? ''
        : field[2] === 'list'
        ? LISTS[field[4]][0]
        : field[2] === 'date'
          ? '2000-01-01'
          : field[2] === 'number'
            ? '1'
            : 'Synthetic';
  }
  return {
    ...row,
    emp_no: number,
    record_id: number,
    name: 'Synthetic Employee',
    record_status: 'Active'
  };
}

// Models cooperating connections and transactions; not a MySQL concurrency test.
function database(t, initial = []) {
  const state = {
    employees: structuredClone(initial),
    accounts: [structuredClone(admin)],
    requests: [],
    roleChangeBlockers: [],
    events: [],
    writes: [],
    counter: 20,
    leave_accounts: [],
    leave_transactions: [],
    leave_eligibility_overrides: [],
    offset_leave_lots: [],
    incident_reports: [],
    incident_participants: [],
    incident_case_subjects: [],
    user_forms: [],
    audit_logs: []
  };
  const employeeIdFor = (row) => {
    if (row.employee_record_id) return row.employee_record_id;
    const matches = state.employees.filter(
      (employee) => normalized(employee.personal_email) === normalized(row.email)
    );
    if (matches.length !== 1) return null;
    row.employee_record_id = matches[0].record_id;
    return row.employee_record_id;
  };
  const accountRow = (row) => ({
    ...row,
    login_email: row.login_email || row.email,
    employee_record_id: employeeIdFor(row)
  });
  const requestRow = (row) => ({
    ...row,
    employee_record_id: employeeIdFor(row)
  });
  let holder = null;
  const waiting = [];
  async function execute(sql, values = [], connection = null) {
    if (sql.includes('GET_LOCK(')) {
      if (holder)
        await new Promise((resolve) => waiting.push({ resolve, connection }));
      else holder = connection;
      state.events.push('lock');
      return [[{ acquired: 1 }]];
    }
    if (sql.includes('RELEASE_LOCK(')) {
      assert.equal(holder, connection);
      const next = waiting.shift();
      holder = next?.connection || null;
      state.events.push('unlock');
      next?.resolve();
      return [[{ released: 1 }]];
    }
    if (sql.includes('LEFT JOIN employees ue')) {
      const [email, , , employeeId] = values;
      const accountConflict = state.accounts.map(accountRow).some((row) => {
        if (row.employee_record_id === employeeId) return false;
        const employee = state.employees.find(
          (item) => item.record_id === row.employee_record_id
        );
        return [
          row.email,
          row.login_email,
          employee?.corp_email || employee?.personal_email
        ].some((value) => normalized(value) === normalized(email));
      });
      const requestConflict = state.requests.map(requestRow).some((row) => {
        if (row.employee_record_id === employeeId) return false;
        const employee = state.employees.find(
          (item) => item.record_id === row.employee_record_id
        );
        return [row.email, employee?.corp_email || employee?.personal_email].some(
          (value) => normalized(value) === normalized(email)
        );
      });
      return [accountConflict || requestConflict ? [{ found: 1 }] : []];
    }
    if (sql.startsWith('SELECT 1 FROM user_roles WHERE employee_record_id')) {
      const employeeId = values[0];
      return [
        [
          ...state.accounts.map(accountRow),
          ...state.requests.map(requestRow)
        ].some((row) => row.employee_record_id === employeeId)
          ? [{ found: 1 }]
          : []
      ];
    }
    if (sql.startsWith('SELECT 1 FROM user_roles')) {
      const email = normalized(values[0]);
      return [
        [...state.accounts, ...state.requests].some(
          (row) => normalized(row.email) === email
        )
          ? [{ found: 1 }]
          : []
      ];
    }
    if (sql.startsWith('SELECT employee_record_id FROM user_roles'))
      return [
        state.accounts
          .filter((row) => normalized(row.email) === normalized(values[0]))
          .map((row) => ({ employee_record_id: employeeIdFor(row) }))
      ];
    if (sql.startsWith('SELECT employee_record_id FROM account_requests'))
      return [
        state.requests
          .filter((row) => normalized(row.email) === normalized(values[0]))
          .map((row) => ({ employee_record_id: employeeIdFor(row) }))
      ];
    if (sql.startsWith('SELECT employee_record_id AS record_id FROM user_roles'))
      return [
        [
          ...state.accounts
            .filter((row) => normalized(row.email) === normalized(values[0]))
            .map((row) => ({ record_id: employeeIdFor(row) })),
          ...state.requests
            .filter((row) => normalized(row.email) === normalized(values[1]))
            .map((row) => ({ record_id: employeeIdFor(row) }))
        ].filter((row) => row.record_id)
      ];
    if (sql.startsWith('SELECT record_status FROM employees WHERE record_id'))
      return [state.employees.filter((row) => row.record_id === values[0])];
    if (sql.includes('COALESCE(NULLIF(TRIM(corp_email), \'\'), personal_email)'))
      return [
        state.employees
          .filter(
            (row) =>
              normalized(row.corp_email) || normalized(row.personal_email)
                ? normalized(row.corp_email || row.personal_email) === normalized(values[0])
                : false
          )
          .slice(0, 2)
      ];
    if (sql.startsWith('SELECT record_id, record_status, status, separation_date'))
      return [state.employees.filter((row) => row.record_id === values[0])];
    if (sql.startsWith('SELECT record_id, name, personal_email, emp_no'))
      return [state.employees.filter((row) => row.record_id === values[0])];
    if (sql.startsWith('SELECT record_id, emp_no FROM employees FOR UPDATE'))
      return [state.employees.map(({ record_id, emp_no }) => ({ record_id, emp_no }))];
    if (sql.startsWith('SELECT 1 FROM employees WHERE record_id = ?'))
      return [state.employees.some((row) => row.record_id === values[0]) ? [{ found: 1 }] : []];
    if (sql.startsWith('SELECT record_id, status, separation_date, record_status'))
      return [state.employees.filter((row) => row.record_id === values[0])];
    if (sql.startsWith('SELECT record_id, personal_email, record_status'))
      return [state.employees.filter((row) => row.record_id === values[0])];
    if (sql.startsWith('SELECT record_id, personal_email, emp_no, record_status'))
      return [state.employees.filter((row) => row.record_id === values[0])];
    if (sql.includes('FROM user_roles WHERE email = ? LIMIT 1'))
      return [
        state.accounts
          .filter((row) => normalized(row.email) === normalized(values[0]))
          .map(accountRow)
      ];
    if (sql.startsWith('SELECT role, active FROM user_roles WHERE employee_record_id'))
      return [state.accounts.map(accountRow).filter((row) => row.employee_record_id === values[0])];
    if (sql.startsWith('SELECT email, login_email FROM user_roles WHERE employee_record_id'))
      return [state.accounts.map(accountRow).filter((row) => row.employee_record_id === values[0])];
    if (sql.startsWith('SELECT email, login_email, role') && sql.includes('FROM user_roles WHERE employee_record_id'))
      return [state.accounts.map(accountRow).filter((row) => row.employee_record_id === values[0])];
    if (sql.includes('FROM user_roles WHERE employee_record_id = ?'))
      return [state.accounts.map(accountRow).filter((row) => row.employee_record_id === values[0])];
    if (sql.includes('FROM account_requests WHERE employee_record_id = ?'))
      return [state.requests.map(requestRow).filter((row) => row.employee_record_id === values[0])];
    if (sql.includes("FROM user_roles a WHERE a.role = 'ADMIN'")) {
      const total = state.accounts.filter((account) => {
        if (account.role !== 'ADMIN' || !account.active) return false;
        const recordId = employeeIdFor(account);
        const employee = state.employees.find((row) => row.record_id === recordId);
        return (account.is_setup_admin && !recordId) ||
          (employee && employee.record_status !== 'Archived');
      }).length;
      return [[{ total }]];
    }
    if (
      sql.startsWith('SELECT record_id FROM employees') &&
      sql.includes('separation_date <= ?') &&
      sql.includes('LOWER(TRIM(personal_email))')
    )
      return [
        state.employees
          .filter(
            (row) =>
              normalized(row.personal_email) === normalized(values[0]) &&
              row.record_status !== 'Archived' &&
              values.slice(1, -1).includes(row.status) &&
              row.separation_date <= values.at(-1)
          )
          .slice(0, 2)
      ];
    if (
      sql.startsWith('SELECT record_id FROM employees') &&
      sql.includes('separation_date <= ?') &&
      sql.includes('COALESCE(record_status')
    )
      return [
        state.employees
          .filter(
            (row) =>
              row.record_status !== 'Archived' &&
              values.slice(0, -1).includes(row.status) &&
              row.separation_date <= values.at(-1)
          )
          .map((row) => ({ record_id: row.record_id }))
      ];
    if (sql.startsWith('SELECT COUNT(*) AS total FROM employees WHERE record_status')) {
      const archived = sql.includes("record_status = 'Archived'");
      return [[{
        total: state.employees.filter((row) =>
          archived ? row.record_status === 'Archived' : row.record_status !== 'Archived'
        ).length
      }]];
    }
    if (sql.includes('FROM employees WHERE record_status') && sql.includes('ORDER BY')) {
      const archived = sql.includes("record_status = 'Archived'");
      return [state.employees
        .filter((row) => archived ? row.record_status === 'Archived' : row.record_status !== 'Archived')
        .map((row) => ({ ...row, account_active: Number(state.accounts.some((account) =>
          employeeIdFor(account) === row.record_id && account.active
        )) }))];
    }
    if (
      sql.includes('FROM employees') &&
      sql.includes('COALESCE(record_status')
    )
      return [
        state.employees
          .filter(
            (row) =>
              normalized(row.personal_email) === normalized(values[0]) &&
              row.record_status !== 'Archived'
          )
          .slice(0, 2)
      ];
    if (sql.startsWith('SELECT record_id FROM employees WHERE emp_no'))
      return [
        state.employees
          .filter(
            (row) => row.emp_no === values[0] && row.record_id !== values[1]
          )
          .slice(0, 1)
      ];
    if (sql.startsWith('SELECT record_id FROM employees WHERE REPLACE(TRIM(emp_no)'))
      return [
        state.employees
          .filter(
            (row) =>
              String(row.emp_no || '').replaceAll('-', '') === values[0] &&
              row.record_id !== (values[1] || '')
          )
          .slice(0, 1)
      ];
    if (
      sql.startsWith(
        'SELECT record_id FROM employees WHERE LOWER(TRIM(personal_email))'
      )
    )
      return [
        state.employees
          .filter(
            (row) =>
              normalized(row.personal_email) === values[0] &&
              row.record_id !== values[1]
          )
          .slice(0, 1)
      ];
    if (sql.startsWith('SELECT personal_email FROM employees'))
      return [state.employees];
    if (sql.includes('FROM user_roles u LEFT JOIN employees e'))
      return [
        state.accounts.map((account) => {
          const row = accountRow(account);
          const employee = state.employees.find(
            (item) => item.record_id === row.employee_record_id
          );
          return {
            ...row,
            personal_email: employee?.personal_email || null,
            corp_email: employee?.corp_email || null
          };
        })
      ];
    if (sql.includes('FROM account_requests r LEFT JOIN employees e'))
      return [
        state.requests.map((request) => {
          const row = requestRow(request);
          const employee = state.employees.find(
            (item) => item.record_id === row.employee_record_id
          );
          return {
            ...row,
            personal_email: employee?.personal_email || null,
            corp_email: employee?.corp_email || null
          };
        })
      ];
    if (sql.startsWith('SELECT emp_no FROM employees'))
      return [state.employees];
    if (sql.startsWith('SELECT * FROM employees WHERE record_id'))
      return [state.employees.filter((row) => row.record_id === values[0])];
    if (sql.startsWith('SELECT counter_value'))
      return [[{ counter_value: state.counter }]];
    if (sql.startsWith('UPDATE counters')) {
      state.counter = Number(values[0]);
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('SELECT COALESCE(MAX(seq_no)'))
      return [[{ last_value: state.counter }]];
    if (sql.startsWith('INSERT INTO employees')) {
      const keys = [...sql.split('VALUES')[0].matchAll(/`([^`]+)`/g)].map(
        (match) => match[1]
      );
      state.employees.push(
        Object.fromEntries(keys.map((key, index) => [key, values[index]]))
      );
      state.writes.push('employee');
      return [{ affectedRows: 1 }];
    }
    if (sql === "SHOW COLUMNS FROM employees LIKE 'record_id'")
      return [[{ Type: 'varchar(191)' }]];
    if (sql === 'UPDATE employees SET record_id = ? WHERE record_id = ?') {
      const row = state.employees.find((row) => row.record_id === values[1]);
      if (!row) return [{ affectedRows: 0 }];
      row.record_id = values[0];
      for (const table of [
        'leave_accounts',
        'leave_transactions',
        'leave_eligibility_overrides',
        'offset_leave_lots',
        'incident_reports',
        'incident_participants',
        'incident_case_subjects'
      ]) {
        for (const ref of state[table])
          for (const column of ['employee_id', 'reporter_employee_id', 'reported_employee_id', 'employee_record_id'])
            if (ref[column] === values[1]) ref[column] = values[0];
      }
      return [{ affectedRows: 1 }];
    }
    if (sql === 'UPDATE employees SET record_id = ?, emp_no = ? WHERE record_id = ?') {
      const row = state.employees.find((row) => row.record_id === values[2]);
      if (!row) return [{ affectedRows: 0 }];
      row.record_id = values[0];
      row.emp_no = values[1];
      return [{ affectedRows: 1 }];
    }
    const referenceUpdate = sql.match(/^UPDATE `([^`]+)` SET `([^`]+)` = \? WHERE `\2` = \?$/);
    if (referenceUpdate) {
      const [, table, column] = referenceUpdate;
      let affectedRows = 0;
      for (const row of state[table] || [])
        if (row[column] === values[1]) {
          row[column] = values[0];
          affectedRows++;
        }
      return [{ affectedRows }];
    }
    if (sql.includes('JSON_SET(form_data')) {
      let affectedRows = 0;
      for (const form of state.user_forms)
        if (form.form_data?._assetEmployeeId === values[1]) {
          form.form_data._assetEmployeeId = values[0];
          affectedRows++;
        }
      return [{ affectedRows }];
    }
    if (sql.includes("record_type = 'EMPLOYEE'")) {
      const [next, previous, ...actions] = values;
      for (const row of state.audit_logs)
        if (row.record_id === previous && (row.record_type === 'EMPLOYEE' || (row.record_type === 'OTHER' && actions.includes(row.action)))) {
          row.record_id = next;
          row.record_type = 'EMPLOYEE';
        }
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('UPDATE employees SET')) {
      const row = state.employees.find(
        (row) => row.record_id === values.at(-1)
      );
      if (sql.startsWith('UPDATE employees SET record_status = ?, status = ?')) {
        row.record_status = values[0];
        row.status = values[1];
        row.separation_date = null;
        row.regularized_on = values[2];
        row.modified_by = values[3];
        state.writes.push('employee');
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('UPDATE employees SET record_status = ?')) {
        row.record_status = values[0];
        row.modified_by = values[1];
        state.writes.push('employee');
        return [{ affectedRows: 1 }];
      }
      const keys = [...sql.matchAll(/`([^`]+)` = \?/g)].map(
        (match) => match[1]
      );
      keys.forEach((key, index) => {
        row[key] = values[index];
      });
      state.writes.push('employee');
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('SELECT email FROM user_roles WHERE email = ?'))
      return [
        [...state.accounts, ...state.requests].filter(
          (row) => normalized(row.email) === normalized(values[0])
        )
      ];
    if (sql.startsWith('INSERT INTO account_requests')) {
      state.requests.push({
        id: state.requests.length + 1,
        full_name: values[0],
        email: values[1],
        employee_record_id: values[2],
        assigned_role: values[3],
        assigned_head_email: values[4],
        secondary_head_email: values[5],
        password_hash: values[6]
      });
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('UPDATE account_requests SET full_name')) {
      const row = state.requests.find((item) => item.employee_record_id === values[5]);
      if (row) {
        row.full_name = values[0];
        row.assigned_role = values[1];
        row.assigned_head_email = values[2];
        row.secondary_head_email = values[3];
        row.password_hash = values[4];
      }
      return [{ affectedRows: row ? 1 : 0 }];
    }
    if (sql.includes('FROM account_requests WHERE id = ? FOR UPDATE'))
      return [state.requests.filter((row) => row.id === values[0]).map(requestRow)];
    if (sql.includes('FROM user_roles WHERE assigned_head_email = ?'))
      return [[...state.accounts, ...state.requests.filter((row) => row.email !== values[2])]
        .filter((row) => [row.assigned_head_email, row.secondary_head_email].includes(values[0]))
        .map((row) => ({ email: row.email, role: row.assigned_role || row.role }))];
    if (sql.startsWith('SELECT user_email FROM user_forms WHERE status'))
      return [state.roleChangeBlockers];
    if (sql.startsWith('SELECT department FROM incident_department_reviewers'))
      return [[]];
    if (sql.startsWith('INSERT INTO user_roles')) {
      const setupAdminInsert = sql.includes('is_setup_admin');
      const saved = setupAdminInsert
        ? {
            email: values[0],
            login_email: values[1],
            employee_record_id: values[2],
            full_name: values[3],
            role: values[4],
            active: 1,
            password_hash: values[5],
            is_setup_admin: values[6]
          }
        : {
            email: values[0],
            login_email: values[1],
            employee_record_id: values[2],
            full_name: values[3],
            role: values[4],
            assigned_head_email: values[5],
            secondary_head_email: values[6],
            active: 1,
            is_setup_admin: 0,
            password_hash: values[7]
          };
      const existing = state.accounts.find((row) => row.email === saved.email);
      if (existing) Object.assign(existing, saved);
      else state.accounts.push(saved);
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('UPDATE user_roles SET employee_record_id = ?, login_email = ?')) {
      const row = state.accounts.find(
        (item) =>
          item.email === values[2] &&
          item.role === 'ADMIN' &&
          Number(item.is_setup_admin) === 1 &&
          !item.employee_record_id
      );
      if (row) {
        row.employee_record_id = values[0];
        row.login_email = values[1];
      }
      return [{ affectedRows: row ? 1 : 0 }];
    }
    if (sql.startsWith('UPDATE user_roles SET login_email = ? WHERE employee_record_id = ?')) {
      const row = state.accounts.find((item) => employeeIdFor(item) === values[1]);
      if (row) row.login_email = values[0];
      return [{ affectedRows: row ? 1 : 0 }];
    }
    if (sql.startsWith('DELETE FROM account_requests')) {
      state.requests = state.requests.filter((row) => row.id !== values[0]);
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('INSERT INTO audit_logs')) {
      state.writes.push('audit');
      return [{ affectedRows: 1 }];
    }
    throw new Error('Unexpected query: ' + sql);
  }
  t.mock.method(pool, 'execute', (sql, values) => execute(sql, values));
  t.mock.method(pool, 'query', async (sql) => {
    assert.ok(sql.includes('FROM lookup_values'));
    return [
      Object.entries(LISTS).flatMap(([list_name, values]) =>
        values.map((value) => ({ list_name, value }))
      )
    ];
  });
  t.mock.method(pool, 'getConnection', async () => {
    let snapshot;
    const connection = {
      execute: (sql, values) => execute(sql, values, connection),
      query: async (sql) => {
        assert.ok(sql.includes('FROM user_roles FOR UPDATE'));
        return [state.accounts.map(accountRow)];
      },
      beginTransaction: async () => {
        state.events.push('begin');
        snapshot = structuredClone({
          employees: state.employees,
          requests: state.requests,
          accounts: state.accounts,
          counter: state.counter
        });
      },
      commit: async () => {
        state.events.push('commit');
        snapshot = null;
      },
      rollback: async () => {
        if (snapshot) Object.assign(state, snapshot);
        snapshot = null;
        state.events.push('rollback');
      },
      release: () => state.events.push('release'),
      destroy: () => state.events.push('destroy')
    };
    return connection;
  });
  return state;
}

test('imports reject case/space email duplicates and preserve valid partial rows', async (t) => {
  database(t);
  const rows = [
    employee('A', ' Person@example.invalid '),
    employee('B', 'PERSON@example.invalid')
  ];
  const result = await importEmployees(req, rows, false);
  assert.equal(result.valid, 1);
  assert.equal(result.errors.length, 1);
  assert.ok(result.errors[0].errors.some((message) => /Email/.test(message)));
});

test('archived emails remain reserved; blank and null imports remain permitted', async (t) => {
  database(t, [
    {
      ...employee('OLD', 'reserved@example.invalid'),
      record_status: 'Archived'
    }
  ]);
  const result = await importEmployees(
    req,
    [
      employee('A', 'RESERVED@example.invalid'),
      employee('B', ''),
      employee('C', null)
    ],
    true
  );
  assert.equal(result.imported, 2);
  assert.equal(result.errors.length, 1);
});

test('separate committed chunks cannot reuse an earlier email', async (t) => {
  database(t);
  assert.equal(
    (
      await importEmployees(
        req,
        [employee('A', 'shared@example.invalid')],
        true
      )
    ).imported,
    1
  );
  assert.equal(
    (
      await importEmployees(
        req,
        [employee('B', 'SHARED@example.invalid')],
        true
      )
    ).imported,
    0
  );
});

test('registration and editing reject duplicate employee emails', async (t) => {
  const state = database(t, [
    employee('A', 'used@example.invalid'),
    employee('B', '')
  ]);
  const create = await saveEmployee(req, {
    ...employee('C', 'USED@example.invalid'),
    record_id: undefined,
    accountAccess: {
      role: 'HEAD',
      password: 'Synthetic-password-123',
      assignedHeadEmail: admin.email
    }
  });
  assert.equal(create.ok, false);
  const edit = await saveEmployee(req, {
    ...state.employees[1],
    personal_email: ' used@example.invalid '
  });
  assert.equal(edit.ok, false);
});

test('corporate email is the account login while its principal and history stay stable', async (t) => {
  const state = database(t);
  const created = await saveEmployee(req, {
    ...employee('CORP-1', 'login@example.invalid'),
    record_id: undefined,
    corp_email: 'work@example.invalid',
    accountAccess: {
      role: 'HEAD',
      password: 'Synthetic-password-123',
      assignedHeadEmail: admin.email
    }
  });
  assert.equal(created.ok, true);
  assert.equal(state.employees[0].corp_email, 'work@example.invalid');
  assert.equal(state.requests.length, 0);
  const createdAccount = state.accounts.find(
    (account) => account.employee_record_id === 'CORP1'
  );
  assert.ok(createdAccount, JSON.stringify(state.accounts));
  assert.equal(createdAccount.email, 'work@example.invalid');
  assert.equal(createdAccount.login_email, 'work@example.invalid');
  const edited = await saveEmployee(req, {
    ...state.employees[0],
    corp_email: 'new-work@example.invalid'
  });
  assert.equal(edited.ok, true);
  assert.equal(state.employees[0].corp_email, 'new-work@example.invalid');
  assert.equal(state.employees[0].personal_email, 'login@example.invalid');
  assert.ok(
    state.accounts.some((account) => account.email === 'work@example.invalid')
  );
  assert.equal(
    state.accounts.find((account) => account.email === 'work@example.invalid').login_email,
    'new-work@example.invalid'
  );
  assert.ok(
    !state.accounts.some(
      (account) => account.email === 'new-work@example.invalid'
    )
  );
  const imported = await importEmployees(
    req,
    [
      {
        ...employee('CORP-2', 'import-login@example.invalid'),
        corp_email: 'import-work@example.invalid'
      }
    ],
    true
  );
  assert.equal(imported.imported, 1);
  assert.equal(state.employees[1].corp_email, 'import-work@example.invalid');
  assert.equal(
    state.employees[1].personal_email,
    'import-login@example.invalid'
  );
});

test('adding the first account to an existing employee still checks reserved logins', async (t) => {
  const state = database(t, [employee('A', 'primary@example.invalid')]);
  state.employees[0].corp_email = 'reserved@example.invalid';
  state.accounts.push({
    email: 'other@example.invalid',
    login_email: 'reserved@example.invalid',
    employee_record_id: null,
    role: 'USER',
    active: 1
  });
  await assert.rejects(
    saveEmployee(req, {
      ...state.employees[0],
      accountAccess: {
        role: 'HEAD',
        password: 'Synthetic-password-123',
        assignedHeadEmail: admin.email
      }
    }),
    { status: 409, message: /already reserved/ }
  );
  assert.equal(state.requests.length, 0);
});

for (const relationship of ['active', 'inactive', 'pending']) {
  test(`email changes preserve the ${relationship} account relationship`, async (t) => {
    const state = database(t, [employee('A', 'linked@example.invalid')]);
    if (relationship === 'pending')
      state.requests.push({ id: 1, email: 'LINKED@example.invalid' });
    else
      state.accounts.push({
        email: 'LINKED@example.invalid',
        role: 'USER',
        active: relationship === 'active' ? 1 : 0
      });
    const result = await saveEmployee(req, {
      ...state.employees[0],
      personal_email: 'new@example.invalid'
    });
    assert.equal(result.ok, true);
    assert.equal(state.employees[0].personal_email, 'new@example.invalid');
    if (relationship === 'pending') {
      assert.equal(state.requests[0].email, 'LINKED@example.invalid');
      assert.equal(state.requests[0].employee_record_id, 'A');
    } else {
      assert.equal(state.accounts[1].email, 'LINKED@example.invalid');
      assert.equal(state.accounts[1].employee_record_id, 'A');
      assert.equal(state.accounts[1].login_email, 'new@example.invalid');
    }
  });
}

test('unlinked edits work; normalized-equivalent edits preserve stored identity and authentication', async (t) => {
  const state = database(t, [employee('A', 'Mixed@example.invalid')]);
  assert.equal(
    (
      await saveEmployee(req, {
        ...state.employees[0],
        personal_email: 'other@example.invalid'
      })
    ).ok,
    true
  );
  state.accounts.push({
    email: 'other@example.invalid',
    role: 'USER',
    active: 1
  });
  const member = { session: { userEmail: 'other@example.invalid' } };
  assert.equal((await getCurrentUser(member)).employee_id, 'A');
  assert.equal(
    (
      await saveEmployee(req, {
        ...state.employees[0],
        personal_email: ' OTHER@example.invalid '
      })
    ).ok,
    true
  );
  assert.equal(state.employees[0].personal_email, 'other@example.invalid');
  assert.equal((await getCurrentUser(member)).employee_id, 'A');
});

test('unrelated edits do not reject existing duplicate emails', async (t) => {
  const state = database(t, [
    employee('A', 'duplicate@example.invalid'),
    employee('B', 'duplicate@example.invalid')
  ]);
  const result = await saveEmployee(req, {
    ...state.employees[0],
    position: 'Updated Position'
  });
  assert.equal(result.ok, true);
  assert.equal(state.employees[0].position, 'Updated Position');
});

test('equivalent edits preserve existing spelling; blanking is allowed only when unlinked', async (t) => {
  const original = 'Mixed@example.invalid';
  const state = database(t, [
    employee('A', original),
    employee('B', 'unlinked@example.invalid')
  ]);
  state.accounts.push({
    email: original.toLowerCase(),
    role: 'USER',
    active: 1
  });
  assert.equal(
    (
      await saveEmployee(req, {
        ...state.employees[0],
        personal_email: ' MIXED@EXAMPLE.invalid '
      })
    ).ok,
    true
  );
  assert.equal(state.employees[0].personal_email, original);
  assert.equal(
    (await saveEmployee(req, { ...state.employees[0], personal_email: null }))
      .ok,
    false
  );
  assert.equal(
    (await saveEmployee(req, { ...state.employees[1], personal_email: null }))
      .ok,
    true
  );
  assert.equal(state.employees[1].personal_email, null);
});

const registration = (number, email) => ({
  ...employee(number, email),
  record_id: undefined,
  accountAccess: {
    role: 'HEAD',
    password: 'Synthetic-password-123',
    assignedHeadEmail: admin.email
  }
});

test('simulated concurrent registrations allow only one normalized email', async (t) => {
  const state = database(t);
  const result = await Promise.all([
    saveEmployee(req, registration('A', 'same@example.invalid')),
    saveEmployee(req, registration('B', ' SAME@example.invalid '))
  ]);
  assert.equal(result.filter((row) => row.ok).length, 1);
  assert.equal(state.employees.length, 1);
  assert.equal(state.requests.length, 0);
  assert.equal(
    state.accounts.filter((account) => account.employee_record_id).length,
    1
  );
  assert.equal(state.events.filter((event) => event === 'unlock').length, 2);
});

test('simulated concurrent registration and import share the identity lock', async (t) => {
  const state = database(t);
  const [created, imported] = await Promise.all([
    saveEmployee(req, registration('A', 'same@example.invalid')),
    importEmployees(req, [employee('B', 'SAME@example.invalid')], true)
  ]);
  assert.equal(Number(created.ok) + imported.imported, 1);
  assert.equal(state.employees.length, 1);
});

test('simulated concurrent edits and imports cannot claim the same email', async (t) => {
  const state = database(t, [employee('A'), employee('B')]);
  const [first, second, imported] = await Promise.all([
    saveEmployee(req, {
      ...state.employees[0],
      personal_email: 'same@example.invalid'
    }),
    saveEmployee(req, {
      ...state.employees[1],
      personal_email: 'SAME@example.invalid'
    }),
    importEmployees(req, [employee('C', 'same@example.invalid')], true)
  ]);
  assert.equal(Number(first.ok) + Number(second.ok) + imported.imported, 1);
  assert.equal(
    state.employees.filter(
      (row) => normalized(row.personal_email) === 'same@example.invalid'
    ).length,
    1
  );
});

test('300-row import chunks retain partial error reporting and cross-chunk uniqueness', async (t) => {
  database(t);
  const rows = Array.from({ length: 300 }, (_, i) =>
    employee(`TEST-${i}`, `person${i}@example.invalid`)
  );
  const first = await importEmployees(req, rows, true);
  const second = await importEmployees(
    req,
    [employee('LAST', ' PERSON0@example.invalid ')],
    true
  );
  assert.equal(first.imported, 300);
  assert.equal(second.imported, 0);
  assert.equal(second.errors.length, 1);
});

test('import links the first setup ADMIN to its unique employee and current login', async (t) => {
  const state = database(t);
  state.accounts[0].password_hash = 'existing-password-hash';
  const row = employee('IMPORT-SETUP', 'setup@example.invalid');
  row.corp_email = 'setup@company.invalid';
  const result = await importEmployees(req, [row], true);
  assert.equal(result.imported, 1);
  assert.equal(state.accounts[0].employee_record_id, 'IMPORTSETUP');
  assert.equal(state.accounts[0].login_email, 'setup@company.invalid');
  assert.equal(state.accounts[0].password_hash, 'existing-password-hash');
});

test('HEAD can become OFFICER while retaining compatible USER and OFFICER reporting assignments', async (t) => {
  const email = 'former-head@example.invalid';
  const state = database(t, [employee('HEAD-1', email)]);
  state.accounts.push(
    { email, role: 'HEAD', active: 1 },
    { email: 'user@example.invalid', role: 'USER', assigned_head_email: email },
    { email: 'officer@example.invalid', role: 'OFFICER', secondary_head_email: email }
  );
  state.requests.push(
    { id: 1, email, assigned_role: 'OFFICER', assigned_head_email: admin.email },
    { id: 2, email: 'pending-user@example.invalid', assigned_role: 'USER', secondary_head_email: email },
    { id: 3, email: 'pending-officer@example.invalid', assigned_role: 'OFFICER', assigned_head_email: email }
  );
  assert.equal((await approveAccountRequest(req, 1)).ok, true);
  assert.equal(state.accounts.find((row) => row.email === email).role, 'OFFICER');
  assert.equal(state.accounts.find((row) => row.role === 'USER').assigned_head_email, email);
  assert.equal(state.requests.length, 2);
});

test('HEAD demotion still rejects incompatible primary, secondary, and pending reporting assignments', async (t) => {
  for (const [source, role, field] of [
    ['accounts', 'HEAD', 'assigned_head_email'],
    ['requests', 'HEAD', 'secondary_head_email'],
    ['accounts', 'HR', 'secondary_head_email'],
    ['requests', 'ADMIN', 'assigned_head_email']
  ]) {
    await t.test(`${source}: ${role} ${field}`, async (t) => {
      const email = 'former-head@example.invalid';
      const state = database(t, [employee('HEAD-1', email)]);
      state.accounts.push({ email, role: 'HEAD', active: 1 });
      state.requests.push({ id: 1, email, assigned_role: 'OFFICER', assigned_head_email: admin.email });
      state[source].push({
        id: 2,
        email: 'dependent@example.invalid',
        [source === 'requests' ? 'assigned_role' : 'role']: role,
        [field]: email
      });
      await assert.rejects(approveAccountRequest(req, 1), {
        status: 409,
        message: /Reassign accounts or pending account requests/
      });
      assert.equal(state.accounts.find((row) => row.email === email).role, 'HEAD');
      assert.ok(state.requests.some((row) => row.id === 1));
      assert.equal(state.writes.includes('audit'), false);
      assert.ok(state.events.includes('rollback'));
    });
  }
});

test('HEAD demotion still rejects unresolved form, Management, or incident dependencies', async (t) => {
  const email = 'former-head@example.invalid';
  const state = database(t, [employee('HEAD-1', email)]);
  state.accounts.push({ email, role: 'HEAD', active: 1 });
  state.requests.push({ id: 1, email, assigned_role: 'OFFICER', assigned_head_email: admin.email });
  state.roleChangeBlockers.push({ user_email: email });
  await assert.rejects(approveAccountRequest(req, 1), {
    status: 409,
    message: /Resolve pending forms, Management duties, or incompatible open incident reviews/
  });
  assert.equal(state.accounts.find((row) => row.email === email).role, 'HEAD');
  assert.ok(state.events.includes('rollback'));
});

test('account approval and email edits serialize while keeping the linked account', async (t) => {
  const state = database(t, [employee('A', 'pending@example.invalid')]);
  state.requests.push({
    id: 1,
    email: 'pending@example.invalid',
    assigned_role: 'HEAD',
    assigned_head_email: admin.email,
    password_hash: 'synthetic-hash'
  });
  const [approved, edited] = await Promise.all([
    approveAccountRequest(req, 1),
    saveEmployee(req, {
      ...state.employees[0],
      personal_email: 'changed@example.invalid'
    })
  ]);
  assert.equal(approved.ok, true);
  assert.equal(edited.ok, true);
  assert.equal(state.employees[0].personal_email, 'changed@example.invalid');
  const savedAccount = state.accounts.find((row) => row.employee_record_id === 'A');
  assert.equal(savedAccount.email, approved.email);
  assert.equal(savedAccount.login_email, 'changed@example.invalid');
  assert.equal(
    (await getCurrentUser({ session: { userEmail: approved.email } }))
      .employee_id,
    'A'
  );
  assert.deepEqual(state.events.slice(0, 4), [
    'lock',
    'begin',
    'commit',
    'unlock'
  ]);
  assert.equal(state.events.filter((event) => event === 'release').length, 2);
});

test('account role approval preserves an existing conflict-held login', async (t) => {
  const state = database(t, [employee('A', 'primary@example.invalid')]);
  state.employees[0].corp_email = 'reserved@example.invalid';
  state.accounts.push({
    email: 'primary@example.invalid',
    login_email: 'held-login@example.invalid',
    employee_record_id: 'A',
    full_name: 'Synthetic Employee',
    role: 'USER',
    active: 1,
    password_hash: 'preserved-hash'
  });
  state.requests.push({
    id: 1,
    email: 'primary@example.invalid',
    employee_record_id: 'A',
    assigned_role: 'HEAD',
    assigned_head_email: admin.email,
    password_hash: 'preserved-hash'
  });

  const result = await approveAccountRequest(req, 1);
  assert.equal(result.ok, true);
  const account = state.accounts.find((row) => row.employee_record_id === 'A');
  assert.equal(account.email, 'primary@example.invalid');
  assert.equal(account.login_email, 'held-login@example.invalid');
  assert.equal(account.password_hash, 'preserved-hash');
});

test('ambiguous legacy employee identities still block account approval without repair', async (t) => {
  const state = database(t, [
    employee('A', 'duplicate@example.invalid'),
    employee('B', 'DUPLICATE@example.invalid')
  ]);
  state.requests.push({
    id: 1,
    email: 'duplicate@example.invalid',
    assigned_role: 'HEAD'
  });
  await assert.rejects(approveAccountRequest(req, 1), { status: 409 });
  assert.equal(state.accounts.length, 1);
  assert.equal(state.requests.length, 1);
  assert.equal(state.employees.length, 2);
  assert.deepEqual(state.events, [
    'lock',
    'begin',
    'rollback',
    'unlock',
    'release'
  ]);
});

test('account approval also rejects an existing archived email collision', async (t) => {
  const state = database(t, [
    employee('A', 'duplicate@example.invalid'),
    { ...employee('B', 'DUPLICATE@example.invalid'), record_status: 'Archived' }
  ]);
  state.requests.push({
    id: 1,
    email: 'duplicate@example.invalid',
    assigned_role: 'HEAD'
  });
  await assert.rejects(approveAccountRequest(req, 1), { status: 409 });
  assert.equal(state.accounts.length, 1);
  assert.equal(state.requests.length, 1);
});

test('failed registration rolls back employee writes and releases its lock', async (t) => {
  const state = database(t);
  const input = registration('A', 'new@example.invalid');
  input.accountAccess.role = 'INVALID';
  await assert.rejects(saveEmployee(req, input), { status: 400 });
  assert.equal(state.employees.length, 0);
  assert.deepEqual(state.events, [
    'lock',
    'begin',
    'rollback',
    'unlock',
    'release'
  ]);
  assert.equal(
    (await saveEmployee(req, registration('B', 'new@example.invalid'))).ok,
    true
  );
});

test('identity lock has a bounded wait and rejects timeout without releasing another owner', async () => {
  let calls = 0;
  await assert.rejects(
    acquireEmployeeIdentityLock({
      execute: async (sql) => {
        calls++;
        assert.match(sql, /GET_LOCK\(.*5\)/);
        return [[{ acquired: 0 }]];
      }
    }),
    { status: 409 }
  );
  assert.equal(calls, 1);
});

test('identity lock destroys connections after uncertain acquisition or release failures', async () => {
  let destroyed = 0;
  const failure = new Error('Synthetic connection failure');
  await assert.rejects(
    acquireEmployeeIdentityLock({
      execute: async () => {
        throw failure;
      },
      destroy: () => destroyed++
    }),
    failure
  );
  const unlock = await acquireEmployeeIdentityLock({
    execute: async (sql) =>
      sql.includes('GET_LOCK(') ? [[{ acquired: 1 }]] : [[{ released: null }]],
    destroy: () => destroyed++
  });
  await assert.rejects(unlock(), /Could not release/);
  assert.equal(destroyed, 2);
});

test('lock timeout returns a retryable error before starting employee writes', async (t) => {
  database(t);
  let released = 0;
  t.mock.method(pool, 'getConnection', async () => ({
    execute: async (sql) => {
      assert.ok(sql.includes('GET_LOCK('));
      return [[{ acquired: 0 }]];
    },
    beginTransaction: async () =>
      assert.fail('Transaction started after timeout'),
    rollback: async () => assert.fail('No transaction was started'),
    release: () => released++
  }));
  await assert.rejects(importEmployees(req, [employee('A')], true), {
    status: 409
  });
  assert.equal(released, 1);
});

test('CLI first-setup ADMIN still works without an employee and uses the identity lock', async (t) => {
  const state = database(t);
  state.accounts = [];
  const filename = path.resolve(__dirname, '../scripts/create-user.js');
  const localRequire = createRequire(filename);
  const cliProcess = {
    argv: ['node', filename, 'first@example.invalid', 'ADMIN']
  };
  const errors = [];
  await vm.runInNewContext(
    fs.readFileSync(filename, 'utf8'),
    {
      require: (name) =>
        name === 'dotenv'
          ? { config() {} }
          : name === '../server/db/database'
            ? {
                pool: {
                  getConnection: () => pool.getConnection(),
                  end: async () => {}
                },
                initializeDatabase: async () => {}
              }
            : localRequire(name),
      process: cliProcess,
      console: { log() {}, error: (message) => errors.push(message) }
    },
    { filename }
  );
  assert.deepEqual(errors, []);
  assert.equal(cliProcess.exitCode, undefined);
  assert.equal(state.accounts[0].is_setup_admin, 1);
  assert.equal(state.employees.length, 0);
  assert.equal(
    (await getCurrentUser({ session: { userEmail: 'first@example.invalid' } }))
      .role,
    'ADMIN'
  );
  assert.deepEqual(state.events, [
    'lock',
    'begin',
    'commit',
    'unlock',
    'release'
  ]);
});

test('archive list, repeat-safe restore, and session identity use employee archive state', async (t) => {
  const state = database(t, [
    employee('EMP-000001', admin.email),
    employee('EMP-000002', 'staff@example.invalid')
  ]);
  const staff = {
    email: 'staff@example.invalid', role: 'USER', active: 1,
    full_name: 'Synthetic Staff', extra_perms: '', is_hr_head: 0,
    is_setup_admin: 0
  };
  state.accounts.push(staff);

  await archiveEmployee(req, 'EMP-000002');
  assert.equal(state.employees[1].record_status, 'Archived');
  assert.equal(await getCurrentUser({ session: { userEmail: staff.email } }), null);
  assert.deepEqual(
    (await listEmployees(req, { archive: true, allRows: true })).rows.map((row) => row.record_id),
    ['EMP-000002']
  );
  assert.deepEqual(
    (await listEmployees(req, { allRows: true })).rows.map((row) => row.record_id),
    ['EMP-000001']
  );
  const writesAfterArchive = state.writes.length;
  await archiveEmployee(req, 'EMP-000002');
  assert.equal(state.writes.length, writesAfterArchive, 'repeated archive does not audit or mutate');

  await restoreEmployee(req, 'EMP-000002');
  assert.equal(state.employees[1].record_status, 'Active');
  assert.equal(staff.active, 1, 'restore preserves account activation');
  assert.equal(
    (await getCurrentUser({ session: { userEmail: staff.email } })).employee_id,
    'EMP-000002'
  );
  const writesAfterRestore = state.writes.length;
  await restoreEmployee(req, 'EMP-000002');
  assert.equal(state.writes.length, writesAfterRestore, 'repeated restore does not audit or mutate');
});

test('archiving the last usable ADMIN is rejected before changing its employee record', async (t) => {
  const state = database(t, [employee('EMP-ADMIN', admin.email)]);
  await assert.rejects(archiveEmployee(req, 'EMP-ADMIN'), { status: 409 });
  assert.equal(state.employees[0].record_status, 'Active');
  assert.ok(!state.writes.includes('audit'));
});

test('separation dates are required, ordered after employment, and compared as Manila dates', () => {
  const row = employee('EMP-SEPARATION');
  row.status = 'Resigned';
  assert.ok(
    validateEmployee(row, LISTS).includes('Date of Resignation is required')
  );
  row.separation_date = '1999-12-31';
  assert.ok(
    validateEmployee(row, LISTS).includes(
      'Separation Date cannot be before Date of Employment'
    )
  );
  row.separation_date = '2026-02-30';
  assert.ok(
    validateEmployee(row, LISTS).includes(
      'Separation Date is not a valid date'
    )
  );
  row.separation_date = '2026-12-05';
  assert.equal(isSeparationDue(row, '2026-12-04'), false);
  assert.equal(isSeparationDue(row, '2026-12-05'), true);
});

test('editing an employee cannot reuse another employee ID', async (t) => {
  const first = employee('EMP-ONE');
  first.emp_no = '01234567';
  const second = employee('EMP-TWO');
  second.emp_no = '01234567';
  const state = database(t, [first, second]);
  const result = await saveEmployee(req, {
    record_id: 'EMP-ONE',
    emp_no: '01234567'
  });
  assert.deepEqual(result, {
    ok: false,
    errors: ['EmployeeID already exists']
  });
  assert.equal(state.writes.includes('employee'), false);
});

test('correcting an EmployeeID rekeys its active relationships in the same save', async (t) => {
  const record = employee('OLD-KEY');
  record.emp_no = '00123456';
  record.personal_email = 'linked@example.invalid';
  const state = database(t, [record]);
  state.accounts.push({
    email: record.personal_email,
    role: 'USER',
    active: 1
  });
  state.leave_accounts.push({ employee_id: 'OLD-KEY' });
  state.incident_participants.push({ employee_record_id: 'OLD-KEY' });
  state.user_forms.push({ form_data: { _assetEmployeeId: 'OLD-KEY' } });
  const result = await saveEmployee(req, { ...record, emp_no: '00987654' });
  assert.equal(result.ok, true);
  assert.equal(state.employees[0].record_id, '00987654');
  assert.equal(state.employees[0].emp_no, '00987654');
  assert.equal(state.leave_accounts[0].employee_id, '00987654');
  assert.equal(state.incident_participants[0].employee_record_id, '00987654');
  assert.equal(state.user_forms[0].form_data._assetEmployeeId, '00987654');
  assert.equal(
    (await getCurrentUser({ session: { userEmail: record.personal_email } }))
      .employee_id,
    '00987654'
  );
});

test('profile and role edits preserve an unchanged legacy employee key until migration', async (t) => {
  const record = employee('EMP-SYNTHETIC', 'linked@example.invalid');
  record.emp_no = '00123456';
  const state = database(t, [record]);
  state.accounts.push({
    email: record.personal_email,
    employee_record_id: record.record_id,
    role: 'USER',
    active: 1,
    password_hash: 'existing-password-hash'
  });
  state.leave_accounts.push({ employee_id: record.record_id });

  const profile = await saveEmployee(req, { ...record, position: 'Manager' });
  assert.equal(profile.ok, true);
  assert.equal(profile.record_id, record.record_id);
  const role = await saveEmployee(req, {
    record_id: record.record_id,
    accountAccess: { role: 'OFFICER', assignedHeadEmail: admin.email }
  });
  assert.equal(role.ok, true);
  assert.equal(role.record_id, record.record_id);
  assert.equal(state.employees[0].position, 'Manager');
  assert.equal(state.employees[0].emp_no, record.emp_no);
  assert.equal(state.leave_accounts[0].employee_id, record.record_id);
  assert.equal(state.accounts[1].employee_record_id, record.record_id);
  assert.equal(state.accounts[1].role, 'OFFICER');
  assert.equal(state.accounts[1].password_hash, 'existing-password-hash');
});

test('employee updates archive due separations and clear stale dates without restoring archived records', async (t) => {
  const record = employee('01234567');
  const state = database(t, [record]);
  const separated = await saveEmployee(req, {
    record_id: record.record_id,
    status: 'Resigned',
    separation_date: '2000-01-02'
  });
  assert.equal(separated.ok, true);
  assert.equal(separated.archived, true);
  assert.equal(state.employees[0].record_status, 'Archived');
  assert.equal(state.employees[0].separation_date, '2000-01-02');

  const activeStatus = await saveEmployee(req, {
    record_id: record.record_id,
    status: 'Regular'
  });
  assert.equal(activeStatus.ok, true);
  assert.equal(state.employees[0].status, 'Regular');
  assert.equal(state.employees[0].separation_date, null);
  assert.equal(state.employees[0].record_status, 'Archived');
});

test('saving a legacy separated employee requires its missing date', async (t) => {
  const record = employee('EMP-LEGACY');
  record.status = 'Retired';
  record.separation_date = '';
  const state = database(t, [record]);
  const result = await saveEmployee(req, {
    record_id: record.record_id,
    department: record.department
  });
  assert.deepEqual(result, {
    ok: false,
    errors: ['Date of Retirement is required']
  });
  assert.equal(state.writes.includes('employee'), false);
});

test('due separation registration keeps Primary Email as contact without creating an account request', async (t) => {
  const state = database(t);
  const row = employee('EMP-NEW', 'separated@example.invalid');
  delete row.record_id;
  row.status = 'Terminated';
  row.separation_date = '2000-01-02';
  const result = await saveEmployee(req, row);
  assert.equal(result.ok, true);
  assert.equal(result.archived, true);
  assert.equal(state.employees[0].record_status, 'Archived');
  assert.equal(state.employees[0].personal_email, 'separated@example.invalid');
  assert.deepEqual(state.requests, []);
  assert.equal(state.accounts.length, 1);
  assert.ok(state.writes.includes('audit'));
});

test('separation imports preview without writes and archive only rows due on commit', async (t) => {
  const state = database(t);
  const future = employee('EMP-FUTURE', 'future@example.invalid');
  future.status = 'Retired';
  future.separation_date = '2999-12-31';
  const due = employee('EMP-DUE', 'due@example.invalid');
  due.status = 'Resigned';
  due.separation_date = '2000-01-02';
  const preview = await importEmployees(req, [future, due], false);
  assert.equal(preview.valid, 2);
  assert.equal(state.employees.length, 0);
  const result = await importEmployees(req, [future, due], true);
  assert.equal(result.imported, 2);
  assert.deepEqual(
    state.employees.map((row) => row.record_status),
    ['Active', 'Archived']
  );
  assert.equal(state.accounts.length, 1);
  assert.ok(state.writes.includes('audit'));
});

test('due employee separation archives before session access and through the scheduler', async (t) => {
  const staff = {
    email: 'staff@example.invalid', role: 'USER', active: 1,
    full_name: 'Synthetic Staff', extra_perms: '', is_hr_head: 0,
    is_setup_admin: 0
  };
  const record = employee('EMP-DUE', staff.email);
  record.status = 'Resigned';
  record.separation_date = '2000-01-02';
  const scheduledStaff = { ...staff, email: 'scheduled@example.invalid' };
  const scheduled = employee('EMP-SCHEDULED', scheduledStaff.email);
  scheduled.status = 'Terminated';
  scheduled.separation_date = '2000-01-02';
  const state = database(t, [record, scheduled]);
  state.accounts.push(staff, scheduledStaff);
  assert.equal(await getCurrentUser({ session: { userEmail: staff.email } }), null);
  assert.equal(state.employees[0].record_status, 'Archived');
  await processDueSeparationArchives();
  assert.equal(state.employees[1].record_status, 'Archived');
  assert.equal(state.writes.filter((write) => write === 'audit').length, 2);
});

test('restoring a separated employee requires an active status and clears its date without enabling a disabled account', async (t) => {
  const staff = {
    email: 'staff@example.invalid', role: 'USER', active: 0,
    full_name: 'Synthetic Staff', extra_perms: '', is_hr_head: 0,
    is_setup_admin: 0
  };
  const record = employee('EMP-RESTORE', staff.email);
  record.status = 'Retired';
  record.separation_date = '2000-01-02';
  record.record_status = 'Archived';
  const state = database(t, [record]);
  state.accounts.push(staff);
  await assert.rejects(restoreEmployee(req, record.record_id), { status: 400 });
  await restoreEmployee(req, record.record_id, 'Probationary');
  assert.equal(state.employees[0].record_status, 'Active');
  assert.equal(state.employees[0].status, 'Probationary');
  assert.equal(state.employees[0].separation_date, null);
  assert.equal(staff.active, 0);
});
