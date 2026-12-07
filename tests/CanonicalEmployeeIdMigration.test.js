const test = require('node:test');
const assert = require('node:assert/strict');
const {
  REFERENCE_COLUMNS,
  planCanonicalEmployeeIds,
  applyCanonicalEmployeeIdMappings,
  typeEmployeeAuditReferences,
  clearLegacyEmployeeNumbers
} = require('../server/services/CanonicalEmployeeIdService');
const {
  parseArguments,
  schemaPreparation,
  inTransaction
} = require('../scripts/MigrateCanonicalEmployeeIds');

function fakeConnection(state, failOn = '') {
  let snapshot;
  const events = [];
  return {
    events,
    async beginTransaction() {
      events.push('begin');
      snapshot = structuredClone(state);
    },
    async commit() {
      events.push('commit');
      snapshot = null;
    },
    async rollback() {
      events.push('rollback');
      for (const key of Object.keys(state)) delete state[key];
      Object.assign(state, snapshot);
      snapshot = null;
    },
    async execute(sql, values) {
      if (failOn && sql.includes(failOn)) throw new Error('synthetic failure');
      const parentStage = sql === 'UPDATE employees SET record_id = ? WHERE record_id = ?';
      const parentFinal = sql === 'UPDATE employees SET record_id = ?, emp_no = ? WHERE record_id = ?';
      if (parentStage || parentFinal) {
        const [next, maybeEmpNo, previous] = parentFinal
          ? values
          : [values[0], '', values[1]];
        const employee = state.employees.find((row) => row.record_id === previous);
        if (!employee) return [{ affectedRows: 0 }, []];
        employee.record_id = next;
        if (parentFinal) employee.emp_no = maybeEmpNo;
        for (const row of state.attendance_employee_links)
          if (row.employee_id === previous) row.employee_id = next;
        return [{ affectedRows: 1 }, []];
      }
      const ref = sql.match(/^UPDATE `([^`]+)` SET `([^`]+)` = \? WHERE `\2` = \?$/);
      if (ref) {
        const [, table, column] = ref;
        let affectedRows = 0;
        for (const row of state[table] || [])
          if (row[column] === values[1]) {
            row[column] = values[0];
            affectedRows++;
          }
        return [{ affectedRows }, []];
      }
      if (sql.includes('JSON_SET(form_data')) {
        let affectedRows = 0;
        for (const form of state.user_forms) {
          if (form.form_data._assetEmployeeId === values[1]) {
            form.form_data._assetEmployeeId = values[0];
            affectedRows++;
          }
        }
        return [{ affectedRows }, []];
      }
      if (sql.includes("record_type = 'EMPLOYEE'")) {
        if (sql.startsWith("UPDATE audit_logs SET record_type = 'EMPLOYEE'")) {
          const [employeeId, ...actions] = values;
          let affectedRows = 0;
          for (const row of state.audit_logs)
            if (row.record_id === employeeId && row.record_type === 'OTHER' && actions.includes(row.action)) {
              row.record_type = 'EMPLOYEE';
              affectedRows++;
            }
          return [{ affectedRows }, []];
        }
        const [next, previous, ...actions] = values;
        let affectedRows = 0;
        for (const row of state.audit_logs) {
          if (
            row.record_id === previous &&
            (row.record_type === 'EMPLOYEE' ||
              (row.record_type === 'OTHER' && actions.includes(row.action)))
          ) {
            row.record_id = next;
            row.record_type = 'EMPLOYEE';
            affectedRows++;
          }
        }
        return [{ affectedRows }, []];
      }
      if (sql.startsWith('UPDATE employees SET legacy_emp_no = ?')) {
        for (const employee of state.employees)
          if (employee.emp_no) employee.legacy_emp_no = values[0];
        return [{ affectedRows: state.employees.filter((row) => row.emp_no).length }, []];
      }
      throw new Error(`Unexpected SQL in isolated test: ${sql}`);
    }
  };
}

