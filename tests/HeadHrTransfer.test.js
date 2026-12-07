const test = require('node:test');
const assert = require('node:assert/strict');
const { pool } = require('../server/db/database');
const { saveAccountChanges } = require('../server/services/AccountService');
const Tasks = require('../server/services/TaskService');
const FormStatus = require('../shared/FormStatus');
const { buildReviewScope } = require('../server/services/FormReviewScope');
const Inbox = require('../server/services/InboxService');
const { reviewUserForm } = require('../server/services/FormService');
const { accountIdentityMock } = require('./helpers/AccountFixtures');

const ADMIN = 'admin@example.invalid';
const OLD = 'old@example.invalid';
const NEXT = 'next@example.invalid';
const OTHER = 'other@example.invalid';
const NOW = Date.parse('2026-11-11T10:00:00+08:00');

// Synthetic SQL responses exercise the real account, task and review modules.
function fixture(
  t,
  {
    owned = true,
    failReroute = false,
    failReassign = false,
    candidateTemplate = null
  } = {}
) {
  let actor = ADMIN;
  let state = {
    accounts: [
      { email: ADMIN, role: 'ADMIN', active: 1 },
      { email: OLD, role: 'HR', active: 1, is_hr_head: 1 },
      { email: NEXT, role: 'HR', active: 1, is_hr_head: 0 },
      { email: OTHER, role: 'HR', active: 1, is_hr_head: 0 }
    ],
    forms: [
      [1, NEXT, 'PENDING', 'HEAD', OLD, 'authority-to-deduct', 'HR'],
      [2, OTHER, 'PENDING', 'HEAD', OLD, 'authority-to-deduct', 'HR'],
      [3, OLD, 'PENDING', 'HR', null, 'authority-to-deduct', 'HR'],
      [4, NEXT, 'APPROVED', 'HEAD', OLD, 'authority-to-deduct', 'HR'],
      [5, NEXT, 'PENDING', 'HEAD', OLD, 'nexus-accountability', 'HR'],
      [
        6,
        'staff@example.invalid',
        'PENDING',
        'HEAD',
        OLD,
        'authority-to-deduct',
        'USER'
      ]
    ].map(
      ([
        id,
        user_email,
        status,
        review_stage,
        head_reviewer_email,
        template_key,
        submitter_role
      ]) => ({
        id,
        user_email,
        status,
        review_stage,
        head_reviewer_email,
        template_key,
        submitter_role,
        control_no: `TEST-${id}`,
        form_data: '{}'
      })
    ),
    tasks: [1, 2, 4].map((id) => ({
      id: id + 10,
      resource_type: 'FORM',
      resource_id: id,
      phase: 'HEAD',
      stage: 'HEAD',
      state: id === 4 ? 'COMPLETED' : 'READY',
      owner_email: owned ? OLD : null,
      active_ms: 120000,
      run_started_ms: owned && id !== 4 ? NOW - 3600000 : null,
      taken_ms: NOW - 7200000,
      updated_ms: NOW - 3600000,
      completed_ms: id === 4 ? NOW - 3600000 : null,
      waiting_reason: ''
    })),
    events: [{ task_id: 11, action: 'TAKEN', owner_email: OLD }],
    audit: [],
    revision: 0
  };
  let snapshot;
  let rollbacks = 0;
  let assetLockHeld = false;
  const db = {
    beginTransaction: async () => {
      snapshot = structuredClone(state);
    },
    commit: async () => {},
    rollback: async () => {
      state = snapshot;
      rollbacks++;
    },
    release() {},
    query: async (sql) => {
      assert.match(sql, /FROM user_roles FOR UPDATE/);
      return [structuredClone(state.accounts)];
    },
    execute: async (sql, values = []) => {
      if (sql.includes('GET_LOCK')) {
        const acquired = assetLockHeld ? 0 : 1;
        if (acquired) assetLockHeld = true;
        return [[{ acquired }]];
      } else if (sql.includes('RELEASE_LOCK')) {
        assetLockHeld = false;
        return [[{ released: 1 }]];
      } else if (sql.startsWith('SELECT template_key FROM user_forms')) {
        const form = state.forms.find((item) => item.id === values[0]);
        return [
          form
            ? [{ template_key: candidateTemplate || form.template_key }]
            : []
        ];
      } else if (sql.includes('AS property_records') && sql.includes("status = 'APPROVED'")) {
        return [
          state.forms
            .filter((form) => form.template_key === 'nexus-accountability' && form.status === 'APPROVED')
            .map((form) => {
              const data = JSON.parse(form.form_data || '{}');
              return {
                id: form.id,
                user_email: form.user_email,
                control_no: form.control_no,
                asset_employee_id: data._assetEmployeeId || null,
                property_records: data.propertyRecords || null,
                ...Object.fromEntries(
                  ['particulars', 'quantity', 'tagNumber', 'dateIssued', 'dateReturned', 'remarks']
                    .map((key) => [`legacy_${key}`, data[key] ?? null])
                )
              };
            })
        ];
      } else if (sql.includes('AS return_date')) {
        return [
          state.forms
            .filter((form) => form.template_key === values[0] && form.status === 'APPROVED')
            .map((form) => ({
              id: form.id,
              user_email: form.user_email,
              control_no: form.control_no,
              form_data: form.form_data
            }))
        ];
      } else if (sql.startsWith('SELECT record_id, seq_no, name, emp_no, personal_email')) {
        const records = new Map();
        state.forms.forEach((form, index) => {
          const data = JSON.parse(form.form_data || '{}');
          if (data._assetEmployeeId)
            records.set(data._assetEmployeeId, {
              record_id: data._assetEmployeeId,
              seq_no: index + 1,
              name: form.user_email,
              emp_no: '',
              personal_email: form.user_email,
              record_status: 'Active'
            });
        });
        return [[...records.values()]];
      } else if (sql.includes('UPDATE user_forms f')) {
        for (const form of state.forms)
          if (
            form.status === 'PENDING' &&
            form.review_stage === 'HEAD' &&
            form.template_key !== 'nexus-accountability' &&
            form.head_reviewer_email === values[1] &&
            form.submitter_role === 'HR' &&
            !state.accounts.find((account) => account.email === form.user_email)?.assigned_head_email
          )
            form.head_reviewer_email = values[0];
      } else if (sql.includes("UPDATE user_forms SET review_stage = 'HR'") && !sql.includes("head_signature")) {
        assert.match(sql, /user_email = \?/);
        assert.match(sql, /head_reviewer_email = \?/);
        assert.match(sql, /template_key <> 'nexus-accountability'/);
        for (const form of state.forms)
          if (
            form.status === 'PENDING' &&
            form.review_stage === 'HEAD' &&
            form.template_key !== 'nexus-accountability' &&
            form.user_email === values[0] &&
            form.head_reviewer_email === values[1]
          ) {
            form.review_stage = 'HR';
            form.head_reviewer_email = null;
          }
      } else if (sql.includes('SELECT COUNT(*) AS total FROM user_forms')) {
        return [
          [
            {
              total: state.forms.filter(
                (form) =>
                  form.status === 'PENDING' &&
                  form.review_stage === 'HEAD' &&
                  form.template_key !== 'nexus-accountability' &&
                  form.head_reviewer_email === values[0] &&
                  form.submitter_role === 'HR' &&
                  !state.accounts.find((account) => account.email === form.user_email)?.assigned_head_email
              ).length
            }
          ]
        ];
      } else if (sql.includes('UPDATE user_roles SET is_hr_head = 0')) {
        state.accounts
          .filter((account) => account.role === 'HR')
          .forEach((account) => {
            account.is_hr_head = 0;
          });
      } else if (sql.includes('UPDATE user_roles SET is_hr_head = 1')) {
        state.accounts.find(
          (account) => account.email === values[0]
        ).is_hr_head = 1;
      } else if (sql.includes('FROM hr_tasks t JOIN user_forms')) {
        return [
          state.tasks
            .filter((task) => {
              const form = state.forms.find(
                (item) => item.id === task.resource_id
              );
              return (
                task.phase === 'HEAD' &&
                task.state !== 'COMPLETED' &&
                (form.review_stage === 'HR' ||
                  (task.owner_email && !FormStatus.canReviewHeadStage(
                    state.accounts.find((account) => account.email === task.owner_email) || {}, form)))
              );
            })
            .map((task) => ({
              ...task,
              review_stage: state.forms.find(
                (form) => form.id === task.resource_id
              ).review_stage
            }))
        ];
      } else if (sql.includes('UPDATE hr_tasks SET owner_email = NULL')) {
        const task = state.tasks.find((item) => item.id === values[2]);
        task.owner_email = null;
        task.run_started_ms = null;
        task.active_ms += values[0];
        task.updated_ms = values[1];
      } else if (sql.includes("UPDATE hr_tasks SET phase = 'HR'")) {
        const task = state.tasks.find((item) => item.id === values[1]);
        assert(
          !state.tasks.some(
            (item) =>
              item !== task &&
              item.resource_id === task.resource_id &&
              item.phase === 'HR'
          )
        );
        Object.assign(task, {
          phase: 'HR',
          stage: 'HR',
          state: 'READY',
          waiting_reason: '',
          run_started_ms: null,
          updated_ms: values[0]
        });
      } else if (sql.includes('INSERT INTO hr_task_events')) {
        if (failReroute && values[1] === 'REROUTED')
          throw new Error('Synthetic event failure');
        if (failReassign && values[1] === 'REASSIGNED')
          throw new Error('Synthetic reassignment failure');
        state.events.push(
          Object.fromEntries(
            [
              'task_id',
              'action',
              'actor_email',
              'previous_owner',
              'owner_email',
              'credit_owner',
              'active_ms',
              'event_ms',
              'remarks'
            ].map((key, i) => [key, values[i]])
          )
        );
      } else if (sql.includes('UPDATE hr_task_revision')) {
        state.revision++;
      } else if (sql.includes('INSERT INTO audit_logs')) {
        state.audit.push(values);
      } else if (sql.startsWith('DELETE FROM inbox_views')) {
        assert.deepEqual(values, [NEXT, 2]);
      } else if (sql.startsWith('SELECT template_key, user_email FROM user_forms WHERE id = ?')) {
        const form = state.forms.find((item) => item.id === values[0]);
        return [form ? [{ template_key: candidateTemplate || form.template_key, user_email: form.user_email }] : []];
      } else if (sql.includes('SELECT e.record_id FROM user_roles u JOIN employees e')) {
        return [[{ record_id: `TEST-${String(values[0]).toLowerCase()}` }]];
      } else if (sql.includes('FROM employees e LEFT JOIN user_roles u ON u.employee_record_id')) {
        return [[
          { record_id: 'EMP-000001', seq_no: 1, name: 'Synthetic One', emp_no: 'ID1', company: 'NEXUS', department: 'IT', record_status: 'Active', account_email: null },
          { record_id: 'EMP-000002', seq_no: 2, name: 'Synthetic Two', emp_no: 'ID2', company: 'NEXUS', department: 'IT', record_status: 'Active', account_email: null }
        ]];
      } else if (sql.includes('FROM user_forms f')) {
        const form = state.forms.find((form) => form.id === values[0]);
        const applicant = state.accounts.find((account) => account.email === form.user_email);
        return [[{ ...form, current_head_email: applicant?.assigned_head_email,
          current_secondary_head_email: applicant?.secondary_head_email }]];
      } else if (sql.includes('SELECT email, role, active, is_hr_head FROM user_roles')) {
        return [state.accounts.filter((account) => account.email === values[0] && account.active)];
      } else if (sql.startsWith('UPDATE user_forms SET head_reviewer_email')) {
        Object.assign(state.forms.find((form) => form.id === values[2]), {
          head_reviewer_email: values[0], secondary_head_reviewer_email: values[1]
        });
      } else if (sql.includes('SELECT * FROM hr_tasks WHERE resource_type')) {
        return [
          state.tasks
            .filter(
              (task) =>
                task.resource_type === values[0] &&
                task.resource_id === values[1] &&
                task.phase === values[2]
            )
            .map((task) => ({ ...task }))
        ];
      } else if (sql.includes('UPDATE hr_tasks SET owner_email = ?')) {
        Object.assign(
          state.tasks.find((task) => task.id === values[5]),
          {
            owner_email: values[0],
            run_started_ms: values[3],
            updated_ms: values[4]
          }
        );
      } else if (sql.includes("SELECT email FROM user_roles WHERE role = 'HR'")) {
        return [state.accounts.filter((account) => account.role === 'HR' && account.active && account.is_hr_head)];
      } else if (sql.includes('SELECT COUNT(*) AS total FROM user_roles reviewer')) {
        const assigned = new Set(values.filter(Boolean));
        return [[{ total: state.accounts.filter((account) =>
          assigned.has(account.email) && account.role === 'HR' && account.active
        ).length }]];
      } else if (sql.includes("UPDATE user_forms SET review_stage = 'HR', head_signature")) {
        const form = state.forms.find((item) => item.id === values[2]);
        Object.assign(form, { review_stage: 'HR', head_signature: values[0], head_signed_by: values[1] });
      } else if (sql.includes('UPDATE user_forms SET status = ?')) {
        const form = state.forms.find((form) => form.id === values.at(-1));
        Object.assign(form, { status: values[0], reviewed_by: values[1] });
        if (sql.includes('hr_signature = NULL')) {
          form.head_signature = values[3];
          form.head_signed_by = values[4];
          form.hr_signature = null;
        } else {
          form.hr_signature = values[3];
        }
        if (sql.includes('form_data = ?')) form.form_data = values[4];
      } else if (sql.includes('UPDATE hr_tasks SET state = ?')) {
        const task = state.tasks.find((item) => item.id === values[7]);
        Object.assign(task, {
          state: values[0],
          stage: values[1],
          waiting_reason: values[2],
          active_ms: task.active_ms + values[3],
          run_started_ms: values[4],
          completed_ms: values[5],
          updated_ms: values[6]
        });
      } else throw new Error('Unexpected synthetic query: ' + sql);
      return [{ affectedRows: 1 }];
    }
  };
  t.mock.method(Date, 'now', () => NOW);
  t.mock.method(pool, 'execute', (...args) =>
    args[0].includes('INSERT INTO audit_logs') ? db.execute(...args) : accountIdentityMock(() =>
      state.accounts.find((account) => account.email === actor)
    )(...args)
  );
  t.mock.method(pool, 'query', async () => {
    throw new Error('Unexpected pool query');
  });
  t.mock.method(pool, 'getConnection', async () => db);
  return {
    db,
    state: () => state,
    rollbacks: () => rollbacks,
    assetLockHeld: () => assetLockHeld,
    req: (email) => {
      actor = email;
      return { session: { userEmail: email } };
    },
    transfer: () =>
      saveAccountChanges(
        { session: { userEmail: ADMIN } },
        { hrHeadChanged: true, hrHeadEmail: NEXT }
      )
  };
}

