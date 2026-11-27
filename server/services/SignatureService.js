const { pool } = require('../db/database');
const { getCurrentUser } = require('../middleware/Auth');
const { logAudit } = require('./AuditService');
const { httpError } = require('../utils/HttpError');

const MAX_SIGNATURE_LENGTH = 200000;
const PNG_HEADER = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const SIGNATURE_ROLES = new Set(['STAFF', 'SUPERVISOR', 'HEAD', 'HR', 'ADMIN']);

function normalizeSignature(value) {
  const match =
    typeof value === 'string' &&
    value.length <= MAX_SIGNATURE_LENGTH &&
    /^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match) throw httpError('Enter a valid PNG signature.', 400);
  const bytes = Buffer.from(match[1], 'base64');
  if (
    bytes.length > 256 * 1024 ||
    bytes.toString('base64') !== match[1] ||
    !bytes.subarray(0, PNG_HEADER.length).equals(PNG_HEADER)
  )
    throw httpError('Enter a valid PNG signature.', 400);
  return value;
}

async function currentUser(req) {
  const user = await getCurrentUser(req);
  if (!user)
    throw httpError('Access denied: you are not an authorized user.', 401);
  if (!SIGNATURE_ROLES.has(user.role))
    throw httpError(
      'Access denied: this account cannot manage a signature.',
      403
    );
  return user;
}

async function getMySavedSignature(req) {
  const user = await currentUser(req);
  const [[row]] = await pool.execute(
    'SELECT saved_signature, saved_signature_updated_at FROM user_roles WHERE email = ? AND active = 1 LIMIT 1',
    [user.email]
  );
  if (!row) throw httpError('Your account is unavailable. Sign in again.', 401);
  return {
    signature: row.saved_signature || '',
    updatedAt: row.saved_signature_updated_at || null
  };
}

async function saveMySavedSignature(req, value) {
  const user = await currentUser(req);
  const signature = normalizeSignature(value);
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [[account]] = await connection.execute(
      'SELECT saved_signature FROM user_roles WHERE email = ? AND active = 1 FOR UPDATE',
      [user.email]
    );
    if (!account)
      throw httpError('Your account is unavailable. Sign in again.', 401);
    await connection.execute(
      'UPDATE user_roles SET saved_signature = ?, saved_signature_updated_at = NOW() WHERE email = ? AND active = 1',
      [signature, user.email]
    );
    await logAudit(
      user.email,
      account.saved_signature ? 'SIGNATURE_REPLACED' : 'SIGNATURE_SAVED',
      '',
      account.saved_signature
        ? 'Saved signature replaced.'
        : 'Saved signature added.',
      connection
    );
    await connection.commit();
    return { saved: true };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function deleteMySavedSignature(req) {
  const user = await currentUser(req);
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [[account]] = await connection.execute(
      'SELECT saved_signature FROM user_roles WHERE email = ? AND active = 1 FOR UPDATE',
      [user.email]
    );
    if (!account)
      throw httpError('Your account is unavailable. Sign in again.', 401);
    if (account.saved_signature) {
      await connection.execute(
        'UPDATE user_roles SET saved_signature = NULL, saved_signature_updated_at = NULL WHERE email = ? AND active = 1',
        [user.email]
      );
      await logAudit(
        user.email,
        'SIGNATURE_DELETED',
        '',
        'Saved signature deleted.',
        connection
      );
    }
    await connection.commit();
    return { deleted: Boolean(account.saved_signature) };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

module.exports = {
  getMySavedSignature,
  saveMySavedSignature,
  deleteMySavedSignature,
  normalizeSignature
};