function identityState() {
  const state = {
    employees: [
      { record_id: 'EMP-1', emp_no: '00123456', record_status: 'Active' },
      { record_id: 'EMP-2', emp_no: '00987654', record_status: 'Archived' },
      { record_id: 'HOLD-3', emp_no: '', record_status: 'Active' }
    ],
    attendance_employee_links: [{ employee_id: 'EMP-1' }, { employee_id: 'EMP-2' }],
    user_forms: [
      {
        form_data: {
          _assetEmployeeId: 'EMP-1',
          employeeNo: 'old employee number',
          remarks: 'Keep this signed form text.'
        }
      }
    ],
    audit_logs: [
      { record_id: 'EMP-1', record_type: 'OTHER', action: 'CREATE' },
      { record_id: 'EMP-1', record_type: 'EMPLOYEE', action: 'VIEW_SENSITIVE' },
      { record_id: '00123456', record_type: 'FORM', action: 'FORM_SUBMITTED' }
    ]
  };
  for (const [table] of REFERENCE_COLUMNS) state[table] ||= [{}, {}, {}];
  for (const [table, column] of REFERENCE_COLUMNS) {
    state[table][0][column] = 'EMP-1';
    state[table][1][column] = 'EMP-2';
    state[table][2][column] = 'HOLD-3';
  }
  state.incident_workflows = [
    {
      report: JSON.stringify({ reporter: { id: 'EMP-1', employeeNo: '00123456' } }),
      document_version: 'signed-hash'
    }
  ];
  state.incident_workflow_documents = [
    { snapshot: JSON.stringify({ employeeId: 'EMP-1' }) }
  ];
  return state;
}

test('canonical conversion preserves leading zeros and holds records without IDs', () => {
  const plan = planCanonicalEmployeeIds([
    { record_id: 'EMP-1', emp_no: '00123456', record_status: 'Active' },
    { record_id: 'EMP-2', emp_no: '00987654', record_status: 'Archived' },
    { record_id: 'HOLD-3', emp_no: null, record_status: 'Active' }
  ]);
  assert.deepEqual(plan.mappings, [
    { sourceId: 'EMP-1', targetId: '00123456' },
    { sourceId: 'EMP-2', targetId: '00987654' }
  ]);
  assert.equal(plan.held, 1);
  assert.deepEqual(plan.issues, {});
});

test('normalized duplicate IDs and collisions with held keys stop conversion', () => {
  const duplicate = planCanonicalEmployeeIds([
    { record_id: 'OLD-1', emp_no: '01-234567' },
    { record_id: 'OLD-2', emp_no: '01234567' }
  ]);
  assert.equal(duplicate.issues['*'], 'duplicate_employee_id');

  const collision = planCanonicalEmployeeIds([
    { record_id: 'OLD-1', emp_no: 'HOLD2' },
    { record_id: 'HOLD2', emp_no: '' }
  ]);
  assert.equal(collision.issues['OLD-1'], 'target_key_in_use');
  assert.equal(collision.mappings.length, 0);
});

test('migration updates live links and audit employee targets, preserving form IDs and signed history', async () => {
  const state = identityState();
  const originalIncident = structuredClone(state.incident_workflows);
  const originalDocuments = structuredClone(state.incident_workflow_documents);
  const connection = fakeConnection(state);
  const count = await applyCanonicalEmployeeIdMappings(connection, [
    { sourceId: 'EMP-1', targetId: '00123456' },
    { sourceId: 'EMP-2', targetId: '00987654' }
  ]);

  assert.equal(count, 2);
  assert.deepEqual(
    state.employees.map(({ record_id, emp_no }) => [record_id, emp_no]),
    [
      ['00123456', '00123456'],
      ['00987654', '00987654'],
      ['HOLD-3', '']
    ]
  );
  assert.deepEqual(state.attendance_employee_links, [
    { employee_id: '00123456' },
    { employee_id: '00987654' }
  ]);
  for (const [table, column] of REFERENCE_COLUMNS)
    assert.deepEqual(
      state[table].map((row) => row[column]),
      ['00123456', '00987654', 'HOLD-3']
    );
  assert.deepEqual(state.user_forms[0].form_data, {
    _assetEmployeeId: '00123456',
    employeeNo: 'old employee number',
    remarks: 'Keep this signed form text.'
  });
  assert.deepEqual(state.audit_logs, [
    { record_id: '00123456', record_type: 'EMPLOYEE', action: 'CREATE' },
    { record_id: '00123456', record_type: 'EMPLOYEE', action: 'VIEW_SENSITIVE' },
    { record_id: '00123456', record_type: 'FORM', action: 'FORM_SUBMITTED' }
  ]);
  assert.deepEqual(state.incident_workflows, originalIncident);
  assert.deepEqual(state.incident_workflow_documents, originalDocuments);
  assert.deepEqual(
    planCanonicalEmployeeIds(state.employees).mappings,
    [],
    'rerunning after a completed conversion should make no changes'
  );
});