test('form review releases its asset lock when the locked form type changed', async (t) => {
  const f = fixture(t, { candidateTemplate: 'nexus-returns' });

  await assert.rejects(
    reviewUserForm(f.req(OLD), 1, 'REJECTED', 'Synthetic reason'),
    { status: 409 }
  );
  assert.equal(f.state().forms[0].status, 'PENDING');
  assert.equal(f.state().audit.length, 0);
  assert.equal(f.rollbacks(), 1);
  assert.equal(f.assetLockHeld(), false);
});

test('Head HR transfer routes the replacement own form to HR and preserves task history and credit', async (t) => {
  const f = fixture(t);
  const before = structuredClone(f.state());
  await f.transfer();
  const { forms, tasks, events, accounts, revision } = f.state();
  assert.equal(forms[0].review_stage, 'HR');
  assert.equal(forms[0].head_reviewer_email, null);
  assert.equal(forms[1].review_stage, 'HEAD');
  assert.equal(forms[1].head_reviewer_email, NEXT);
  assert.deepEqual(forms.slice(2), before.forms.slice(2));
  assert.equal(
    accounts.find((account) => account.email === NEXT).is_hr_head,
    1
  );
  assert.equal(accounts.find((account) => account.email === OLD).is_hr_head, 0);
  assert.equal(tasks.length, before.tasks.length);
  assert.deepEqual(tasks[2], before.tasks[2]);
  assert.equal(tasks.filter((task) => task.state !== 'COMPLETED').length, 2);
  assert.equal(tasks[0].id, 11);
  assert.equal(tasks[0].phase, 'HR');
  assert.equal(tasks[0].stage, 'HR');
  assert.equal(tasks[0].owner_email, null);
  assert.equal(tasks[0].run_started_ms, null);
  assert.equal(tasks[0].active_ms, 3720000);
  assert.equal(tasks[0].taken_ms, before.tasks[0].taken_ms);
  assert.equal(tasks[0].completed_ms, null);
  assert.equal(tasks[1].phase, 'HEAD');
  assert.equal(tasks[1].owner_email, null);
  assert.deepEqual(events[0], before.events[0]);
  const credit = events.find(
    (event) => event.task_id === 11 && event.action === 'RELEASED'
  );
  assert.equal(credit.credit_owner, OLD);
  assert.equal(credit.active_ms, 3600000);
  assert.ok(
    events.some((event) => event.task_id === 11 && event.action === 'REROUTED')
  );
  assert.ok(revision > 0);

  await assert.rejects(Tasks.takeTask(f.req(NEXT), 'FORM', 1), { status: 400 });
  await assert.rejects(
    reviewUserForm(f.req(NEXT), 1, 'REJECTED', 'Synthetic reason'),
    { status: 403 }
  );
  await assert.rejects(
    reviewUserForm(f.req(OTHER), 1, 'REJECTED', 'Synthetic reason'),
    { status: 409 }
  );
  await Tasks.takeTask(f.req(OTHER), 'FORM', 1);
  assert.equal(f.state().tasks[0].owner_email, OTHER);
  assert.equal(
    (await reviewUserForm(f.req(OTHER), 1, 'REJECTED', 'Synthetic reason'))
      .status,
    'REJECTED'
  );
  assert.equal(f.state().tasks[0].state, 'COMPLETED');
  assert.equal(f.state().tasks.length, before.tasks.length);
});

