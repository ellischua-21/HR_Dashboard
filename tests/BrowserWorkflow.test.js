const test = require('node:test');
const assert = require('node:assert/strict');
const { createBrowser } = require('./helpers/Browser');

function installFormData(browser) {
  browser.context.FormData = class {
    constructor(form) {
      this.values = new Map();
      for (const control of form.elements) {
        const name = control.name || control.getAttribute('name');
        const type = control.type || control.getAttribute('type');
        if (
          !name ||
          control.disabled ||
          (['checkbox', 'radio'].includes(type) && !control.checked)
        )
          continue;
        this.values.set(name, type === 'checkbox' ? 'on' : control.value);
      }
    }
    get(name) {
      return this.values.get(name) ?? null;
    }
  };
}

const settleFormEvents = () => new Promise((resolve) => setImmediate(resolve));

function formInteractionBrowser() {
  const browser = createBrowser();
  browser.loadDashboard();
  browser.enableDocumentEvents();
  installFormData(browser);
  browser.evaluate(
    "session = { role: 'USER', email: 'user@example.invalid', full_name: 'User', perms: ['forms.self'] }; employeeProfile = { name: 'User', emp_no: '00123456', position: 'Staff', department: 'Operations' }"
  );
  browser.context.fetch = async (url) => ({
    ok: true,
    json: async () =>
      url.endsWith('/listMyForms')
        ? { forms: [] }
        : { signature: null, balances: {}, conflictIndexes: [] }
  });
  return browser;
}

function assertFormConfirmation(browser, title) {
  const dialog = browser.document.querySelector('.app-confirm-dialog');
  assert.ok(dialog?.open, `${title}: opens`);
  assert.equal(dialog.querySelector('#app-confirm-title').textContent, title);
  assert.equal(dialog.querySelector('.app-confirm-accept').textContent, 'Yes');
  assert.equal(dialog.querySelector('.app-confirm-cancel').textContent, 'No');
  assert.ok(
    browser.document.activeElement ===
      dialog.querySelector('.app-confirm-cancel'),
    'No has initial focus'
  );
  return dialog;
}

test('API requests use Node on localhost, the live proxy on public hosts, and explicit overrides', async () => {
  for (const [hostname, override, expectedBase] of [
    ['localhost', null, 'http://localhost:3001/api'],
    ['127.0.0.1', null, 'http://127.0.0.1:3001/api'],
    ['www.nexsync.site', null, '/api'],
    ['localhost', '/custom-api', '/custom-api']
  ]) {
    const browser = createBrowser();
    browser.context.location.hostname = hostname;
    if (override) browser.context.HR_API_BASE = override;
    browser.loadDashboard();
    let requestedUrl;
    browser.context.fetch = async (url) => {
      requestedUrl = url;
      return { ok: true, json: async () => ({ authorized: false }) };
    };
    await browser.evaluate("apiBackground('getSession')");
    assert.equal(requestedUrl, `${expectedBase}/getSession`, hostname);
  }
});

test('HR leave and generic document renderers show exactly Employee Signature and HR Approval on repeated rendering', () => {
  const browser = createBrowser();
  browser.loadDashboard();
  browser.evaluate(
    "session = { role: 'HR', email: 'employee@example.invalid', perms: [] }"
  );
  const metadata = {
    submitterRole: 'HR',
    status: 'APPROVED',
    hrSignature: 'data:image/png;base64,iVBORw0KGgo=',
    submittedAt: '2026-12-01'
  };
  for (let i = 0; i < 2; i++) {
    const generic = browser.context.buildGenericFormSheet({}, metadata, {
      title: 'Test',
      fields: [],
      hrSignatureRequired: false
    });
    const leave = browser.context.buildLeaveSheet({}, metadata);
    for (const sheet of [generic, leave]) {
      const fields = sheet.querySelectorAll('.leave-sheet-signature');
      assert.equal(fields.length, 2);
      assert.equal(
        fields[0].querySelector('small').textContent,
        'Employee Signature'
      );
      assert.equal(fields[1].querySelector('small').textContent, 'HR Approval');
      assert.ok(!sheet.textContent.includes('Head HR Signature'));
    }
  }
});

test('leave pay shows the selected remaining balance and year without a redundant leave type', async () => {
  const browser = createBrowser();
  browser.loadDashboard();
  browser.evaluate(
    "session = { role: 'USER', email: 'employee@example.invalid', perms: ['forms.self'] }; document.getElementById('leave-form').elements.leaveType.value = 'SIL (Service Incentive Leave)'"
  );
  browser.context.fetch = async () => ({
    ok: true,
    json: async () => ({
      year: 2026,
      balances: { SIL: { eligible: true, available: 0 } }
    })
  });

  await browser.context.refreshLeaveBalances(false);

  const summary = browser.document.getElementById('leave-balance-summary');
  assert.equal(summary.textContent, '0 days left · 2026');
  assert.equal(
    browser.document.getElementById('leave-available-balances').hidden,
    false
  );
  assert.doesNotMatch(summary.textContent, /Service Incentive Leave/);
});

test('leave balance loading is announced and does not override a changed pay choice', async () => {
  const browser = createBrowser();
  browser.loadDashboard();
  browser.evaluate(
    "session = { role: 'USER', email: 'employee@example.invalid', perms: ['forms.self'] }; document.getElementById('leave-form').elements.leaveType.value = 'SIL (Service Incentive Leave)'"
  );
  let resolveFetch;
  browser.context.fetch = () =>
    new Promise((resolve) => {
      resolveFetch = resolve;
    });

  const loading = browser.context.refreshLeaveBalances(true);
  const status = browser.document.getElementById('leave-available-balances');
  const summary = browser.document.getElementById('leave-balance-summary');
  assert.equal(status.getAttribute('role'), 'status');
  assert.equal(status.hidden, false);
  assert.equal(summary.textContent, 'Loading leave balances…');

  const payChoices = browser.document
    .getElementById('leave-form')
    .querySelectorAll('[name="payType"]')
  const withPay = payChoices.find(
    (input) => input.getAttribute('value') === 'WITH_PAY'
  );
  withPay.checked = true;
  browser.document.getElementById('leave-form').elements.payType.value = 'WITH_PAY';
  await withPay.trigger('change');
  resolveFetch({
    ok: true,
    json: async () => ({
      balances: { SIL: { eligible: true, available: 0 } }
    })
  });
  await loading;

  assert.equal(browser.document.getElementById('leave-form').elements.payType.value, 'WITH_PAY');
  assert.equal(withPay.checked, true);
  assert.match(summary.textContent, /0 days left/);
});

test('assigned HR approval is confirmed inside View and nonowners get no approval actions', async () => {
  const browser = createBrowser();
  browser.loadDashboard();
  browser.evaluate(
    "session = { role: 'HR', email: 'lead@example.invalid', is_hr_head: false, perms: ['forms.review'] }"
  );
  browser.context.fetch = async () => ({
    ok: true,
    json: async () => ({ signature: null })
  });
  const form = {
    id: 1,
    control_no: 'TEST-1',
    template_key: 'authority-to-deduct',
    user_email: 'report@example.invalid',
    submitter_role: 'HR',
    review_stage: 'HEAD',
    status: 'PENDING',
    head_reviewer_email: 'lead@example.invalid',
    form_data: {},
    task: { isMine: true }
  };
  const row = browser.context.reviewRow(form);
  assert.ok(
    !row
      .querySelectorAll('button')
      .some((button) => button.textContent === 'Approve')
  );
  await row.querySelector('button').click();
  browser.context.appConfirm = async (message, options) => {
    assert.equal(message, '');
    assert.equal(options.title, 'APPROVE this request?');
    assert.equal(options.confirmText, 'Yes');
    assert.equal(options.cancelText, 'No');
    assert.equal(options.separateActions, true);
    assert.equal(options.confirmFirst, true);
    return true;
  };
  const approve = browser.document
    .getElementById('form-view-actions')
    .querySelectorAll('button')
    .find((button) => button.textContent === 'Approve');
  assert.ok(approve);
  await approve.click();
  assert.equal(
    browser.document.getElementById('hr-signature-dialog').open,
    true
  );
  assert.equal(
    browser.document.getElementById('head-signature-dialog').open,
    false
  );
  browser.document.getElementById('hr-signature-dialog').close();
  await browser.document.getElementById('uf_close_view').click();
  browser.evaluate(
    "session.is_hr_head = true; session.email = 'head@example.invalid'"
  );
  const nonowner = browser.context.reviewRow({
    ...form,
    task: { isMine: false, canTake: false, owner: 'lead@example.invalid' }
  });
  assert.ok(
    !nonowner
      .querySelectorAll('button')
      .some((button) =>
        ['Sign', 'Reject', 'Approve'].includes(button.textContent)
      )
  );
  await nonowner.querySelector('button').click();
  assert.equal(
    browser.document.getElementById('form-view-actions').hidden,
    true
  );
});

test('review rows keep View before Take and preserve ownership details', () => {
  const browser = createBrowser();
  browser.loadDashboard();
  browser.evaluate(
    "session = { role: 'HR', email: 'reviewer@example.invalid', perms: ['forms.review'] }"
  );
  const form = {
    id: 3,
    control_no: 'FORM-3',
    template_key: 'authority-to-deduct',
    status: 'PENDING',
    review_stage: 'HR',
    submitter_role: 'USER',
    user_email: 'employee@example.invalid',
    form_data: {},
    task: { type: 'FORM', resourceId: 3, canTake: true, state: 'READY' }
  };
  const row = browser.context.reviewRow(form);
  assert.deepEqual(
    row
      .querySelector('.form-review-controls')
      .querySelectorAll('button')
      .map((button) => button.textContent),
    ['View', 'Take']
  );
  assert.equal(
    row.querySelector('.form-review-details').querySelectorAll('button').length,
    0
  );
  const completed = browser.context.reviewRow({
    ...form,
    status: 'APPROVED',
    reviewed_by_name: 'Actual HR',
    reviewed_at: '2026-12-09 10:00:00',
    task: {
      owner: 'other@example.invalid',
      ownerName: 'Actual HR',
      state: 'COMPLETED'
    }
  });
  assert.ok(
    completed
      .querySelector('.form-review-details')
      .textContent.includes('Approved by HR: Actual HR')
  );
  assert.ok(
    !completed
      .querySelector('.form-review-controls')
      .textContent.includes('Approved by')
  );
});

test('review confirmation No prevents approval or rejection and Yes preserves rejection validation', async () => {
  const browser = createBrowser();
  browser.loadDashboard();
  browser.evaluate(
    "session = { role: 'HR', email: 'reviewer@example.invalid', perms: ['forms.review'] }"
  );
  const writes = [];
  browser.context.fetch = async (url, options) => {
    const method = url.split('/').at(-1);
    if (method === 'reviewUserForm') writes.push(JSON.parse(options.body).args);
    return {
      ok: true,
      json: async () =>
        method === 'listFormsForReview'
          ? {
              forms: [],
              summary: { total: 0, pending: 0, approved: 0, rejected: 0 }
            }
          : { status: 'APPROVED' }
    };
  };
  const form = {
    id: 3,
    control_no: 'FORM-3',
    template_key: 'authority-to-deduct',
    status: 'PENDING',
    review_stage: 'HR',
    submitter_role: 'USER',
    user_email: 'employee@example.invalid',
    form_data: {},
    task: { isMine: true }
  };
  await browser.context.showFormContents(form, true);
  let answer = false;
  const confirmations = [];
  browser.context.appConfirm = async (message, options) => {
    confirmations.push(options.title);
    return answer;
  };
  const [approve, reject] = browser.document
    .getElementById('form-view-actions')
    .querySelectorAll('button');
  await approve.click();
  await reject.click();
  assert.equal(writes.length, 0);
  assert.equal(
    browser.document.getElementById('form-rejection-dialog').open,
    false
  );
  assert.equal(browser.document.getElementById('leave-view-dialog').open, true);
  assert.deepEqual(confirmations, [
    'APPROVE this request?',
    'REJECT this request?'
  ]);
  answer = true;
  await reject.click();
  const rejection = browser.document.getElementById('form-rejection-form');
  assert.equal(
    browser.document.getElementById('form-rejection-dialog').open,
    true
  );
  await rejection.onsubmit({ preventDefault() {} });
  assert.equal(writes.length, 0);
  browser.document.getElementById('form-rejection-reason').value =
    'Wrong dates';
  await rejection.onsubmit({ preventDefault() {} });
  assert.deepEqual(writes, [[3, 'REJECTED', 'Wrong dates', '', null]]);
  assert.equal(
    browser.document.getElementById('leave-view-dialog').open,
    false
  );
  assert.equal(
    browser.document.getElementById('form-rejection-dialog').open,
    false
  );

  await browser.context.showFormContents(form, true);
  await browser.document
    .getElementById('form-view-actions')
    .querySelector('button')
    .click();
  assert.equal(writes[1][1], 'APPROVED');
  assert.equal(
    browser.document.getElementById('leave-view-dialog').open,
    false
  );
});

test('viewer actions require an eligible assigned review and stay hidden for history, own forms and oversight', async () => {
  for (const role of ['OFFICER', 'HEAD', 'ADMIN', 'HR']) {
    const browser = createBrowser();
    browser.loadDashboard();
    browser.evaluate(
      `session = { role: '${role}', email: 'reviewer@example.invalid', perms: ['forms.review', 'forms.view'] }`
    );
    const form = {
      id: 3,
      control_no: 'FORM-3',
      template_key: 'authority-to-deduct',
      status: 'PENDING',
      review_stage: 'HEAD',
      submitter_role: 'USER',
      head_reviewer_email: 'reviewer@example.invalid',
      user_email: 'employee@example.invalid',
      form_data: {},
      task: { isMine: true }
    };
    if (role === 'HR') {
      form.review_stage = 'HR';
    } else if (role === 'ADMIN') {
      form.form_data._workflow = {
        policy: 'ADMIN_ASSIGNED',
        submitterRole: 'USER'
      };
    }
    await browser.context.showFormContents(form, true);
    assert.equal(
      browser.document
        .getElementById('form-view-actions')
        .querySelectorAll('button').length,
      2,
      role
    );
    await browser.document.getElementById('uf_close_view').click();
    for (const [record, review] of [
      [form, false],
      [{ ...form, status: 'APPROVED' }, true],
      [{ ...form, status: 'REJECTED' }, true],
      [{ ...form, user_email: 'reviewer@example.invalid' }, true],
      [
        {
          ...form,
          head_reviewer_email: 'someone@example.invalid',
          task: { isMine: false }
        },
        true
      ]
    ]) {
      await browser.context.showFormContents(record, review);
      assert.equal(
        browser.document.getElementById('form-view-actions').hidden,
        true,
        role
      );
      await browser.document.getElementById('uf_close_view').click();
    }
  }
});

test('viewer approval retains required Officer and HR signatures and closes the saved preview', async () => {
  for (const role of ['OFFICER', 'HR']) {
    const browser = createBrowser();
    browser.loadDashboard();
    browser.evaluate(
      `session = { role: '${role}', email: 'reviewer@example.invalid', perms: ['forms.review'] }`
    );
    browser.context.appConfirm = async () => true;
    const writes = [];
    browser.context.fetch = async (url, options) => {
      const method = url.split('/').at(-1);
      if (method === 'reviewUserForm')
        writes.push(JSON.parse(options.body).args);
      return {
        ok: true,
        json: async () =>
          method === 'listFormsForReview'
            ? {
                forms: [],
                summary: { total: 0, pending: 0, approved: 0, rejected: 0 }
              }
            : { signature: null }
      };
    };
    const form = {
      id: 3,
      control_no: 'FORM-3',
      template_key: 'nexus-no-in-out',
      status: 'PENDING',
      review_stage: role === 'HR' ? 'HR' : 'HEAD',
      submitter_role: 'USER',
      head_reviewer_email: 'reviewer@example.invalid',
      user_email: 'employee@example.invalid',
      form_data: {},
      task: { isMine: true }
    };
    await browser.context.showFormContents(form, true);
    await browser.document
      .getElementById('form-view-actions')
      .querySelector('button')
      .click();
    const prefix = role === 'HR' ? 'hr' : 'head';
    const signatureForm = browser.document.getElementById(
      prefix + '-signature-form'
    );
    assert.equal(
      browser.document.getElementById(prefix + '-signature-dialog').open,
      true
    );
    await signatureForm.onsubmit({ preventDefault() {} });
    assert.equal(writes.length, 0);
    browser.evaluate(
      `${prefix}SignaturePad.hasSignature = () => true; ${prefix}SignaturePad.toDataURL = () => 'data:image/png;base64,signed'`
    );
    await signatureForm.onsubmit({ preventDefault() {} });
    assert.equal(writes.length, 1);
    assert.equal(writes[0][1], 'APPROVED');
    assert.equal(writes[0][3], 'data:image/png;base64,signed');
    assert.equal(
      browser.document.getElementById(prefix + '-signature-dialog').open,
      false
    );
    assert.equal(
      browser.document.getElementById('leave-view-dialog').open,
      false
    );
  }
});

test('all three time-record editors delete rows safely and preserve numbering and limits', async () => {
  const browser = createBrowser();
  browser.loadDashboard();
  browser.evaluate(
    "session = { role: 'ADMIN', email: 'admin@example.invalid', full_name: 'Admin', perms: ['forms.self'] }; employeeProfile = {}; assignedFormReviewer = null"
  );
  browser.context.fetch = async () => ({
    ok: true,
    json: async () => ({ signature: null })
  });
  let confirmResult = false;
  let confirmations = 0;
  browser.context.window.appConfirm = async () => {
    confirmations++;
    return confirmResult;
  };

  for (const [templateKey, fieldName] of [
    ['time-in-out', 'timeRecords'],
    ['nexus-no-in-out', 'timeRecords'],
    ['nexus-accountability', 'propertyRecords']
  ]) {
    const template = browser.context.FORM_TEMPLATES.find(
      (item) => item.key === templateKey
    );
    browser.context.openTemplateForm(template, {
      form_data: {
        [fieldName]: [{ date: '2026-12-01' }, { date: '2026-12-02' }]
      }
    });
    const editor = browser.document
      .querySelectorAll('.time-record-editor')
      .find((item) => item.dataset.timeRecords === fieldName);
    assert.ok(editor, templateKey);
    const actions = editor.querySelector('.actions');
    assert.deepEqual(
      actions.children.map((button) => button.textContent),
      ['Add', 'Delete']
    );
    const rows = editor.querySelector('tbody').querySelectorAll('tr');
    assert.equal(rows.length, 2);
    rows[1].querySelector('input').value = 'entered value';
    const deleteButton = actions.children[1];
    await deleteButton.click();
    assert.equal(
      editor.querySelector('tbody').querySelectorAll('tr').length,
      2,
      'cancel preserves the populated row'
    );
    confirmResult = true;
    await deleteButton.click();
    assert.equal(
      editor.querySelector('tbody').querySelectorAll('tr').length,
      1
    );
    if (templateKey === 'nexus-accountability') {
      assert.equal(
        editor.querySelector('.time-record-row-number').textContent,
        '1'
      );
      assert.deepEqual(
        editor.querySelectorAll('th').map((cell) => cell.textContent),
        ['#', 'Particulars / Property Description', 'Qty', 'Tag #', 'Date Issued', 'Remarks']
      );
      const quantity = editor.querySelector('[data-time-record-field="quantity"]');
      assert.equal(Number(quantity.value), 1);
      assert.equal(quantity.min, '1');
      assert.equal(quantity.max, '1000000');
      assert.equal(quantity.step, '1');
      assert.equal(editor.querySelector('tbody').querySelector('tr').children.length, 6);
    }
    confirmResult = false;
    const beforeBlankDelete = confirmations;
    await actions.children[0].click();
    await deleteButton.click();
    assert.equal(
      confirmations,
      beforeBlankDelete,
      'blank row deletion needs no confirmation'
    );
    assert.equal(
      editor.querySelector('tbody').querySelectorAll('tr').length,
      1,
      'the last row remains'
    );
    if (templateKey === 'nexus-accountability') {
      for (let row = 1; row < 100; row++) await actions.children[0].click();
      assert.equal(
        editor.querySelector('tbody').querySelectorAll('tr').length,
        100
      );
      assert.equal(actions.children[0].disabled, true);
      assert.equal(actions.children[1].disabled, false);
    }
    browser.document.getElementById('user-template-dialog').close();
  }
  assert.equal(confirmations, 6);
});

test('accountability documents omit Qty for single items and retain recorded historical quantities', () => {
  const browser = createBrowser();
  browser.loadDashboard();
  browser.evaluate(
    "session = { role: 'USER', email: 'employee@example.invalid', full_name: 'Employee' }"
  );
  const template = browser.context.FORM_TEMPLATES.find(
    (item) => item.key === 'nexus-accountability'
  );
  for (const quantity of [1, 4]) {
    const sheet = browser.context.buildGenericFormSheet(
      { propertyRecords: [{ particulars: 'Laptop', quantity, tagNumber: 'TAG-1' }] },
      { status: 'APPROVED', submitterRole: 'USER' },
      template
    );
    const headers = sheet.querySelector('.time-record-print-table').querySelectorAll('th');
    assert.equal(headers.some((cell) => cell.textContent === 'QTY'), quantity > 1);
    assert.equal(headers.length, quantity > 1 ? 6 : 5);
  }
});

test('employee archive restore requires site confirmation before calling the API', async () => {
  const browser = createBrowser();
  browser.loadDashboard();
  browser.evaluate(
    "session = { role: 'HR', email: 'hr@example.invalid', perms: ['emp.read', 'emp.archive'] }"
  );
  let rows = [
    {
      record_id: 'EMP-000002',
      emp_no: 'E-2',
      name: 'Archived Staff',
      company: 'Company A',
      department: 'IT'
    }
  ];
  let restoreCalls = 0;
  let confirmation;
  let allowRestore = false;
  browser.context.window.appConfirm = async (message, options) => {
    confirmation = { message, options };
    return allowRestore;
  };
  browser.context.fetch = async (url) => {
    const method = url.split('/').pop();
    const result =
      method === 'getFormMeta'
        ? { reportFields: [], lists: {} }
        : method === 'listEmployees'
          ? { rows, total: rows.length }
          : method === 'restoreEmployee'
            ? (restoreCalls++, (rows = []), { ok: true })
            : {};
    return { ok: true, json: async () => result };
  };

  await browser.context.VIEWS['employee-archive']();
  const restore = browser.document
    .getElementById('ea_body')
    .querySelectorAll('button')[1];
  await restore.click();
  assert.equal(restoreCalls, 0);
  assert.match(
    confirmation.message,
    /active linked account will regain site access/i
  );
  assert.equal(confirmation.options.confirmText, 'Restore');

  allowRestore = true;
  await restore.click();
  assert.equal(restoreCalls, 1);
  assert.equal(
    browser.document.getElementById('ea_body').querySelectorAll('button')
      .length,
    0
  );
});

