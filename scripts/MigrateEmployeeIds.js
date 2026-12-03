require('dotenv').config();
const fs = require('node:fs/promises');
const path = require('node:path');
const { pool } = require('../server/db/database');
const { isValidDate } = require('../shared/DateUtils');
const {
  createEmployeeIdPreview,
  applyEmployeeIdPreview
} = require('../server/services/EmployeeIdMigrationService');
const {
  collectAttendanceIdentityEvidence
} = require('../server/services/AttendanceService');

const privateDir = path.resolve(__dirname, '../server/.local-backups');

function options(args) {
  const result = {};
  for (let index = 0; index < args.length; index++) {
    const key = args[index];
    if (key === '--help') return { help: true };
    if (
      ![
        '--database',
        '--actor',
        '--from',
        '--to',
        '--apply',
        '--approval-hash'
      ].includes(key)
    )
      throw new Error(`Unknown option: ${key}`);
    const value = args[++index];
    if (!value || value.startsWith('--'))
      throw new Error(`Missing value for ${key}`);
    result[key.slice(2)] = value;
  }
  return result;
}

function usage() {
  return [
    'EmployeeID conversion preview (read-only):',
    '  node scripts/MigrateEmployeeIds.js --database DB --actor ADMIN_EMAIL --from YYYY-MM-DD --to YYYY-MM-DD',
    'Apply a reviewed private preview:',
    '  node scripts/MigrateEmployeeIds.js --database DB --actor ADMIN_EMAIL --from YYYY-MM-DD --to YYYY-MM-DD --apply PREVIEW.json --approval-hash HASH'
  ].join('\n');
}

function validate(args) {
  if (!/^[A-Za-z0-9_]{1,64}$/.test(args.database || ''))
    throw new Error('Choose a valid target database name.');
  if (!args.actor || args.actor.length > 191)
    throw new Error('Choose an active ADMIN actor email.');
  if (!isValidDate(args.from) || !isValidDate(args.to) || args.from > args.to)
    throw new Error('Choose a valid start and end date.');
  const days = (Date.parse(args.to) - Date.parse(args.from)) / 86400000 + 1;
  if (days > 31)
    throw new Error('Select up to 31 days for conversion evidence.');
  if (args.apply && !/^[a-f\d]{64}$/i.test(args['approval-hash'] || ''))
    throw new Error(
      'Applying a preview requires its 64-character approval hash.'
    );
}

async function loadPreview(file) {
  const filename = path.resolve(file);
  const relative = path.relative(privateDir, filename);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative))
    throw new Error('The preview file must be inside server/.local-backups.');
  const stat = await fs.stat(filename);
  if (!stat.isFile() || stat.size > 10 * 1024 * 1024)
    throw new Error('Choose a valid private preview file under 10 MB.');
  return JSON.parse(await fs.readFile(filename, 'utf8'));
}

async function run(args) {
  if (args.help) {
    process.stdout.write(usage() + '\n');
    return;
  }
  validate(args);
  if (args.apply) {
    const artifact = await loadPreview(args.apply);
    if (
      artifact.range?.dateFrom !== args.from ||
      artifact.range?.dateTo !== args.to
    )
      throw new Error(
        'The preview dates do not match the selected date range.'
      );
    const result = await applyEmployeeIdPreview({
      artifact,
      approvalHash: args['approval-hash'],
      database: args.database,
      actorEmail: args.actor,
      pool
    });
    process.stdout.write(
      result.alreadyCompleted
        ? 'EmployeeID conversion was already completed; no changes were made.\n'
        : `EmployeeID conversion completed. Matched: ${result.counts.matched}; unchanged: ${result.counts.unchanged}; held for review: ${result.counts.unresolved}.\n`
    );
    return;
  }

  const artifact = await createEmployeeIdPreview({
    database: args.database,
    actorEmail: args.actor,
    dateFrom: args.from,
    dateTo: args.to,
    pool,
    collectEvidence: collectAttendanceIdentityEvidence
  });
  await fs.mkdir(privateDir, { recursive: true, mode: 0o700 });
  const stamp = new Date()
    .toISOString()
    .replace(/[-:.]/g, '')
    .replace('T', '-')
    .replace('Z', 'Z');
  const filename = path.join(privateDir, `employee-id-preview-${stamp}.json`);
  await fs.writeFile(filename, JSON.stringify(artifact, null, 2), {
    encoding: 'utf8',
    mode: 0o600,
    flag: 'wx'
  });
  process.stdout.write(
    `Read-only preview saved privately. Matched: ${artifact.counts.matched}; unchanged: ${artifact.counts.unchanged}; held for review: ${artifact.counts.unresolved}.\nReview ${filename} and use its approvalHash only after review.\n`
  );
}

if (require.main === module) {
  run(options(process.argv.slice(2)))
    .catch((error) => {
      process.stderr.write(`EmployeeID conversion failed: ${error.message}\n`);
      process.exitCode = 1;
    })
    .finally(() => pool.end());
}

module.exports = { options, validate, loadPreview };