test('an unowned task moves to HR without fabricated credit or completion', async (t) => {
  const f = fixture(t, { owned: false });
  await f.transfer();
  const task = f.state().tasks[0];
  assert.equal(task.phase, 'HR');
  assert.equal(task.state, 'READY');
  assert.equal(task.active_ms, 120000);
  assert.equal(task.completed_ms, null);
  assert.equal(f.state().tasks.length, 3);
  assert.ok(f.state().events.some((event) => event.action === 'REROUTED'));
  assert.ok(!f.state().events.some((event) => event.action === 'RELEASED'));
});

test('a task event failure rolls back form routing, designation, credit and audit writes', async (t) => {
  const f = fixture(t, { failReroute: true });
  const before = structuredClone(f.state());
  await assert.rejects(f.transfer(), /Synthetic event failure/);
  assert.deepEqual(f.state(), before);
  assert.equal(f.rollbacks(), 1);
});

test('removing Head HR still rejects while pending forms need that reviewer', async (t) => {
  const f = fixture(t);
  const before = structuredClone(f.state());
  await assert.rejects(
    saveAccountChanges(f.req(ADMIN), {
      hrHeadChanged: true,
      hrHeadEmail: null
    }),
    { status: 409 }
  );
  assert.deepEqual(f.state(), before);
});

