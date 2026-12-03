const test = require('node:test');
const assert = require('node:assert/strict');
const {
  approvalHash,
  buildEmployeeIdPlan,
  createEmployeeIdPreview,
  applyEmployeeIdPreview
} = require('../server/services/EmployeeIdMigrationService');

const employee = (record_id, first_name, last_name, fields = {}) => ({
  record_id,
  name: `${last_name}, ${first_name}`,
  first_name,
  last_name,
  emp_no: fields.emp_no || null,
  legacy_emp_no: fields.legacy_emp_no || null,
  modified_at: fields.modified_at || '2026-01-02 00:00:00',
  record_status: fields.record_status || 'Active'
});
const observation = (
  employeeNo,
  firstName,
  lastName,
  providerAccount = 'HIKCONNECT_'
) => ({
  employeeNo,
  firstName,
  lastName,
  providerAccount
});
const range = { dateFrom: '2026-01-01', dateTo: '2026-01-31' };

function preview(employees, evidence, links = []) {
  return buildEmployeeIdPlan({ employees, evidence, links, range });
}

function mockPool(
  initialRows,
  { role = 'ADMIN', auditError = null, database = 'hr_test', links = [] } = {}
) {
  const state = {
    rows: structuredClone(initialRows),
    links: structuredClone(links),
    setting: null,
    audit: [],
    rollbackCount: 0,
    commitCount: 0,
    backup: null,
    writes: []
  };
  const connection = {
    async beginTransaction() {
      state.backup = {
        rows: structuredClone(state.rows),
        setting: state.setting
      };
    },
    async commit() {
      state.commitCount++;
      state.backup = null;
    },
    async rollback() {
      state.rollbackCount++;
      if (state.backup) {
        state.rows = state.backup.rows;
        state.setting = state.backup.setting;
        state.backup = null;
      }
    },
    release() {},
    async execute(sql, values = []) {
      if (sql.startsWith('SELECT DATABASE()'))
        return [[{ database_name: database }]];
      if (sql.startsWith('SELECT email, role, active, is_setup_admin'))
        return [[{ email: values[0], role, active: 1, is_setup_admin: 0 }]];
      if (sql.startsWith('SELECT record_status FROM employees'))
        return [[{ record_status: 'Active' }]];
      if (sql.startsWith('SELECT setting_value FROM system_settings'))
        return [state.setting ? [{ setting_value: state.setting }] : []];
      if (sql.startsWith('SELECT record_id, emp_no, legacy_emp_no'))
        return [structuredClone(state.rows)];
      if (sql.startsWith('SELECT provider_account, scanner_no'))
        return [structuredClone(state.links)];
      if (sql.startsWith('UPDATE employees SET emp_no = NULL')) {
        state.writes.push(sql);
        state.rows.forEach((row) => (row.emp_no = null));
        return [{ affectedRows: state.rows.length }];
      }
      if (sql.startsWith('UPDATE employees SET legacy_emp_no')) {
        state.writes.push(sql);
        const [legacy, empNo, modifiedAt, modifiedBy, recordId] = values;
        const row = state.rows.find((item) => item.record_id === recordId);
        Object.assign(row, {
          legacy_emp_no: legacy,
          emp_no: empNo,
          modified_at: modifiedAt,
          modified_by: modifiedBy
        });
        return [{ affectedRows: row ? 1 : 0 }];
      }
      if (sql.startsWith('INSERT INTO system_settings')) {
        state.writes.push(sql);
        state.setting = values[1];
        return [{ affectedRows: 1 }];
      }
      throw new Error(`Unexpected migration query: ${sql}`);
    }
  };
  return {
    state,
    pool: {
      async getConnection() {
        return connection;
      }
    },
    async audit(actor, action, recordId, detail) {
      if (auditError) throw auditError;
      state.audit.push({ actor, action, recordId, detail });
    }
  };
}

function approvedArtifact(employees, evidence, links = []) {
  const artifact = preview(employees, evidence, links);
  artifact.database = 'hr_test';
  artifact.approvalHash = approvalHash(artifact);
  return artifact;
}

test('preview maps unique exact names, preserves text IDs, and holds ambiguity and archived employees', () => {
  const rows = [
    employee('EMP-1', 'Ada', 'Lovelace', { emp_no: '02-12345' }),
    employee('EMP-2', 'Grace', 'Hopper', {
      record_status: 'Archived',
      emp_no: '02-12346'
    }),
    employee('EMP-3', 'Alex', 'Lee'),
    employee('EMP-4', 'Alex', 'Lee')
  ];
  const result = preview(rows, [
    observation('00042-X', 'Ada', 'Lovelace'),
    observation('H-7', 'Alex', 'Lee')
  ]);
  assert.deepEqual(
    result.entries.map(({ newId, status }) => [newId, status]),
    [
      ['00042X', 'matched'],
      [null, 'unresolved'],
      [null, 'unresolved'],
      [null, 'unresolved']
    ]
  );
  assert.equal(result.entries[0].previousId, '02-12345');
  assert.match(result.entries[1].reason, /Archived/);
  assert.equal(result.counts.matched, 1);
  assert.equal(result.counts.unresolved, 3);
});

