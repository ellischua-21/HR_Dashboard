const { pool } = require('../db/database');

function normalizeIdentityName(value) {
  return (
    String(value || '')
      .normalize('NFKD')
      .replace(/\p{M}/gu, '')
      .toLocaleLowerCase()
      .match(/[\p{L}\p{N}]+/gu)
      ?.join(' ') || ''
  );
}

function sameAttendanceName(row, employee) {
  const first = normalizeIdentityName(employee.first_name);
  const last = normalizeIdentityName(employee.last_name);
  if (!first || !last) return false;
  return row.lastName
    ? normalizeIdentityName(row.firstName) === first &&
        normalizeIdentityName(row.lastName) === last
    : normalizeIdentityName(row.firstName) === `${first} ${last}`;
}
const { httpError } = require('../utils/HttpError');
const { employeeIdKey } = require('../utils/Validation');
function resolveAttendanceIdentities(rows, employees) {
  const identityNames = new Map();
  for (const row of rows) {
    const employeeNo = employeeIdKey(row.employeeNo);
    if (!employeeNo) continue;
    const names = identityNames.get(employeeNo) || new Set();
    const observedNames = row.identityNames || [
      normalizeIdentityName(`${row.firstName || ''} ${row.lastName || ''}`)
    ];
    for (const name of observedNames) if (name) names.add(name);
    identityNames.set(employeeNo, names);
  }
  return rows.map((row) => {
    const employeeNo = employeeIdKey(row.employeeNo);
    const candidates = employees.filter(
      (employee) =>
        employee.record_status !== 'Archived' &&
        employeeIdKey(employee.emp_no) === employeeNo
    );
    const conflicted = (identityNames.get(employeeNo)?.size || 0) > 1;
    const employee =
      employeeNo && !conflicted && candidates.length === 1
        ? candidates[0]
        : null;
    return { row, employee, needsReview: Boolean(employeeNo && !employee) };
  });
}

async function attendanceIdentities(rows) {
  const [employees] = await pool.execute(
    "SELECT record_id, emp_no, record_status FROM employees WHERE emp_no IS NOT NULL AND TRIM(emp_no) <> ''"
  );
  return resolveAttendanceIdentities(rows, employees);
}

module.exports = { resolveAttendanceIdentities, attendanceIdentities };
module.exports.normalizeIdentityName = normalizeIdentityName;
module.exports.sameAttendanceName = sameAttendanceName;
