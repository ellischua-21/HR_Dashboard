const assert = require('node:assert/strict');

// Exercise real authentication logic with one linked, active employee fixture.
// Read the account on each call so role changes in permission tests take effect.
function accountIdentityMock(getAccount) {
  return async (sql, values) => {
    const account = getAccount();
    const employeeRecordId =
      account.employee_record_id || `TEST-${account.email.toLowerCase()}`;
    if (sql.includes('SELECT employee_record_id AS record_id FROM user_roles')) {
      if (account.noEmployee && values[0] === account.email) return [[]];
      const linkedId = `TEST-${String(values[0]).toLowerCase()}`;
      return [[{ record_id: linkedId }]];
    }
    if (sql.includes('SELECT employee_record_id FROM user_roles'))
      return [[...(account.noEmployee ? [] : [{ employee_record_id: employeeRecordId }])]];
    if (/\bFROM user_roles\b/.test(sql)) {
      assert.deepEqual(values, [account.email]);
      return [[{ ...account, employee_record_id: employeeRecordId }]];
    }
    if (/\bFROM employees\b/.test(sql)) {
      if (
        sql.includes('SELECT record_status FROM employees') &&
        account.noEmployee &&
        values[0] === employeeRecordId
      )
        return [[]];
      if (sql.includes('SELECT record_status FROM employees'))
        return [[{ record_status: account.archived ? 'Archived' : 'Active' }]];
      assert.deepEqual(values, [employeeRecordId]);
      if (account.noEmployee) return [[]];
      return [
        [
          {
            record_id: employeeRecordId,
            name: 'Sample Reviewer',
            personal_email: account.email,
            emp_no: 'TEST-001',
            status: 'Regular',
            record_status: account.archived ? 'Archived' : 'Active'
          }
        ]
      ];
    }
    throw new Error('Unexpected authentication query: ' + sql);
  };
}

module.exports = { accountIdentityMock };