test('restoring a separated employee requires a chosen active status', async () => {
  const browser = createBrowser();
  browser.loadDashboard();
  browser.evaluate(
    "session = { role: 'HR', email: 'hr@example.invalid', perms: ['emp.read', 'emp.archive'] }"
  );
  let restoreArgs;
  browser.context.fetch = async (url, options) => {
    const method = decodeURIComponent(url.split('/').pop());
    const result =
      method === 'getFormMeta'
        ? { reportFields: [], lists: {} }
        : method === 'listEmployees'
          ? {
              rows: [
                {
                  record_id: 'EMP-SEP',
                  name: 'Separated Staff',
                  status: 'Resigned'
                }
              ],
              total: 1
            }
          : method === 'restoreEmployee'
            ? ((restoreArgs = JSON.parse(options.body).args), { ok: true })
            : {};
    return { ok: true, json: async () => result };
  };

  await browser.context.VIEWS['employee-archive']();
  const restore = browser.document
    .getElementById('ea_body')
    .querySelectorAll('button')[1];
  const pending = restore.click();
  await Promise.resolve();
  const dialog = browser.document.getElementById('restore-employment-dialog');
  assert.equal(dialog.open, true);
  const select = browser.document.getElementById('restore-employment-status');
  assert.equal(select.value, '');
  await browser.document.getElementById('restore-employment-cancel').click();
  await pending;
  assert.equal(restoreArgs, undefined);

  const secondAttempt = restore.click();
  await Promise.resolve();
  select.value = 'Regular';
  await browser.document.getElementById('restore-employment-confirm').click();
  await secondAttempt;
  assert.deepEqual(restoreArgs, ['EMP-SEP', 'Regular']);
});

test('employee master report opens a read-only sectioned view of the displayed record', async () => {
  const browser = createBrowser();
  browser.loadDashboard();
  browser.evaluate(
    "session = { role: 'HR', perms: ['emp.read', 'report.run'] }; META = { fields: [], lists: {} }"
  );
  browser.document.getElementById('rp_id').value = 'master';
  let requestedOptions;
  browser.context.fetch = async (_url, options) => {
    requestedOptions = JSON.parse(options.body).args[2];
    return {
      ok: true,
      json: async () => ({
        title: 'Employee Master List',
        columns: [
          'Record ID',
          'No.',
          'Name Of Employee',
          'Department',
          'First Name'
        ],
        columnKeys: ['record_id', 'seq_no', 'name', 'department', 'first_name'],
        columnTypes: ['text', 'number', 'text', 'text', 'text'],
        rows: [['EMP-1', 1, 'One, Test', 'Operations', 'Test']],
        total: 1
      })
    };
  };
  await browser.evaluate('runRep()');
  assert.equal(requestedOptions.allRows, true);
  const row = browser.document.getElementById('rp_body').children[0];
  await row.children[0].children[0].click();
  const dialog = browser.document.getElementById('report-employee-dialog');
  assert.equal(dialog.open, true);
  const details = browser.document.getElementById('report-employee-details');
  const values = details.querySelectorAll('input').map((input) => input.value);
  assert.equal(browser.context.AppUI.employeeId('E-2'), 'E2');
  assert.equal(
    browser.context.formatReportValue('02-12345', 'text', 'emp_no'),
    '0212345'
  );
  for (const value of ['EMP-1', 'One, Test', 'Operations', 'Test'])
    assert.ok(values.includes(value));
  assert.ok(details.querySelectorAll('input').every((input) => input.readOnly));
});

test('employee master list exposes sortable headers and keyboard row activation', async () => {
  const browser = createBrowser();
  browser.loadDashboard();
  browser.evaluate(
    "session = { role: 'HR', email: 'hr@example.invalid', perms: ['emp.read', 'emp.write', 'emp.export', 'emp.archive'] }"
  );
  browser.context.ResizeObserver = class {
    disconnect() {}
    observe() {}
  };
  const reportFields = [
    { key: 'seq_no', label: 'No.', type: 'number' },
    { key: 'name', label: 'Name of Employee', type: 'text' },
    { key: 'emp_no', label: 'EmployeeID', type: 'text' },
    { key: 'status', label: 'Employment Status', type: 'select' },
    { key: 'age', label: 'Age', type: 'number' },
    { key: 'tenure_years', label: 'Tenure', type: 'number' },
    { key: 'siblings', label: 'Siblings', type: 'json' }
  ];
  const metadata = {
    fields: [],
    reportFields,
    lists: {
      Company_List: ['Example Co'],
      Department_List: ['Operations'],
      Employment_Status_List: ['Regular']
    }
  };
  let rows = [
    {
      record_id: 'EMP-1',
      seq_no: 1,
      name: 'Jane Doe',
      emp_no: 'E001',
      status: 'Regular',
      age: 31,
      tenure_years: 2,
      siblings: '[]',
      account_active: 1
    }
  ];
  const listRequests = [];
  browser.context.fetch = async (url, options) => {
    const method = decodeURIComponent(url.split('/').pop());
    const args = JSON.parse(options.body).args;
    const result =
      method === 'getFormMeta'
        ? metadata
        : method === 'listEmployees'
          ? (listRequests.push(args[0]), { rows, total: rows.length })
          : method === 'getEmployee'
            ? { ...rows[0], accountAccess: null }
            : {};
    return { ok: true, json: async () => result };
  };

  await browser.context.VIEWS.employees();

  assert.equal(
    browser.document.getElementById('e_search').getAttribute('aria-label'),
    'Search name or EmployeeID'
  );
  const headerCells = () =>
    browser.document.getElementById('e_head').querySelectorAll('th');
  const noHeader = headerCells().find((cell) => cell.textContent.startsWith('No.'));
  assert.equal(noHeader.scope, 'col');
  assert.equal(noHeader.getAttribute('aria-sort'), 'ascending');
  assert.equal(noHeader.querySelector('button').type, 'button');
  assert.equal(
    noHeader.querySelectorAll('span')[1].getAttribute('aria-hidden'),
    'true'
  );
  for (const label of ['Age', 'Tenure', 'Siblings']) {
    const header = headerCells().find((cell) => cell.textContent === label);
    assert.equal(header.querySelector('button'), null, label);
  }

  const nameButton = () =>
    browser.document
      .getElementById('e_head')
      .querySelectorAll('button')
      .find((button) => button.textContent.includes('Name of Employee'));
  await nameButton().click();
  assert.deepEqual(
    [listRequests.at(-1).sortKey, listRequests.at(-1).sortDir],
    ['name', 'asc']
  );
  await nameButton().click();
  assert.deepEqual(
    [listRequests.at(-1).sortKey, listRequests.at(-1).sortDir],
    ['name', 'desc']
  );

  const row = browser.document.getElementById('e_body').querySelector('tr');
  let prevented = false;
  assert.equal(row.tabIndex, 0);
  await row.onkeydown({
    key: ' ',
    preventDefault() {
      prevented = true;
    }
  });
  assert.equal(prevented, true);
  assert.equal(browser.document.getElementById('report-employee-dialog').open, true);
  await browser.document.getElementById('report-employee-close').click();

  rows = [];
  await browser.context.loadEmployees();
  assert.equal(
    browser.document.getElementById('e_body').querySelector('td').textContent,
    'No employees match the current search and filters.'
  );
});

test('attendance shows time logs and device serial numbers in a dropdown', async () => {
  const browser = createBrowser();
  browser.loadDashboard();
  browser.evaluate("session = { role: 'HR', perms: ['emp.read'] }");
  browser.context.fetch = async (url) => ({
    ok: true,
    json: async () =>
      url.endsWith('getAttendanceContext')
        ? { configured: true }
        : {
            rows: [
              {
                firstName: 'MARY anne',
                lastName: 'O’NEIL',
                employeeNo: 'E-100',
                department: 'Business Intelligence',
                device: 'RAMY_BIO, Office, East',
                deviceNames: ['RAMY_BIO', 'Office, East'],
                status: 'On-time',
                overtime: true,
                breakStatuses: [
                  {
                    period: 'AM',
                    status: 'Normal',
                    reason: 'Within grace periods.'
                  },
                  {
                    period: 'Lunch',
                    status: 'Abnormal',
                    reason: 'Lunch exceeds 1 hour.'
                  },
                  {
                    period: 'PM',
                    status: 'Abnormal',
                    reason: 'Break exceeds 15 minutes.'
                  }
                ],
                timeLogs: [
                  {
                    time: '08:00',
                    seconds: '20',
                    device: 'RAMY_BIO',
                    deviceSerialNo: 'SERIAL-1'
                  },
                  {
                    time: '10:15',
                    seconds: '05',
                    device: 'Office, East',
                    deviceSerialNo: 'SERIAL-2'
                  }
                ]
              },
              {
                firstName: 'Second',
                lastName: 'McDonald',
                employeeNo: 'E-101',
                status: 'On-time',
                breakStatuses: [
                  {
                    period: 'AM',
                    status: 'Normal',
                    reason: 'Within grace periods.'
                  },
                  {
                    period: 'Lunch',
                    status: 'Normal',
                    reason: 'Lunch lasted no more than 1 hour.'
                  }
                ]
              }
            ],
            departments: [],
            statuses: ['On-time'],
            total: 1,
            fetchedAt: '2026-11-04T08:00:00+08:00'
          }
  });
  await browser.evaluate('VIEWS.attendance()');
  const { document } = browser;
  const headings =
    document.getElementById('attendance-head').children[0].children;
  assert.deepEqual(
    headings.slice(-2).map((heading) => heading.textContent),
    ['Status', 'Time Logs']
  );
  const row = document.getElementById('attendance-body').children[0];
  assert.equal(browser.context.AppUI.employeeId('E-100'), 'E100');
  assert.equal(row.children[0].textContent, 'Mary Anne');
  assert.equal(row.children[1].textContent, 'O’Neil');
  assert.equal(row.children[2].textContent, 'E100');
  assert.equal(
    row.children[0].classList.contains('attendance-wrap-cell'),
    true
  );
  assert.equal(
    row.children[1].classList.contains('attendance-wrap-cell'),
    true
  );
  assert.equal(row.children[3].textContent, 'Business Intelligence');
  assert.equal(
    row.children[3].classList.contains('attendance-wrap-cell'),
    true
  );
  assert.deepEqual(
    row.children[14].children.map((item) => item.textContent),
    ['RAMY_BIO', 'Office, East']
  );
  assert.deepEqual(
    row.children[15].children.map((badge) => badge.textContent),
    ['On-time', 'Overtime', 'Abnormal Break']
  );
  assert.equal(
    row.children[15].children[1].classList.contains('is-overtime'),
    true
  );
  assert.match(row.children[15].children[2].title, /Lunch: Abnormal/);
  assert.match(row.children[15].children[2].title, /PM: Abnormal/);
  assert.equal(
    row.children[15].children[2].classList.contains('is-abnormal-break'),
    true
  );
  const secondRow = document.getElementById('attendance-body').children[1];
  assert.equal(secondRow.children[1].textContent, 'McDonald');
  assert.deepEqual(
    secondRow.children[15].children.map((badge) => badge.textContent),
    ['On-time', 'Normal Break']
  );
  assert.equal(
    secondRow.children[15].children[1].classList.contains('is-normal-break'),
    true
  );
  const button = row.children[16].querySelector('button');
  const panel = document.getElementById('attendance-time-logs');
  await button.click();
  assert.equal(button.getAttribute('aria-expanded'), 'true');
  assert.equal(panel.hidden, false);
  assert.match(panel.textContent, /8:00:20 AM/);
  assert.match(panel.textContent, /10:15:05 AM/);
  assert.match(panel.textContent, /SERIAL-1/);
  assert.match(panel.textContent, /SERIAL-2/);
  assert.match(panel.textContent, /Device Name/);
  assert.match(panel.textContent, /Office, East/);
  await button.click();
  assert.equal(panel.hidden, true);
  assert.equal(button.getAttribute('aria-expanded'), 'false');
});

test('employee registration renders personal details, address fields, and repeatable family sections', async () => {
  const { EMP_FIELDS, LISTS } = require('../server/config/EmployeeSchema');
  const browser = createBrowser();
  browser.loadDashboard();
  browser.evaluate(
    "session = { email: 'admin@example.com', role: 'ADMIN', perms: ['emp.write'] }"
  );
  browser.context.fetch = async (url) => ({
    ok: true,
    json: async () =>
      url.endsWith('getFormMeta')
        ? {
            fields: EMP_FIELDS.filter(
              (f) => !f[3].includes('C') && f[0] !== 'docs'
            ).map((f) => ({
              key: f[0],
              label: f[1],
              type: f[2],
              required: f[3].includes('R'),
              list: f[4] || ''
            })),
            lists: LISTS
          }
        : []
  });
  await browser.evaluate('VIEWS.register()');
  const { document } = browser;
  const birthday = document.getElementById('ff_birthday');
  assert.ok(birthday?.isConnected);
  assert.equal(birthday.type, 'date');
  const age = document.getElementById('ff_age');
  assert.equal(age.readOnly, true);
  birthday.value = '2000-01-01';
  birthday.onchange();
  assert.equal(
    Number(age.value),
    browser.context.DateUtils.ageOnDate('2000-01-01')
  );
  birthday.value = '';
  birthday.oninput();
  assert.equal(age.value, '');
  for (const key of ['address', 'permanent_address']) {
    const field = document.getElementById('ff_' + key);
    assert.equal(field.tagName, 'TEXTAREA');
    assert.ok(field.parentElement.classList.contains('employee-address'));
  }
  for (const key of [
    'birth_place',
    'landline_no',
    'father_name',
    'church_has',
    'emergency_address',
    'facebook',
    'gov_deduction',
    'salary_structure',
  ])
    assert.ok(document.getElementById('ff_' + key)?.isConnected, key);
  assert.equal(
    document.getElementById('ff_salary_structure').tagName,
    'SELECT'
  );
  assert.deepEqual(
    document
      .getElementById('ff_salary_structure')
      .children.map((option) => option.value),
    ['', 'Daily', 'Monthly']
  );
  for (const key of ['siblings', 'children', 'orgs']) {
    const section = document.getElementById('ff_' + key);
    assert.ok(section?.isConnected, key);
    const add = section.querySelector('button');
    add.onclick();
    assert.equal(section.querySelector('tbody').children.length, 1);
  }
});

test('unsupported saved Salary Structure stays unchanged until a new choice is made', async () => {
  const { EMP_FIELDS, LISTS } = require('../server/config/EmployeeSchema');
  const browser = createBrowser();
  browser.loadDashboard();
  browser.evaluate(
    "session = { email: 'admin@example.com', role: 'ADMIN', perms: ['emp.write'] }; PENDING = { record_id: 'EMP-000001' }"
  );
  browser.context.fetch = async (url) => {
    const method = decodeURIComponent(url.split('/').pop());
    const result =
      method === 'getFormMeta'
        ? {
            fields: EMP_FIELDS.filter(
              (field) => !field[3].includes('C') && field[0] !== 'docs'
            ).map((field) => ({
              key: field[0],
              label: field[1],
              type: field[2],
              required: field[3].includes('R'),
              list: field[4] || ''
            })),
            lists: LISTS
          }
        : method === 'getEmployee'
          ? {
              record_id: 'EMP-000001',
              name: 'Example, Employee',
              salary_structure: 'Per Piece'
            }
          : [];
    return { ok: true, json: async () => result };
  };

  await browser.evaluate('VIEWS.register()');
  const salary = browser.document.getElementById('ff_salary_structure');
  assert.deepEqual(
    salary.children.map((option) => option.value),
    ['', 'Daily', 'Monthly']
  );
  assert.equal(salary.value, '');
  assert.equal(salary.parentElement.querySelector('small'), null);
  assert.doesNotMatch(
    salary.parentElement.textContent,
    /Saved value|Choose Daily/
  );
  assert.equal(
    Object.hasOwn(browser.evaluate('formData()'), 'salary_structure'),
    false
  );

  salary.value = 'Daily';
  await salary.trigger('change');
  assert.equal(browser.evaluate('formData()').salary_structure, 'Daily');
  salary.value = '';
  await salary.trigger('change');
  assert.equal(browser.evaluate('formData()').salary_structure, '');
});

function registrationMetadataForTest() {
  const { EMP_FIELDS, LISTS } = require('../server/config/EmployeeSchema');
  return {
    fields: EMP_FIELDS.filter(
      (field) => !field[3].includes('C') && field[0] !== 'docs'
    ).map((field) => ({
      key: field[0],
      label: field[1],
      type: field[2],
      required: field[3].includes('R'),
      list: field[4] || ''
    })),
    lists: LISTS
  };
}

function registrationRecordForTest(overrides = {}) {
  const { LISTS } = require('../server/config/EmployeeSchema');
  return {
    record_id: 'EMP-P07-1',
    emp_no: '00123456',
    first_name: 'Example',
    last_name: 'Employee',
    birthday: '1990-01-01',
    company: LISTS.Company_List[0],
    location: LISTS.Location_List[0],
    position: 'Staff',
    department: LISTS.Department_List[0],
    rank: LISTS.Employee_Rank_List[0],
    date_employed: '2010-01-01',
    status: 'Regular',
    personal_email: 'employee@example.invalid',
    ...overrides
  };
}

async function openRegistrationForTest({
  record = null,
  heads = [],
  sessionRole = 'ADMIN',
  saveResult = { ok: true, accountAccessApplied: true }
} = {}) {
  const browser = createBrowser();
  const savePayloads = [];
  browser.loadDashboard();
  browser.evaluate(`session = ${JSON.stringify({
    email: 'qa@example.invalid',
    role: sessionRole,
    perms: ['emp.write']
  })}; PENDING = ${JSON.stringify(record ? { record_id: record.record_id } : null)}`);
  browser.context.fetch = async (url, options = {}) => {
    const method = decodeURIComponent(url.split('/').pop());
    const args = options.body ? JSON.parse(options.body).args : null;
    if (method === 'saveEmployee') savePayloads.push(args?.[0]);
    const result =
      method === 'getFormMeta'
        ? registrationMetadataForTest()
        : method === 'getEmployee'
          ? record
          : method === 'listAssignableHeads'
            ? heads
            : method === 'saveEmployee'
              ? saveResult
              : [];
    return { ok: true, json: async () => result };
  };
  await browser.evaluate('VIEWS.register()');
  return { browser, savePayloads };
}

test('registration uses confirmed contact/account layout and tracks required fields through state changes', async () => {
  const { browser } = await openRegistrationForTest();
  const byId = (id) => browser.document.getElementById(id);
  const requiredKeys = [
    'first_name',
    'last_name',
    'birthday',
    'company',
    'location',
    'position',
    'department',
    'rank',
    'date_employed',
    'status'
  ];

  for (const key of requiredKeys) assert.equal(byId('ff_' + key).required, true, key);
  assert.equal(byId('ff_emp_no').required, true);
  assert.equal(byId('ff_age').type, 'text');
  assert.equal(byId('ff_age').readOnly, true);
  assert.equal(Boolean(byId('ff_age').required), false);
  assert.equal(byId('r_cancel'), null);
  assert.equal(byId('r_head_assignment_note'), null);
  assert.deepEqual(
    Array.from(browser.evaluate('employeeFormSections()[2].keys')),
    [
      'address',
      'permanent_address',
      'corp_email',
      'personal_email',
      'secondary_email',
      'contact_no',
      'company_contact_no'
    ]
  );
  assert.ok(byId('ff_corp_email').parentElement.classList.contains('employee-contact-email'));
  assert.ok(byId('ff_contact_no').parentElement.classList.contains('employee-contact-number'));
  assert.deepEqual(
    byId('r_account_access').querySelector('.employee-registration-account-grid').children.map((field) => field.className),
    [
      'registration-account-role',
      'registration-primary-head-slot',
      'registration-account-password',
      'registration-account-password-confirm',
      'registration-secondary-head'
    ]
  );
  assert.equal(byId('r_primary_head_slot').firstChild.textContent, 'Primary Officer/Head');
  assert.ok(
    byId('r_secondary_head_search').parentElement.classList.contains(
      'registration-secondary-head'
    )
  );
  assert.equal(byId('r_account_role').required, false);
  assert.equal(byId('r_account_password').required, false);
  assert.equal(byId('r_account_password_confirm').required, false);
  assert.equal(byId('ff_corp_email').required, false);
  assert.equal(byId('ff_personal_email').required, false);
  assert.equal(byId('ff_reports_to').dataset.requiredIndicator, 'false');

  const birthday = byId('ff_birthday');
  birthday.value = '2000-01-01';
  await birthday.trigger('input');
  assert.equal(Number(byId('ff_age').value), browser.context.DateUtils.ageOnDate('2000-01-01'));
  assert.equal(Object.hasOwn(browser.evaluate('formData()'), 'age'), false);
  birthday.value = '';
  await birthday.trigger('input');
  assert.equal(byId('ff_age').value, '');

  const corporateEmail = byId('ff_corp_email');
  corporateEmail.value = 'employee@example.invalid';
  await corporateEmail.trigger('input');
  assert.equal(byId('r_account_role').required, true);
  assert.equal(byId('r_account_password').required, true);
  assert.equal(byId('r_account_password_confirm').required, true);
  assert.equal(byId('ff_reports_to').dataset.requiredIndicator, 'true');
  assert.equal(corporateEmail.required, false);
  assert.equal(byId('ff_personal_email').required, false);

  byId('r_account_role').value = 'HR';
  await byId('r_account_role').trigger('change');
  assert.equal(byId('ff_reports_to').dataset.requiredIndicator, 'false');
  byId('r_secondary_head').value = 'reviewer@example.invalid';
  browser.evaluate('updateRegistrationAccountAccess()');
  assert.equal(byId('ff_reports_to').dataset.requiredIndicator, 'true');

  byId('ff_status').value = 'Resigned';
  await byId('ff_status').trigger('change');
  const separation = byId('ff_separation_date');
  assert.equal(separation.required, true);
  separation.value = browser.context.DateUtils.manilaDate();
  await separation.trigger('change');
  assert.equal(byId('r_account_access').hidden, true);
  assert.equal(byId('r_account_role').required, false);
  assert.equal(byId('r_account_password').required, false);
  assert.equal(byId('r_account_password_confirm').required, false);
  assert.equal(byId('ff_reports_to').dataset.requiredIndicator, 'false');
  assert.equal(byId('r_secondary_head').value, 'reviewer@example.invalid');
  separation.value = '2099-12-31';
  await separation.trigger('change');
  assert.equal(byId('r_account_access').hidden, false);
  assert.equal(byId('r_account_role').required, true);
  assert.equal(byId('r_account_password').required, true);
  assert.equal(byId('r_secondary_head').value, 'reviewer@example.invalid');
  assert.equal(byId('ff_reports_to').dataset.requiredIndicator, 'true');

  await browser.evaluate('VIEWS.register()');
  assert.equal(byId('r_primary_head_slot').children.length, 1);
  assert.equal(byId('r_secondary_head_search').id, 'r_secondary_head_search');
  assert.equal(byId('r_cancel'), null);
});