test('assigned HR and Head HR compete for one task; the owner gives one final HR approval', async (t) => {
  const f = fixture(t, { owned: false });
  const form = f.state().forms[1];
  form.head_reviewer_email = NEXT;
  form.secondary_head_reviewer_email = OLD;
  await Tasks.takeTask(f.req(NEXT), 'FORM', form.id);
  await assert.rejects(Tasks.takeTask(f.req(OLD), 'FORM', form.id), { status: 409 });
  await assert.rejects(reviewUserForm(f.req(OLD), form.id, 'APPROVED', '', 'data:image/png;base64,iVBORw0KGgo='), { status: 409 });
  assert.equal((await reviewUserForm(f.req(NEXT), form.id, 'APPROVED', '', 'data:image/png;base64,iVBORw0KGgo=')).status, 'APPROVED');
  const saved = f.state().forms[1];
  assert.equal(saved.head_signature, undefined);
  assert.equal(saved.hr_signature, 'data:image/png;base64,iVBORw0KGgo=');
  assert.deepEqual(JSON.parse(saved.form_data).hrApprovalNoticeTo, [OLD]);
  assert.equal(f.state().tasks[1].state, 'COMPLETED');
  await assert.rejects(reviewUserForm(f.req(NEXT), form.id, 'APPROVED', '', saved.hr_signature), { status: 409 });
});

test('Head HR can take and reject an HR form without a stored assignment', async (t) => {
  const f = fixture(t, { owned: false });
  const form = f.state().forms[1];
  form.head_reviewer_email = NEXT;
  form.secondary_head_reviewer_email = null;
  await assert.rejects(Tasks.takeTask(f.req(OTHER), 'FORM', form.id), { status: 400 });
  await Tasks.takeTask(f.req(OLD), 'FORM', form.id);
  assert.equal((await reviewUserForm(f.req(OLD), form.id, 'REJECTED', 'Reason')).status, 'REJECTED');
  assert.equal(JSON.parse(f.state().forms[1].form_data).hrApprovalNoticeTo, undefined);
});

test('final HR approval needs its signature even when the template normally disables HR signatures', async (t) => {
  const f = fixture(t, { owned: false });
  f.state().forms[1].head_reviewer_email = NEXT;
  await Tasks.takeTask(f.req(NEXT), 'FORM', 2);
  const before = structuredClone(f.state());
  await assert.rejects(reviewUserForm(f.req(NEXT), 2, 'APPROVED'), { status: 400 });
  assert.deepEqual(f.state(), before);
});

test('Head HR approvals create no notice to the actor, and secondary HR reviewers can finalize', async (t) => {
  const f = fixture(t, { owned: false });
  f.state().forms[1].head_reviewer_email = ADMIN;
  f.state().forms[1].secondary_head_reviewer_email = NEXT;
  await Tasks.takeTask(f.req(OLD), 'FORM', 2);
  await reviewUserForm(f.req(OLD), 2, 'APPROVED', '', 'data:image/png;base64,iVBORw0KGgo=');
  assert.deepEqual(JSON.parse(f.state().forms[1].form_data).hrApprovalNoticeTo, []);
  const form = { user_email: OTHER, submitter_role: 'HR', review_stage: 'HEAD', head_reviewer_email: ADMIN, secondary_head_reviewer_email: NEXT };
  assert.equal(FormStatus.canReviewHeadStage({ email: NEXT, role: 'HR' }, form), true);
  assert.equal(FormStatus.canReviewHeadStage({ email: 'unrelated@example.invalid', role: 'HR' }, form), false);
});

test('multiple HR reporting groups and designated Head HR use scoped review visibility', () => {
  const head = { email: OLD, role: 'HR', is_hr_head: true, perms: ['forms.review'] };
  for (const [submitter, primary, secondary] of [[OTHER, NEXT, null], ['hr-3@example.invalid', 'hr-lead-2@example.invalid', NEXT]]) {
    const form = { user_email: submitter, submitter_role: 'HR', review_stage: 'HEAD', head_reviewer_email: primary, secondary_head_reviewer_email: secondary };
    assert.equal(FormStatus.canReviewHeadStage(head, form), true);
    assert.equal(FormStatus.canReviewHeadStage({ email: primary, role: 'HR' }, form), true);
    assert.equal(FormStatus.canReviewHeadStage({ email: 'unrelated@example.invalid', role: 'HR' }, form), false);
    assert.equal(FormStatus.canReviewHeadStage({ email: submitter, role: 'HR', is_hr_head: true }, form), false);
  }
  assert.deepEqual(buildReviewScope(head, 'HEAD').whereValues, [OLD, OLD, OLD]);
  const assigned = buildReviewScope({ email: NEXT, role: 'HR', perms: ['forms.review'] }, 'HEAD');
  assert.match(assigned.whereSql, /secondary_head_reviewer_email/);
  assert.deepEqual(assigned.whereValues, [NEXT, NEXT, NEXT]);
});

