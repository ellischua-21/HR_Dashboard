const employeeIds = require('../../scripts/MigrateCanonicalEmployeeIds');
const accountLogins = require('../../scripts/MigrateAccountLogins');
const {
  acquireEmployeeIdentityLock
} = require('../utils/EmployeeIdentityLock');

function assertSafe(report, label, preparingSchema = false) {
  const blockers = report.blockers.filter(
    (blocker) =>
      !(
        preparingSchema &&
        blocker ===
          'schema_missing:attendance_employee_links.employee_id foreign key'
      )
  );
  if (blockers.length)
    throw new Error(
      `Startup ${label} migration blocked: ${blockers.join(', ')}. Correct these issues before restarting the API.`
    );
}

async function ensureStartupIdentityReady(db) {
  const { assertAccountLoginSchemaReady } = require('./database');
  try {
    await assertAccountLoginSchemaReady(db);
    return;
  } catch (error) {
    if (error.code !== 'ACCOUNT_LOGIN_MIGRATION_REQUIRED') throw error;
  }

  const connection = await db.getConnection();
  let releaseLock;
  try {
    releaseLock = await acquireEmployeeIdentityLock(connection);
    try {
      await assertAccountLoginSchemaReady(connection);
      return;
    } catch (error) {
      if (error.code !== 'ACCOUNT_LOGIN_MIGRATION_REQUIRED') throw error;
    }
    const [[{ name: database }]] = await connection.execute(
      'SELECT DATABASE() AS name'
    );
    if (!database) throw new Error('Startup migration requires a database.');

    let identity = await employeeIds.preview(connection, database);
    assertSafe(identity, 'EmployeeID', true);
    assertSafe(
      await accountLogins.preview(connection, database),
      'account login'
    );
    console.log('Applying startup EmployeeID and account login migrations.');

    await employeeIds.applySchema(
      connection,
      identity,
      identity.schemaApproval
    );
    identity = await employeeIds.preview(connection, database);
    assertSafe(identity, 'EmployeeID');
    const converted = await employeeIds.applyData(
      connection,
      identity,
      identity.applyApproval
    );
    const verified = await employeeIds.preview(connection, database);
    assertSafe(verified, 'EmployeeID');
    if (!verified.schemaReady || verified.toConvert)
      throw new Error('Startup EmployeeID migration verification failed.');

    let accounts = await accountLogins.preview(connection, database);
    assertSafe(accounts, 'account login');
    await accountLogins.applySchema(
      connection,
      accounts,
      accounts.schemaApproval
    );
    accounts = await accountLogins.preview(connection, database);
    assertSafe(accounts, 'account login');
    await accountLogins.applyData(connection, accounts, accounts.applyApproval);
    await assertAccountLoginSchemaReady(connection);
    console.log(
      `Startup identity migrations complete: ${converted} EmployeeIDs converted; ${verified.heldWithoutVerifiedId} employees without verified IDs; ${accounts.heldAccounts} account logins held for correction.`
    );
  } finally {
    try {
      await releaseLock?.();
    } finally {
      connection.release();
    }
  }
}

module.exports = { ensureStartupIdentityReady };