test('preview marks an already-correct ID unchanged and keeps absent employees unresolved', () => {
  const result = preview(
    [
      employee('EMP-1', 'Ada', 'Lovelace', { emp_no: 'A1' }),
      employee('EMP-2', 'Grace', 'Hopper', { emp_no: 'old-id' })
    ],
    [observation('A1', 'Ada', 'Lovelace')]
  );
  assert.deepEqual(
    result.entries.map(({ newId, status }) => [newId, status]),
    [
      ['A1', 'unchanged'],
      [null, 'unresolved']
    ]
  );
});

test('preview collapses same IDs across accounts and holds stale links and conflicting identities', () => {
  const rows = [
    employee('EMP-1', 'Ada', 'Lovelace'),
    employee('EMP-2', 'Grace', 'Hopper'),
    employee('EMP-3', 'Katherine', 'Johnson')
  ];
  const links = [
    {
      employee_id: 'EMP-2',
      provider_account: 'HIKCONNECT_',
      scanner_no: 'STALE',
      scanner_name: 'grace hopper'
    }
  ];
  const result = preview(
    rows,
    [
      observation('00042', 'Ada', 'Lovelace', 'HIKCONNECT_'),
      observation('00042', 'Ada', 'Lovelace', 'HIKCONNECT_2'),
      observation('K-3', 'Katherine', 'Johnson'),
      observation('K-3', 'Someone', 'Else')
    ],
    links
  );
  assert.equal(result.entries[0].newId, '00042');
  assert.equal(result.entries[1].newId, null);
  assert.match(result.entries[1].reason, /link is stale/);
  assert.equal(result.entries[2].newId, null);
  assert.match(result.entries[2].reason, /Conflicting names/);
});

test('preview holds provider IDs that collide after removing hyphens', () => {
  const result = preview(
    [employee('EMP-1', 'Ada', 'Lovelace')],
    [
      observation('H-1', 'Ada', 'Lovelace'),
      observation('H1', 'Ada', 'Lovelace')
    ]
  );
  assert.equal(result.entries[0].newId, null);
  assert.match(result.entries[0].reason, /Conflicting names/);
});

test('preview does not let a confirmed link override a second matching identity', () => {
  const result = preview(
    [employee('EMP-1', 'Ada', 'Lovelace')],
    [
      observation('A-1', 'Ada', 'Lovelace'),
      observation('A-2', 'Ada', 'Lovelace')
    ],
    [
      {
        employee_id: 'EMP-1',
        provider_account: 'HIKCONNECT_',
        scanner_no: 'A-1',
        scanner_name: 'Ada Lovelace'
      }
    ]
  );
  assert.equal(result.entries[0].newId, null);
  assert.match(result.entries[0].reason, /link is stale or conflicts/);
});

test('preview holds collisions involving archived employees, conflicting links, and database-equivalent IDs', () => {
  const rows = [
    employee('EMP-1', 'Ada', 'Lovelace'),
    employee('EMP-2', 'Ada', 'Lovelace', { record_status: 'Archived' }),
    employee('EMP-3', 'Grace', 'Hopper'),
    employee('EMP-4', 'Katherine', 'Johnson'),
    employee('EMP-5', 'Bob', 'Jones', { record_status: 'Archived' })
  ];
  const result = preview(
    rows,
    [
      observation('A-1', 'Ada', 'Lovelace'),
      observation('G-1', 'Grace', 'Hopper'),
      observation('K-1', 'Katherine', 'Johnson'),
      observation('B-1', 'Grace', 'Hopper')
    ],
    [
      {
        employee_id: 'EMP-3',
        provider_account: 'HIKCONNECT_',
        scanner_no: 'G-1',
        scanner_name: 'Stale Scanner Name'
      },
      {
        employee_id: 'EMP-5',
        provider_account: 'HIKCONNECT_',
        scanner_no: 'B-1',
        scanner_name: 'Grace Hopper'
      }
    ]
  );
  assert.deepEqual(
    result.entries.map((entry) => entry.newId),
    [null, null, null, 'K1', null]
  );
  assert.match(result.entries[0].reason, /more than one employee/);
  assert.match(result.entries[2].reason, /link is stale or conflicts/);

  const archivedLinkCollision = preview(
    [
      employee('EMP-6', 'Grace', 'Hopper'),
      employee('EMP-7', 'Bob', 'Jones', { record_status: 'Archived' })
    ],
    [observation('B-2', 'Grace', 'Hopper')],
    [
      {
        employee_id: 'EMP-7',
        provider_account: 'HIKCONNECT_',
        scanner_no: 'B-2',
        scanner_name: 'Grace Hopper'
      }
    ]
  );
  assert.deepEqual(
    archivedLinkCollision.entries.map((entry) => entry.newId),
    [null, null]
  );
  assert.match(
    archivedLinkCollision.entries[0].reason,
    /more than one employee/
  );

  const caseCollision = preview(
    [
      employee('EMP-6', 'Alan', 'Turing'),
      employee('EMP-7', 'Katherine', 'Johnson')
    ],
    [
      observation('Ab-1', 'Alan', 'Turing'),
      observation('aB-1', 'Katherine', 'Johnson')
    ]
  );
  assert.deepEqual(
    caseCollision.entries.map((entry) => entry.newId),
    [null, null]
  );
});