test('HR document signatures contain only Employee and HR Approval, preserving verified historical approval images', () => {
  const template = { headSignatureRequired: true, hrSignatureRequired: false };
  assert.equal(FormStatus.approvalSignatureRequired(template, true, 'HR', 'HR'), true);
  const metadata = { submitterRole: 'HR', status: 'APPROVED', reviewedByRole: 'HR', reviewedBy: NEXT, headSignedBy: NEXT, headSignature: 'old-approval' };
  assert.deepEqual(FormStatus.signatureFields({ signature: 'employee' }, metadata, template), [['Employee Signature', 'employee'], ['HR Approval', 'old-approval']]);
  assert.deepEqual(FormStatus.signatureFields({ signature: 'employee' }, { ...metadata, hrSignature: 'new-approval' }, template), [['Employee Signature', 'employee'], ['HR Approval', 'new-approval']]);
  assert.equal(FormStatus.signatureFields({}, { ...metadata, reviewedByRole: 'ADMIN' }, template)[1][1], null);
  assert.equal(FormStatus.signatureFields({}, { submitterRole: 'USER' }, template)[1][0], 'Officer Signature');
});

test('ADMIN and Head HR snapshots control route wording, reviewer access, and signature fields', () => {
  const assignedAdmin = {
    user_email: OTHER,
    submitter_role: 'USER',
    review_stage: 'HEAD',
    head_reviewer_email: ADMIN,
    form_data: { _workflow: { policy: 'ADMIN_ASSIGNED', submitterRole: 'ADMIN' } }
  };
  assert.equal(FormStatus.workflowSubmitterRole(assignedAdmin), 'ADMIN');
  assert.equal(FormStatus.usesAssignedReviewStage(assignedAdmin, { headReviewRequired: false }), true);
  assert.equal(FormStatus.usesAssignedReviewStage({ ...assignedAdmin, review_stage: 'HR' }, { headReviewRequired: false }), false);
  assert.equal(FormStatus.canReviewHeadStage({ email: ADMIN, role: 'ADMIN' }, assignedAdmin), true);
  assert.equal(FormStatus.canReviewHeadStage({ email: NEXT, role: 'ADMIN' }, assignedAdmin), false);
  assert.equal(FormStatus.formatFormStatus('PENDING', 'HEAD', 'ADMIN', 'ADMIN_ASSIGNED'), 'Pending Reports To Signature');
  assert.deepEqual(
    FormStatus.signatureFields(
      { signature: 'employee' },
      { workflowPolicy: 'ADMIN_ASSIGNED', headSignature: 'reports-to', hrSignature: 'hr' },
      { headSignatureRequired: false, hrSignatureRequired: false }
    ),
    [['Employee Signature', 'employee'], ['Reports To Signature', 'reports-to'], ['HR Approval', 'hr']]
  );
  assert.equal(FormStatus.formatFormStatus('PENDING', 'HR', 'ADMIN', 'ADMIN_DIRECT'), 'Pending HR Approval');
  assert.equal(FormStatus.approvalSignatureRequired({ hrSignatureRequired: false }, false, 'ADMIN', 'HR', 'ADMIN_DIRECT'), true);
  assert.deepEqual(
    FormStatus.signatureFields(
      { signature: 'employee' },
      { workflowPolicy: 'ADMIN_DIRECT', hrSignature: 'hr' },
      { headSignatureRequired: false, hrSignatureRequired: false }
    ),
    [['Employee Signature', 'employee'], ['HR Approval', 'hr']]
  );

  const executive = {
    ...assignedAdmin,
    head_reviewer_email: NEXT,
    form_data: { _workflow: { policy: 'HR_HEAD_EXECUTIVE', submitterRole: 'HR' } }
  };
  assert.equal(FormStatus.canReviewHeadStage({ email: NEXT, role: 'HR' }, executive), true);
  assert.equal(FormStatus.canReviewHeadStage({ email: OTHER, role: 'HR', is_hr_head: true }, executive), false);
  assert.equal(FormStatus.formatFormStatus('PENDING', 'HEAD', 'HR', 'HR_HEAD_EXECUTIVE'), 'Pending Executive Approval');
  assert.deepEqual(
    FormStatus.signatureFields(
      { signature: 'employee' },
      { workflowPolicy: 'HR_HEAD_EXECUTIVE', headSignature: 'executive', hrSignature: 'must-not-display' },
      { headSignatureRequired: false, hrSignatureRequired: true }
    ),
    [['Employee Signature', 'employee'], ['Executive Approval', 'executive']]
  );

  const returnAdmin = { ...assignedAdmin, template_key: 'nexus-returns' };
  assert.equal(FormStatus.usesAssignedReviewStage(returnAdmin, { headReviewRequired: false }), true);
  assert.equal(FormStatus.canReviewHeadStage({ email: ADMIN, role: 'ADMIN' }, returnAdmin), true);
  assert.deepEqual(
    FormStatus.signatureFields(
      { signature: 'employee' },
      { workflowPolicy: 'ADMIN_ASSIGNED', headSignature: 'reports-to', hrSignature: 'hr' },
      { headSignatureRequired: false, hrSignatureRequired: false }
    ),
    [['Employee Signature', 'employee'], ['Reports To Signature', 'reports-to'], ['HR Approval', 'hr']]
  );
  const returnExecutive = { ...executive, template_key: 'nexus-returns' };
  assert.equal(FormStatus.canReviewHeadStage({ email: NEXT, role: 'HR' }, returnExecutive), true);
  assert.deepEqual(
    FormStatus.signatureFields(
      { signature: 'employee' },
      { workflowPolicy: 'HR_HEAD_EXECUTIVE', headSignature: 'executive' },
      { headSignatureRequired: false, hrSignatureRequired: false }
    ),
    [['Employee Signature', 'employee'], ['Executive Approval', 'executive']]
  );
  assert.match(
    buildReviewScope({ email: ADMIN, role: 'ADMIN', perms: ['forms.view'] }, 'HEAD').whereSql,
    /nexus-returns/
  );
});