test('conversion failures roll back staged keys and references', async () => {
  const state = identityState();
  const original = structuredClone(state);
  const connection = fakeConnection(state, '`leave_transactions`');
  await assert.rejects(
    inTransaction(connection, () =>
      applyCanonicalEmployeeIdMappings(connection, [
        { sourceId: 'EMP-1', targetId: '00123456' }
      ])
    ),
    /synthetic failure/
  );
  assert.deepEqual(connection.events, ['begin', 'rollback']);
  assert.deepEqual(state, original);
});

test('legacy employee numbers are cleared only for employees with a verified current ID', async () => {
  const state = {
    employees: [
      { emp_no: '00123456', legacy_emp_no: '02-12345' },
      { emp_no: '', legacy_emp_no: '02-54321' }
    ]
  };
  const connection = fakeConnection(state);
  assert.equal(await clearLegacyEmployeeNumbers(connection, true), 1);
  assert.deepEqual(state.employees, [
    { emp_no: '00123456', legacy_emp_no: null },
    { emp_no: '', legacy_emp_no: '02-54321' }
  ]);
});

test('held employees keep their current key but known audit rows become typed employee references', async () => {
  const state = {
    employees: [],
    audit_logs: [
      { record_id: 'HOLD-3', record_type: 'OTHER', action: 'ARCHIVE' },
      { record_id: '2', record_type: 'FORM', action: 'FORM_SUBMITTED' }
    ]
  };
  await typeEmployeeAuditReferences(fakeConnection(state), 'HOLD-3');
  assert.deepEqual(state.audit_logs, [
    { record_id: 'HOLD-3', record_type: 'EMPLOYEE', action: 'ARCHIVE' },
    { record_id: '2', record_type: 'FORM', action: 'FORM_SUBMITTED' }
  ]);
});

test('migration command previews by default and requires database plus reviewed approval', () => {
  assert.deepEqual(parseArguments(['--database', 'hr_dashboard']), {
    mode: 'preview',
    database: 'hr_dashboard'
  });
  assert.throws(() => parseArguments(['--apply', '--database', 'hr_dashboard']), /approval/);
  assert.throws(() => parseArguments(['--database', 'hr_dashboard', '--apply', '--approval', 'x', '--unknown']), /Unknown option/);
});

test('schema preparation widens the EmployeeID and all operational key columns', () => {
  const column = (table, name, length) => ({
    TABLE_NAME: table,
    COLUMN_NAME: name,
    DATA_TYPE: 'varchar',
    COLUMN_TYPE: `varchar(${length})`,
    IS_NULLABLE: 'YES',
    COLUMN_DEFAULT: null,
    CHARACTER_SET_NAME: 'utf8mb4',
    COLLATION_NAME: 'utf8mb4_unicode_ci'
  });
  const columns = [
    column('employees', 'record_id', 20),
    column('employees', 'emp_no', 20),
    column('attendance_employee_links', 'employee_id', 20)
  ];
  const ddl = schemaPreparation(
    {
      columns: new Map(
        columns.map((item) => [
          `${item.TABLE_NAME}.${item.COLUMN_NAME}`,
          item
        ])
      ),
      attendanceForeignKey: null
    }
  );
  assert.equal(ddl.length, 3);
  assert.ok(ddl.some((statement) => statement.includes('`employees` MODIFY `emp_no`')));
  assert.ok(ddl.some((statement) => statement.includes('`employees` MODIFY `record_id`')));
  assert.ok(ddl.some((statement) => statement.includes('`attendance_employee_links` MODIFY `employee_id`')));
});
