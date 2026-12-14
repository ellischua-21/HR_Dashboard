require('dotenv').config();
const {
  acquireEmployeeIdentityLock
} = require('../server/utils/EmployeeIdentityLock');
const migration = require('../server/services/HrFormReviewMigrationService');

function parseArguments(args) {
  const options = { mode: 'preview' };
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--preview') options.mode = 'preview';
    else if (argument === '--apply') options.mode = 'apply';
    else if (argument === '--database' || argument === '--approval') {
      const value = args[index + 1];
      if (!value || value.startsWith('--'))
        throw new Error(`${argument} requires a value.`);
      options[argument === '--database' ? 'database' : 'approval'] = value;
      index += 1;
    } else throw new Error(`Unknown argument: ${argument}`);
  }
  if (!options.database)
    throw new Error('Name the intended database with --database.');
  if (options.mode === 'apply' && !options.approval)
    throw new Error('Review the preview, then pass its approval value.');
  return options;
}

async function main(args = process.argv.slice(2)) {
  const options = parseArguments(args);
  const { pool } = require('../server/db/database');
  const connection = await pool.getConnection();
  let unlock;
  try {
    const [[row]] = await connection.query('SELECT DATABASE() AS name');
    if (row.name !== options.database)
      throw new Error('The connected database does not match --database.');
    if (options.mode === 'preview') {
      const report = await migration.preview(connection, options.database);
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
      return;
    }
    unlock = await acquireEmployeeIdentityLock(connection);
    const result = await migration.apply(
      connection,
      options.database,
      options.approval
    );
    process.stdout.write(
      `Converted ${result.converted} pending HR form(s); held ${result.held} for correction.\n`
    );
  } finally {
    await unlock?.();
    connection.release();
    await pool.end();
  }
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}

module.exports = { parseArguments, main };