test('registration edit previews and saves changed primary and secondary reviewers with the confirmed labels', async () => {
  const heads = [
    { email: 'old-primary@example.invalid', full_name: 'Old Primary', role: 'OFFICER' },
    { email: 'old-secondary@example.invalid', full_name: 'Old Secondary', role: 'HEAD' },
    { email: 'new-primary@example.invalid', full_name: 'New Primary', role: 'OFFICER' },
    { email: 'new-secondary@example.invalid', full_name: 'New Secondary', role: 'HEAD' }
  ];
  const record = registrationRecordForTest({
    reports_to: 'Old Primary / Old Secondary',
    accountAccess: {
      email: 'employee@example.invalid',
      role: 'USER',
      assignedHeadEmail: 'old-primary@example.invalid',
      secondaryHeadEmail: 'old-secondary@example.invalid'
    }
  });
  const { browser, savePayloads } = await openRegistrationForTest({ record, heads });
  const byId = (id) => browser.document.getElementById(id);

  assert.equal(byId('ff_reports_to').value, 'Old Primary');
  assert.equal(byId('ff_assigned_head_email').value, 'old-primary@example.invalid');
  assert.equal(byId('r_secondary_head_search').value, 'Old Secondary');
  assert.equal(byId('r_secondary_head').value, 'old-secondary@example.invalid');
  assert.equal(browser.evaluate('formData().accountAccess'), undefined);

  byId('ff_reports_to').value = 'New Primary';
  byId('ff_assigned_head_email').value = 'new-primary@example.invalid';
  byId('r_secondary_head_search').value = 'New Secondary';
  byId('r_secondary_head').value = 'new-secondary@example.invalid';
  browser.evaluate('updateRegistrationAccountAccess()');
  assert.equal(byId('r_account_password').required, false);
  assert.equal(byId('r_account_password_confirm').required, false);
  assert.equal(browser.evaluate('formData().accountAccess.assignedHeadEmail'), 'new-primary@example.invalid');

  await byId('r_preview').click();
  const preview = byId('pv_body').textContent;
  assert.match(preview, /Primary Officer\/Head/);
  assert.match(preview, /New Primary/);
  assert.match(preview, /Secondary Officer\/Head \(optional\)/);
  assert.match(preview, /New Secondary/);
  assert.doesNotMatch(preview, /Reports To|Assigned Head/);
  await byId('pv_save').click();

  assert.equal(savePayloads.length, 1);
  assert.equal(savePayloads[0].accountAccess.assignedHeadEmail, 'new-primary@example.invalid');
  assert.equal(savePayloads[0].accountAccess.secondaryHeadEmail, 'new-secondary@example.invalid');
  assert.equal(savePayloads[0].reports_to, 'New Primary / New Secondary');
});

test('registration can request first account access while editing an existing employee', async () => {
  const heads = [
    { email: 'officer@example.invalid', full_name: 'Primary Reviewer', role: 'OFFICER' }
  ];
  const record = registrationRecordForTest({
    corp_email: 'employee@example.invalid',
    accountAccess: null
  });
  const { browser, savePayloads } = await openRegistrationForTest({ record, heads });
  const byId = (id) => browser.document.getElementById(id);

  assert.equal(byId('ff_emp_no').required, true);
  assert.equal(browser.evaluate('formData().accountAccess'), undefined);
  assert.equal(byId('r_account_role').required, false);
  assert.equal(byId('r_account_password').required, false);
  assert.equal(byId('r_account_password_confirm').required, false);
  assert.equal(byId('ff_reports_to').dataset.requiredIndicator, 'false');
  byId('ff_reports_to').value = 'Primary Reviewer';
  byId('ff_assigned_head_email').value = 'officer@example.invalid';
  browser.evaluate('updateRegistrationAccountAccess()');
  assert.equal(byId('r_account_role').required, true);
  assert.equal(byId('r_account_password').required, true);
  byId('r_account_password').value = 'P@ssword1234';
  await byId('r_account_password').trigger('input');
  byId('r_account_password_confirm').value = 'P@ssword1234';
  await byId('r_account_password_confirm').trigger('input');

  await byId('r_preview').click();
  assert.equal(byId('preview').open, true);
  await byId('pv_save').click();
  assert.equal(savePayloads.length, 1);
  assert.equal(savePayloads[0].record_id, record.record_id);
  assert.equal(savePayloads[0].accountAccess.password, 'P@ssword1234');
  assert.equal(savePayloads[0].accountAccess.assignedHeadEmail, 'officer@example.invalid');

  const legacy = await openRegistrationForTest({
    record: registrationRecordForTest({ emp_no: '' })
  });
  assert.equal(legacy.browser.document.getElementById('ff_emp_no').required, false);
});

test('registration retains saved reviewer text when the account section is hidden for due separation', async () => {
  const heads = [
    { email: 'old-primary@example.invalid', full_name: 'Old Primary', role: 'OFFICER' },
    { email: 'old-secondary@example.invalid', full_name: 'Old Secondary', role: 'HEAD' }
  ];
  const record = registrationRecordForTest({
    reports_to: 'Old Primary / Old Secondary',
    accountAccess: {
      email: 'employee@example.invalid',
      role: 'USER',
      assignedHeadEmail: 'old-primary@example.invalid',
      secondaryHeadEmail: 'old-secondary@example.invalid'
    }
  });
  const { browser } = await openRegistrationForTest({ record, heads });
  const byId = (id) => browser.document.getElementById(id);

  byId('ff_status').value = 'Resigned';
  await byId('ff_status').trigger('change');
  byId('ff_separation_date').value = browser.context.DateUtils.manilaDate();
  await byId('ff_separation_date').trigger('change');

  const data = browser.evaluate('formData()');
  assert.equal(byId('r_account_access').hidden, true);
  assert.equal(data.accountAccess, undefined);
  assert.equal(data.reports_to, 'Old Primary / Old Secondary');
});

test('employee dashboard shows current leave balances and held or pending assets', async () => {
  const browser = createBrowser();
  browser.loadDashboard();
  browser.evaluate(
    "session = { email: 'employee@example.com', role: 'USER', perms: ['employee.self', 'forms.self'] }; document.getElementById('view-employee-dashboard').hidden = false"
  );
  const calls = [];
  browser.context.fetch = async (url, options) => {
    const method = decodeURIComponent(url.split('/').pop());
    const args = JSON.parse(options.body).args;
    calls.push({ method, args });
    const result = {
      getMyEmployeeProfile: {
        employee: {
          name: 'Example, Employee',
          first_name: 'Employee',
          last_name: 'Example',
          emp_no: '01234567',
          personal_email: 'employee@example.com',
          status: 'Regular',
          position: 'Staff',
          department: 'IT',
          location: 'Head Office',
          date_employed: '2020-01-01'
        },
        fields: [],
        directManager: 'Manager Example'
      },
      getMyDailyAttendance: { times: {}, status: 'Present', overtime: false },
      getMyLeaveBalances: {
        year: 2026,
        balances: {
          VL: { eligible: true, available: 4 },
          SL: { eligible: true, available: 2 },
          SIL: { eligible: false, available: 0 },
          EMERGENCY: { eligible: false, available: 0 },
          MATERNITY_PATERNITY: { eligible: false, available: 0 },
          OFFSET: { eligible: true, available: 0.5 }
        }
      },
      getMyReturnableAssets: [
        {
          formId: 10,
          rowIndex: 0,
          particulars: 'Laptop',
          quantity: 5,
          tagNumber: 'TAG-10',
          dateIssued: '2026-10-01',
          available: true
        },
        {
          formId: 11,
          rowIndex: 2,
          particulars: 'Phone',
          quantity: 2,
          tagNumber: 'TAG-11',
          dateIssued: '2026-10-02',
          available: false
        }
      ]
    }[method];
    return { ok: true, json: async () => result };
  };

  await browser.evaluate("VIEWS['employee-dashboard']()");
  const markup = require('node:fs').readFileSync(
    require('node:path').join(
      __dirname,
      '../public/views/EmployeeDashboard.html'
    ),
    'utf8'
  );
  assert.ok(
    markup.indexOf('employee-profile-card') <
      markup.indexOf('employee-assets-card'),
    'Assets Owned follows Employee Profile in the profile column'
  );
  const refresh = browser.document.getElementById('employee-attendance-refresh');
  const timeLogs = browser.document.getElementById('employee-time-logs-toggle');
  assert.equal(refresh.getAttribute('type'), 'submit');
  assert.equal(refresh.getAttribute('form'), 'employee-attendance-filters');
  assert.equal(refresh.parentElement.className, 'employee-attendance-button-group');
  assert.equal(timeLogs.parentElement.className, 'employee-attendance-button-group');
  assert.equal(timeLogs.getAttribute('aria-label'), 'View Time Logs');
  assert.equal(
    browser.document.getElementById('employee-previous-day').getAttribute('aria-label'),
    'Previous day'
  );
  assert.equal(
    browser.document.getElementById('employee-next-day').getAttribute('aria-label'),
    'Next day'
  );
  assert.match(
    markup,
    /class="employee-profile-disclosure-label"[\s\S]*?View Full Profile[\s\S]*?<\/span>/
  );
  assert.match(markup, /View Time Logs[\s\S]*?employee-time-logs-chevron/);
  const leaveBalances = browser.document.getElementById('employee-leave-balances').textContent;
  assert.match(leaveBalances, /Vacation Leave4 days/);
  assert.match(leaveBalances, /Sick Leave2 days/);
  assert.match(leaveBalances, /Offset0.5 days/);
  assert.doesNotMatch(
    browser.document.getElementById('employee-leave-balances').textContent,
    /2026|Remaining leave tokens|Paid leave is not available/
  );
  const rows = browser.document
    .getElementById('employee-assets-body')
    .querySelectorAll('tr');
  assert.equal(rows.length, 2);
  assert.deepEqual(
    [rows[0].children[0].textContent, rows[0].children[1].textContent, rows[0].children[2].textContent, rows[0].children[4].textContent],
    ['Laptop', '5', 'TAG-10', 'Held']
  );
  assert.deepEqual(
    [rows[1].children[0].textContent, rows[1].children[1].textContent, rows[1].children[2].textContent, rows[1].children[4].textContent],
    ['Phone', '2', 'TAG-11', 'Pending return']
  );
  assert.equal(rows[1].dataset.source, '11:2');
  assert.deepEqual(
    calls.find((call) => call.method === 'getMyLeaveBalances').args,
    []
  );
  assert.deepEqual(
    calls.find((call) => call.method === 'getMyReturnableAssets').args,
    []
  );
});

test('employee dashboard distinguishes failed leave and asset loads from empty balances or inventory', async () => {
  const browser = createBrowser();
  browser.loadDashboard();
  browser.evaluate(
    "session = { email: 'employee@example.com', role: 'USER', perms: ['employee.self', 'forms.self'] }; document.getElementById('view-employee-dashboard').hidden = false"
  );
  let leaveMode = 'error';
  let assetMode = 'error';
  browser.context.fetch = async (url) => {
    const method = decodeURIComponent(url.split('/').pop());
    if (method === 'getMyEmployeeProfile')
      return {
        ok: true,
        json: async () => ({
          employee: { first_name: 'A', last_name: 'B', position: 'Staff' },
          fields: [],
          directManager: ''
        })
      };
    if (method === 'getMyDailyAttendance')
      return { ok: true, json: async () => ({ times: {} }) };
    if (method === 'getMyLeaveBalances')
      return leaveMode === 'error'
        ? { ok: false, json: async () => ({ error: 'Unavailable' }) }
        : {
            ok: true,
            json: async () => ({
              year: 2026,
              balances: {
                SL: { eligible: false, available: 0 },
                VL: { eligible: false, available: 0 }
              }
            })
          };
    if (method === 'getMyReturnableAssets')
      return assetMode === 'error'
        ? { ok: false, json: async () => ({ error: 'Unavailable' }) }
        : { ok: true, json: async () => [] };
    throw new Error(`Unexpected request ${method}`);
  };

  await browser.evaluate("VIEWS['employee-dashboard']()");
  assert.match(
    browser.document.getElementById('employee-leave-balances').textContent,
    /unavailable/
  );
  assert.match(
    browser.document.getElementById('employee-assets-state').textContent,
    /unavailable/
  );
  assert.equal(
    browser.document.getElementById('employee-assets-tablewrap').hidden,
    true
  );

  leaveMode = 'ineligible';
  assetMode = 'empty';
  await browser.evaluate("VIEWS['employee-dashboard']()");
  assert.equal(
    browser.document.getElementById('employee-leave-balances').textContent,
    ''
  );
  assert.doesNotMatch(
    browser.document.getElementById('employee-leave-balances').textContent,
    /Paid leave is not available|Remaining leave tokens/
  );
  assert.equal(
    browser.document.getElementById('employee-assets-state').textContent,
    'No assets are currently assigned to you.'
  );
});

test('employee dashboard ignores late profile, leave, and asset responses after leaving the page', async () => {
  const browser = createBrowser();
  browser.loadDashboard();
  browser.evaluate(
    "session = { email: 'employee@example.com', role: 'USER', perms: ['employee.self', 'forms.self'] }; document.getElementById('employee-greeting').textContent = 'Hello, Employee!'; document.getElementById('view-employee-dashboard').hidden = false"
  );
  const pending = {};
  browser.context.fetch = async (url) => {
    const method = decodeURIComponent(url.split('/').pop());
    if (
      [
        'getMyEmployeeProfile',
        'getMyLeaveBalances',
        'getMyReturnableAssets'
      ].includes(method)
    )
      return new Promise((resolve) => {
        pending[method] = resolve;
      });
    return { ok: true, json: async () => ({ times: {} }) };
  };

  const loading = browser.evaluate("VIEWS['employee-dashboard']()");
  await new Promise(setImmediate);
  browser.document.getElementById('view-employee-dashboard').hidden = true;
  pending.getMyEmployeeProfile({
    ok: true,
    json: async () => ({
      employee: { name: 'Late Employee', first_name: 'Late', last_name: 'Employee' },
      fields: [],
      directManager: ''
    })
  });
  pending.getMyLeaveBalances({
    ok: true,
    json: async () => ({ year: 2026, eligible: true, SL: 2, VL: 3 })
  });
  pending.getMyReturnableAssets({
    ok: true,
    json: async () => [
      {
        formId: 1,
        rowIndex: 0,
        particulars: 'Laptop',
        tagNumber: 'TAG-1',
        dateIssued: '2026-01-01',
        available: true
      }
    ]
  });
  await loading;
  assert.match(
    browser.document.getElementById('employee-leave-balances').textContent,
    /Loading leave balances/
  );
  assert.match(
    browser.document.getElementById('employee-assets-state').textContent,
    /Loading assets/
  );
  assert.equal(
    browser.document.getElementById('employee-assets-body').children.length,
    0
  );
  assert.equal(browser.document.getElementById('employee-profile-summary').children.length, 0);
  assert.equal(browser.document.getElementById('employee-greeting').textContent, 'Hello, Employee!');
});

test('HR Performance labels form, case, and log actions by their purpose', async () => {
  const browser = createBrowser();
  browser.loadDashboard();
  browser.evaluate(
    "session = { email: 'admin@example.com', role: 'ADMIN', perms: ['admin.manage'] }; document.getElementById('view-hr-performance').hidden = false"
  );
  const tasks = [
    {
      id: 1,
      type: 'FORM',
      resourceId: 21,
      reference: 'LV-21',
      title: 'Leave request',
      employeeName: 'Employee One',
      stage: 'HR',
      state: 'READY',
      canViewCase: true
    },
    {
      id: 2,
      type: 'INCIDENT',
      resourceId: 31,
      reference: 'IR-31',
      title: 'Incident review',
      employeeName: 'Employee Two',
      stage: 'HEAD',
      state: 'READY',
      canViewCase: true
    },
    {
      id: 3,
      type: 'INCIDENT',
      resourceId: 32,
      reference: 'IR-32',
      title: 'Restricted case',
      employeeName: 'Employee Three',
      stage: 'HEAD',
      state: 'READY',
      canViewCase: false
    }
  ];
  const requests = [];
  browser.context.fetch = async (url, options) => {
    const method = decodeURIComponent(url.split('/').pop());
    const args = JSON.parse(options.body).args;
    requests.push({ method, args });
    const result =
      method === 'getHrPerformance'
        ? {
            from: '2026-01-01',
            to: '2026-12-04',
            accounts: [],
            comparison: [],
            trend: [],
            tasks,
            incidentAssignments: [],
            summary: {
              forms: 0,
              incidentsReviewed: 0,
              totalBacklog: 0,
              waiting: 0,
              unassignedBacklog: 0,
              medianMs: null
            }
          }
        : method === 'getReviewTaskHistory'
          ? []
          : { control_no: 'LV-21' };
    return { ok: true, json: async () => result };
  };
  let shownForm = null;
  let openedCase = null;
  browser.context.showFormContents = async (form) => {
    shownForm = form;
  };
  browser.context.openIncidentRoute = (id, route) => {
    openedCase = { id, route };
  };

  await browser.evaluate("VIEWS['hr-performance']()");
  const rows = browser.document
    .getElementById('performance-task-rows')
    .querySelectorAll('tr');
  const formActions = rows[0].querySelectorAll('button');
  assert.deepEqual(
    formActions.slice(0, 2).map((button) => button.textContent),
    ['View', 'Logs']
  );
  assert.equal(formActions[0].getAttribute('aria-label'), 'View form LV-21');
  assert.match(formActions[1].getAttribute('aria-label'), /LV-21/);
  assert.equal(rows[0].querySelector('.form-review-action-section'), null);
  assert.equal(
    rows[0].querySelector('.actions').querySelectorAll('button').length,
    3
  );
  await formActions[0].click();
  assert.deepEqual(shownForm, { control_no: 'LV-21' });
  await formActions[1].click();
  assert.ok(
    requests.some(
      ({ method, args }) => method === 'getReviewTaskHistory' && args[0] === 1
    )
  );

  const caseActions = rows[1].querySelectorAll('button');
  assert.deepEqual(
    caseActions.slice(0, 2).map((button) => button.textContent),
    ['View', 'Logs']
  );
  assert.equal(caseActions[0].getAttribute('aria-label'), 'View case IR-31');
  await caseActions[0].click();
  assert.deepEqual(openedCase, { id: 31, route: 'incident-track' });
  const restrictedActions = rows[2]
    .querySelectorAll('button')
    .map((button) => button.textContent);
  assert.equal(restrictedActions.includes('View'), false);
  assert.equal(restrictedActions.includes('Logs'), false);
});

test('all browser controllers initialize in the declared asset order', () => {
  const browser = createBrowser();
  browser.loadDashboard();
  for (const route of [
    'employees',
    'register',
    'reports',
    'accounts',
    'user-forms',
    'incident-file',
    'incident-track',
    'incident-review',
    'incident-history',
    'incident-code-of-conduct',
    'changelog',
    'changelog-update'
  ])
    assert.equal(
      browser.evaluate(`typeof VIEWS['${route}']`),
      'function',
      route
    );
  assert.equal(typeof browser.context.IncidentInvestigation.render, 'function');
});

test('self-service account links share one sidebar group for every role', async () => {
  for (const [role, groupName] of [
    ['USER', 'My Account'],
    ['OFFICER', 'My Account'],
    ['HEAD', 'My Account'],
    ['HR', 'My Account'],
    ['ADMIN', 'Manage Accounts']
  ]) {
    const browser = createBrowser();
    browser.loadDashboard();
    browser.context.fetch = async (url) => ({
      ok: true,
      json: async () =>
        new URL(url).pathname.endsWith('/getSession')
          ? {
              role,
              email: 'person@example.invalid',
            perms: ['account.password', 'changelog.read']
            }
          : {}
    });
    await browser.context.initializeDashboard();

    const nav = browser.document.getElementById('nav');
    const group = nav
      .querySelectorAll('.nav-group')
      .find((item) => item.querySelector('summary').textContent === groupName);
    assert.ok(group, `${role} has a ${groupName} group`);
    assert.deepEqual(
      Array.from(group.querySelectorAll('a'), (link) => link.dataset.id).sort(),
      ['account-settings', 'my-signature']
    );
    for (const id of ['account-settings', 'my-signature'])
      assert.equal(
        Array.from(nav.querySelectorAll('a')).filter(
          (link) => link.dataset.id === id
        ).length,
        1,
        `${role} shows ${id} exactly once`
      );
    assert.equal(
      nav.querySelectorAll('a').at(-1).dataset.id,
      'changelog',
      `${role} sees Version Changelog last`
    );
  }
});

test('HR and ADMIN see the Employees links in the confirmed order and labels', async () => {
  for (const role of ['HR', 'ADMIN']) {
    const browser = createBrowser();
    browser.loadDashboard();
    browser.context.fetch = async () => ({
      ok: true,
      json: async () => ({
        role,
        email: 'person@example.invalid',
        full_name: 'Sample Person',
        employee_id: role === 'HR' ? '00123456' : null,
        perms:
          role === 'HR'
            ? [
                'emp.read',
                'emp.write',
                'employee.self',
                'dash.view',
                'changelog.read',
                'report.run',
                'announcements.manage'
              ]
            : [
                'emp.read',
                'emp.write',
                'employee.self',
                'admin.manage',
                'exec.view',
                'changelog.read',
                'changelog.manage',
                'report.run',
                'announcements.manage'
              ]
      })
    });
    await browser.context.initializeDashboard();
    const group = browser.document
      .getElementById('nav')
      .querySelectorAll('.nav-group')
      .find((item) => item.querySelector('summary').textContent === 'Employees');
    assert.ok(group, role);
    assert.deepEqual(
      Array.from(group.querySelectorAll('a'), (link) => [
        link.dataset.id,
        link.textContent
      ]),
      [
        ['register', 'Registration'],
        ['employees', 'Master List'],
        ['attendance', 'Attendance'],
        ['leave-allowance', 'Leave Allowance'],
        ['assets', 'Assigned Assets'],
        ['employee-archive', 'Archive']
      ]
    );
    assert.equal(
      browser.document
        .getElementById('nav')
        .querySelectorAll('a')
        .filter((link) => link.dataset.id === 'assets').length,
      1,
      `${role} sees Assigned Assets once inside Employees`
    );
    const dashboardLinks = browser.document
      .getElementById('nav')
      .querySelectorAll('a')
      .filter((link) => link.dataset.id === 'dashboard');
    assert.equal(dashboardLinks.length, 1, `${role} sees one Dashboard link`);
    assert.equal(dashboardLinks[0].textContent, 'Dashboard');
    assert.equal(typeof browser.context.VIEWS.assets, 'function');
    assert.equal(
      browser.document
        .getElementById('nav')
        .querySelectorAll('.nav-group')
        .find((item) => item.querySelector('summary').textContent === 'Reports')
        .querySelectorAll('a')
        .some((link) => link.dataset.id === 'changelog-update'),
      role === 'ADMIN'
    );
  }
});

test('signature sheets show saved names for actual signers only', () => {
  const browser = createBrowser();
  browser.loadDashboard();
  const sheet = browser.context.buildGenericFormSheet(
    {
      name: 'Employee Name',
      signature: 'data:image/png;base64,a',
      _workflow: { policy: 'ADMIN_ASSIGNED', submitterRole: 'USER' }
    },
    {
      submitterRole: 'USER',
      status: 'APPROVED',
      headSignature: 'data:image/png;base64,b',
      headSignedByName: 'Actual Reports To',
      hrSignature: 'data:image/png;base64,c',
      reviewedByName: 'Actual HR Approver'
    },
    { key: 'test', title: 'Test Form', fields: [] }
  );
  const signatures = sheet.querySelectorAll('.leave-sheet-signature');
  assert.deepEqual(
    signatures.map((field) => field.querySelector('.leave-sheet-signer-name')?.textContent),
    ['Employee Name', 'Actual Reports To', 'Actual HR Approver']
  );
  const unsigned = browser.context.buildGenericFormSheet(
    { name: 'Employee Name' },
    { submitterRole: 'USER', status: 'PENDING' },
    { key: 'test', title: 'Test Form', fields: [] }
  );
  assert.equal(unsigned.querySelector('.leave-sheet-signer-name'), null);
});

