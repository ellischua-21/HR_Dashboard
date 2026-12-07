const test = require('node:test');
const assert = require('node:assert/strict');
const { importedLoginIssue } = require('../server/services/ImportService');

test('imported employees cannot claim another account or request login', () => {
  const employee = {
    personal_email: 'staff@example.invalid',
    corp_email: 'staff@company.invalid'
  };
  const account = {
    email: 'other@example.invalid',
    login_email: 'staff@company.invalid',
    role: 'USER'
  };
  assert.match(
    importedLoginIssue(employee, [account], [], new Set(), true).error,
    /already reserved/
  );
  assert.match(
    importedLoginIssue(employee, [], [{ email: 'staff@company.invalid' }], new Set(), true).error,
    /already reserved/
  );
});

test('import can attach only the matching unlinked setup ADMIN', () => {
  const employee = {
    personal_email: 'setup@example.invalid',
    corp_email: 'setup@company.invalid'
  };
  const setupAdmin = {
    email: 'setup@example.invalid',
    login_email: 'setup@example.invalid',
    role: 'ADMIN',
    is_setup_admin: 1,
    employee_record_id: null
  };
  const result = importedLoginIssue(employee, [setupAdmin], [], new Set(), true);
  assert.equal(result.error, '');
  assert.equal(result.setupAdmin, setupAdmin);
  assert.match(
    importedLoginIssue(employee, [setupAdmin], [], new Set(), false).error,
    /already reserved/
  );
});

test('import blocks duplicate file logins and does not attach another account', () => {
  const employee = {
    personal_email: 'staff@example.invalid',
    corp_email: 'staff@company.invalid'
  };
  assert.match(
    importedLoginIssue(employee, [], [], new Set(['staff@company.invalid']), true).error,
    /Duplicate login email/
  );
  const linkedAccount = {
    email: 'setup@example.invalid',
    login_email: 'staff@company.invalid',
    role: 'ADMIN',
    is_setup_admin: 1,
    employee_record_id: 'EXISTING'
  };
  assert.match(
    importedLoginIssue(employee, [linkedAccount], [], new Set(), true).error,
    /already reserved/
  );
});