test('Head HR approval notice is informational, unread despite another task owner, deduplicated and persistently marked read', async (t) => {
  const f = fixture(t, { owned: false });
  f.state().forms[1].head_reviewer_email = NEXT;
  await Tasks.takeTask(f.req(NEXT), 'FORM', 2);
  await reviewUserForm(f.req(NEXT), 2, 'APPROVED', '', 'data:image/png;base64,iVBORw0KGgo=');
  const identity = pool.execute.bind(pool);
  let seen = false;
  t.mock.method(pool, 'execute', async (sql, values) => {
    if (sql.includes('FROM hr_announcements') || sql.includes('FROM incident_notifications')) return [[]];
    if (sql.includes('FROM user_forms f')) {
      assert.ok(sql.includes('JSON_EXTRACT'));
      assert.ok(sql.includes('HR_APPROVAL'));
      return [[{ ...f.state().forms[1], applicant_name: 'HR employee', approver_name: 'Assigned HR',
        approval_notice: 1, unseen: seen ? 0 : 1, task_owner: NEXT, reviewed_at: '2026-12-01 09:00:00' }]];
    }
    if (sql.includes('INSERT IGNORE INTO inbox_views')) {
      assert.match(sql, /HR_APPROVAL/);
      assert.deepEqual(values, [OLD, 2]);
      seen = true;
      return [{ affectedRows: 1 }];
    }
    return identity(sql, values);
  });
  const req = f.req(OLD);
  const items = await Inbox.getInbox(req);
  assert.equal(items.length, 1);
  assert.equal(items[0].approvalNotice, true);
  assert.equal(items[0].status, 'APPROVED');
  assert.equal(items[0].unseen, true);
  assert.match(items[0].message, /Assigned HR approved/);
  assert.equal((await Inbox.getInboxNotificationCount(req)), 1);
  await Inbox.markInboxSeen(req);
  assert.equal((await Inbox.getInboxNotificationCount(req)), 0);
  assert.equal((await Inbox.getInbox(req)).length, 1);
});

test('Head HR reports-to Inbox alerts identify the requested Executive Approval', async (t) => {
  const f = fixture(t, { owned: false });
  const form = f.state().forms[1];
  Object.assign(form, {
    review_stage: 'HEAD',
    head_reviewer_email: NEXT,
    form_data: JSON.stringify({
      _workflow: { policy: 'HR_HEAD_EXECUTIVE', submitterRole: 'HR' }
    })
  });
  const identity = pool.execute.bind(pool);
  t.mock.method(pool, 'execute', async (sql, values) => {
    if (sql.includes('FROM hr_announcements') || sql.includes('FROM incident_notifications'))
      return [[]];
    if (sql.includes('FROM user_forms f')) {
      if (!sql.includes('f.head_reviewer_email')) return [[]];
      return [[{
        ...form,
        applicant_name: 'Head HR',
        workflow_policy: 'HR_HEAD_EXECUTIVE',
        task_owner: NEXT,
        unseen: 1
      }]];
    }
    return identity(sql, values);
  });
  const [item] = await Inbox.getInbox(f.req(NEXT));
  assert.match(item.title, /requires Executive Approval/);
  assert.match(item.message, /awaiting Executive Approval/);
});

test('changing Head HR preserves explicit reporting assignments and a still-authorized secondary task owner', async (t) => {
  const f = fixture(t);
  f.state().accounts.find((account) => account.email === OTHER).assigned_head_email = OLD;
  f.state().forms[1].secondary_head_reviewer_email = NEXT;
  f.state().tasks[1].owner_email = NEXT;
  await f.transfer();
  assert.equal(f.state().forms[1].head_reviewer_email, OLD);
  assert.equal(f.state().tasks[1].owner_email, NEXT);
  assert.equal(f.state().tasks[1].active_ms, 120000);
  assert.ok(!f.state().events.some((event) => event.task_id === 12 && event.action === 'RELEASED'));
});

test('HR submissions persist explicit primary/secondary assignments, with legacy fallback only when none exists', async (t) => {
  const { submitUserForm } = require('../server/services/FormService');
  const f = fixture(t);
  let primary = NEXT;
  let secondary = OLD;
  let valid = true;
  let inserted;
  const auth = pool.execute.bind(pool);
  t.mock.method(pool, 'execute', async (sql, values) => {
    if (sql.startsWith('SELECT record_id FROM employees'))
      return [[]];
    if (sql.includes('SELECT u.assigned_head_email'))
      return [[{ assigned_head_email: primary, secondary_head_email: secondary, is_hr_head: false,
        head_role: valid ? 'HR' : 'USER', head_active: 1, secondary_role: 'HR', secondary_active: 1 }]];
    const result = await auth(sql, values);
    if (sql.includes('FROM employees')) result[0][0].department = 'HR';
    return result;
  });
  t.mock.method(pool, 'query', async (sql) => {
    assert.match(sql, /is_hr_head = 1/);
    assert.equal(primary, null);
    return [[{ email: OLD }]];
  });
  const execute = f.db.execute;
  f.db.execute = async (sql, values) => {
    if (sql.includes('INSERT INTO user_forms')) { inserted = values; return [{ insertId: 9 }]; }
    if (sql.includes('sequence_value')) return [[{ sequence_value: 0 }]];
    if (sql.includes('SELECT submitted_at')) return [[{ submitted_at: '2026-12-01' }]];
    if (sql.includes('control_no = ?')) return [{ affectedRows: 1 }];
    return execute(sql, values);
  };
  t.mock.method(Tasks, 'sync', async () => {});
  const values = { date: '2026-12-01', particulars: 'Please deduct the agreed purchase amount from my next salary.',
    amount: 100, employeeAcknowledgment: true, signature: 'data:image/png;base64,iVBORw0KGgo=', hrApprovalNoticeTo: [OTHER] };
  await submitUserForm(f.req(OTHER), 'authority-to-deduct', values);
  assert.deepEqual(inserted.slice(3), ['HEAD', NEXT, OLD]);
  assert.equal(JSON.parse(inserted[2]).hrApprovalNoticeTo, undefined);
  primary = null;
  secondary = null;
  await submitUserForm(f.req(OTHER), 'authority-to-deduct', values);
  assert.deepEqual(inserted.slice(3), ['HEAD', OLD, null]);
  primary = NEXT;
  valid = false;
  await assert.rejects(submitUserForm(f.req(OTHER), 'authority-to-deduct', values), { status: 409 });
});