test('Admin Inbox filters account requests and opens the existing review page', async () => {
  const browser = createBrowser();
  browser.loadDashboard();
  browser.evaluate(
    "session = { role: 'ADMIN', email: 'admin@example.invalid', perms: ['inbox.read', 'admin.manage'] }"
  );
  browser.context.fetch = async (url) => ({
    ok: true,
    json: async () =>
      url.endsWith('/getInbox')
        ? [
            {
              id: 'account-request-21',
              type: 'ACCOUNT_REQUEST',
              status: 'ACTION_REQUIRED',
              title: 'Account request requires review',
              message: '<img src=x> requested an account.',
              createdAt: '2026-12-09 10:00:00',
              accountRequestId: 21
            }
          ]
        : 0
  });
  let opened = 0;
  browser.context.VIEWS['account-requests'] = async () => {
    opened++;
  };
  await browser.context.VIEWS.inbox();
  const { document } = browser;
  assert.equal(
    document.getElementById('inbox-account-request-type').hidden,
    false
  );
  document.getElementById('inbox-type-filter').value = 'ACCOUNT_REQUEST';
  await document.getElementById('inbox-type-filter').onchange();
  const list = document.getElementById('inbox-items');
  assert.equal(list.querySelectorAll('.inbox-card').length, 1);
  assert.equal(list.querySelector('img'), null);
  assert.ok(list.textContent.includes('<img src=x> requested an account.'));
  await list.querySelector('button').click();
  assert.equal(opened, 1);
  assert.equal(document.getElementById('view-account-requests').hidden, false);

  browser.evaluate(
    "session = { role: 'USER', email: 'user@example.invalid', perms: ['inbox.read'] }"
  );
  browser.context.fetch = async (url) => ({
    ok: true,
    json: async () => (url.endsWith('/getInbox') ? [] : 0)
  });
  await browser.context.VIEWS.inbox();
  assert.equal(
    document.getElementById('inbox-account-request-type').hidden,
    true
  );
  assert.equal(document.getElementById('inbox-type-filter').value, '');
  assert.equal(list.querySelectorAll('.inbox-card').length, 0);
});

test('approving or rejecting an account request immediately refreshes the Inbox count', async () => {
  for (const [label, method] of [
    ['Approve', 'approveAccountRequest'],
    ['Reject', 'rejectAccountRequest']
  ]) {
    const browser = createBrowser();
    browser.loadDashboard();
    browser.evaluate(
      "session = { role: 'ADMIN', email: 'admin@example.invalid', perms: ['inbox.read', 'admin.manage'] }"
    );
    browser.context.appConfirm = async () => true;
    const link = browser.document.createElement('a');
    const badge = browser.document.createElement('span');
    badge.id = 'inbox-count';
    link.appendChild(badge);
    browser.document.body.appendChild(link);
    let pending = true;
    browser.context.fetch = async (url, options) => {
      if (url.endsWith('/' + method)) {
        assert.deepEqual(JSON.parse(options.body).args, [21]);
        pending = false;
      }
      return {
        ok: true,
        json: async () =>
          url.endsWith('/getAccountManagement')
            ? {
                requests: pending
                  ? [
                      {
                        id: 21,
                        full_name: 'Pending Employee',
                        email: 'pending@example.invalid',
                        assigned_role: 'USER',
                        requested_at: '2026-12-09 10:00:00'
                      }
                    ]
                  : []
              }
            : Number(pending)
      };
    };
    await browser.context.VIEWS['account-requests']();
    assert.equal(badge.textContent, '1');
    const action = browser.document
      .getElementById('am_requests')
      .querySelectorAll('button')
      .find((button) => button.textContent === label);
    await action.click();
    assert.equal(pending, false);
    assert.equal(badge.textContent, '0');
    assert.equal(badge.hidden, true);
    assert.equal(
      browser.document.getElementById('am_requests').querySelectorAll('button')
        .length,
      0
    );
  }
});

test('changelog publishing sends selected roles, preserves a failed draft, and allows a successful retry', async () => {
  const browser = createBrowser();
  browser.loadDashboard();
  browser.evaluate(
    "session = { role: 'ADMIN', email: 'admin@example.invalid', perms: ['changelog.manage'] }"
  );
  const form = browser.document.getElementById('changelog-publish-form');
  const message = browser.document.getElementById('changelog-message');
  const roleInputs = browser.document
    .getElementById('changelog-audience')
    .querySelectorAll('input');
  assert.deepEqual(
    roleInputs.map((input) => input.getAttribute('value')),
    ['USER', 'OFFICER', 'HEAD', 'HR', 'ADMIN']
  );
  assert.equal(
    (
      require('node:fs')
        .readFileSync('public/views/Reports.html', 'utf8')
        .match(/name="changelog-role"\s+value="\w+"\s+checked/g) || []
    ).length,
    5
  );
  roleInputs.forEach((input) => {
    input.value = input.getAttribute('value');
    input.checked = ['HEAD', 'HR'].includes(input.value);
  });
  const submit = form.querySelector('[type="submit"]');
  const draft = 'First update\nSecond update';
  message.value = draft;
  let resets = 0;
  form.reset = () => {
    resets++;
    message.value = '';
  };
  const errors = [];
  browser.context.AppErrors.show = (text) => errors.push(text);
  for (const ok of [false, true]) {
    let completeRequest;
    browser.context.fetch = async (url, options) => {
      assert.ok(url.endsWith('/publishChangelogEntry'));
      assert.deepEqual(JSON.parse(options.body).args, [draft, ['HEAD', 'HR']]);
      return new Promise((resolve) => {
        completeRequest = () =>
          resolve({
            ok,
            json: async () =>
              ok ? { ok: true } : { error: 'Please try again.' }
          });
      });
    };
    const publishing = form.onsubmit({
      currentTarget: form,
      preventDefault() {}
    });
    assert.equal(submit.disabled, true);
    completeRequest();
    await publishing;
    assert.equal(submit.disabled, false);
    assert.equal(message.value, ok ? '' : draft);
    assert.equal(resets, ok ? 1 : 0);
    if (!ok)
      assert.deepEqual(
        roleInputs.filter((input) => input.checked).map((input) => input.value),
        ['HEAD', 'HR']
      );
  }
  assert.ok(errors.includes('Please try again.'));
});

test('changelog publishing rejects an empty audience without sending or clearing the draft', async () => {
  const browser = createBrowser();
  browser.loadDashboard();
  browser.evaluate(
    "session = { role: 'ADMIN', email: 'admin@example.invalid', perms: ['changelog.manage'] }"
  );
  const form = browser.document.getElementById('changelog-publish-form');
  const message = browser.document.getElementById('changelog-message');
  message.value = 'Keep this draft';
  const errors = [];
  browser.context.AppErrors.show = (text) => errors.push(text);
  browser.context.fetch = async () =>
    assert.fail('Empty audience must not be published');
  form.reset = () => assert.fail('Invalid draft must not be reset');
  await form.onsubmit({ currentTarget: form, preventDefault() {} });
  assert.equal(message.value, 'Keep this draft');
  assert.ok(errors.includes('Select at least one audience role.'));
  assert.equal(form.querySelector('[type="submit"]').disabled, false);
});

test('Version Changelog renders entry text safely and reads only the displayed page', async () => {
  const browser = createBrowser();
  browser.loadDashboard();
  browser.evaluate(
    "session = { role: 'USER', email: 'person@example.invalid', perms: ['changelog.read'] }; document.getElementById('view-changelog').hidden = false"
  );
  const calls = [];
  browser.context.fetch = async (url, options) => {
    const method = new URL(url).pathname.split('/').at(-1);
    const args = JSON.parse(options.body).args;
    calls.push({ method, args });
    const result =
      method === 'listChangelogEntries'
        ? {
            entries: [
              {
                id: 12,
                message: '<img src=x> update\nsecond line',
                created_at: '2026-12-09 12:00:00'
              }
            ],
            hasMore: false,
            nextCursor: null
          }
        : method === 'getChangelogUnreadCount'
          ? 0
          : { ok: true };
    return { ok: true, json: async () => result };
  };

  await browser.context.VIEWS.changelog();
  const list = browser.document.getElementById('changelog-list');
  assert.equal(list.querySelectorAll('img').length, 0);
  assert.equal(
    list.querySelector('.changelog-message').textContent,
    '<img src=x> update\nsecond line'
  );
  assert.deepEqual(
    calls.filter((call) => call.method === 'markChangelogEntriesRead')[0].args,
    [[12]]
  );
});

test('acknowledging the changelog popup marks its captured entries read', async () => {
  const browser = createBrowser();
  browser.loadDashboard();
  browser.evaluate(
    "session = { role: 'USER', email: 'person@example.invalid', perms: ['announcements.read', 'changelog.read'] }"
  );
  const calls = [];
  browser.context.fetch = async (url, options) => {
    const method = new URL(url).pathname.split('/').at(-1);
    const result =
      method === 'listUnseenChangelogEntries'
        ? [
            {
              id: 21,
              message: 'Update 1',
              created_at: '2026-12-09 12:00:00'
            }
          ]
        : method === 'getChangelogUnreadCount'
          ? 0
          : [];
    calls.push({ method, args: JSON.parse(options.body).args });
    return { ok: true, json: async () => result };
  };

  await browser.context.showPendingAnnouncements();
  const dialog = browser.document.getElementById('staff-announcements-dialog');
  assert.equal(dialog.open, true);
  assert.equal(
    browser.document.getElementById('staff-announcements-acknowledge').textContent,
    'Acknowledge updates'
  );
  await browser.document.getElementById('staff-announcements-acknowledge').click();
  assert.equal(dialog.open, false);
  assert.deepEqual(
    calls.find((call) => call.method === 'markChangelogEntriesRead').args,
    [[21]]
  );
});

test('HR and ADMIN switch dashboards; HR overview filters submit from the keyboard', async () => {
  const kpiKeys = [
    'headcount', 'active', 'inactive', 'newHires', 'resigned',
    'avgTenureYears', 'companies', 'departments', 'locations'
  ];
  const chartKeys = [
    'company', 'department', 'location', 'status', 'gender', 'age',
    'education', 'rank', 'functionType', 'tenure', 'hiringTrend'
  ];
  for (const role of ['HR', 'ADMIN']) {
    const browser = createBrowser();
    browser.loadDashboard();
    const calls = [];
    let resolveFilterOptions;
    let submittedFilters;
    const session = {
      role,
      email: `${role.toLowerCase()}@example.invalid`,
      full_name: 'Test Person',
      employee_id: role === 'ADMIN' ? null : '00123456',
      perms:
        role === 'HR'
          ? ['employee.self', 'dash.view']
          : ['employee.self', 'admin.manage']
    };
    browser.context.fetch = async (url, options = {}) => {
      const method = decodeURIComponent(new URL(url).pathname.split('/').pop());
      calls.push(method);
      if (method === 'getDashboard')
        submittedFilters = JSON.parse(options.body).args[0];
      if (role === 'HR' && method === 'getFilterOptions')
        return new Promise((resolve) => {
          resolveFilterOptions = resolve;
        });
      const result =
        method === 'getSession'
          ? session
          : method === 'getMyEmployeeProfile'
            ? {
                employee: {
                  name: 'Person, Test', first_name: 'Test', last_name: 'Person',
                  emp_no: '00123456', personal_email: 'test@example.invalid',
                  status: 'Regular'
                },
                fields: [],
                directManager: ''
              }
            : method === 'getMyDailyAttendance'
              ? { times: {}, status: 'Present' }
              : method === 'getMyLeaveBalances'
                ? { balances: {} }
                : method === 'getMyReturnableAssets'
                  ? []
                  : method === 'getFilterOptions'
                    ? {
                        company: [], department: ['Operations'], location: [], status: [],
                        rank: [], function_type: []
                      }
                    : method === 'getDashboard'
                      ? {
                          kpis: Object.fromEntries(kpiKeys.map((key) => [key, 0])),
                          charts: Object.fromEntries(chartKeys.map((key) => [key, []])),
                          observations: [], asOf: '2026-12-07', from: '2026-01-01',
                          quality: { overallPct: null, lowestFields: [] }
                        }
                      : method === 'getHrPerformance'
                        ? {
                            from: '2026-12-01', to: '2026-12-07', accounts: [],
                            summary: {
                              forms: 0, incidentsReviewed: 0, totalBacklog: 0,
                              waiting: 0, unassignedBacklog: 0, medianMs: null
                            },
                            comparison: [], tasks: [], incidentAssignments: [], trend: []
                          }
                        : {};
      return { ok: true, json: async () => result };
    };

    await browser.context.initializeDashboard();
    await new Promise(setImmediate);
    const { document } = browser;
    const slot = document.getElementById('landing-welcome-slot');
    const control = document.getElementById('dashboard-mode-switch');
    assert.equal(document.querySelectorAll('.employee-welcome').length, 1);
    assert.equal(slot.hidden, false);
    assert.equal(document.getElementById('view-employee-dashboard').hidden, false);
    assert.equal(control.textContent, role === 'HR' ? 'Switch to HR Overview' : 'Switch to Admin View');
    assert.equal(control.getAttribute('aria-checked'), 'false');
    if (role === 'ADMIN')
      assert.equal(calls.some((method) => method.startsWith('getMy')), false);

    const greeting = document.getElementById('employee-greeting').textContent;
    await control.click();
    await new Promise(setImmediate);
    if (role === 'HR') {
      assert.equal(document.getElementById('view-dashboard').hidden, true);
      assert.equal(document.getElementById('view-employee-dashboard').hidden, false);
      resolveFilterOptions({
        ok: true,
        json: async () => ({
          company: [], department: ['Operations'], location: [], status: [], rank: [],
          function_type: []
        })
      });
      await new Promise(setImmediate);
      const form = document.getElementById('filters');
      assert.equal(form.getAttribute('aria-label'), 'HR overview filters');
      assert.equal(
        document.getElementById('applyBtn').getAttribute('type'),
        'submit'
      );
      document.getElementById('f_department').value = 'Operations';
      await form.trigger('submit');
      await new Promise(setImmediate);
      assert.deepEqual(submittedFilters, { department: 'Operations' });
    }
    assert.equal(control.textContent, 'Switch to My Dashboard');
    assert.equal(control.getAttribute('aria-checked'), 'true');
    assert.equal(document.getElementById('employee-greeting').textContent, greeting);
    assert.equal(
      document.getElementById(role === 'HR' ? 'view-dashboard' : 'view-hr-performance').hidden,
      false
    );
    browser.evaluate("go(['other-page', 'Other Page'])");
    assert.equal(slot.hidden, true);
    browser.evaluate("go(['dashboard', 'Dashboard', 'employee.self'])");
    await new Promise(setImmediate);
    assert.equal(
      document.getElementById(role === 'HR' ? 'view-dashboard' : 'view-hr-performance').hidden,
      false
    );
    assert.equal(control.textContent, 'Switch to My Dashboard');

    await control.click();
    await new Promise(setImmediate);
    assert.equal(document.getElementById('view-employee-dashboard').hidden, false);
    assert.equal(control.getAttribute('aria-checked'), 'false');
    assert.equal(document.getElementById('employee-greeting').textContent, greeting);
  }
});

test('HR overview charts describe plotted values and empty states to assistive technology', () => {
  const browser = createBrowser();
  browser.loadDashboard();
  const renderedCharts = [];
  browser.context.Chart = class {
    constructor(canvas, config) {
      renderedCharts.push({ id: canvas.id, config });
    }
    destroy() {}
  };
  browser.context.buildKpiAndChartShells();
  const chartKeys = [
    'company', 'department', 'location', 'status', 'gender', 'age',
    'education', 'rank', 'functionType', 'tenure', 'hiringTrend'
  ];
  const charts = Object.fromEntries(chartKeys.map((key) => [key, []]));
  charts.company = [{ label: 'Example Co', value: 3 }];
  charts.status = [{ label: 'Regular', value: 3 }];
  charts.hiringTrend = [{ label: '2026-12', value: 2 }];

  browser.context.render({
    kpis: {}, charts, observations: [], asOf: '2026-12-10', from: '2026-01-01',
    quality: { overallPct: null, lowestFields: [] }
  });

  const companyChart = browser.document.getElementById('c_company');
  assert.equal(companyChart.getAttribute('aria-label'), 'Headcount By Company');
  assert.equal(
    companyChart.getAttribute('aria-describedby'),
    'chart-data-company'
  );
  assert.equal(
    browser.document.getElementById('chart-data-company').textContent,
    'Example Co: 3'
  );
  assert.equal(
    browser.document.getElementById('chart-data-department').textContent,
    'No records match the selected filters.'
  );
  assert.equal(
    browser.document.getElementById('chart-data-hiringTrend').textContent,
    `${browser.context.DateUtils.formatMonth('2026-12')}: 2`
  );
  const statusChart = renderedCharts.find((chart) => chart.id === 'c_status');
  assert.deepEqual(
    Array.from(statusChart.config.data.datasets[0].backgroundColor),
    [
      '#c86b4b', '#6b8e23', '#a75b43', '#9b855e',
      '#80571b', '#4f6240', '#526839', '#79685b'
    ]
  );
  assert.equal(statusChart.config.options.animation, false);
});

test('Admin View exposes chart data and contextual task actions without restricted incident details', async () => {
  const browser = createBrowser();
  browser.loadDashboard();
  const { context, document } = browser;
  const charts = [];
  context.Chart = class {
    constructor(canvas, config) {
      this.canvas = canvas;
      this.config = config;
      charts.push(this);
    }
    destroy() {}
  };
  const task = (overrides = {}) => ({
    id: 21,
    type: 'FORM',
    resourceId: 41,
    reference: 'F-41',
    title: 'Leave Application',
    employeeName: 'Applicant',
    owner: null,
    stage: 'HR',
    state: 'READY',
    canViewCase: true,
    canReassign: true,
    ...overrides
  });
  const performance = {
    from: '2026-12-01',
    to: '2026-12-10',
    accounts: [],
    summary: {
      forms: 2,
      incidentsReviewed: 1,
      totalBacklog: 2,
      waiting: 1,
      unassignedBacklog: 1,
      medianMs: null
    },
    comparison: [
      {
        name: 'HR Reviewer',
        role: 'HR',
        forms: 2,
        incidentsReviewed: 1,
        assigned: 1,
        waiting: 0,
        medianMs: null
      }
    ],
    tasks: [
      task(),
      task({
        id: 22,
        type: 'INCIDENT',
        resourceId: 51,
        reference: 'IR-51',
        title: 'Restricted Incident',
        employeeName: '',
        stage: 'HR_REVIEW',
        canViewCase: false,
        canReassign: false
      })
    ],
    trend: [{ period: '2026-12-01', forms: 2, incidents: 0 }],
    incidentAssignments: [
      {
        caseNumber: 'IR-51',
        subject: '',
        reviewerName: 'HR Reviewer',
        takenMs: Date.parse('2026-12-02T00:00:00Z'),
        state: 'READY',
        currentOwner: null,
        email: 'hr@example.invalid',
        incidentId: 51,
        canViewCase: false
      }
    ]
  };
  context.fetch = async (url) => {
    const method = decodeURIComponent(new URL(url).pathname.split('/').pop());
    const result =
      method === 'getHrPerformance'
        ? performance
        : method === 'getReviewTaskAssignees'
          ? [{ email: 'hr@example.invalid', name: 'HR Reviewer', role: 'HR' }]
          : [];
    return { ok: true, json: async () => result };
  };
  browser.evaluate(
    "session = { role: 'ADMIN', email: 'admin@example.invalid', perms: ['admin.manage'] }; document.getElementById('view-hr-performance').hidden = false"
  );

  await context.VIEWS['hr-performance']();

  assert.equal(
    document.getElementById('performance-filters').getAttribute('aria-label'),
    'HR performance filters'
  );
  const completionChart = document.getElementById(
    'performance-completions-chart'
  );
  assert.equal(completionChart.getAttribute('role'), 'img');
  assert.equal(
    completionChart.getAttribute('aria-describedby'),
    'performance-completions-chart-data'
  );
  assert.deepEqual(
    document
      .getElementById('performance-completions-chart-data')
      .children.map((item) => item.textContent),
    ['HR Reviewer: Forms 2', 'HR Reviewer: Incidents Reviewed 1']
  );
  assert.equal(
    document.getElementById('performance-turnaround-chart-data').textContent,
    'No chart data for current filters.'
  );
  assert.ok(charts.every((chart) => chart.config.options.animation === false));
  assert.equal(
    charts
      .find((chart) => chart.canvas.id === 'performance-workload-chart')
      .config.data.datasets[1].backgroundColor,
    '#9b855e'
  );
  assert.equal(
    charts
      .find((chart) => chart.canvas.id === 'performance-age-chart')
      .config.data.datasets[0].backgroundColor,
    '#9b855e'
  );

  const kpi = document.getElementById('performance-kpis').children[0];
  assert.equal(
    kpi.getAttribute('aria-describedby'),
    'performance-kpi-description-0'
  );
  assert.match(
    document.getElementById(kpi.getAttribute('aria-describedby')).textContent,
    /Final approvals and rejections/
  );
  assert.match(
    document
      .getElementById('performance-reviewer-rows')
      .parentElement.parentElement.querySelectorAll('th')[3]
      .getAttribute('aria-label'),
    /Each incident report counts once/
  );
  assert.equal(
    document.querySelectorAll('.performance-scroll').length,
    3
  );
  assert.ok(
    document
      .querySelectorAll('.performance-scroll')
      .every(
        (region) =>
          region.getAttribute('role') === 'region' &&
          region.getAttribute('tabindex') === '0' &&
          region.getAttribute('aria-label')
      )
  );

  const taskRows = document.getElementById('performance-task-rows').children;
  const assign = taskRows[0]
    .querySelectorAll('button')
    .find((button) => button.textContent === 'Assign');
  assert.equal(assign.getAttribute('aria-label'), 'Assign review task F-41');
  assert.equal(taskRows[1].querySelectorAll('button').length, 0);
  assert.equal(
    document
      .getElementById('performance-assignment-rows')
      .children[0]
      .querySelectorAll('button').length,
    0
  );

  await assign.click();
  const assignmentDialog = document.querySelector('.task-assignment-dialog');
  assert.equal(
    document.getElementById(
      assignmentDialog.getAttribute('aria-labelledby')
    ).textContent,
    'Assign Review Task: F-41'
  );
  await assignmentDialog
    .querySelectorAll('button')
    .find((button) => button.textContent === 'Cancel')
    .click();

  await taskRows[0]
    .querySelectorAll('button')
    .find((button) => button.textContent === 'Logs')
    .click();
  const historyDialog = document.querySelector('.task-history-dialog');
  assert.equal(
    document.getElementById(historyDialog.getAttribute('aria-labelledby'))
      .textContent,
    'Task History: F-41'
  );
});

