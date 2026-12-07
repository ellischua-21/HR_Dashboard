const assert = require('node:assert/strict');
const { test } = require('node:test');
const { pool } = require('../server/db/database');
const { accountIdentityMock } = require('./helpers/AccountFixtures');
const announcements = require('../server/services/AnnouncementService');

function mockAnnouncementDatabase(t, role) {
  const account = {
    email: `${role.toLowerCase()}@example.invalid`,
    employee_record_id: 'EMP-ANNOUNCEMENT',
    role,
    active: 1,
    extra_perms: ''
  };
  const identity = accountIdentityMock(() => account);
  const calls = [];
  t.mock.method(pool, 'execute', async (sql, values) => {
    if (sql.includes('FROM user_roles') || sql.includes('FROM employees'))
      return identity(sql, values);
    calls.push({ sql, values });
    if (sql.startsWith('INSERT INTO hr_announcements'))
      return [{ insertId: 17 }];
    if (sql.startsWith('INSERT INTO audit_logs'))
      return [{ affectedRows: 1 }];
    if (sql.includes('FROM hr_announcements a')) return [[]];
    if (sql.startsWith('INSERT IGNORE INTO announcement_views'))
      return [{ affectedRows: 1 }];
    throw new Error(`Unexpected announcement query: ${sql}`);
  });
  return { account, calls, req: { session: { userEmail: account.email } } };
}

for (const [role, global] of [['ADMIN', 1], ['HR', 0]]) {
  test(`${role} announcement audience is set by the server`, async (t) => {
    const { calls, req } = mockAnnouncementDatabase(t, role);
    await announcements.createAnnouncement(req, 'Notice', 'Message');
    const insert = calls.find((call) =>
      call.sql.startsWith('INSERT INTO hr_announcements')
    );
    assert.deepEqual(insert.values, [
      'Notice',
      'Message',
      `${role.toLowerCase()}@example.invalid`,
      global
    ]);
  });
}

test('HR can see and acknowledge only global announcements from other authors', async (t) => {
  const { account, calls, req } = mockAnnouncementDatabase(t, 'HR');
  await announcements.listUnseenAnnouncements(req);
  const list = calls.at(-1);
  assert.match(list.sql, /a\.created_by <> \?/);
  assert.match(list.sql, /a\.global_popup = 1/);
  assert.deepEqual(list.values, [account.email, account.email, 1]);

  await announcements.markAnnouncementsSeen(req, [3, 4]);
  const mark = calls.at(-1);
  assert.match(mark.sql, /created_by <> \?/);
  assert.match(mark.sql, /global_popup = 1/);
  assert.deepEqual(mark.values, [account.email, 3, 4, account.email, 1]);
});

test('employee announcement audience remains unchanged', async (t) => {
  const { account, calls, req } = mockAnnouncementDatabase(t, 'USER');
  await announcements.listUnseenAnnouncements(req);
  const list = calls.at(-1);
  assert.match(list.sql, /a\.created_by <> \?/);
  assert.match(list.sql, /\? = 0 OR a\.global_popup = 1/);
  assert.deepEqual(list.values, [account.email, account.email, 0]);
});