test('ADMIN forms route directly to HR without a linked Reports To and preserve display-only text', async (t) => {
  const { submitUserForm } = require('../server/services/FormService');
  const f = fixture(t);
  f.state().accounts.push({ email: NEXT, role: 'ADMIN', active: 1 });
  let primary = null;
  let inserted;
  const auth = pool.execute.bind(pool);
  t.mock.method(pool, 'execute', async (sql, values) => {
    if (sql.startsWith('SELECT record_id FROM employees'))
      return [[]];
    if (sql.includes('SELECT owner.role AS owner_role'))
      return primary ? [[{ email: primary, full_name: 'Linked Reports To Admin', active: 1 }]] : [[]];
    if (sql.includes('SELECT u.assigned_head_email'))
      return [[{
        assigned_head_email: primary,
        secondary_head_email: null,
        is_hr_head: false,
        head_role: primary ? 'ADMIN' : null,
        head_active: primary ? 1 : null,
        secondary_role: null,
        secondary_active: null
      }]];
    const result = await auth(sql, values);
    if (sql.includes('FROM employees') && result[0]?.[0]) result[0][0].department = 'HR';
    return result;
  });
  const execute = f.db.execute;
  f.db.execute = async (sql, values) => {
    if (sql.includes('INSERT INTO user_forms')) { inserted = values; return [{ insertId: 9 }]; }
    if (sql.includes('sequence_value')) return [[{ sequence_value: 0 }]];
    if (sql.includes('SELECT submitted_at')) return [[{ submitted_at: '2026-12-01' }]];
    if (sql.includes('control_no = ?')) return [{ affectedRows: 1 }];
    return execute(sql, values);
  };
  t.mock.method(Tasks, 'sync', async () => {});
  const values = {
    reportsTo: 'Display-only manager',
    reason: 'The time entry was missed during a device outage.',
    timeRecords: [{ date: '2026-12-01', inStart: '08:00' }],
    signature: 'data:image/png;base64,iVBORw0KGgo='
  };

  await submitUserForm(f.req(ADMIN), 'nexus-no-in-out', values);
  assert.deepEqual(inserted.slice(3), ['HR', null, null]);
  assert.equal(JSON.parse(inserted[2]).reportsTo, 'Display-only manager');
  assert.deepEqual(JSON.parse(inserted[2])._workflow, {
    policy: 'ADMIN_DIRECT',
    submitterRole: 'ADMIN'
  });

  primary = NEXT;
  await submitUserForm(f.req(ADMIN), 'nexus-no-in-out', values);
  assert.deepEqual(inserted.slice(3), ['HEAD', NEXT, null]);
  assert.equal(JSON.parse(inserted[2]).reportsTo, 'Linked Reports To Admin');
  assert.deepEqual(JSON.parse(inserted[2])._workflow, {
    policy: 'ADMIN_ASSIGNED',
    submitterRole: 'ADMIN'
  });
});

test('assigned ADMIN forwards an HR form without a third signature or final approval privileges', async (t) => {
  const f = fixture(t, { owned: false });
  f.state().forms[1].head_reviewer_email = ADMIN;
  let synchronized = false;
  t.mock.method(Tasks, 'sync', async () => { synchronized = true; });
  const result = await reviewUserForm(f.req(ADMIN), 2, 'APPROVED');
  assert.equal(result.status, 'PENDING');
  assert.equal(result.reviewStage, 'HR');
  assert.equal(f.state().forms[1].review_stage, 'HR');
  assert.equal(f.state().forms[1].head_signature, null);
  assert.equal(f.state().forms[1].hr_signature, undefined);
  assert.equal(synchronized, true);
  await assert.rejects(reviewUserForm(f.req(ADMIN), 2, 'APPROVED'), { status: 403 });
});

test('ADMIN assigned-stage forms forward to HR for a separate final signature', async (t) => {
  const f = fixture(t, { owned: false });
  const form = f.state().forms[1];
  Object.assign(form, {
    user_email: OTHER,
    review_stage: 'HEAD',
    head_reviewer_email: ADMIN,
    form_data: JSON.stringify({
      signature: 'employee',
      _workflow: { policy: 'ADMIN_ASSIGNED', submitterRole: 'ADMIN' }
    })
  });
  f.state().tasks.push({
    id: 99, resource_type: 'FORM', resource_id: form.id, phase: 'HR', stage: 'HR',
    state: 'READY', owner_email: null, active_ms: 0, run_started_ms: null,
    taken_ms: null, updated_ms: NOW, completed_ms: null, waiting_reason: ''
  });
  t.mock.method(Tasks, 'sync', async () => {});
  const reportsToSignature = 'data:image/png;base64,iVBORw0KGgo=';
  const forwarded = await reviewUserForm(f.req(ADMIN), form.id, 'APPROVED', '', reportsToSignature);
  assert.equal(forwarded.reviewStage, 'HR');
  assert.equal(form.review_stage, 'HR');
  assert.equal(form.head_signature, reportsToSignature);
  assert.equal(FormStatus.usesAssignedReviewStage({
    review_stage: form.review_stage,
    form_data: form.form_data
  }, { headReviewRequired: false }), false);

  await Tasks.takeTask(f.req(OLD), 'FORM', form.id);
  const hrApproval = 'data:image/png;base64,iVBORw0KGgo=';
  assert.equal((await reviewUserForm(f.req(OLD), form.id, 'APPROVED', '', hrApproval)).status, 'APPROVED');
  assert.equal(form.hr_signature, hrApproval);
});