test('Admin View uses balanced controls and colored KPI cards', () => {
  const fs = require('node:fs');
  const styles = fs.readFileSync('public/css/Styles.css', 'utf8');
  const theme = fs.readFileSync('public/css/Theme.css', 'utf8');

  assert.match(
    styles,
    /\.performance-toolbar input, \.performance-toolbar select \{[^}]*height: 44px;/
  );
  assert.match(styles, /\.performance-toolbar \.actions \{[^}]*236px/);
  assert.match(styles, /\.performance-toolbar \.actions > button \{[^}]*44px/);
  assert.match(styles, /\.performance-kpis strong \{[^}]*tabular-nums/);
  assert.match(styles, /\.performance-charts h2, #view-hr-performance > \.panel > h2 \{[^}]*16px/);
  assert.match(styles, /\.performance-tasks-table \.actions > button \{[^}]*76px[^}]*44px/);
  assert.match(styles, /\.dashboard-mode-switch \{[^}]*width: 230px;/);
  assert.match(styles, /\.dashboard-mode-switch\[hidden\] \{\s*display: none;/);
  assert.match(styles, /\.task-assignment-dialog \.actions > button \{[^}]*120px[^}]*44px/);
  assert.match(styles, /\.task-history-dialog button \{ min-height: 44px; \}/);
  assert.match(theme, /#view-hr-performance \.performance-kpis article:nth-child\(3n \+ 2\) \{[^}]*var\(--ui-sage\)[^}]*var\(--ui-sage-soft\)/);
  assert.match(theme, /#view-hr-performance \.performance-kpis article:nth-child\(3n\) \{[^}]*#c49842[^}]*var\(--ui-gold-soft\)/);
  assert.match(theme, /#view-hr-performance \.panel \{\s*transition: none;/);
});

test('dashboard switch stays role-limited through navigation, sign-out, and role changes', async () => {
  const browser = createBrowser();
  browser.loadDashboard();
  const { context, document } = browser;
  const control = document.getElementById('dashboard-mode-switch');
  const routes = [];
  const routeFunction = context.go;
  context.go = (route) => routes.push(route);

  for (const role of ['USER', 'OFFICER', 'HEAD', 'HR', 'ADMIN']) {
    routes.length = 0;
    browser.evaluate(
      `session = { role: '${role}', email: 'test@example.invalid', perms: [] }; dashboardMode = 'personal'; initializeLandingWelcome();`
    );
    document.getElementById('landing-welcome-slot').hidden = false;
    const authorized = ['HR', 'ADMIN'].includes(role);
    assert.equal(control.hidden, !authorized, role);
    assert.equal(control.disabled, !authorized, role);
    assert.equal(control.tabIndex, authorized ? 0 : -1, role);
    if (authorized) {
      assert.equal(
        control.textContent,
        role === 'HR' ? 'Switch to HR Overview' : 'Switch to Admin View'
      );
      for (let repeat = 0; repeat < 3; repeat++)
        context.updateDashboardModeSwitch();
      await control.click();
      assert.equal(browser.evaluate('dashboardMode'), 'work', role);
      assert.equal(control.textContent, 'Switch to My Dashboard', role);
      await control.click();
      assert.equal(browser.evaluate('dashboardMode'), 'personal', role);
      assert.equal(routes.length, 2, role);
    } else {
      for (let repeat = 0; repeat < 3; repeat++)
        context.updateDashboardModeSwitch();
      await control.click();
      assert.equal(browser.evaluate('dashboardMode'), 'personal', role);
      assert.equal(routes.length, 0, role);
    }
  }

  browser.evaluate(
    "session = { role: 'ADMIN', email: 'admin@example.invalid', perms: [] }; dashboardMode = 'work'; updateDashboardModeSwitch()"
  );
  context.showLogin();
  assert.equal(control.hidden, true);
  assert.equal(control.disabled, true);
  assert.equal(control.tabIndex, -1);

  browser.evaluate(
    "session = { role: 'USER', email: 'user@example.invalid', perms: [] }; initializeLandingWelcome()"
  );
  assert.equal(control.hidden, true);
  assert.equal(control.disabled, true);
  browser.evaluate("session.role = 'ADMIN'; updateDashboardModeSwitch()");
  assert.equal(control.hidden, false);
  browser.evaluate("session.role = 'HEAD'; updateDashboardModeSwitch()");
  assert.equal(control.hidden, true);
  assert.equal(control.disabled, true);
  context.go = routeFunction;
  routeFunction(['hr-performance', 'HR Performance', 'admin.manage']);
  assert.equal(document.getElementById('view-hr-performance').hidden, true);
});

test('setup ADMIN gets an empty personal view and the work-view switch without self-data calls', async () => {
  const browser = createBrowser();
  browser.loadDashboard();
  const calls = [];
  browser.context.fetch = async (url) => {
    const method = decodeURIComponent(new URL(url).pathname.split('/').pop());
    calls.push(method);
    return {
      ok: true,
      json: async () =>
        method === 'getSession'
          ? {
              role: 'ADMIN', email: 'setup@example.invalid',
              full_name: 'Setup Admin', employee_id: null,
              perms: ['employee.self', 'admin.manage']
            }
          : {}
    };
  };
  await browser.context.initializeDashboard();
  const { document } = browser;
  assert.equal(document.getElementById('view-employee-dashboard').hidden, false);
  assert.equal(document.getElementById('employee-greeting').textContent, 'Hello, Setup!');
  assert.equal(document.getElementById('dashboard-mode-switch').textContent, 'Switch to Admin View');
  assert.equal(document.getElementById('employee-attendance-date').disabled, true);
  assert.equal(document.getElementById('employee-profile-visibility').disabled, true);
  assert.equal(document.getElementById('employee-profile-expanded').hidden, true);
  assert.equal(document.getElementById('employee-leave-balances').textContent, '');
  assert.equal(calls.some((method) => method.startsWith('getMy')), false);
});

test('late HR and ADMIN work-view responses are ignored after returning to personal mode', async () => {
  const kpiKeys = [
    'headcount', 'active', 'inactive', 'newHires', 'resigned',
    'avgTenureYears', 'companies', 'departments', 'locations'
  ];
  const chartKeys = [
    'company', 'department', 'location', 'status', 'gender', 'age',
    'education', 'rank', 'functionType', 'tenure', 'hiringTrend'
  ];
  for (const role of ['HR', 'ADMIN']) {
    const browser = createBrowser();
    browser.loadDashboard();
    let resolveWork;
    browser.context.fetch = async (url) => {
      const method = decodeURIComponent(new URL(url).pathname.split('/').pop());
      if (method === (role === 'HR' ? 'getDashboard' : 'getHrPerformance'))
        return new Promise((resolve) => {
          resolveWork = resolve;
        });
      const result =
        method === 'getSession'
          ? {
              role, email: `${role.toLowerCase()}@example.invalid`,
              full_name: 'Test Person', employee_id: role === 'HR' ? '00123456' : null,
              perms: role === 'HR' ? ['employee.self', 'dash.view'] : ['employee.self', 'admin.manage']
            }
          : method === 'getMyEmployeeProfile'
            ? { employee: { first_name: 'Test', last_name: 'Person' }, fields: [], directManager: '' }
            : method === 'getMyDailyAttendance'
              ? { times: {} }
              : method === 'getMyLeaveBalances'
                ? { balances: {} }
                : method === 'getMyReturnableAssets'
                  ? []
                  : method === 'getFilterOptions'
                    ? { company: [], department: [], location: [], status: [], rank: [], function_type: [] }
                    : {};
      return { ok: true, json: async () => result };
    };
    await browser.context.initializeDashboard();
    await new Promise(setImmediate);
    const control = browser.document.getElementById('dashboard-mode-switch');
    await control.click();
    await new Promise(setImmediate);
    assert.equal(typeof resolveWork, 'function', `${role} work request started`);
    const target = browser.document.getElementById(
      role === 'HR' ? 'k_headcount' : 'performance-kpis'
    );
    const before = role === 'HR' ? target.textContent : target.childElementCount;
    await control.click();
    resolveWork({
      ok: true,
      json: async () =>
        role === 'HR'
          ? {
              kpis: Object.fromEntries(kpiKeys.map((key) => [key, 1])),
              charts: Object.fromEntries(chartKeys.map((key) => [key, []])),
              observations: [], asOf: '2026-12-07', from: '2026-01-01',
              quality: { overallPct: null, lowestFields: [] }
            }
          : {
              from: '2026-12-01', to: '2026-12-07', accounts: [],
              summary: {
                forms: 1, incidentsReviewed: 0, totalBacklog: 0,
                waiting: 0, unassignedBacklog: 0, medianMs: null
              },
              comparison: [], tasks: [], incidentAssignments: [], trend: []
            }
    });
    await new Promise(setImmediate);
    assert.equal(
      role === 'HR' ? target.textContent : target.childElementCount,
      before,
      `${role} hidden work view was not repainted`
    );
  }
});

test('employee profile eye masks rendered values and restores canonical fields without a request', async () => {
  const browser = createBrowser();
  browser.loadDashboard();
  browser.evaluate(
    "session = { email: 'employee@example.com', role: 'USER', employee_id: '00123456', perms: ['employee.self', 'forms.self'] }; document.getElementById('view-employee-dashboard').hidden = false"
  );
  let calls = 0;
  browser.context.fetch = async (url) => {
    calls++;
    const method = decodeURIComponent(new URL(url).pathname.split('/').pop());
    const result =
      method === 'getMyEmployeeProfile'
        ? {
            employee: {
              name: 'Person, Test', first_name: 'Test', last_name: 'Person',
              emp_no: '00123456', personal_email: 'test@example.invalid',
              contact_no: '555-1234', birthday: '1990-01-02', status: 'Regular',
              siblings: JSON.stringify([{ name: 'Private Relative', address: 'Private Address', contact: '555-9999', occupation: 'Private Job' }]),
              children: JSON.stringify([{ name: 'Private Child', address: 'Child Address', age: '10', contact: '555-8888' }]),
              orgs: JSON.stringify([{ org: 'Private Organization', position: 'Member', year: '2020' }]),
              long_text: 'A private multiline field that must stay hidden in the expanded profile.'
            },
            fields: [
              { key: 'first_name', label: 'First Name', type: 'text' },
              { key: 'siblings', label: 'Siblings', type: 'json' },
              { key: 'children', label: 'Children', type: 'json' },
              { key: 'orgs', label: 'Organizations', type: 'json' },
              { key: 'long_text', label: 'Long Text', type: 'text' }
            ],
            directManager: ''
          }
        : method === 'getMyDailyAttendance'
          ? { times: {} }
          : method === 'getMyLeaveBalances'
            ? { balances: {} }
            : [];
    return { ok: true, json: async () => result };
  };
  await browser.context.VIEWS['employee-dashboard']();
  const { document } = browser;
  const eye = document.getElementById('employee-profile-visibility');
  assert.equal(Boolean(eye.querySelector('.profile-eye-off-icon')), false);
  const eyeShape = eye.querySelector('.profile-eye-icon').querySelector('path');
  const maskedModeIcon = eyeShape.getAttribute('d');
  const summaryValues = () =>
    Array.from(document.getElementById('employee-profile-summary').querySelectorAll('dd'), (value) => value.textContent);
  assert.deepEqual(summaryValues(), ['***', '***', '***', '***', '***', '***']);
  assert.deepEqual(
    Array.from(document.getElementById('employee-profile-summary').querySelectorAll('dt'), (label) => label.textContent),
    ['Name', 'EmployeeID', 'Primary Email', 'Mobile Number', 'Birthday', 'Employment Status']
  );
  assert.equal(eye.getAttribute('aria-pressed'), 'false');

  const expanded = document.getElementById('employee-profile-expanded');
  const disclosureLabel = expanded.querySelector(
    '.employee-profile-disclosure-label'
  );
  expanded.open = true;
  await expanded.trigger('toggle');
  assert.equal(disclosureLabel.textContent, 'Hide Full Profile');
  const renderedDetails = document.getElementById('employee-profile-details');
  assert.deepEqual(Array.from(renderedDetails.querySelectorAll('input'), (field) => field.value), ['***']);
  assert.deepEqual(Array.from(renderedDetails.querySelectorAll('textarea'), (field) => field.value), ['***']);
  assert.deepEqual(
    Array.from(renderedDetails.querySelectorAll('td'), (cell) => cell.textContent),
    Array(11).fill('***')
  );
  assert.deepEqual(
    Array.from(renderedDetails.querySelectorAll('.report-detail-rows'), (rows) =>
      rows.querySelector('h3').textContent
    ),
    ['No. Of Siblings: ***', 'No. Of Children: ***', 'No. Of Memberships: ***']
  );

  await eye.click();
  assert.equal(eye.getAttribute('aria-pressed'), 'true');
  assert.equal(eye.getAttribute('aria-label'), 'Hide profile information');
  assert.notEqual(eyeShape.getAttribute('d'), maskedModeIcon);
  const revealedModeIcon = eyeShape.getAttribute('d');
  assert.deepEqual(summaryValues(), [
    'Person, Test', '00123456', 'test@example.invalid', '555-1234', '01/02/1990', 'Regular'
  ]);
  assert.deepEqual(Array.from(renderedDetails.querySelectorAll('input'), (field) => field.value), ['Test']);
  assert.deepEqual(Array.from(renderedDetails.querySelectorAll('textarea'), (field) => field.value), ['A private multiline field that must stay hidden in the expanded profile.']);
  assert.deepEqual(
    Array.from(renderedDetails.querySelectorAll('td'), (cell) => cell.textContent),
    [
      'Private Relative', 'Private Address', '555-9999', 'Private Job',
      'Private Child', 'Child Address', '10', '555-8888',
      'Private Organization', 'Member', '2020'
    ]
  );

  expanded.open = false;
  await expanded.trigger('toggle');
  assert.equal(disclosureLabel.textContent, 'View Full Profile');
  expanded.open = true;
  await expanded.trigger('toggle');
  assert.equal(disclosureLabel.textContent, 'Hide Full Profile');
  assert.deepEqual(
    Array.from(renderedDetails.querySelectorAll('td'), (cell) => cell.textContent),
    [
      'Private Relative', 'Private Address', '555-9999', 'Private Job',
      'Private Child', 'Child Address', '10', '555-8888',
      'Private Organization', 'Member', '2020'
    ]
  );

  const requestCount = calls;
  await eye.click();
  assert.equal(eye.getAttribute('aria-pressed'), 'false');
  assert.equal(eye.getAttribute('aria-label'), 'Show profile information');
  assert.equal(eyeShape.getAttribute('d'), maskedModeIcon);
  assert.deepEqual(summaryValues(), ['***', '***', '***', '***', '***', '***']);
  assert.deepEqual(Array.from(renderedDetails.querySelectorAll('input'), (field) => field.value), ['***']);
  assert.deepEqual(Array.from(renderedDetails.querySelectorAll('textarea'), (field) => field.value), ['***']);
  assert.deepEqual(
    Array.from(renderedDetails.querySelectorAll('td'), (cell) => cell.textContent),
    Array(11).fill('***')
  );
  assert.deepEqual(
    Array.from(renderedDetails.querySelectorAll('.report-detail-rows'), (rows) =>
      rows.querySelector('h3').textContent
    ),
    ['No. Of Siblings: ***', 'No. Of Children: ***', 'No. Of Memberships: ***']
  );
  assert.equal(expanded.open, true);
  assert.equal(calls, requestCount);

  await eye.click();
  assert.equal(eye.getAttribute('aria-pressed'), 'true');
  assert.equal(eyeShape.getAttribute('d'), revealedModeIcon);
  browser.evaluate("go(['other-page', 'Other Page'])");
  assert.equal(eye.getAttribute('aria-pressed'), 'false');
  assert.equal(eyeShape.getAttribute('d'), maskedModeIcon);
  assert.deepEqual(summaryValues(), ['***', '***', '***', '***', '***', '***']);
  browser.evaluate("go(['employee-dashboard', 'Dashboard', 'employee.self'])");
  await new Promise(setImmediate);
  assert.equal(eye.getAttribute('aria-pressed'), 'false');
  assert.deepEqual(summaryValues(), ['***', '***', '***', '***', '***', '***']);
});

test('Assets page has four summary columns, keyboard row activation, and approved form viewing', async () => {
  const browser = createBrowser();
  browser.loadDashboard();
  const { document, context } = browser;
  document.getElementById('view-assets').hidden = false;
  const fs = require('node:fs');
  const path = require('node:path');
  const markup = fs.readFileSync(
    path.join(__dirname, '../public/views/Assets.html'),
    'utf8'
  );
  let requestedDetail = false;
  let viewedForm;
  context.showSubmittedFormContents = async (form) => {
    viewedForm = form;
  };
  context.fetch = async (url) => {
    const method = url.split('/').pop();
    const result =
      method === 'listEmployeeAssets'
        ? [
            {
              no: 7,
              recordId: 'EMP-000007',
              name: 'Archived Employee',
              employeeId: '00123456',
              assetCount: 4
            }
          ]
        : {
            employee: {
              no: 7,
              recordId: 'EMP-000007',
              name: 'Archived Employee',
              employeeId: '00123456',
              archived: true
            },
            currentCount: 4,
            currentAssets: [
              {
                formId: '15',
                controlNo: 'NAC-2026-000015',
                particulars: 'Laptop',
                quantity: 4,
                tagNumber: '0000001',
                dateIssued: '2026-11-01',
                dateReturned: '',
                remarks: 'Issued'
              }
            ],
            returnedAssets: [],
            forms: [
              {
                id: 15,
                control_no: 'NAC-2026-000015',
                template_key: 'nexus-accountability',
                status: 'APPROVED',
                review_stage: 'HR',
                form_data: {}
              }
            ]
          };
    if (method === 'getEmployeeAssets') requestedDetail = true;
    return { ok: true, json: async () => result };
  };

  await context.VIEWS.assets();
  const headers = document
    .getElementById('view-assets')
    .querySelector('thead')
    .querySelectorAll('th');
  assert.equal(headers.length, 4);
  for (const label of ['No.', 'Name of Employee', 'EmployeeID', 'No. of Assets'])
    assert.ok(markup.includes(`>${label}</th>`), label);
  const row = document.getElementById('assets-summary-body').children[0];
  assert.equal(row.getAttribute('role'), 'button');
  await row.trigger('keydown', { key: 'Enter' });
  assert.equal(requestedDetail, true);
  assert.equal(document.getElementById('assets-detail-dialog').open, true);
  assert.match(
    document.getElementById('assets-detail-identity').textContent,
    /Archived/
  );
  const view = document
    .getElementById('assets-current-body')
    .querySelector('button');
  assert.match(
    document.getElementById('assets-current-body').textContent,
    /NAC-2026-000015/
  );
  await view.click();
  assert.equal(viewedForm.id, 15);
  assert.equal(document.getElementById('assets-detail-dialog').open, false);
});

test('Overtime form recalculates a read-only total on open and includes it when saving an edit', async () => {
  const browser = createBrowser();
  browser.loadDashboard();
  const { document, context } = browser;
  browser.evaluate(
    "session = { role: 'USER', email: 'user@example.invalid', full_name: 'User', perms: ['forms.self'] }; employeeProfile = { name: 'User', emp_no: '00123456', department: 'Operations' }; assignedFormReviewer = null"
  );
  context.fetch = async (url, options = {}) => {
    const method = url.split('/').pop();
    if (method === 'updateMyForm') submitted = JSON.parse(options.body).args[2];
    return {
      ok: true,
      json: async () => ({ signature: null, forms: [] })
    };
  };
  let submitted;
  context.FormData = class {
    constructor(form) {
      this.values = new Map(
        form.elements
          .filter((input) => input.name && !input.disabled)
          .map((input) => [input.name, input.value])
      );
    }
    get(name) {
      return this.values.get(name) ?? null;
    }
  };
  browser.evaluate(
    "templateSignaturePad.hasSignature = () => true; templateSignaturePad.toDataURL = () => 'data:image/png;base64,iVBORw0KGgo='"
  );
  context.appConfirm = async (message, options) => {
    assert.equal(message, '');
    assert.equal(options.title, 'SAVE these changes?');
    assert.equal(options.confirmText, 'Yes');
    assert.equal(options.cancelText, 'No');
    return true;
  };
  const template = context.FORM_TEMPLATES.find(
    (item) => item.key === 'ot-slip'
  );
  context.openTemplateForm(template, {
    id: 44,
    template_key: 'ot-slip',
    form_data: {
      timeFrom: '17:00',
      timeTo: '18:00',
      overtimeHours: 99
    }
  });

  const form = document.getElementById('user-template-form');
  const hours = form.elements.overtimeHours;
  const timeFrom = form.elements.timeFrom;
  const timeTo = form.elements.timeTo;
  browser.installDateTimeInputs();
  const visibleTime = (source) =>
    source.parentElement.querySelector('input[type="text"]');
  const chooseTime = (source) =>
    source.parentElement.querySelector('.date-time-entry-picker');
  assert.equal(hours.readOnly, true);
  assert.equal(hours.disabled, false);
  assert.equal(hours.value, '1 hour 0 mins');
  assert.equal(visibleTime(timeFrom).value, '5:00 PM');
  assert.equal(visibleTime(timeTo).value, '6:00 PM');

  visibleTime(timeTo).value = '7:15 PM';
  await visibleTime(timeTo).trigger('input');
  assert.equal(timeTo.value, '19:15');
  assert.equal(hours.value, '2 hours 15 mins');
  visibleTime(timeFrom).value = '6:00 PM';
  await visibleTime(timeFrom).trigger('input');
  assert.equal(timeFrom.value, '18:00');
  assert.equal(hours.value, '1 hour 15 mins');

  visibleTime(timeFrom).value = '';
  await visibleTime(timeFrom).trigger('input');
  assert.equal(timeFrom.value, '');
  assert.equal(hours.value, 'Invalid');
  visibleTime(timeFrom).value = '5:00 PM';
  await visibleTime(timeFrom).trigger('input');
  assert.equal(hours.value, '2 hours 15 mins');

  visibleTime(timeTo).value = '7:30 PM';
  await visibleTime(timeTo).trigger('change');
  assert.equal(hours.value, '2 hours 30 mins');
  visibleTime(timeTo).value = 'not a time';
  await visibleTime(timeTo).trigger('change');
  assert.equal(timeTo.value, '');
  assert.equal(hours.value, 'Invalid');

  visibleTime(timeTo).value = '7:15 PM';
  await visibleTime(timeTo).trigger('input');
  assert.equal(hours.value, '2 hours 15 mins');
  let pickerOpens = 0;
  timeTo.showPicker = () => pickerOpens++;
  await chooseTime(timeTo).click();
  assert.equal(pickerOpens, 1);
  timeTo.value = '19:31';
  await timeTo.trigger('input');
  await timeTo.trigger('change');
  assert.equal(visibleTime(timeTo).value, '7:31 PM');
  assert.equal(hours.value, '2 hours 31 mins');

  visibleTime(timeTo).value = '7:10 PM';
  await visibleTime(timeTo).trigger('input');
  assert.equal(hours.value, '2 hours 10 mins');
  visibleTime(timeFrom).value = '6:31 PM';
  await visibleTime(timeFrom).trigger('input');
  visibleTime(timeTo).value = '11:45 PM';
  await visibleTime(timeTo).trigger('input');
  assert.equal(hours.value, '5 hours 14 mins');
  visibleTime(timeFrom).value = '6:17 PM';
  await visibleTime(timeFrom).trigger('input');
  assert.equal(hours.value, '5 hours 28 mins');
  form.elements.overtimeDate.value = '2026-10-19';
  form.elements.regularShiftTime.value = '8:00 AM - 5:00 PM';
  form.elements.reason.value = 'Prepare the payroll release';

  await context.submitTemplateForm({ preventDefault() {} });
  assert.equal(submitted.overtimeHours, 328 / 60);
});

test('overtime duration display preserves every whole minute and saved document output', () => {
  const browser = formInteractionBrowser();
  for (let minutes = 1; minutes < 1440; minutes++) {
    const hours = Math.floor(minutes / 60);
    const mins = minutes % 60;
    assert.equal(
      browser.context.formatOvertimeHours(minutes / 60),
      `${hours} ${hours === 1 ? 'hour' : 'hours'} ${mins} ${mins === 1 ? 'min' : 'mins'}`
    );
  }
  const data = { overtimeHours: 328 / 60 };
  const sheet = browser.context.buildGenericFormSheet(
    data,
    { status: 'PENDING', submittedAt: '2026-12-11' },
    browser.context.formTemplate('ot-slip')
  );
  assert.match(sheet.textContent, /OVERTIME HOURS5 hours 28 mins/);
  assert.equal(
    data.overtimeHours,
    328 / 60,
    'formatting does not change saved data'
  );
});

test('Overtime Hours hides native number spinners only on its read-only field', () => {
  const styles = require('node:fs').readFileSync(
    'public/css/Styles.css',
    'utf8'
  );

  assert.match(
    styles,
    /#user-template-fields input\[name='overtimeHours'\]\[readonly\] \{\s*appearance: textfield;\s*-moz-appearance: textfield;/
  );
  assert.match(
    styles,
    /#user-template-fields input\[name='overtimeHours'\]\[readonly\]::\-webkit-inner-spin-button,[\s\S]*?#user-template-fields input\[name='overtimeHours'\]\[readonly\]::\-webkit-outer-spin-button \{\s*-webkit-appearance: none;\s*margin: 0;/
  );
});

test('Leave Application asks before submitting and No preserves the draft and selected values', async () => {
  const browser = createBrowser();
  browser.loadDashboard();
  browser.enableDocumentEvents();
  installFormData(browser);
  const { context, document } = browser;
  browser.evaluate(
    "session = { role: 'USER', email: 'user@example.invalid', full_name: 'User', perms: ['forms.self'] }; employeeProfile = { name: 'User', emp_no: '00123456', position: 'Staff', department: 'Operations' }; leaveSignaturePad.hasSignature = () => true; leaveSignaturePad.toDataURL = () => 'saved-signature'"
  );
  const writes = [];
  context.fetch = async (url) => {
    const method = url.split('/').at(-1);
    if (method === 'submitLeaveForm' || method === 'updateMyForm')
      writes.push(method);
    return {
      ok: true,
      json: async () =>
        method === 'getMySavedSignature'
          ? { signature: null }
          : { year: 2026, balances: {} }
    };
  };
  context.openLeaveForm();
  const form = document.getElementById('leave-form');
  form.elements.leaveType.value = 'Vacation Leave (VL)';
  form.elements.reason.value = 'Attend a family appointment.';
  form.elements.confirmation.checked = true;
  const payChoices = form.querySelectorAll('[name="payType"]');
  payChoices[0].checked = true;
  const duration = document
    .getElementById('leave-duration-rows')
    .querySelectorAll('[data-duration-field]');
  duration.find((input) => input.dataset.durationField === 'dateFrom').value =
    '2026-12-14';
  duration.find((input) => input.dataset.durationField === 'dateTo').value =
    '2026-12-14';
  duration.find((input) => input.dataset.durationField === 'days').value = '1';

  const pending = form.trigger('submit');
  const confirmation = document.querySelector('.app-confirm-dialog');
  assert.equal(
    confirmation.querySelector('#app-confirm-title').textContent,
    'SUBMIT this request?'
  );
  assert.equal(
    confirmation.querySelector('.app-confirm-accept').textContent,
    'Yes'
  );
  assert.equal(
    confirmation.querySelector('.app-confirm-cancel').textContent,
    'No'
  );
  assert.equal(
    document.activeElement,
    confirmation.querySelector('.app-confirm-cancel')
  );
  assert.deepEqual(writes, []);
  await confirmation.querySelector('.app-confirm-cancel').click();
  await pending;

  assert.equal(document.getElementById('leave-form-dialog').open, true);
  assert.equal(form.elements.leaveType.value, 'Vacation Leave (VL)');
  assert.equal(form.elements.reason.value, 'Attend a family appointment.');
  assert.equal(form.elements.confirmation.checked, true);
  assert.equal(payChoices[0].checked, true);
  assert.equal(browser.evaluate('formBeingEdited'), null);
  assert.deepEqual(writes, []);
});

test('every generic pending edit shares confirmation and Escape preserves its draft', async () => {
  const browser = createBrowser();
  browser.loadDashboard();
  browser.enableDocumentEvents();
  installFormData(browser);
  const { context, document } = browser;
  browser.evaluate(
    "session = { role: 'USER', email: 'user@example.invalid', full_name: 'User', perms: ['forms.self'] }; employeeProfile = { name: 'User', emp_no: '00123456', position: 'Staff', department: 'Operations' }; templateSignaturePad.hasSignature = () => true; templateSignaturePad.toDataURL = () => 'saved-signature'"
  );
  const writes = [];
  context.fetch = async (url) => {
    const method = url.split('/').at(-1);
    if (method === 'submitUserForm' || method === 'updateMyForm')
      writes.push(method);
    return {
      ok: true,
      json: async () =>
        method === 'getMySavedSignature'
          ? { signature: null }
          : method === 'listMyForms'
            ? { forms: [] }
            : { conflictIndexes: [] }
    };
  };

  const templates = context.FORM_TEMPLATES.filter(
    (template) => template.key !== 'leave-2026'
  );
  for (const [index, template] of templates.entries()) {
    const existing = {
      id: 400 + index,
      template_key: template.key,
      form_data: {}
    };
    context.openTemplateForm(template, existing);
    const form = document.getElementById('user-template-form');
    for (const field of template.fields) {
      const input = form.elements[field.name];
      if (!input) continue;
      if (field.type === 'checkbox') input.checked = true;
      else if (field.type === 'date') input.value = '2026-12-11';
      else if (field.type === 'time') input.value = '17:00';
      else if (field.type === 'datetime-local')
        input.value = '2026-12-11T17:00';
      else if (field.type === 'number') input.value = String(field.min || 1);
      else
        input.value = field.explanation
          ? 'This is a sufficiently detailed reason.'
          : 'Saved test value';
    }
    if (template.key === 'ot-slip') form.elements.timeTo.value = '18:00';
    form.elements.confirmation.checked = true;
    form.querySelectorAll('[data-time-records]').forEach((editor) => {
      editor.checkAssetTagsNow = async () => true;
      editor.setAssetTagSubmitBusy = () => {};
    });
    const returns = form.querySelector('[data-asset-selection]');
    if (returns) {
      returns.assetSelectionReady = () => true;
      returns.getAssetSelection = () => [
        { formId: 1, rowIndex: 0, returnRemarks: '' }
      ];
    }

    const pending = form.trigger('submit');
    await new Promise((resolve) => setImmediate(resolve));
    const confirmation = document.querySelector('.app-confirm-dialog');
    assert.ok(confirmation?.open, `${template.key}: confirmation opens`);
    assert.equal(
      confirmation.querySelector('#app-confirm-title').textContent,
      'SAVE these changes?',
      template.key
    );
    assert.equal(
      confirmation.querySelector('.app-confirm-accept').textContent,
      'Yes'
    );
    assert.equal(
      confirmation.querySelector('.app-confirm-cancel').textContent,
      'No'
    );
    assert.ok(
      document.activeElement ===
        confirmation.querySelector('.app-confirm-cancel')
    );
    assert.deepEqual(writes, [], template.key);
    await confirmation.trigger('cancel');
    await pending;
    assert.equal(document.getElementById('user-template-dialog').open, true);
    assert.equal(browser.evaluate('formBeingEdited.id'), existing.id);
    assert.equal(form.elements.confirmation.checked, true);
    assert.deepEqual(writes, [], template.key);
    await document.getElementById('user-template-cancel').click();
  }
});

test('submit and save wait for Yes, reject duplicates, retain failed drafts, and clean up after retry', async () => {
  for (const leave of [true, false]) {
    for (const isEdit of [false, true]) {
      const browser = formInteractionBrowser();
      const { context, document } = browser;
      const existing = isEdit
        ? {
            id: 45,
            template_key: leave ? 'leave-2026' : 'authority-to-deduct',
            form_data: {}
          }
        : null;
      if (leave) context.openLeaveForm(existing);
      else
        context.openTemplateForm(
          context.formTemplate('authority-to-deduct'),
          existing
        );
      const form = document.getElementById(
        leave ? 'leave-form' : 'user-template-form'
      );
      const dialog = document.getElementById(
        leave ? 'leave-form-dialog' : 'user-template-dialog'
      );
      const field = leave ? form.elements.reason : form.elements.particulars;
      field.value = 'Keep this written work after a failed save.';
      await field.trigger('input');
      form.elements.confirmation.checked = true;
      if (leave) form.elements.leaveType.value = 'Vacation Leave (VL)';
      const padName = leave ? 'leaveSignaturePad' : 'templateSignaturePad';
      browser.evaluate(
        `${padName}.toDataURL = () => 'data:image/png;base64,signed'`
      );
      await document
        .getElementById(
          leave ? 'leave-signature-pad' : 'template-signature-pad'
        )
        .trigger('pointerdown', { pointerId: 1, clientX: 10, clientY: 10 });
      assert.ok(browser.evaluate(`${padName}.hasSignature()`));

      const writes = [];
      let releaseRequest;
      context.fetch = async (url, options = {}) => {
        const method = url.split('/').at(-1);
        if (
          ['submitLeaveForm', 'submitUserForm', 'updateMyForm'].includes(method)
        ) {
          writes.push({ method, args: JSON.parse(options.body).args });
          return new Promise((resolve) => {
            releaseRequest = resolve;
          });
        }
        return {
          ok: true,
          json: async () => ({ forms: [], signature: null, balances: {} })
        };
      };
      let confirmations = 0;
      const realConfirm = context.appConfirm;
      context.appConfirm = (...args) => {
        confirmations++;
        return realConfirm(...args);
      };
      const submit = form.querySelector('[type="submit"]');
      const pending = form.trigger('submit');
      const confirmation = assertFormConfirmation(
        browser,
        isEdit ? 'SAVE these changes?' : 'SUBMIT this request?'
      );
      await form.trigger('submit');
      assert.equal(confirmations, 1);
      assert.equal(writes.length, 0);
      assert.equal(submit.disabled, true);
      await confirmation.trigger('cancel');
      await pending;
      assert.equal(submit.disabled, false);
      assert.equal(field.value, 'Keep this written work after a failed save.');
      assert.equal(form.elements.confirmation.checked, true);
      assert.equal(
        browser.evaluate('formBeingEdited?.id ?? null'),
        existing?.id ?? null
      );
      assert.ok(browser.evaluate(`${padName}.hasSignature()`));

      const saving = form.trigger('submit');
      assertFormConfirmation(
        browser,
        isEdit ? 'SAVE these changes?' : 'SUBMIT this request?'
      );
      await confirmation.querySelector('.app-confirm-accept').click();
      await settleFormEvents();
      assert.equal(writes.length, 1);
      assert.equal(
        writes[0].method,
        isEdit ? 'updateMyForm' : leave ? 'submitLeaveForm' : 'submitUserForm'
      );
      await form.trigger('submit');
      assert.equal(writes.length, 1);
      await dialog.trigger('cancel');
      assert.ok(dialog.open, 'cannot discard while the request is in flight');
      releaseRequest({
        ok: false,
        status: 409,
        json: async () => ({ error: 'Synthetic save failure.' })
      });
      await saving;
      assert.ok(dialog.open);
      assert.equal(submit.disabled, false);
      assert.equal(field.value, 'Keep this written work after a failed save.');
      assert.equal(form.elements.confirmation.checked, true);
      assert.equal(
        browser.evaluate('formBeingEdited?.id ?? null'),
        existing?.id ?? null
      );
      assert.ok(browser.evaluate(`${padName}.hasSignature()`));

      const retry = form.trigger('submit');
      assertFormConfirmation(
        browser,
        isEdit ? 'SAVE these changes?' : 'SUBMIT this request?'
      );
      await confirmation.querySelector('.app-confirm-accept').click();
      await settleFormEvents();
      releaseRequest({ ok: true, json: async () => ({ status: 'PENDING' }) });
      await retry;
      assert.equal(writes.length, 2);
      assert.equal(confirmations, 3, 'successful save has no discard prompt');
      assert.equal(dialog.open, false);
      assert.equal(browser.evaluate('formBeingEdited'), null);
      assert.equal(browser.evaluate(`${padName}.hasSignature()`), false);
      if (leave) context.openLeaveForm();
      else
        context.openTemplateForm(context.formTemplate('authority-to-deduct'));
      await settleFormEvents();
      await document
        .getElementById(leave ? 'uf_cancel_leave' : 'user-template-cancel')
        .click();
      assert.equal(dialog.open, false, 'reopening starts clean');
      assert.equal(confirmations, 3);
    }
  }
});

test('all five editable form dialogs guard X and Escape, preserve No, and clean up once after Yes', async () => {
  for (const kind of ['leave', 'template', 'head', 'hr', 'rejection']) {
    const browser = formInteractionBrowser();
    const { context, document } = browser;
    const saved = {
      id: 45,
      control_no: 'TEST-45',
      template_key: 'authority-to-deduct',
      form_data: {}
    };
    const ids = {
      leave: ['leave-form-dialog', 'uf_cancel_leave'],
      template: ['user-template-dialog', 'user-template-cancel'],
      head: ['head-signature-dialog', 'head-signature-cancel'],
      hr: ['hr-signature-dialog', 'hr-signature-cancel'],
      rejection: ['form-rejection-dialog', 'form-rejection-cancel']
    }[kind];
    const open = () => {
      if (kind === 'leave') context.openLeaveForm();
      if (kind === 'template')
        context.openTemplateForm(
          context.formTemplate('authority-to-deduct'),
          saved
        );
      if (kind === 'head') context.openHeadSignature(saved);
      if (kind === 'hr') context.openHrSignature(saved);
      if (kind === 'rejection') context.openFormRejection(saved);
    };
    open();
    await settleFormEvents();
    const dialog = document.getElementById(ids[0]);
    const close = document.getElementById(ids[1]);
    await close.click();
    assert.equal(dialog.open, false, `${kind}: untouched form closes`);
    open();
    await settleFormEvents();
    let closed = 0;
    dialog.addEventListener('close', () => {
      closed++;
    });
    if (kind === 'head' || kind === 'hr') {
      await document
        .getElementById(`${kind}-signature-pad`)
        .trigger('pointerdown', {
          pointerId: 1,
          clientX: 10,
          clientY: 10
        });
    } else {
      const field =
        kind === 'leave'
          ? document.getElementById('leave-form').elements.reason
          : kind === 'template'
            ? document.getElementById('user-template-form').elements.particulars
            : document.getElementById('form-rejection-reason');
      field.value = 'Keep my draft.';
      await field.trigger('input');
    }
    const pending = close.click();
    const confirmation = assertFormConfirmation(
      browser,
      'Discard unsaved work?'
    );
    assert.equal(
      confirmation.querySelector('.app-confirm-message').textContent,
      'Are you sure? You have unsaved written work.'
    );
    const duplicate = close.click();
    await confirmation.querySelector('.app-confirm-cancel').click();
    await Promise.all([pending, duplicate]);
    assert.ok(dialog.open);
    assert.equal(closed, 0);
    await dialog.trigger('cancel');
    assertFormConfirmation(browser, 'Discard unsaved work?');
    await confirmation.trigger('cancel');
    await settleFormEvents();
    assert.ok(dialog.open, 'Escape on confirmation preserves draft');
    await dialog.trigger('cancel');
    assertFormConfirmation(browser, 'Discard unsaved work?');
    await confirmation.querySelector('.app-confirm-accept').click();
    await settleFormEvents();
    assert.equal(dialog.open, false);
    assert.equal(closed, 1);
    open();
    await settleFormEvents();
    await close.click();
    assert.equal(
      dialog.open,
      false,
      `${kind}: confirmed discard resets dirtiness`
    );
    assert.equal(closed, 2);
  }
});

test('outside clicks silently protect dirty forms, retain validation feedback, and preserve clean and never behavior', async () => {
  const browser = formInteractionBrowser();
  const { context, document } = browser;
  context.openTemplateForm(context.formTemplate('authority-to-deduct'));
  const dialog = document.getElementById('user-template-dialog');
  const field =
    document.getElementById('user-template-form').elements.particulars;
  const outsideClick = async () => {
    await dialog.trigger('pointerdown', { clientX: -10, clientY: -10 });
    await dialog.trigger('click', { clientX: -10, clientY: -10 });
    await settleFormEvents();
  };
  let confirmations = 0,
    errors = 0,
    cleared = 0,
    closeClicks = 0;
  context.appConfirm = async () => {
    confirmations++;
    return false;
  };
  context.AppErrors.show = () => {
    errors++;
  };
  context.AppFeedback.clear = () => {
    cleared++;
  };
  const feedback = document.createElement('div');
  feedback.className = 'feedback-popup';
  feedback.textContent = 'Unrelated validation error';
  document.body.append(feedback);
  const close = document.getElementById('user-template-cancel');
  const realClose = close.onclick;
  close.onclick = () => {
    closeClicks++;
    return realClose();
  };
  field.value = 'Do not discard this draft.';
  await field.trigger('input');
  await outsideClick();
  assert.ok(dialog.open);
  assert.equal(field.value, 'Do not discard this draft.');
  assert.equal(confirmations, 0);
  assert.equal(errors, 0);
  assert.equal(cleared, 0);
  assert.equal(closeClicks, 0);
  context.AppOutsideDismiss.clearDirty(dialog);
  dialog.dataset.outsideDismiss = 'never';
  await outsideClick();
  assert.ok(dialog.open);
  assert.equal(closeClicks, 0);
  delete dialog.dataset.outsideDismiss;
  await outsideClick();
  assert.equal(dialog.open, false);
  assert.equal(closeClicks, 1);
});

test('keyboard row add and delete and actual signature changes count as unsaved work', async () => {
  const browser = formInteractionBrowser();
  const { context, document } = browser;
  let prompts = 0;
  context.appConfirm = async () => {
    prompts++;
    return false;
  };
  context.openLeaveForm();
  await document.getElementById('leave-add-duration').click();
  assert.equal(
    document.getElementById('leave-duration-rows').children.length,
    2
  );
  await document.getElementById('uf_cancel_leave').click();
  assert.equal(prompts, 1);
  context.AppOutsideDismiss.clearDirty(
    document.getElementById('leave-form-dialog')
  );
  await document.getElementById('leave-delete-duration').click();
  assert.equal(
    document.getElementById('leave-duration-rows').children.length,
    1
  );
  await document.getElementById('uf_cancel_leave').click();
  assert.equal(prompts, 2);
  document.getElementById('leave-form-dialog').close();

  context.openTemplateForm(context.formTemplate('time-in-out'));
  const editor = document.querySelector('[data-time-records]');
  const [add, remove] = editor.querySelectorAll('button');
  await add.click();
  assert.equal(editor.querySelector('tbody').rows.length, 2);
  await document.getElementById('user-template-cancel').click();
  assert.equal(prompts, 3);
  context.AppOutsideDismiss.clearDirty(
    document.getElementById('user-template-dialog')
  );
  await remove.click();
  assert.equal(editor.querySelector('tbody').rows.length, 1);
  await document.getElementById('user-template-cancel').click();
  assert.equal(prompts, 4);
  document.getElementById('user-template-dialog').close();

  context.openHeadSignature({
    id: 45,
    template_key: 'authority-to-deduct',
    form_data: {}
  });
  await document.getElementById('head-signature-clear').click();
  await document.getElementById('head-signature-cancel').click();
  assert.equal(prompts, 4, 'clearing a blank pad is not a change');
  context.openHeadSignature({
    id: 45,
    template_key: 'authority-to-deduct',
    form_data: {}
  });
  await document
    .getElementById('head-signature-pad')
    .trigger('pointerdown', { pointerId: 1, clientX: 10, clientY: 10 });
  context.AppOutsideDismiss.clearDirty(
    document.getElementById('head-signature-dialog')
  );
  await document.getElementById('head-signature-clear').click();
  await document.getElementById('head-signature-cancel').click();
  assert.equal(prompts, 5, 'clearing a signature is a change');
});

test('validation precedes confirmation, and loaded values and signatures stay clean until user changes', async () => {
  const browser = formInteractionBrowser();
  const { context, document } = browser;
  const images = [];
  context.Image = class {
    constructor() {
      this.naturalWidth = 560;
      this.naturalHeight = 130;
      images.push(this);
    }
    set src(value) {
      this.source = value;
    }
  };
  let prompts = 0;
  context.appConfirm = async () => {
    prompts++;
    return false;
  };
  for (const leave of [true, false]) {
    if (leave) context.openLeaveForm();
    else
      context.openTemplateForm(context.formTemplate('authority-to-deduct'), {
        id: 45,
        template_key: 'authority-to-deduct',
        form_data: { particulars: 'Loaded saved written work.', amount: '100' }
      });
    await settleFormEvents();
    const form = document.getElementById(
      leave ? 'leave-form' : 'user-template-form'
    );
    const field = leave ? form.elements.reason : form.elements.particulars;
    const pad = leave ? 'leaveSignaturePad' : 'templateSignaturePad';
    const close = document.getElementById(
      leave ? 'uf_cancel_leave' : 'user-template-cancel'
    );
    const dialog = document.getElementById(
      leave ? 'leave-form-dialog' : 'user-template-dialog'
    );
    const originalValidity = form.reportValidity;
    form.reportValidity = () => false;
    await form.trigger('submit');
    assert.equal(prompts, 0, 'native validation runs before confirmation');
    form.reportValidity = originalValidity;
    field.value = 'short';
    await form.trigger('submit');
    assert.equal(prompts, 0, 'explanation validation runs before confirmation');
    field.value = 'Loaded sufficient written work.';
    await form.trigger('submit');
    assert.equal(prompts, 0, 'missing signature prevents confirmation');
    const load = browser.evaluate(`${pad}.loadImage('saved-signature')`);
    images.at(-1).onload();
    assert.equal(await load, true);
    await close.click();
    assert.equal(
      prompts,
      0,
      'autofill and loaded signature do not count as user edits'
    );
    assert.equal(dialog.open, false);
  }
  context.openLeaveForm();
  const selection = document.getElementById('leave-form').elements.leaveType;
  selection.value = 'Vacation Leave (VL)';
  await selection.trigger('change');
  await document.getElementById('uf_cancel_leave').click();
  assert.equal(prompts, 1, 'a changed selection does count as unsaved work');
  assert.ok(document.getElementById('leave-form-dialog').open);
  assert.equal(selection.value, 'Vacation Leave (VL)');
});

test('invalid overtime shows Invalid with an explanation and cannot request submit confirmation', async () => {
  const browser = formInteractionBrowser();
  const { context, document } = browser;
  context.openTemplateForm(context.formTemplate('ot-slip'));
  browser.installDateTimeInputs();
  const form = document.getElementById('user-template-form');
  const display = (name) =>
    form.elements[name].parentElement.querySelector('input[type="text"]');
  let prompts = 0;
  context.appConfirm = async () => {
    prompts++;
    return true;
  };
  display('timeFrom').value = '10:58 AM';
  await display('timeFrom').trigger('input');
  for (const [end, reason] of [
    ['12:58 AM', /must be later/],
    ['10:58 AM', /must be later/],
    ['bad', /Enter valid/]
  ]) {
    display('timeTo').value = end;
    await display('timeTo').trigger('change');
    assert.equal(form.elements.overtimeHours.type, 'text');
    assert.equal(form.elements.overtimeHours.readOnly, true);
    assert.equal(form.elements.overtimeHours.value, 'Invalid');
    assert.match(
      form.querySelector('[data-overtime-status]').textContent,
      reason
    );
    await form.trigger('submit');
    assert.equal(prompts, 0);
  }
  for (const [end, minutes] of [
    ['10:59 AM', 1],
    ['11:08 AM', 10],
    ['11:18 AM', 20]
  ]) {
    display('timeTo').value = end;
    await display('timeTo').trigger('change');
    assert.equal(
      form.elements.overtimeHours.value,
      `0 hours ${minutes} ${minutes === 1 ? 'min' : 'mins'}`
    );
    assert.equal(form.querySelector('[data-overtime-status]').hidden, true);
  }
  display('timeTo').value = '12:58 PM';
  await display('timeTo').trigger('input');
  assert.equal(form.elements.overtimeHours.value, '2 hours 0 mins');
  assert.equal(form.querySelector('[data-overtime-status]').hidden, true);
  assert.equal(
    form.elements.overtimeHours.getAttribute('aria-invalid'),
    'false'
  );
});

test('Returns form loads unchecked holdings, disables pending items, and keeps its declarations and date fixed', async () => {
  const browser = createBrowser();
  browser.loadDashboard();
  const { document, context } = browser;
  browser.evaluate(
    "session = { role: 'USER', email: 'user@example.invalid', full_name: 'User', perms: ['forms.self'] }; employeeProfile = { name: 'User', department: 'Operations' }; assignedFormReviewer = null"
  );
  context.fetch = async (url) => {
    const method = url.split('/').pop();
    const result =
      method === 'getMyReturnableAssets'
        ? [
            {
              formId: 12,
              rowIndex: 0,
              particulars: 'Laptop',
              quantity: 1,
              tagNumber: 'TAG-12',
              dateIssued: '2026-11-01',
              remarks: 'Original accountability remarks',
              sourceControlNo: 'NAC-2026-000012',
              available: true
            },
            {
              formId: 13,
              rowIndex: 0,
              particulars: 'Dock',
              quantity: 1,
              tagNumber: 'TAG-13',
              dateIssued: '2026-11-02',
              remarks: '',
              sourceControlNo: 'NAC-2026-000013',
              available: false
            }
          ]
        : { signature: null };
    return { ok: true, json: async () => result };
  };
  const template = context.FORM_TEMPLATES.find(
    (item) => item.key === 'nexus-returns'
  );
  context.openTemplateForm(template);
  await new Promise((resolve) => setImmediate(resolve));

  const form = document.getElementById('user-template-form');
  const editor = form.querySelector('[data-asset-selection="propertyRecords"]');
  const checkboxes = editor
    .querySelectorAll('input')
    .filter((input) => input.type === 'checkbox');
  assert.equal(checkboxes.length, 2);
  assert.equal(checkboxes[0].checked, false);
  assert.equal(checkboxes[0].disabled, false);
  assert.equal(checkboxes[1].disabled, true);
  assert.equal(editor.querySelectorAll('button').length, 0);
  assert.match(editor.textContent, /Pending return/);
  assert.deepEqual(editor.querySelectorAll('th').map((cell) => cell.textContent), [
    'Return', 'Description', 'Qty', 'Tag #', 'Date Issued', 'Issued Under', 'Availability', 'Remarks'
  ]);
  const remarks = editor.querySelectorAll('[data-return-remarks]');
  assert.equal(remarks.length, 2);
  assert.equal(remarks[0].value, '');
  assert.equal(remarks[0].maxLength, 500);
  assert.equal(remarks[1].disabled, true);
  checkboxes[0].checked = true;
  remarks[0].value = 'Accessories complete';
  assert.equal(JSON.stringify(editor.getAssetSelection()), JSON.stringify([
    { formId: 12, rowIndex: 0, returnRemarks: 'Accessories complete' }
  ]));
  const returnDate = form.elements.returnDate;
  assert.ok(returnDate.readOnly);
  assert.equal(returnDate.value, context.DateUtils.manilaDate());
  const acknowledgments = [...new Set(form.querySelectorAll('input'))]
    .filter(
      (input) =>
        input.type === 'checkbox' &&
        input.className === 'acknowledgment-checkbox'
    );
  assert.equal(
    acknowledgments.length,
    2,
    JSON.stringify(
      acknowledgments.map((input) => [input.name, input.parentElement.textContent])
    )
  );
  assert.ok(
    acknowledgments.every(
      (input) => input.required || input.getAttribute('required') === 'true'
    )
  );
  assert.match(
    form.textContent,
    /selected assets are undamaged, in good working condition, and complete with their issued accessories/
  );
  document.getElementById('user-template-dialog').close();
  context.openTemplateForm(template, {
    id: 20,
    form_data: {
      propertyRecords: [{ sourceFormId: 12, sourceRowIndex: 0, returnRemarks: 'Saved return note' }]
    }
  });
  await new Promise((resolve) => setImmediate(resolve));
  const edit = form.querySelector('[data-asset-selection]');
  assert.equal(edit.querySelector('[data-return-remarks]').value, 'Saved return note');
  assert.equal(edit.getAssetSelection()[0].returnRemarks, 'Saved return note');
  const sheet = context.buildGenericFormSheet({
    propertyRecords: [{ particulars: 'Laptop', tagNumber: 'TAG-12', remarks: 'Original accountability remarks', returnRemarks: 'Saved return note' }]
  }, { status: 'PENDING', submitterRole: 'USER' }, template);
  assert.match(sheet.textContent, /Saved return note/);
  assert.doesNotMatch(sheet.textContent, /Original accountability remarks/);
  const headers = sheet.querySelector('.time-record-print-table').querySelectorAll('th');
  assert.equal(headers.at(-1).textContent, 'REMARKS');
  document.getElementById('user-template-dialog').close();
});

test('accountability Tag # feedback blocks current duplicates and clears after correction', async () => {
  const browser = createBrowser();
  browser.loadDashboard();
  const { document, context } = browser;
  browser.evaluate(
    "session = { role: 'ADMIN', email: 'admin@example.invalid', full_name: 'Admin', perms: ['forms.self'] }; employeeProfile = {}; assignedFormReviewer = null"
  );
  context.fetch = async (url, options) => {
    const method = url.split('/').pop();
    if (method === 'checkAccountabilityTags') {
      const rows = JSON.parse(options.body).args[0];
      return {
        ok: true,
        json: async () => ({
          conflictIndexes: rows.some((row) => row.tagNumber === 'DUP') ? [0] : []
        })
      };
    }
    return { ok: true, json: async () => ({ signature: null }) };
  };
  const template = context.FORM_TEMPLATES.find(
    (item) => item.key === 'nexus-accountability'
  );
  context.openTemplateForm(template, {
    form_data: {
      propertyAcknowledgment: true,
      propertyRecords: [
        { particulars: 'Laptop', quantity: 1, tagNumber: 'DUP' }
      ]
    }
  });
  const editor = document
    .querySelectorAll('[data-time-records]')
    .find((item) => item.dataset.timeRecords === 'propertyRecords');
  const submit = document.getElementById('user-template-submit');
  assert.equal(await editor.checkAssetTagsNow(), false);
  assert.equal(submit.disabled, true);
  assert.match(editor.querySelector('.asset-tag-row-message').textContent, /currently held/);

  const tagInputs = editor.querySelectorAll(
    '[data-time-record-field="tagNumber"]'
  );
  tagInputs[0].value = 'UNIQUE-1';
  assert.equal(await editor.checkAssetTagsNow(), true);
  assert.equal(submit.disabled, false);

  await editor.querySelector('.actions').children[0].click();
  const allTags = editor.querySelectorAll(
    '[data-time-record-field="tagNumber"]'
  );
  allTags[1].value = ' unique-1 ';
  assert.equal(await editor.checkAssetTagsNow(), false);
  assert.equal(allTags[1].getAttribute('aria-invalid'), 'true');
  assert.equal(submit.disabled, true);
});

test('registration exposes the supplied workbook headers without moving existing controls or submitting generated fields', async (t) => {
  const { pool } = require('../server/db/database');
  const { LISTS } = require('../server/config/EmployeeSchema');
  const { getFormMeta } = require('../server/services/EmployeeService');
  const { cleanEmployee } = require('../server/utils/EmployeeData');
  const { validateEmployee } = require('../server/utils/Validation');
  // Header row only from Employee Master List.xlsx; no employee data is included.
  const headers = [
    'No.',
    'Name of Employee',
    'Employee Number',
    'Company Name',
    'Work Location',
    'Current Position',
    'Department',
    'Employee Rank',
    'Reports To',
    'Date of Employment',
    'Separation Date',
    'Tenure',
    'Employment Status',
    'Current Residential Address',
    'Network',
    'Birthday',
    'Age',
    'Civil Status',
    'Email',
    'Corporate Email',
    'Mobile Number',
    'Company Contact Number',
    'HMO Provider',
    'TIN',
    'Pag-IBIG Number',
    'SSS Number',
    'PhilHealth Number',
    'Government Contributions Deduction',
    'Emergency Contact Name',
    'Emergency Contact No.',
    'Effectivity of Transfer',
    'Salary Structure',
    'Education Level',
    'Gender',
    'Function Type',
    'Record Status',
    'Date Created',
    'Created By',
    'Last Modified',
    'Modified By',
    'Last Name',
    'First Name',
    'Middle Name',
    'Birth Place',
    'Permanent Address',
    'Landline Number',
    "Father's Full Name",
    "Father's Occupation",
    "Mother's Maiden Name",
    "Mother's Occupation",
    'Siblings',
    'Name of Spouse/Partner',
    'Children',
    'Position in Church?',
    'Church Position (if yes)',
    'Organizations/Memberships',
    'Emergency Contact Address',
    'Emergency Contact Relationship',
    'Facebook',
    'Instagram',
    'TikTok',
    'YouTube',
    'Twitter/X'
  ];
  t.mock.method(pool, 'execute', async (sql, values = []) => {
    if (sql.includes('FROM user_roles'))
      return [[{ email: 'qa@example.invalid', employee_record_id: 'SYNTHETIC-ACTOR', role: 'ADMIN', active: 1 }]];
    if (sql.includes('FROM employees') && values[0] === 'SYNTHETIC-ACTOR')
      return [[{ record_id: 'SYNTHETIC-ACTOR', name: 'QA Actor' }]];
    throw new Error('Unexpected query: ' + sql);
  });
  t.mock.method(pool, 'query', async () => [
    Object.entries(LISTS).flatMap(([list_name, values]) =>
      values.map((value) => ({ list_name, value }))
    )
  ]);
  const metadata = await getFormMeta({
    session: { userEmail: 'qa@example.invalid' }
  });
  const browser = createBrowser();
  browser.loadDashboard();
  browser.evaluate(
    "session = { email: 'qa@example.invalid', role: 'ADMIN', perms: ['emp.write'] }"
  );
  browser.context.fetch = async (url) => ({
    ok: true,
    json: async () => (url.endsWith('getFormMeta') ? metadata : [])
  });
  await browser.evaluate('VIEWS.register()');
  const labels = browser.evaluate(
    `employeeFormSections().flatMap(section => section.keys.map(key => key === 'age' ? 'Age' : key === 'tenure_years' ? 'Tenure' : fld(key)?.label))`
  );
  assert.deepEqual(Array.from(labels).sort(), [...headers].sort());
  const sections = browser.evaluate(
    'employeeFormSections().map(section => section.keys)'
  );
  assert.deepEqual(Array.from(sections[0]).slice(0, 9), [
    'last_name',
    'first_name',
    'middle_name',
    'birthday',
    'age',
    'birth_place',
    'gender',
    'civil_status',
    'education'
  ]);
  assert.deepEqual(Array.from(sections[1]).slice(0, 13), [
    'emp_no',
    'company',
    'location',
    'position',
    'department',
    'rank',
    'reports_to',
    'date_employed',
    'status',
    'separation_date',
    'function_type',
    'network',
    'transfer_eff'
  ]);
  assert.deepEqual(Array.from(sections[2]).slice(0, 6), [
    'address',
    'permanent_address',
    'contact_no',
    'landline_no',
    'personal_email',
    'company_contact_no'
  ]);
  const byId = (key) => browser.document.getElementById('ff_' + key);
  assert.equal(byId('corp_email').type, 'email');
  assert.equal(Boolean(byId('corp_email').required), false);
  byId('corp_email').value = 'corporate@example.invalid';
  byId('personal_email').value = 'login@example.invalid';
  byId('date_employed').value = '2025-11-20';
  byId('last_name').value = 'Example';
  byId('first_name').value = 'Test';
  byId('date_employed').onchange();
  assert.equal(byId('name').value, 'Example, Test');
  assert.equal(
    Number(byId('tenure_years').value),
    browser.context.DateUtils.tenureYearsOnDate('2025-11-20')
  );
  for (const key of [
    'age',
    'tenure_years',
    'name',
    'seq_no',
    'record_status',
    'created_at',
    'created_by',
    'modified_at',
    'modified_by'
  ]) {
    assert.equal(byId(key).readOnly, true, key);
    assert.equal(
      Object.hasOwn(browser.evaluate('formData()'), key),
      false,
      key
    );
  }
  const data = browser.evaluate('formData()');
  assert.equal(data.personal_email, 'login@example.invalid');
  assert.equal(data.corp_email, 'corporate@example.invalid');
  assert.equal(cleanEmployee(data).corp_email, data.corp_email);
  assert.ok(
    validateEmployee(
      cleanEmployee({ ...data, corp_email: 'invalid' }),
      LISTS
    ).includes('Corporate Email is not a valid email')
  );
  assert.ok(
    metadata.reportFields.some(
      (field) => field.key === 'corp_email' && field.label === 'Corporate Email'
    )
  );
  byId('status').value = 'Resigned';
  await byId('status').trigger('change');
  assert.equal(byId('separation_date_field').hidden, false);
  assert.equal(byId('separation_date').required, true);
  assert.equal(
    browser.document.getElementById('ff_separation_date_label').textContent,
    'Date of Resignation'
  );
  byId('separation_date').value = '2099-12-31';
  await byId('separation_date').trigger('change');
  assert.equal(byId('r_account_access').hidden, false);
  assert.equal(browser.evaluate('formData()').separation_date, '2099-12-31');
  byId('status').value = 'Retired';
  await byId('status').trigger('change');
  assert.equal(byId('separation_date').value, '2099-12-31');
  assert.equal(
    browser.document.getElementById('ff_separation_date_label').textContent,
    'Date of Retirement'
  );
  byId('status').value = 'Regular';
  await byId('status').trigger('change');
  assert.equal(byId('separation_date_field').hidden, true);
  assert.equal(byId('separation_date').value, '');
  await browser.evaluate('VIEWS.register()');
  assert.equal(byId('corp_email').value, '');
  assert.equal(byId('tenure_years').value, '');
  assert.equal(byId('name').value, '');
});

test('separation date labels and preview explain scheduled and immediate archive', async () => {
  const { EMP_FIELDS, LISTS } = require('../server/config/EmployeeSchema');
  const metadata = {
    fields: EMP_FIELDS.filter(
      (field) => !field[3].includes('C') && field[0] !== 'docs'
    ).map((field) => ({
      key: field[0],
      label: field[1],
      type: field[2],
      required: field[3].includes('R'),
      list: field[4] || ''
    })),
    lists: LISTS
  };
  const browser = createBrowser();
  browser.loadDashboard();
  browser.evaluate(
    "session = { email: 'hr@example.invalid', role: 'ADMIN', perms: ['emp.write'] }"
  );
  browser.context.fetch = async (url) => ({
    ok: true,
    json: async () =>
      url.endsWith('getFormMeta')
        ? metadata
        : url.endsWith('listAssignableHeads')
          ? []
          : []
  });
  await browser.evaluate('VIEWS.register()');
  const status = browser.document.getElementById('ff_status');
  const statusField = status.parentElement;
  const dateField = browser.document.getElementById(
    'ff_separation_date_field'
  );
  const functionField = browser.document.getElementById('ff_function_type')
    .parentElement;
  const employmentGrid = statusField.parentElement;
  assert.equal(dateField.parentElement, employmentGrid);
  assert.equal(functionField.parentElement, employmentGrid);
  assert.equal(
    employmentGrid.children.indexOf(dateField),
    employmentGrid.children.indexOf(statusField) + 1
  );
  assert.equal(
    employmentGrid.children.indexOf(functionField),
    employmentGrid.children.indexOf(dateField) + 1
  );
  assert.equal(dateField.hidden, true);
  for (const [key, value] of Object.entries({
    emp_no: '00123456',
    last_name: 'Example',
    first_name: 'Employee',
    company: LISTS.Company_List[0],
    location: LISTS.Location_List[0],
    position: 'Staff',
    department: LISTS.Department_List[0],
    rank: LISTS.Employee_Rank_List[0],
    date_employed: '2020-01-01',
    birthday: '1990-01-01',
    status: 'Terminated'
  }))
    browser.document.getElementById('ff_' + key).value = value;
  await browser.document.getElementById('ff_status').trigger('change');
  assert.equal(dateField.hidden, false);
  const date = browser.document.getElementById('ff_separation_date');
  date.value = '2099-12-31';
  await date.trigger('change');
  assert.equal(browser.document.getElementById('r_account_access').hidden, false);
  await browser.document.getElementById('r_preview').click();
  let preview = browser.document.getElementById('pv_body').textContent;
  assert.match(preview, /Date of Termination/);
  assert.match(preview, /12\/31\/2099/);
  assert.match(preview, /can access the site until 12\/31\/2099/);

  await browser.document.getElementById('pv_back').click();
  date.value = browser.context.DateUtils.manilaDate();
  await date.trigger('change');
  assert.equal(browser.document.getElementById('r_account_access').hidden, true);
  assert.equal(
    Object.hasOwn(browser.evaluate('formData()'), 'accountAccess'),
    false
  );
  await browser.document.getElementById('r_preview').click();
  preview = browser.document.getElementById('pv_body').textContent;
  assert.match(preview, /Archived when saved; no account will be created/);
});

test('editing a separated employee hydrates its date and status label', async () => {
  const { EMP_FIELDS, LISTS } = require('../server/config/EmployeeSchema');
  const metadata = {
    reportFields: [{ key: 'emp_no', label: 'EmployeeID', type: 'text' }],
    fields: EMP_FIELDS.filter(
      (field) => !field[3].includes('C') && field[0] !== 'docs'
    ).map((field) => ({
      key: field[0],
      label: field[1],
      type: field[2],
      required: field[3].includes('R'),
      list: field[4] || ''
    })),
    lists: LISTS
  };
  const browser = createBrowser();
  browser.loadDashboard();
  browser.evaluate(
    "session = { email: 'hr@example.invalid', role: 'ADMIN', perms: ['emp.write'] }; PENDING = { record_id: 'EMP-SEP' }"
  );
  browser.context.fetch = async (url) => {
    const method = decodeURIComponent(url.split('/').pop());
    const result =
      method === 'getFormMeta'
        ? metadata
        : method === 'getEmployee'
          ? {
              record_id: 'EMP-SEP',
              name: 'Separated Employee',
              emp_no: '00123456',
              legacy_emp_no: '02-12345',
              status: 'Retired',
              separation_date: '2030-05-06'
            }
          : [];
    return { ok: true, json: async () => result };
  };
  await browser.evaluate('VIEWS.register()');
  assert.equal(
    browser.document.getElementById('r_mode').textContent,
    'Editing Separated Employee (00123456)'
  );
  assert.equal(
    browser.evaluate(
      'employeeDetailsRecord(CUR).report.columnKeys.includes("legacy_emp_no")'
    ),
    false
  );
  let date = browser.document.getElementById('ff_separation_date');
  assert.equal(date.value, '2030-05-06');
  assert.equal(date.required, true);
  assert.equal(
    browser.document.getElementById('ff_separation_date_label').textContent,
    'Date of Retirement'
  );
  browser.evaluate("PENDING = { record_id: 'EMP-SEP' }");
  await browser.evaluate('VIEWS.register()');
  date = browser.document.getElementById('ff_separation_date');
  assert.equal(
    browser.document.querySelectorAll('#ff_separation_date').length,
    1
  );
  assert.equal(date.value, '2030-05-06');
  assert.equal(date.required, true);
});

test('form previews and incident documents share date/time formatting while input values stay ISO', () => {
  const browser = createBrowser();
  browser.loadDashboard();
  browser.evaluate("session = { email: 'employee@example.com' }");
  const values = { name: 'Sample Employee', date: '2026-10-29', time: '17:14' };
  const sheet = browser.context.buildGenericFormSheet(
    values,
    { submittedAt: '2026-10-29T09:14:00Z', status: 'PENDING' },
    {
      title: 'Sample form',
      fields: [
        { name: 'date', type: 'date', label: 'Date' },
        { name: 'time', type: 'time', label: 'Time' }
      ],
      headSignatureRequired: false,
      hrSignatureRequired: false
    }
  );
  assert.ok(sheet.textContent.includes('10/29/2026'));
  assert.ok(sheet.textContent.includes('5:14 PM'));
  assert.equal(values.date, '2026-10-29');
  assert.equal(values.time, '17:14');
  const report = browser.context.createIncidentReportDocumentHtml({
    dateReported: '2026-10-29',
    incidentDate: '2026-10-28',
    incidentTime: '00:00:00'
  });
  assert.ok(report.includes('10/28/2026'));
  assert.ok(report.includes('12:00 AM'));
  const input = browser.document
    .getElementById('incident-report-template')
    .querySelector('[data-field="date"]');
  input.value = '2026-10-28';
  assert.equal(input.value, '2026-10-28');
});

test('formatted date entry retains canonical values, calendar access, and change events', async () => {
  const browser = createBrowser();
  browser.load('shared/DateUtils.js');
  const { document, context } = browser;
  const create = document.createElement.bind(document);
  const Base = create('input').constructor;
  class Input extends Base {
    get parentNode() {
      return this.parentElement;
    }
    get value() {
      return this.nativeValue || '';
    }
    set value(value) {
      this.nativeValue = String(value ?? '');
    }
    hasAttribute(name) {
      return this.getAttribute(name) !== null;
    }
    setCustomValidity(message) {
      this.error = message;
    }
    get validity() {
      return {
        valid: !this.error && (!this.required || Boolean(this.value)),
        rangeUnderflow: false,
        rangeOverflow: false,
        stepMismatch: false
      };
    }
    reportValidity() {
      return this.validity.valid;
    }
    dispatchEvent(event) {
      for (const listener of this.listeners.get(event.type) || [])
        listener(event);
      this['on' + event.type]?.(event);
      return true;
    }
  }
  document.createElement = (tag) =>
    tag === 'input' ? new Input(tag) : create(tag);
  context.HTMLInputElement = Input;
  context.Event = class {
    constructor(type) {
      this.type = type;
    }
  };
  let observe;
  context.MutationObserver = class {
    constructor(callback) {
      observe = callback;
    }
    observe() {}
  };
  browser.load('public/js/DateTimeInputs.js');
  const source = document.createElement('input');
  source.type = 'date';
  source.name = 'dateFrom';
  source.value = '2026-10-29';
  source.required = true;
  let changes = 0;
  let picks = 0;
  source.onchange = () => ++changes;
  source.showPicker = () => ++picks;
  document.body.appendChild(source);
  observe([{ type: 'childList', addedNodes: [source] }]);
  const display = source.parentElement.children.find(
    (child) => child !== source && child.tagName === 'INPUT'
  );
  const picker = source.parentElement.children.find(
    (child) => child.tagName === 'BUTTON'
  );
  assert.equal(display.value, '10/29/2026');
  assert.equal(source.value, '2026-10-29');
  assert.equal(source.type, 'date');
  display.value = '11/03/2026';
  display.dispatchEvent(new context.Event('change'));
  assert.equal(source.value, '2026-11-03');
  assert.equal(changes, 1);
  display.value = '02/30/2026';
  display.dispatchEvent(new context.Event('input'));
  assert.equal(source.value, '');
  assert.equal(source.reportValidity(), false);
  source.value = '2026-12-31';
  assert.equal(display.value, '12/31/2026');
  assert.equal(source.reportValidity(), true);
  await picker.click();
  assert.equal(picks, 1);
});

test('COC matrix editing adds and saves rows without PDF or publishing controls', async () => {
  const browser = createBrowser();
  browser.loadDashboard();
  const { context, document } = browser;
  browser.evaluate(
    "session = { role: 'HR', email: 'hr@example.com', perms: ['emp.read'] }"
  );
  let matrix = [
    { severity: 'Light', occurrence: 1, correctiveAction: 'Written Warning' }
  ];
  let saves = 0;
  context.fetch = async (url, options) => {
    const method = url.split('/').pop();
    let result;
    if (method === 'saveIncidentMatrix') {
      ++saves;
      matrix = JSON.parse(options.body).args[0];
      result = { ok: true };
    } else if (method === 'getIncidentCodeGuide')
      result = { matrix, canManage: true };
    else if (method === 'listIncidentViolations')
      result = { records: [], total: 0, page: 1, pages: 1 };
    else throw new Error(`Unexpected API call: ${method}`);
    return { ok: true, json: async () => result };
  };
  await context.IncidentConduct.load();
  await document.getElementById('ir-coc-matrix-add').click();
  const row = document.getElementById('ir-coc-matrix-editor').rows[1];
  row.querySelector('select').value = 'Moderate';
  row.querySelector('input').value = '1';
  row.querySelector('textarea').value = 'Written Warning';
  assert.equal(row.querySelector('textarea').maxLength, 191);
  await document.getElementById('ir-coc-matrix-form').trigger('submit');
  assert.equal(saves, 1);
  assert.equal(document.getElementById('ir-coc-matrix').rows.length, 2);
  assert.equal(
    document.querySelector('.feedback-popup').querySelector('span').textContent,
    'Saved successfully.'
  );
  assert.equal(document.getElementById('ir-coc-pdf'), null);
  assert.equal(document.getElementById('ir-coc-publish-form'), null);
});

test('NTE reminder buttons direct every role to Track with the matching label', async () => {
  for (const role of ['USER', 'OFFICER', 'HEAD', 'HR', 'ADMIN']) {
    const browser = createBrowser();
    browser.loadDashboard();
    const { context, document } = browser;
    browser.evaluate(
      `session = { role: '${role}', email: 'employee@example.com', perms: [] }`
    );
    context.fetch = async (url) => ({
      ok: true,
      json: async () =>
        url.endsWith('listDailyNteReminders')
          ? [
              {
                incidentId: 9,
                caseNumber: 'IR-9',
                daysRemaining: 2,
                deadlineDate: '2026-11-04'
              }
            ]
          : []
    });
    let destination;
    context.openIncidentRoute = async (id, route) => {
      destination = [id, route];
    };
    await context.showPendingAnnouncements();
    const button = document
      .getElementById('staff-announcements-list')
      .querySelector('button');
    assert.equal(button.textContent, 'Open', role);
    assert.equal(button.getAttribute('aria-label'), 'Open case in Track', role);
    await button.click();
    assert.deepEqual(destination, [9, 'incident-track']);
  }
});

test('Supervisor has History while Head has Review and ordinary HR cannot file', () => {
  const browser = createBrowser();
  browser.loadDashboard();
  const navigation = browser.context.INCIDENT_MANAGEMENT_NAVIGATION;
  assert.deepEqual(
    Array.from(navigation.forRole('OFFICER'), (item) => item[0]),
    [
      'incident-file',
      'incident-track',
      'incident-history',
      'incident-code-of-conduct'
    ]
  );
  assert.deepEqual(
    Array.from(navigation.forRole('HEAD'), (item) => item[0]),
    [
      'incident-file',
      'incident-track',
      'incident-review',
      'incident-code-of-conduct'
    ]
  );
  assert.ok(
    !navigation.forRole('HR').some((item) => item[0] === 'incident-file')
  );
  assert.ok(
    navigation.forRole('HR', true).some((item) => item[0] === 'incident-file')
  );
});

test('employee suggestions retain selection, reject stale responses, and reset hidden IDs', async () => {
  const browser = createBrowser();
  browser.load('public/js/UI.js');
  browser.load('public/js/EmployeeSearch.js');
  const { document, context } = browser;
  const input = document.createElement('input');
  input.id = 'employee';
  const suggestions = document.createElement('div');
  document.body.append(input, suggestions);
  input.focus();
  const responses = new Map();
  let selectedId = '';
  const search = context.createEmployeeSearch({
    input,
    suggestions,
    search: (query) => new Promise((resolve) => responses.set(query, resolve)),
    onSelect: (employee) => {
      selectedId = employee.employeeId;
    },
    onClear: () => {
      selectedId = '';
    }
  });
  input.value = 'Al';
  await input.trigger('input');
  const old = browser.runTimers();
  input.value = 'Bo';
  await input.trigger('input');
  const current = browser.runTimers();
  responses.get('Bo')([{ employeeId: 'EMP-2', name: 'Bob' }]);
  await current;
  await input.trigger('keydown', { key: 'ArrowDown' });
  await input.trigger('keydown', { key: 'Enter' });
  assert.equal(selectedId, 'EMP-2');
  assert.equal(input.value, 'Bob');
  responses.get('Al')([{ employeeId: 'EMP-1', name: 'Alice' }]);
  await old;
  assert.equal(search.getSelection().employeeId, 'EMP-2');
  assert.equal(suggestions.hidden, true);
  input.value = 'Carol';
  await input.trigger('input');
  const pending = browser.runTimers();
  search.reset();
  responses.get('Carol')([{ employeeId: 'EMP-3', name: 'Carol' }]);
  await pending;
  assert.equal(selectedId, '');
  assert.equal(search.getSelection(), null);
  assert.equal(suggestions.childElementCount, 0);
});

test('app confirmations resolve through Confirm, Cancel, and Escape', async () => {
  const browser = createBrowser();
  browser.load('public/js/AppConfirm.js');
  const first = browser.context.appConfirm('Proceed?');
  const dialog = browser.document.querySelectorAll('dialog')[0];
  await dialog.querySelector('.app-confirm-accept').click();
  assert.equal(await first, true);
  const second = browser.context.appConfirm('Proceed?');
  await dialog.querySelector('.app-confirm-cancel').click();
  assert.equal(await second, false);
  const third = browser.context.appConfirm('Proceed?');
  await dialog.trigger('cancel');
  assert.equal(await third, false);
  const replaced = browser.context.appConfirm('Earlier confirmation');
  const replacement = browser.context.appConfirm('Latest confirmation');
  assert.equal(await replaced, false);
  await dialog.querySelector('.app-confirm-accept').click();
  assert.equal(await replacement, true);
});

test('review confirmations show one question, place Yes first, focus No, and reset for ordinary confirmations', async () => {
  const browser = createBrowser();
  browser.load('public/js/AppConfirm.js');
  const pending = browser.context.appConfirm('', {
    title: 'APPROVE this request?',
    confirmText: 'Yes',
    cancelText: 'No',
    confirmFirst: true,
    separateActions: true
  });
  const dialog = browser.document.querySelector('.app-confirm-dialog');
  const no = dialog.querySelector('.app-confirm-cancel');
  assert.equal(dialog.classList.contains('app-confirm-separated'), true);
  assert.equal(no.textContent, 'No');
  assert.equal(dialog.querySelector('.app-confirm-accept').textContent, 'Yes');
  assert.equal(
    dialog.querySelector('#app-confirm-title').textContent,
    'APPROVE this request?'
  );
  assert.equal(dialog.querySelector('.app-confirm-message').hidden, true);
  assert.deepEqual(
    dialog
      .querySelector('.app-confirm-actions')
      .querySelectorAll('button')
      .map((button) => button.textContent),
    ['Yes', 'No']
  );
  assert.equal(browser.document.activeElement, no);
  await no.click();
  assert.equal(await pending, false);
  const ordinary = browser.context.appConfirm('Proceed?');
  assert.equal(dialog.classList.contains('app-confirm-separated'), false);
  assert.equal(dialog.querySelector('.app-confirm-message').hidden, false);
  assert.deepEqual(
    dialog
      .querySelector('.app-confirm-actions')
      .querySelectorAll('button')
      .map((button) => button.textContent),
    ['Cancel', 'Confirm']
  );
  assert.equal(
    dialog.querySelector('.app-confirm-accept').textContent,
    'Confirm'
  );
  await dialog.trigger('cancel');
  assert.equal(await ordinary, false);
});

test('drawn signatures export directly without an Accept control and Clear resets them', () => {
  const listeners = {};
  const userChanges = [];
  const pixels = new Uint8ClampedArray([
    0, 0, 0, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255
  ]);
  const context2d = new Proxy(
    {
      getImageData: () => ({ data: pixels, width: 2, height: 2 })
    },
    { get: (target, key) => target[key] || (() => {}) }
  );
  const canvas = {
    width: 560,
    height: 130,
    parentElement: {},
    getContext: () => context2d,
    getBoundingClientRect: () => ({ width: 560, height: 130, left: 0, top: 0 }),
    addEventListener: (name, callback) => {
      listeners[name] = callback;
    },
    dispatchEvent: (event) => userChanges.push([event.type, event.bubbles]),
    setPointerCapture() {}
  };
  const browser = createBrowser();
  browser.load('public/js/SignaturePad.js');
  browser.document.createElement = (tag) => {
    assert.equal(tag, 'canvas', 'No extra signature buttons or instructions');
    return {
      getContext: () => context2d,
      toDataURL: () => 'data:image/png;base64,signed'
    };
  };
  const pad = browser.context.createSignaturePad(canvas, {
    addEventListener: (name, callback) => {
      listeners.clear = callback;
    }
  });
  listeners.pointerdown({
    clientX: 10,
    clientY: 20,
    pointerId: 1,
    preventDefault() {}
  });
  listeners.pointerup();
  assert.equal(pad.hasSignature(), true);
  assert.equal(pad.isLocked(), false);
  assert.equal(pad.toDataURL(), 'data:image/png;base64,signed');
  assert.equal(pad.isLocked(), true);
  listeners.clear();
  assert.equal(pad.hasSignature(), false);
  assert.equal(pad.isLocked(), false);
  assert.deepEqual(userChanges, [
    ['input', true],
    ['input', true]
  ]);
});

test('forms and My Signature omit Accept controls and signature instructions', () => {
  const browser = createBrowser();
  browser.loadDashboard();
  for (const id of [
    'leave-signature-pad',
    'template-signature-pad',
    'head-signature-pad',
    'hr-signature-pad',
    'my-saved-signature-pad'
  ])
    assert.ok(browser.document.getElementById(id), id);
  assert.equal(
    browser.document
      .querySelectorAll('button')
      .some((button) => button.textContent === 'Accept'),
    false
  );
  assert.equal(
    browser.document.body.textContent.includes('then select Accept'),
    false
  );
});

function workflowIncident(overrides = {}) {
  return {
    id: 9,
    workflowVersion: 2,
    caseNumber: 'IR-9',
    subject: 'Synthetic incident',
    status: 'NTE ISSUED',
    phase: 'HR',
    reporterEmail: 'reporter@example.invalid',
    reporterName: 'Synthetic Reporter',
    reportedEmployeeEmail: 'employee@example.invalid',
    reportedEmployeeName: 'Synthetic Employee',
    assignedHeadEmail: 'head@example.invalid',
    siblings: [],
    files: [],
    informationRequests: [],
    extensions: [],
    internalActivity: [],
    hearingStatus: 'NONE',
    submittedAt: '2026-11-02 10:00:00',
    report: {
      employee: {
        name: 'Synthetic Employee',
        position: 'Staff',
        department: 'IT',
        supervisor: 'Synthetic Head'
      },
      what: 'Synthetic report',
      date: '2026-11-01',
      time: '09:00',
      involved: [],
      witnesses: []
    },
    rights: { hr: true, maxSection: 8 },
    task: { isMine: true, state: 'READY', owner: 'hr@example.invalid' },
    managers: [],
    defaultManager: '',
    nte: null,
    ...overrides
  };
}
function workflowBrowser() {
  const browser = createBrowser();
  browser.loadDashboard();
  browser.evaluate("session = { role: 'HR', email: 'hr@example.invalid' }");
  browser.context.IncidentTimeline.render = () => {};
  const parent = browser.document.createElement('section');
  browser.document.body.appendChild(parent);
  return { ...browser, parent };
}
const actionButton = (parent, title) =>
  parent
    .querySelectorAll('button')
    .find(
      (button) =>
        button.textContent === title ||
        button.getAttribute('aria-label') === `Open ${title}`
    );
const labeledControl = (parent, title) =>
  parent
    .querySelectorAll('label')
    .find((label) => label.textContent.startsWith(title))?.children[0];

test('current case closure validates visibly and reloads its calling view', async () => {
  const { context, document, parent } = workflowBrowser();
  const calls = [];
  context.fetch = async (url, options) => {
    calls.push({
      method: url.split('/').pop(),
      args: JSON.parse(options.body).args
    });
    return { ok: true, json: async () => ({ ok: true }) };
  };
  context.refreshIncidentBadges = context.refreshInboxBadge = async () => {};
  context.appConfirm = async () => true;
  let reloads = 0;
  context.IncidentWorkflow.render(
    parent,
    workflowIncident({ phase: 'FINALIZED' }),
    async () => ++reloads
  );
  await actionButton(parent, 'Close Case').click();
  const form = parent.querySelector('form'),
    reason = form.querySelector('textarea');
  assert.equal(reason.required, true);
  reason.willValidate = true;
  reason.validity = { valid: false, valueMissing: true };
  await form.trigger('submit');
  assert.equal(calls.length, 0);
  assert.equal(reloads, 0);
  assert.match(
    document.querySelector('.feedback-popup').textContent,
    /required fields/
  );
  reason.value = 'Administrative completion confirmed.';
  reason.validity = { valid: true };
  await form.trigger('submit');
  assert.deepEqual(calls, [
    {
      method: 'incidentWorkflowAction',
      args: [9, 'CLOSE', { reason: reason.value }]
    }
  ]);
  assert.equal(reloads, 1);
  assert.equal(form.querySelector('button').disabled, false);
});

test('current HR actions require ownership, an active case and completed information requests', () => {
  for (const [overrides, canEdit] of [
    [{}, true],
    [{ task: { isMine: false } }, false],
    [{ status: 'CLOSED' }, false],
    [
      {
        informationRequests: [
          { status: 'PENDING', recipientEmail: 'other@example.invalid' }
        ]
      },
      false
    ]
  ]) {
    const { context, parent } = workflowBrowser();
    context.IncidentWorkflow.render(
      parent,
      workflowIncident(overrides),
      async () => {}
    );
    for (const title of [
      'Schedule Hearing',
      'Request Information From Employees',
      'Review NTE And Recommend Action'
    ])
      assert.equal(Boolean(actionButton(parent, title)), canEdit, title);
  }
});

test('current review and NTE editors initialize only when opened and preserve their fields on reopening', async () => {
  for (const [overrides, title, pads] of [
    [{}, 'Review NTE And Recommend Action', 0],
    [
      { phase: 'HEAD', rights: { head: true, maxSection: 2 } },
      'Prepare Notice To Explain',
      1
    ]
  ]) {
    const { context, parent } = workflowBrowser();
    let initialized = 0;
    context.createSignaturePad = () => {
      ++initialized;
      return { toDataURL: () => '' };
    };
    context.IncidentWorkflow.render(
      parent,
      workflowIncident(overrides),
      async () => {}
    );
    const toggle = actionButton(parent, title);
    assert.ok(toggle);
    assert.equal(parent.querySelector('form'), null);
    assert.equal(initialized, 0);
    await toggle.click();
    const field = parent.querySelector('textarea');
    assert.ok(field);
    field.value = 'Preserve this draft';
    assert.equal(initialized, pads);
    assert.equal(toggle.getAttribute('aria-expanded'), 'true');
    await toggle.click();
    assert.equal(toggle.getAttribute('aria-expanded'), 'false');
    await toggle.click();
    assert.equal(parent.querySelector('textarea'), field);
    assert.equal(field.value, 'Preserve this draft');
    assert.equal(initialized, pads);
  }
});

test('current issued NTE identifies the recipient and excludes internal HR actions for its employee', () => {
  const { context, parent } = workflowBrowser();
  context.IncidentWorkflow.render(
    parent,
    workflowIncident({
      nte: {
        policy: 'Synthetic policy',
        dateIssued: '2026-11-01',
        issuerName: 'Synthetic Head',
        evidenceTypes: []
      },
      rights: { reported: true, maxSection: 7 },
      phase: 'EMPLOYEE',
      receivedAt: '2026-11-01',
      explanation: { statement: 'Synthetic explanation' },
      status: 'CLOSED'
    }),
    async () => {}
  );
  assert.match(parent.textContent, /Employee Being ReportedSynthetic Employee/);
  assert.match(parent.textContent, /Synthetic policy/);
  assert.match(parent.textContent, /Directive To Submit Written Explanation/);
  assert.doesNotMatch(parent.textContent, /HR Administrative Review/);
  assert.equal(
    actionButton(parent, 'Review NTE And Recommend Action'),
    undefined
  );
  assert.equal(parent.querySelector('form'), null);
});

test('current review displays server-calculated action and prior finalized violations', async () => {
  const { context, parent } = workflowBrowser();
  const calls = [];
  context.fetch = async (url, options) => {
    calls.push({
      method: url.split('/').pop(),
      args: JSON.parse(options.body).args
    });
    return {
      ok: true,
      json: async () => ({
        correctiveAction: '4 days Suspension',
        previousOffenses: 1
      })
    };
  };
  context.IncidentWorkflow.render(parent, workflowIncident(), async () => {});
  await actionButton(parent, 'Review NTE And Recommend Action').click();
  const finding = labeledControl(parent, 'Finding'),
    severity = labeledControl(parent, 'Violation Severity');
  finding.value = 'SUBSTANTIATED';
  await finding.trigger('change');
  severity.value = 'Light';
  await severity.trigger('change');
  const action = labeledControl(parent, 'Recommended Corrective Action');
  assert.equal(action.value, '4 days Suspension');
  assert.equal(action.readOnly, true);
  assert.equal(labeledControl(parent, 'Previous Relevant Offenses').value, 1);
  assert.deepEqual(calls, [
    { method: 'getIncidentCorrectiveAction', args: [9, 'Light'] }
  ]);
  finding.value = 'NOT_SUBSTANTIATED';
  await finding.trigger('change');
  assert.equal(action.value, 'No Further Action');
  assert.equal(severity.disabled, true);
});

test('current Track reload callback refreshes the selected case without legacy inline controls', async () => {
  const { context, document } = workflowBrowser();
  let reads = 0,
    reload;
  context.fetch = async (url) => ({
    ok: true,
    json: async () => {
      if (url.endsWith('getIncidentTrackingVersion')) return { version: '1' };
      ++reads;
      return workflowIncident();
    }
  });
  context.IncidentProgress.render = () => {};
  context.IncidentWorkflow.render = (_parent, _incident, callback) => {
    reload = callback;
  };
  await context.IncidentTrack.select(9);
  assert.equal(typeof reload, 'function');
  assert.equal(reads, 1);
  await reload();
  assert.equal(reads, 2);
  assert.equal(document.getElementById('ir-track-action-feedback'), null);
});

test('Head HR switches preview immediately, discard unsaved visits, and persist only on Save Changes', async () => {
  const browser = createBrowser();
  browser.loadDashboard();
  const { context, document } = browser;
  let reads = 0;
  let saved = false;
  let writes = 0;
  let failNextSave = true;
  context.fetch = async (url, options) => {
    if (url.endsWith('saveAccountChanges')) {
      const changes = JSON.parse(options.body).args[0];
      assert.equal(changes.hrHeadChanged, true);
      assert.equal(changes.hrHeadEmail, 'hr2@example.com');
      if (failNextSave) {
        failNextSave = false;
        return { ok: false, json: async () => ({ error: 'Save failed' }) };
      }
      ++writes;
      saved = true;
      return { ok: true, json: async () => ({ ok: true }) };
    }
    if (url.endsWith('getIncidentWorkflowConfiguration'))
      return {
        ok: true,
        json: async () => ({
          departments: [],
          assignments: [],
          accounts: [],
          approvers: [],
          managementEmail: ''
        })
      };
    ++reads;
    return {
      ok: true,
      json: async () => ({
        availableHeads: [],
        requests: [],
        accounts: {
          users: [],
          heads: [],
          admins: [],
          hr: [
            {
              email: 'hr1@example.com',
              role: 'HR',
              active: 1,
              is_hr_head: saved ? 0 : 1
            },
            {
              email: 'hr2@example.com',
              role: 'HR',
              active: 1,
              is_hr_head: saved ? 1 : 0
            }
          ]
        }
      })
    };
  };
  await browser.evaluate('VIEWS.accounts()');
  await document.getElementById('am_hr').querySelectorAll('button')[1].click();
  let switches = document.getElementById('am_hr').querySelectorAll('button');
  assert.equal(switches[0].getAttribute('aria-pressed'), 'false');
  assert.equal(switches[1].getAttribute('aria-pressed'), 'true');
  assert.equal(reads, 1);
  assert.equal(writes, 0);
  // Turn the proposed Head off and back on without sending a write.
  await switches[1].click();
  switches = document.getElementById('am_hr').querySelectorAll('button');
  assert.ok(
    switches.every((button) => button.getAttribute('aria-pressed') === 'false')
  );
  await switches[1].click();
  assert.equal(writes, 0);
  await browser.evaluate("VIEWS['account-requests']()");
  await browser.evaluate('VIEWS.accounts()');
  switches = document.getElementById('am_hr').querySelectorAll('button');
  assert.equal(switches[0].getAttribute('aria-pressed'), 'true');
  assert.equal(switches[1].getAttribute('aria-pressed'), 'false');
  assert.equal(document.getElementById('am_save_changes').disabled, true);
  assert.equal(writes, 0);
  await switches[1].click();
  await document.getElementById('am_save_changes').click();
  switches = document.getElementById('am_hr').querySelectorAll('button');
  assert.equal(switches[0].getAttribute('aria-pressed'), 'false');
  assert.equal(switches[1].getAttribute('aria-pressed'), 'true');
  assert.equal(document.getElementById('am_save_changes').disabled, false);
  assert.equal(writes, 0);
  await document.getElementById('am_save_changes').click();
  switches = document.getElementById('am_hr').querySelectorAll('button');
  assert.equal(switches[0].getAttribute('aria-pressed'), 'false');
  assert.equal(switches[1].getAttribute('aria-pressed'), 'true');
  assert.equal(writes, 1);
  assert.equal(document.getElementById('am_save_changes').disabled, true);
  await browser.evaluate('VIEWS.accounts()');
  switches = document.getElementById('am_hr').querySelectorAll('button');
  assert.equal(switches[0].getAttribute('aria-pressed'), 'false');
  assert.equal(switches[1].getAttribute('aria-pressed'), 'true');
});

test('ADMIN and HR see employee violation search while USER and HEAD do not', async () => {
  for (const role of ['ADMIN', 'HR', 'USER', 'OFFICER', 'HEAD']) {
    const browser = createBrowser();
    browser.loadDashboard();
    browser.evaluate(
      `session = {role: '${role}', email: 'user@example.com', perms: ['emp.read']}`
    );
    browser.context.fetch = async (url) => ({
      ok: true,
      json: async () =>
        url.endsWith('getIncidentCodeGuide')
          ? { matrix: [], canManage: false }
          : { records: [], total: 0, page: 1, pages: 1 }
    });
    await browser.context.IncidentConduct.load();
    assert.equal(
      browser.document.getElementById('ir-violation-employee-form').hidden,
      !['ADMIN', 'HR'].includes(role)
    );
  }
});