test('preview is read-only and provider failures abort without returning a partial mapping', async () => {
  const rows = [employee('EMP-1', 'Ada', 'Lovelace', { emp_no: 'old' })];
  const db = mockPool(rows);
  const args = {
    database: 'hr_test',
    actorEmail: 'admin@example.test',
    dateFrom: range.dateFrom,
    dateTo: range.dateTo,
    pool: db.pool,
    collectEvidence: async () => [observation('A-1', 'Ada', 'Lovelace')]
  };
  const result = await createEmployeeIdPreview(args);
  assert.equal(result.entries[0].newId, 'A1');
  assert.equal(result.approvalHash, approvalHash(result));
  assert.deepEqual(db.state.rows, rows);
  assert.equal(db.state.setting, null);
  assert.deepEqual(db.state.writes, []);

  await assert.rejects(
    createEmployeeIdPreview({
      ...args,
      collectEvidence: async () => {
        throw new Error('provider failed');
      }
    }),
    /provider failed/
  );
  assert.deepEqual(db.state.rows, rows);
  assert.deepEqual(db.state.writes, []);
});

test('apply uses the reviewed mapping atomically, preserves legacy IDs, audits, and is repeat-safe', async () => {
  const rows = [
    employee('EMP-1', 'Ada', 'Lovelace', { emp_no: ' 02-12345 ' }),
    employee('EMP-2', 'Grace', 'Hopper', { emp_no: '02-12346' })
  ];
  const artifact = approvedArtifact(rows, [
    observation('00042', 'Ada', 'Lovelace')
  ]);
  const db = mockPool(rows);
  let locked = 0;
  const args = {
    artifact,
    approvalHash: artifact.approvalHash,
    database: 'hr_test',
    actorEmail: 'admin@example.test',
    pool: db.pool,
    lock: async () => {
      locked++;
      return async () => {};
    },
    audit: db.audit,
    now: () => new Date('2026-12-03T00:00:00Z')
  };
  const result = await applyEmployeeIdPreview(args);
  assert.deepEqual(result.counts, { matched: 1, unchanged: 0, unresolved: 1 });
  assert.deepEqual(
    db.state.rows.map((row) => [row.emp_no, row.legacy_emp_no]),
    [
      ['00042', ' 02-12345 '],
      [null, '02-12346']
    ]
  );
  assert.equal(db.state.setting, '2026-12-03T00:00:00.000Z');
  assert.equal(db.state.audit.length, 2);
  assert.ok(
    db.state.audit.every((event) => !event.detail.includes('02-12345'))
  );
  assert.equal(locked, 1);
  assert.deepEqual(await applyEmployeeIdPreview(args), {
    alreadyCompleted: true
  });
  assert.equal(db.state.audit.length, 2);
});

test('apply clears retiring IDs before assigning IDs that cross between employees', async () => {
  const rows = [
    employee('EMP-1', 'Ada', 'Lovelace', { emp_no: 'H-2' }),
    employee('EMP-2', 'Grace', 'Hopper', { emp_no: 'H-1' })
  ];
  const artifact = approvedArtifact(rows, [
    observation('H-1', 'Ada', 'Lovelace'),
    observation('H-2', 'Grace', 'Hopper')
  ]);
  const db = mockPool(rows);
  await applyEmployeeIdPreview({
    artifact,
    approvalHash: artifact.approvalHash,
    database: 'hr_test',
    actorEmail: 'admin@example.test',
    pool: db.pool,
    lock: async () => async () => {},
    audit: db.audit
  });
  assert.deepEqual(
    db.state.rows.map((row) => [row.emp_no, row.legacy_emp_no]),
    [
      ['H1', 'H-2'],
      ['H2', 'H-1']
    ]
  );
  assert.match(db.state.writes[0], /SET emp_no = NULL/);
});