test('final accountability approval stays pending when its Tag # became occupied', async (t) => {
  const f = fixture(t, { owned: false });
  const form = f.state().forms[0];
  Object.assign(form, {
    user_email: NEXT,
    template_key: 'nexus-accountability',
    status: 'PENDING',
    review_stage: 'HR',
    head_reviewer_email: null,
    submitter_role: 'USER',
    form_data: JSON.stringify({
      signature: 'data:image/png;base64,iVBORw0KGgo=',
      _workflow: { submitterRole: 'USER' },
      _assetEmployeeId: 'EMP-000001',
      propertyRecords: [
        { particulars: 'Laptop', quantity: 1, tagNumber: 'Tag-1' }
      ]
    })
  });
  f.state().forms.push({
    id: 99,
    user_email: OTHER,
    control_no: 'NAC-2026-000099',
    template_key: 'nexus-accountability',
    status: 'APPROVED',
    review_stage: 'HR',
    form_data: JSON.stringify({
      _assetEmployeeId: 'EMP-000002',
      propertyRecords: [
        { particulars: 'Dock', quantity: 1, tagNumber: ' tag-1 ' }
      ]
    })
  });
  t.mock.method(Tasks, 'assertOwner', async () => {});
  t.mock.method(Tasks, 'sync', async () => {});

  await assert.rejects(
    reviewUserForm(
      f.req(OLD),
      form.id,
      'APPROVED',
      '',
      'data:image/png;base64,iVBORw0KGgo='
    ),
    (error) => error.status === 409 && /Change duplicate tags/.test(error.message)
  );
  assert.equal(f.state().forms[0].status, 'PENDING');
  assert.equal(f.assetLockHeld(), false);
});

test('Head HR Executive Approval finalizes for its assigned ADMIN only when no HR reviewer is linked', async (t) => {
  const adminFixture = fixture(t, { owned: false });
  const adminForm = adminFixture.state().forms[1];
  Object.assign(adminForm, {
    user_email: OTHER,
    review_stage: 'HEAD',
    head_reviewer_email: ADMIN,
    secondary_head_reviewer_email: null,
    form_data: JSON.stringify({
      signature: 'employee',
      _workflow: { policy: 'HR_HEAD_EXECUTIVE', submitterRole: 'HR' }
    })
  });
  t.mock.method(Tasks, 'sync', async () => {});
  await assert.rejects(
    reviewUserForm(adminFixture.req(NEXT), adminForm.id, 'APPROVED', '', 'data:image/png;base64,iVBORw0KGgo='),
    { status: 403 }
  );
  const adminSignature = 'data:image/png;base64,iVBORw0KGgo=';
  assert.equal((await reviewUserForm(adminFixture.req(ADMIN), adminForm.id, 'APPROVED', '', adminSignature)).status, 'APPROVED');
  assert.equal(adminFixture.state().forms[1].head_signature, adminSignature);
  assert.equal(adminFixture.state().forms[1].hr_signature, null);
});

test('assigned HR Reports To takes the Executive Approval task and finalizes once', async (t) => {
  const f = fixture(t, { owned: false });
  const form = f.state().forms[1];
  Object.assign(form, {
    review_stage: 'HEAD',
    head_reviewer_email: NEXT,
    secondary_head_reviewer_email: null,
    form_data: JSON.stringify({
      signature: 'employee',
      _workflow: { policy: 'HR_HEAD_EXECUTIVE', submitterRole: 'HR' }
    })
  });
  await Tasks.takeTask(f.req(NEXT), 'FORM', form.id);
  const signature = 'data:image/png;base64,iVBORw0KGgo=';
  assert.equal((await reviewUserForm(f.req(NEXT), form.id, 'APPROVED', '', signature)).status, 'APPROVED');
  assert.equal(form.head_signature, signature);
  assert.equal(form.hr_signature, null);
  assert.equal(f.state().tasks.find((task) => task.phase === 'HEAD' && task.resource_id === form.id).state, 'COMPLETED');
});

test('Admin assignment offers the HR employee current Reports To even when an older form stored only Head HR', async (t) => {
  const f = fixture(t, { owned: false });
  f.state().accounts.find((account) => account.email === OTHER).assigned_head_email = NEXT;
  const auth = pool.execute.bind(pool);
  t.mock.method(pool, 'execute', async (sql, values) => {
    if (sql.includes('FROM user_forms f')) {
      const form = f.state().forms[1];
      return [[{ ...form, current_head_email: NEXT, current_secondary_head_email: null }]];
    }
    if (sql.includes("WHERE active = 1 AND role = 'HR'")) return [f.state().accounts.filter((account) => account.role === 'HR')];
    return auth(sql, values);
  });
  const choices = await Tasks.assignees(f.req(ADMIN), 'FORM', 2);
  assert.ok(choices.some((account) => account.email === OLD));
  assert.ok(choices.some((account) => account.email === NEXT), 'Reports To reviewer is missing from Admin task assignment');
  assert.ok(!choices.some((account) => account.email === OTHER));
});

test('Admin explicitly repairs an old HR form reviewer snapshot and the assigned HR can finalize it', async (t) => {
  const f = fixture(t, { owned: false });
  Object.assign(f.state().accounts.find((account) => account.email === OTHER), {
    assigned_head_email: NEXT, secondary_head_email: OLD
  });
  await assert.rejects(Tasks.takeTask(f.req(NEXT), 'FORM', 2), { status: 400 });
  await Tasks.reassignTask(f.req(ADMIN), 'FORM', 2, NEXT, 'Use the current reporting assignment.');
  const form = f.state().forms[1];
  assert.equal(form.head_reviewer_email, NEXT);
  assert.equal(form.secondary_head_reviewer_email, OLD);
  assert.equal(f.state().tasks[1].owner_email, NEXT);
  assert.ok(f.state().audit.some((entry) => entry[1] === 'FORM_REVIEWERS_UPDATED'));
  assert.equal((await reviewUserForm(f.req(NEXT), 2, 'APPROVED', '', 'data:image/png;base64,iVBORw0KGgo=')).status, 'APPROVED');
});

test('failed reassignment rolls back the old HR form reviewer snapshot, owner, audit and history', async (t) => {
  const f = fixture(t, { failReassign: true });
  f.state().accounts.find((account) => account.email === OTHER).assigned_head_email = NEXT;
  const before = structuredClone(f.state());
  await assert.rejects(Tasks.reassignTask(f.req(ADMIN), 'FORM', 2, NEXT, 'Use current Reports To.'), /Synthetic reassignment failure/);
  assert.deepEqual(f.state(), before);
});
