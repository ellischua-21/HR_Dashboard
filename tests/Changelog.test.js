const assert = require('node:assert/strict');
const { test } = require('node:test');
const { pool, initializeDatabase } = require('../server/db/database');
const changelog = require('../server/services/ChangelogService');
const { accountIdentityMock } = require('./helpers/AccountFixtures');

function fixture(t, role = 'USER', extra = '') {
  const account = {
    email: `${role.toLowerCase()}@example.invalid`,
    employee_record_id: `TEST-${role}`,
    role,
    active: 1,
    extra_perms: extra
  };
  const identity = accountIdentityMock(() => account);
  const calls = [];
  t.mock.method(pool, 'execute', async (sql, values) => {
    if (sql.includes('FROM user_roles') || sql.includes('FROM employees'))
      return identity(sql, values);
    calls.push({ sql, values });
    if (sql.startsWith('INSERT IGNORE INTO changelog_views'))
      return [{ affectedRows: values.length - 2 }];
    if (sql.includes('COUNT(*) AS total')) return [[{ total: 2 }]];
    if (sql.includes('FROM changelog_entries'))
      return [
        Array.from({ length: 51 }, (_, index) => ({
          id: 51 - index,
          message: `Update ${index}`,
          created_at: '2026-12-09 12:00:00'
        }))
      ];
    if (sql.startsWith('INSERT INTO audit_logs')) return [{ affectedRows: 1 }];
    throw new Error(`Unexpected changelog query: ${sql}`);
  });
  const req = { session: { userEmail: account.email } };
  return { account, calls, req };
}

test('changelog text keeps safe plain text and enforces the published limit', () => {
  assert.equal(
    changelog.cleanMessage('  <b>Update</b>\nDetails  '),
    '<b>Update</b>\nDetails'
  );
  assert.throws(() => changelog.cleanMessage('  '), { status: 400 });
  assert.throws(() => changelog.cleanMessage('x'.repeat(5001)), {
    status: 400
  });
});

test('publishing records the author read and audits in the entry transaction', async (t) => {
  const { req } = fixture(t, 'ADMIN');
  const calls = [];
  const connection = {
    beginTransaction: async () => calls.push('begin'),
    execute: async (sql, values) => {
      calls.push({ sql, values });
      return sql.startsWith('INSERT INTO changelog_entries')
        ? [{ insertId: 8 }]
        : [{ affectedRows: 1 }];
    },
    commit: async () => calls.push('commit'),
    rollback: async () => calls.push('rollback'),
    release: () => calls.push('release')
  };
  t.mock.method(pool, 'getConnection', async () => connection);

  assert.deepEqual(await changelog.publish(req, 'New feature'), {
    ok: true,
    id: 8
  });
  assert.equal(calls[0], 'begin');
  assert.deepEqual(calls[1].values, [
    'New feature',
    req.session.userEmail,
    'USER,OFFICER,HEAD,HR,ADMIN'
  ]);
  assert.deepEqual(calls[2].values, [8, req.session.userEmail]);
  assert.equal(calls[3].values[1], 'CHANGELOG_PUBLISHED');
  assert.equal(calls[4], 'commit');
  assert.equal(calls[5], 'release');
});

test('a failed publish audit rolls back the entry and author read', async (t) => {
  const { req } = fixture(t, 'ADMIN');
  const calls = [];
  t.mock.method(pool, 'getConnection', async () => ({
    beginTransaction: async () => calls.push('begin'),
    execute: async (sql) => {
      calls.push(sql);
      if (sql.startsWith('INSERT INTO audit_logs'))
        throw new Error('audit failed');
      return [{ insertId: 9, affectedRows: 1 }];
    },
    commit: async () => calls.push('commit'),
    rollback: async () => calls.push('rollback'),
    release: () => calls.push('release')
  }));

  await assert.rejects(changelog.publish(req, 'Update'), /audit failed/);
  assert.ok(calls.includes('rollback'));
  assert.ok(!calls.includes('commit'));
  assert.ok(calls.includes('release'));
});

test('unread queries notify a new account about the latest old entry and later posts, excluding its own', async (t) => {
  const { req, calls } = fixture(t, 'USER');
  await changelog.listUnseen(req);
  const unseen = calls.at(-1);
  assert.match(unseen.sql, /entry\.created_by <> \?/);
  assert.match(unseen.sql, /entry\.created_at > account\.created_at/);
  assert.match(unseen.sql, /previous\.created_at <= account\.created_at/);
  assert.match(
    unseen.sql,
    /ORDER BY previous\.created_at DESC, previous\.id DESC/
  );
  assert.match(unseen.sql, /ORDER BY entry\.created_at DESC, entry\.id DESC/);
  assert.deepEqual(unseen.values, [
    req.session.userEmail,
    req.session.userEmail,
    'USER'
  ]);
  assert.match(
    unseen.sql,
    /FIND_IN_SET\(account.role, previous.audience_roles\) > 0/
  );

  assert.equal(await changelog.unreadCount(req), 2);
  const count = calls.at(-1);
  assert.match(count.sql, /entry\.created_by <> \?/);
  assert.deepEqual(count.values, [
    req.session.userEmail,
    req.session.userEmail,
    'USER'
  ]);
});

test('history pages use a validated stable date and id cursor', async (t) => {
  const { req, calls } = fixture(t, 'HEAD');
  const page = await changelog.listEntries(req, {
    createdAt: '2026-12-09 12:00:00',
    id: 7
  });
  assert.equal(page.entries.length, 50);
  assert.equal(page.hasMore, true);
  assert.deepEqual(page.nextCursor, {
    createdAt: '2026-12-09 12:00:00',
    id: 2
  });
  assert.match(
    calls.at(-1).sql,
    /\(entry\.created_at, entry\.id\) < \(\?, \?\)/
  );
  assert.deepEqual(calls.at(-1).values, ['HEAD', '2026-12-09 12:00:00', 7]);
  await assert.rejects(
    changelog.listEntries(req, { createdAt: 'yesterday', id: 7 }),
    { status: 400 }
  );
});

