const { httpError } = require('../utils/HttpError');
const { pool } = require('../db/database');
const { requirePerm } = require('../middleware/Auth');
const { logAudit } = require('./AuditService');
const { ACCOUNT_ROLE_MAP } = require('../config/Permissions');

const audienceEligibility = 'FIND_IN_SET(?, entry.audience_roles) > 0';

const unreadEligibility = `(
  entry.created_at > account.created_at OR entry.id = (
    SELECT previous.id FROM changelog_entries previous
    WHERE previous.created_at <= account.created_at
      AND FIND_IN_SET(account.role, previous.audience_roles) > 0
    ORDER BY previous.created_at DESC, previous.id DESC LIMIT 1
  )
)`;

function cleanMessage(value) {
  if (typeof value !== 'string')
    throw httpError('Enter a changelog entry.', 400);
  const message = value.trim();
  if (!message || message.length > 5000)
    throw httpError(
      'Changelog entries must be between 1 and 5000 characters.',
      400
    );
  return message;
}

async function publish(req, value, roles = Object.keys(ACCOUNT_ROLE_MAP)) {
  const user = await requirePerm(req, 'changelog.manage');
  const message = cleanMessage(value);
  if (
    !Array.isArray(roles) ||
    !roles.length ||
    roles.length > 5 ||
    roles.some(
      (role) =>
        typeof role !== 'string' || !Object.hasOwn(ACCOUNT_ROLE_MAP, role)
    )
  )
    throw httpError('Select at least one valid audience role.', 400);
  const audience = [...new Set(roles)].join(',');
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [result] = await connection.execute(
      'INSERT INTO changelog_entries (message, created_by, audience_roles) VALUES (?, ?, ?)',
      [message, user.email, audience]
    );
    await connection.execute(
      'INSERT INTO changelog_views (entry_id, user_email) VALUES (?, ?)',
      [result.insertId, user.email]
    );
    await logAudit(
      user.email,
      'CHANGELOG_PUBLISHED',
      String(result.insertId),
      `Published changelog entry for ${audience} (${message.length} characters).`,
      connection
    );
    await connection.commit();
    return { ok: true, id: result.insertId };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function listEntries(req, cursor = null) {
  const user = await requirePerm(req, 'changelog.read');
  let before = '';
  const values = [user.role];
  if (cursor !== null) {
    if (
      !cursor ||
      typeof cursor.createdAt !== 'string' ||
      !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(cursor.createdAt) ||
      !Number.isSafeInteger(Number(cursor.id)) ||
      Number(cursor.id) < 1
    )
      throw httpError('Choose a valid changelog page.', 400);
    before = 'AND (entry.created_at, entry.id) < (?, ?)';
    values.push(cursor.createdAt, Number(cursor.id));
  }
  const [rows] = await pool.execute(
    `SELECT entry.id, entry.message, entry.created_by, entry.created_at,
            COALESCE(NULLIF(author.full_name, ''), entry.created_by) AS created_by_name
     FROM changelog_entries entry
     LEFT JOIN user_roles author ON author.email = entry.created_by
     WHERE ${audienceEligibility}
     ${before}
     ORDER BY entry.created_at DESC, entry.id DESC LIMIT 51`,
    values
  );
  const hasMore = rows.length > 50;
  const entries = hasMore ? rows.slice(0, 50) : rows;
  const last = entries.at(-1);
  return {
    entries,
    hasMore,
    nextCursor:
      hasMore && last ? { createdAt: last.created_at, id: last.id } : null
  };
}

async function listUnseen(req) {
  const user = await requirePerm(req, 'changelog.read');
  const [rows] = await pool.execute(
    `SELECT entry.id, entry.message, entry.created_by, entry.created_at,
            COALESCE(NULLIF(author.full_name, ''), entry.created_by) AS created_by_name
     FROM changelog_entries entry
     JOIN user_roles account ON account.email = ?
     LEFT JOIN changelog_views viewed
       ON viewed.entry_id = entry.id AND viewed.user_email = account.email
     LEFT JOIN user_roles author ON author.email = entry.created_by
     WHERE viewed.entry_id IS NULL AND entry.created_by <> ?
       AND ${audienceEligibility}
       AND ${unreadEligibility}
     ORDER BY entry.created_at DESC, entry.id DESC`,
    [user.email, user.email, user.role]
  );
  return rows;
}

async function unreadCount(req) {
  const user = await requirePerm(req, 'changelog.read');
  const [[row]] = await pool.execute(
    `SELECT COUNT(*) AS total
     FROM changelog_entries entry
     JOIN user_roles account ON account.email = ?
     LEFT JOIN changelog_views viewed
       ON viewed.entry_id = entry.id AND viewed.user_email = account.email
     WHERE viewed.entry_id IS NULL AND entry.created_by <> ?
       AND ${audienceEligibility}
       AND ${unreadEligibility}`,
    [user.email, user.email, user.role]
  );
  return Number(row.total) || 0;
}

async function markRead(req, entryIds) {
  const user = await requirePerm(req, 'changelog.read');
  if (
    !Array.isArray(entryIds) ||
    entryIds.some((id) => !Number.isSafeInteger(Number(id)) || Number(id) < 1)
  )
    throw httpError('Choose valid changelog entries to acknowledge.', 400);
  const ids = [...new Set(entryIds.map(Number))];
  let count = 0;
  for (let start = 0; start < ids.length; start += 500) {
    const batch = ids.slice(start, start + 500);
    const placeholders = batch.map(() => '?').join(', ');
    const [result] = await pool.execute(
      `INSERT IGNORE INTO changelog_views (entry_id, user_email)
       SELECT entry.id, ? FROM changelog_entries entry
       WHERE entry.id IN (${placeholders}) AND ${audienceEligibility}`,
      [user.email, ...batch, user.role]
    );
    count += result.affectedRows;
  }
  return { ok: true, count };
}

module.exports = {
  cleanMessage,
  publish,
  listEntries,
  listUnseen,
  unreadCount,
  markRead
};