test('apply rejects stale records and rolls back when an audit write fails', async () => {
  const rows = [employee('EMP-1', 'Ada', 'Lovelace', { emp_no: 'old-id' })];
  const artifact = approvedArtifact(rows, [
    observation('A-1', 'Ada', 'Lovelace')
  ]);
  const stale = mockPool(rows);
  stale.state.rows[0].emp_no = 'changed';
  await assert.rejects(
    applyEmployeeIdPreview({
      artifact,
      approvalHash: artifact.approvalHash,
      database: 'hr_test',
      actorEmail: 'admin@example.test',
      pool: stale.pool,
      lock: async () => async () => {},
      audit: stale.audit
    }),
    /changed after preview/
  );
  assert.equal(stale.state.rollbackCount, 1);
  assert.equal(stale.state.rows[0].emp_no, 'changed');

  const failed = mockPool(rows, { auditError: new Error('audit unavailable') });
  await assert.rejects(
    applyEmployeeIdPreview({
      artifact,
      approvalHash: artifact.approvalHash,
      database: 'hr_test',
      actorEmail: 'admin@example.test',
      pool: failed.pool,
      lock: async () => async () => {},
      audit: failed.audit
    }),
    /audit unavailable/
  );
  assert.equal(failed.state.rollbackCount, 1);
  assert.equal(failed.state.rows[0].emp_no, 'old-id');
  assert.equal(failed.state.setting, null);
});

test('apply rejects attendance links changed after preview', async () => {
  const rows = [employee('EMP-1', 'Ada', 'Lovelace')];
  const link = {
    employee_id: 'EMP-1',
    provider_account: 'HIKCONNECT_',
    scanner_no: 'A-1',
    scanner_name: 'Ada Lovelace'
  };
  const artifact = approvedArtifact(
    rows,
    [observation('A-1', 'Ada', 'Lovelace')],
    [link]
  );
  const db = mockPool(rows, {
    links: [{ ...link, scanner_name: 'Changed Name' }]
  });
  await assert.rejects(
    applyEmployeeIdPreview({
      artifact,
      approvalHash: artifact.approvalHash,
      database: 'hr_test',
      actorEmail: 'admin@example.test',
      pool: db.pool,
      lock: async () => async () => {},
      audit: db.audit
    }),
    /identity links changed after preview/
  );
  assert.equal(db.state.rollbackCount, 1);
  assert.deepEqual(db.state.rows, rows);
  assert.deepEqual(db.state.writes, []);
});

test('apply rejects an edited mapping and an unauthorized actor before any employee write', async () => {
  const rows = [employee('EMP-1', 'Ada', 'Lovelace')];
  const artifact = approvedArtifact(rows, [
    observation('A-1', 'Ada', 'Lovelace')
  ]);
  artifact.entries[0].newId = 'DIFFERENT';
  const unused = mockPool(rows);
  await assert.rejects(
    applyEmployeeIdPreview({
      artifact,
      approvalHash: '0'.repeat(64),
      database: 'hr_test',
      actorEmail: 'admin@example.test',
      pool: unused.pool
    }),
    /does not match this preview/
  );
  assert.equal(unused.state.rows[0].emp_no, null);

  const forbidden = mockPool(rows, { role: 'HR' });
  const forbiddenArtifact = approvedArtifact(rows, [
    observation('A-1', 'Ada', 'Lovelace')
  ]);
  await assert.rejects(
    applyEmployeeIdPreview({
      artifact: forbiddenArtifact,
      approvalHash: forbiddenArtifact.approvalHash,
      database: 'hr_test',
      actorEmail: 'admin@example.test',
      pool: forbidden.pool
    }),
    /active ADMIN/
  );
  assert.equal(forbidden.state.rows[0].emp_no, null);
});

test('apply rejects a mismatched database before acquiring the identity lock', async () => {
  const rows = [employee('EMP-1', 'Ada', 'Lovelace')];
  const artifact = approvedArtifact(rows, [
    observation('A-1', 'Ada', 'Lovelace')
  ]);
  const db = mockPool(rows, { database: 'other_test' });
  let locked = false;
  await assert.rejects(
    applyEmployeeIdPreview({
      artifact,
      approvalHash: artifact.approvalHash,
      database: 'hr_test',
      actorEmail: 'admin@example.test',
      pool: db.pool,
      lock: async () => {
        locked = true;
        return async () => {};
      }
    }),
    /does not match the selected target/
  );
  assert.equal(locked, false);
  assert.deepEqual(db.state.writes, []);
});