test('marking changelog entries read affects only the submitted ids', async (t) => {
  const { req, calls } = fixture(t, 'OFFICER');
  assert.deepEqual(await changelog.markRead(req, [4, 4, 8]), {
    ok: true,
    count: 2
  });
  assert.equal(calls.length, 1);
  assert.match(calls[0].sql, /INSERT IGNORE INTO changelog_views/);
  assert.deepEqual(calls[0].values, [req.session.userEmail, 4, 8, 'OFFICER']);
  await assert.rejects(changelog.markRead(req, [0]), { status: 400 });
});

test('publishing validates role selections before writes and saves only the chosen roles', async (t) => {
  const { req } = fixture(t, 'ADMIN');
  const writes = [];
  let connections = 0;
  t.mock.method(pool, 'getConnection', async () => {
    connections++;
    return {
      beginTransaction: async () => {},
      execute: async (sql, values) => {
        writes.push({ sql, values });
        return [{ insertId: 9, affectedRows: 1 }];
      },
      commit: async () => {},
      rollback: async () => {},
      release() {}
    };
  });
  for (const roles of [[], null, 'HR', ['INVALID'], ['hr'], ['__proto__'], [1]])
    await assert.rejects(changelog.publish(req, 'Update', roles), {
      status: 400
    });
  assert.equal(connections, 0);
  await changelog.publish(req, 'Update', ['HR', 'HEAD', 'HR']);
  assert.deepEqual(writes[0].values, [
    'Update',
    req.session.userEmail,
    'HR,HEAD'
  ]);
  assert.match(writes[0].sql, /audience_roles/);
  assert.match(writes[2].values[4], /for HR,HEAD/);
});

for (const role of ['USER', 'OFFICER', 'HEAD', 'HR', 'ADMIN']) {
  test(`${role} history, popup, badge, and acknowledgments enforce the authenticated role audience`, async (t) => {
    const { req, calls } = fixture(t, role);
    req.body = { role: 'ADMIN', roles: ['ADMIN'] };
    await changelog.listEntries(req);
    await changelog.listUnseen(req);
    await changelog.unreadCount(req);
    await changelog.markRead(req, [8]);
    assert.equal(calls.length, 4);
    for (const { sql, values } of calls) {
      assert.match(sql, /FIND_IN_SET\(\?, entry.audience_roles\) > 0/);
      assert.equal(values.at(-1), role);
    }
  });
}

test('acknowledging excluded or already-read entries reports no newly read entries', async (t) => {
  const { req } = fixture(t, 'USER');
  const execute = pool.execute.bind(pool);
  t.mock.method(pool, 'execute', async (sql, values) => {
    if (sql.startsWith('INSERT IGNORE INTO changelog_views')) {
      assert.match(
        sql,
        /WHERE entry.id IN \(\?\) AND FIND_IN_SET\(\?, entry.audience_roles\) > 0/
      );
      assert.deepEqual(values, [req.session.userEmail, 7, 'USER']);
      return [{ affectedRows: 0 }];
    }
    return execute(sql, values);
  });
  assert.deepEqual(await changelog.markRead(req, [7]), { ok: true, count: 0 });
  assert.deepEqual(await changelog.markRead(req, []), { ok: true, count: 0 });
});

test('changelog audience schema supports fresh installs and adds the all-role default once on upgrades', async (t) => {
  for (const initial of ['fresh', 'legacy', 'ready']) {
    await t.test(initial, async (subtest) => {
      let tableExists = initial !== 'fresh';
      let audienceExists = initial === 'ready';
      let additions = 0;
      const stop = new Error('Stop after changelog audience preparation');
      subtest.mock.method(pool, 'execute', async () =>
        assert.fail('No real database writes')
      );
      subtest.mock.method(pool, 'getConnection', async () => ({
        beginTransaction: async () => {},
        execute: async () => [{ affectedRows: 0 }],
        commit: async () => {},
        rollback: async () => {},
        release() {}
      }));
      subtest.mock.method(pool, 'query', async (sql) => {
        if (sql.startsWith('CREATE TABLE IF NOT EXISTS changelog_views'))
          throw stop;
        if (sql.startsWith('CREATE TABLE IF NOT EXISTS changelog_entries')) {
          assert.match(
            sql,
            /audience_roles VARCHAR\(64\) NOT NULL DEFAULT 'USER,OFFICER,HEAD,HR,ADMIN'/
          );
          if (!tableExists) audienceExists = true;
          tableExists = true;
        } else if (
          sql === "SHOW COLUMNS FROM changelog_entries LIKE 'audience_roles'"
        ) {
          return [audienceExists ? [{ Field: 'audience_roles' }] : []];
        } else if (sql.startsWith('ALTER TABLE changelog_entries')) {
          assert.equal(audienceExists, false);
          assert.match(
            sql,
            /^ALTER TABLE changelog_entries ADD COLUMN audience_roles VARCHAR\(64\) NOT NULL DEFAULT 'USER,OFFICER,HEAD,HR,ADMIN' AFTER created_by$/
          );
          audienceExists = true;
          additions++;
        } else if (/changelog_entries/.test(sql)) {
          assert.fail('Existing changelog records must not be rewritten');
        }
        return [[]];
      });
      await assert.rejects(initializeDatabase(), (error) => error === stop);
      await assert.rejects(initializeDatabase(), (error) => error === stop);
      assert.equal(audienceExists, true);
      assert.equal(additions, initial === 'legacy' ? 1 : 0);
    });
  }
});
