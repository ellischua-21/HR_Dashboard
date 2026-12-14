const crypto = require('node:crypto');
const { pool } = require('../db/database');
const { requirePerm } = require('../middleware/Auth');
const { httpError } = require('../utils/HttpError');
const {
  acquireEmployeeIdentityLockForService
} = require('../utils/EmployeeIdentityLock');
const { isSeparationDue } = require('../utils/Validation');
const { SEPARATED_STATUSES } = require('../config/EmployeeSchema');
const { manilaDate } = require('../../shared/DateUtils');
const { assignedReviewerRoles } = require('../../shared/FormStatus');
const { canAssignDepartmentHead } = require('../../shared/IncidentWorkflow');
const { logAudit } = require('./AuditService');
const Tasks = require('./TaskService');
const HrFormReviewMigration = require('./HrFormReviewMigrationService');

const MAX_ITEMS = 200;
const hash = (value) =>
  crypto.createHash('sha256').update(String(value)).digest('hex');
const dutyKey = (value) => `D-${hash(value)}`;
const same = (first, second) =>
  String(first || '')
    .trim()
    .toLowerCase() ===
  String(second || '')
    .trim()
    .toLowerCase();
const cleanEmail = (value) =>
  String(value || '')
    .trim()
    .toLowerCase();
function validateRecordId(recordId) {
  if (
    typeof recordId !== 'string' ||
    !recordId.trim() ||
    recordId.trim().length > 191 ||
    /[\u0000-\u001f\u007f]/.test(recordId)
  )
    throw httpError('Choose a valid employee record.', 400);
  return recordId.trim();
}
const parseJson = (value) =>
  typeof value === 'string' ? JSON.parse(value || '{}') : value || {};

async function authorized(req) {
  const user = await requirePerm(req, 'emp.archive');
  if (!['HR', 'ADMIN'].includes(user.role))
    throw httpError(
      'Only HR and ADMIN can manage employee responsibilities.',
      403
    );
  return user;
}

function makeDuty(
  kind,
  resourceType,
  resourceId,
  slot,
  sourceEmail,
  detail,
  meta = {}
) {
  const rawKey = `${kind}:${resourceType}:${resourceId}:${slot}`.toLowerCase();
  return {
    dutyKey: dutyKey(rawKey),
    rawKey,
    kind,
    resourceType,
    resourceId: String(resourceId),
    slot,
    sourceEmail: cleanEmail(sourceEmail),
    detail: String(detail || '').slice(0, 255),
    ...meta
  };
}

async function accountForEmployee(db, employee) {
  const [rows] = await db.execute(
    `SELECT email, full_name, role, active, is_hr_head, is_setup_admin, employee_record_id FROM user_roles WHERE employee_record_id = ? ORDER BY email LIMIT 2`,
    [employee.record_id]
  );
  if (rows.length > 1)
    throw httpError(
      'The archived employee has more than one linked account; resolve the identity first.',
      409
    );
  return rows[0] || null;
}

async function eligibleAccount(db, email, roles, allowSetupAdmin = false) {
  const [[account]] = await db.execute(
    `SELECT u.email, u.full_name, u.role, u.active, u.is_hr_head,
      u.is_setup_admin, u.employee_record_id, e.record_status, e.status,
      e.separation_date
     FROM user_roles u LEFT JOIN employees e ON e.record_id = u.employee_record_id
     WHERE LOWER(u.email) = LOWER(?) AND u.active = 1 LIMIT 1`,
    [email]
  );
  if (!account || !roles.includes(account.role)) return null;
  if (
    allowSetupAdmin &&
    account.role === 'ADMIN' &&
    account.is_setup_admin &&
    !account.employee_record_id
  )
    return account;
  if (!account.employee_record_id || account.record_status === 'Archived')
    return null;
  return isSeparationDue(account, manilaDate()) ? null : account;
}

async function eligibleForDuty(db, duty, email, employeeEmail) {
  const recipient = cleanEmail(email);
  if (!recipient || same(recipient, employeeEmail)) return null;
  switch (duty.kind) {
    case 'REPORTING_ACCOUNT': {
      const [[owner]] = await db.execute(
        'SELECT role, email FROM user_roles WHERE LOWER(email) = LOWER(?)',
        [duty.ownerEmail]
      );
      if (!owner) return null;
      return eligibleAccount(
        db,
        recipient,
        assignedReviewerRoles(owner.role),
        owner.role === 'HR'
      );
    }
    case 'ACCOUNT_REQUEST': {
      const [[request]] = await db.execute(
        'SELECT assigned_role FROM account_requests WHERE id = ?',
        [duty.resourceId]
      );
      return request
        ? eligibleAccount(
            db,
            recipient,
            assignedReviewerRoles(request.assigned_role),
            request.assigned_role === 'HR'
          )
        : null;
    }
    case 'FORM_REVIEW': {
      const [[form]] = await db.execute(
        `SELECT f.user_email, COALESCE(JSON_UNQUOTE(JSON_EXTRACT(f.form_data,'$._workflow.submitterRole')),u.role) AS submitter_role FROM user_forms f LEFT JOIN user_roles u ON u.email=f.user_email WHERE f.id=?`,
        [duty.resourceId]
      );
      const allowed =
        form?.submitter_role === 'HR'
          ? ['HR', 'ADMIN']
          : assignedReviewerRoles(form?.submitter_role);
      return form
        ? eligibleAccount(db, recipient, allowed, form.submitter_role === 'HR')
        : null;
    }
    case 'HR_TASK': {
      const current = await Tasks.source(
        db,
        duty.taskType,
        Number(duty.resourceId)
      );
      const account = await eligibleAccount(db, recipient, ['HR']);
      return current && account && current.canTake(account) ? account : null;
    }
    case 'HEAD_HR':
      return eligibleAccount(db, recipient, ['HR']);
    case 'INCIDENT_DEPARTMENT': {
      const name = duty.department || duty.resourceId;
      const account = await eligibleAccount(db, recipient, [
        'HEAD',
        'ADMIN',
        'HR'
      ]);
      if (
        !account ||
        (name.toLowerCase() === 'heads' && account.role !== 'ADMIN')
      )
        return null;
      if (!canAssignDepartmentHead(account, name)) return null;
      return account;
    }
    case 'INCIDENT_MANAGEMENT_DEFAULT':
      return eligibleAccount(db, recipient, ['ADMIN']);
    case 'INCIDENT_CASE_HEAD':
    case 'INCIDENT_CASE_MANAGEMENT': {
      const [[incident]] = await db.execute(
        `SELECT r.reporter_email, r.reported_employee_email, r.department,
          r.assigned_head_email, w.management_email, w.phase, w.head_pool
         FROM incident_reports r JOIN incident_workflows w ON w.incident_id=r.id
         WHERE r.id=? AND r.workflow_version=2 AND r.status <> 'CLOSED'`,
        [duty.resourceId]
      );
      if (!incident) return null;
      const [participants] = await db.execute(
        `SELECT u.email FROM incident_participants p JOIN user_roles u
          ON u.employee_record_id=p.employee_record_id WHERE p.incident_id=?`,
        [duty.resourceId]
      );
      if (
        [
          incident.reporter_email,
          incident.reported_employee_email,
          ...participants.map((row) => row.email)
        ].some((value) => same(value, recipient))
      )
        return null;
      if (duty.kind === 'INCIDENT_CASE_MANAGEMENT')
        return eligibleAccount(db, recipient, ['ADMIN']);
      const account = await eligibleAccount(db, recipient, [
        'HEAD',
        'ADMIN',
        'HR'
      ]);
      if (!account || !canAssignDepartmentHead(account, incident.department))
        return null;
      const [[assigned]] = await db.execute(
        'SELECT 1 FROM incident_department_reviewers WHERE LOWER(department)=LOWER(?) AND LOWER(reviewer_email)=LOWER(?)',
        [incident.department, recipient]
      );
      return assigned ? account : null;
    }
    default:
      return null;
  }
}

async function collectLiveDuties(db, employee, account) {
  const duties = [];
  const email = cleanEmail(account?.email);
  if (!email) {
    const [open] = await db.execute(
      `SELECT * FROM employee_responsibility_queue WHERE state='OPEN'
        AND source_employee_id=? ORDER BY id`
    );
    return open.map((item) => ({
      dutyKey: item.duty_key,
      rawKey: item.duty_key,
      kind: item.duty_kind,
      resourceType: item.resource_type,
      resourceId: item.resource_id,
      slot: item.slot,
      sourceEmail: cleanEmail(item.source_email),
      detail: item.detail,
      queueId: Number(item.id),
      revision: Number(item.revision),
      queueOnly: true,
      employeeRecordId: item.source_employee_id,
      ownerEmail:
        item.duty_kind === 'REPORTING_ACCOUNT' ? item.resource_id : undefined,
      taskType: item.duty_kind === 'HR_TASK' ? item.resource_type : undefined
    }));
  }
  if (account.is_hr_head)
    duties.push(
      makeDuty(
        'HEAD_HR',
        'USER_ROLE',
        email,
        'singleton',
        email,
        'Head HR designation'
      )
    );

  const [accounts] = await db.execute(
    `SELECT email, full_name, role, assigned_head_email, secondary_head_email
     FROM user_roles WHERE LOWER(assigned_head_email)=LOWER(?)
       OR LOWER(secondary_head_email)=LOWER(?) ORDER BY email`,
    [email, email]
  );
  for (const owner of accounts) {
    for (const [slot, value] of [
      ['primary', owner.assigned_head_email],
      ['secondary', owner.secondary_head_email]
    ])
      if (same(value, email)) {
        const duty = makeDuty(
          'REPORTING_ACCOUNT',
          'USER_ROLE',
          owner.email,
          slot,
          email,
          `${owner.full_name || owner.email} · ${slot} reviewer`,
          { ownerEmail: owner.email, ownerRole: owner.role }
        );
        if (
          slot === 'primary' &&
          owner.secondary_head_email &&
          !same(owner.secondary_head_email, email)
        ) {
          const secondary = await eligibleForDuty(
            db,
            duty,
            owner.secondary_head_email,
            email
          );
          if (secondary) duty.suggestedReplacement = secondary.email;
        }
        duties.push(duty);
      }
  }
  const [requests] = await db.execute(
    `SELECT id, full_name, email, assigned_role, assigned_head_email, secondary_head_email
     FROM account_requests WHERE LOWER(assigned_head_email)=LOWER(?)
       OR LOWER(secondary_head_email)=LOWER(?) ORDER BY id`,
    [email, email]
  );
  for (const row of requests)
    for (const [slot, value] of [
      ['primary', row.assigned_head_email],
      ['secondary', row.secondary_head_email]
    ])
      if (same(value, email)) {
        const duty = makeDuty(
          'ACCOUNT_REQUEST',
          'ACCOUNT_REQUEST',
          row.id,
          slot,
          email,
          `${row.full_name} · pending account request`,
          { requestEmail: row.email }
        );
        if (
          slot === 'primary' &&
          row.secondary_head_email &&
          !same(row.secondary_head_email, email)
        ) {
          const secondary = await eligibleForDuty(
            db,
            duty,
            row.secondary_head_email,
            email
          );
          if (secondary) duty.suggestedReplacement = secondary.email;
        }
        duties.push(duty);
      }

  const [forms] = await db.execute(
    `SELECT f.id, f.control_no, f.user_email, f.template_key, f.form_data,
      f.head_reviewer_email, f.secondary_head_reviewer_email,
      COALESCE(JSON_UNQUOTE(JSON_EXTRACT(f.form_data,'$._workflow.submitterRole')),u.role) AS submitter_role
     FROM user_forms f LEFT JOIN user_roles u ON u.email=f.user_email
     WHERE f.status='PENDING' AND f.review_stage='HEAD' AND f.head_signature IS NULL
       AND (LOWER(f.head_reviewer_email)=LOWER(?) OR LOWER(f.secondary_head_reviewer_email)=LOWER(?))
     ORDER BY f.id`,
    [email, email]
  );
  for (const form of forms) {
    const data = parseJson(form.form_data);
    if (data?._workflow?.assignmentState === 'NEEDS_ASSIGNMENT') continue;
    for (const [slot, value] of [
      ['primary', form.head_reviewer_email],
      ['secondary', form.secondary_head_reviewer_email]
    ])
      if (same(value, email)) {
        const duty = makeDuty(
          'FORM_REVIEW',
          'FORM',
          form.id,
          slot,
          email,
          `${form.control_no || 'Pending form'} · ${form.template_key}`,
          { submitterRole: form.submitter_role }
        );
        if (
          slot === 'primary' &&
          form.secondary_head_reviewer_email &&
          !same(form.secondary_head_reviewer_email, email)
        ) {
          const secondary = await eligibleForDuty(
            db,
            duty,
            form.secondary_head_reviewer_email,
            email
          );
          if (secondary) duty.suggestedReplacement = secondary.email;
        }
        duties.push(duty);
      }
  }

  const [tasks] = await db.execute(
    `SELECT id, resource_type, resource_id, phase, stage FROM hr_tasks
     WHERE LOWER(owner_email)=LOWER(?) AND state NOT IN ('COMPLETED','ARCHIVED') ORDER BY id`,
    [email]
  );
  for (const task of tasks)
    duties.push(
      makeDuty(
        'HR_TASK',
        task.resource_type,
        task.id,
        'owner',
        email,
        `${task.resource_type} ${task.resource_id} · ${task.stage}`,
        { taskType: task.resource_type, taskPhase: task.phase }
      )
    );

  const [departments] = await db.execute(
    'SELECT department FROM incident_department_reviewers WHERE LOWER(reviewer_email)=LOWER(?) ORDER BY department',
    [email]
  );
  for (const row of departments) {
    const duty = makeDuty(
      'INCIDENT_DEPARTMENT',
      'DEPARTMENT',
      row.department,
      'reviewer',
      email,
      `${row.department} incident reviewer`,
      { department: row.department }
    );
    if (row.department.toLowerCase() === 'heads') {
      const [peers] = await db.execute(
        'SELECT reviewer_email FROM incident_department_reviewers WHERE LOWER(department)=LOWER(?) AND LOWER(reviewer_email)<>LOWER(?) ORDER BY reviewer_email',
        [row.department, email]
      );
      for (const peer of peers) {
        if (await eligibleForDuty(db, duty, peer.reviewer_email, email)) {
          duty.suggestedReplacement = peer.reviewer_email;
          break;
        }
      }
    }
    duties.push(duty);
  }

  const [[settings]] = await db.execute(
    'SELECT management_email FROM incident_workflow_settings WHERE id=1'
  );
  if (same(settings?.management_email, email))
    duties.push(
      makeDuty(
        'INCIDENT_MANAGEMENT_DEFAULT',
        'CONFIG',
        '1',
        'management',
        email,
        'Default incident Management approver'
      )
    );

  const [incidents] = await db.execute(
    `SELECT r.id, r.case_number, r.department, r.assigned_head_email,
      w.management_email, w.phase
     FROM incident_reports r JOIN incident_workflows w ON w.incident_id=r.id
     WHERE r.workflow_version=2 AND r.status <> 'CLOSED'
       AND ((w.phase='HEAD' AND LOWER(r.assigned_head_email)=LOWER(?))
         OR (w.phase='MANAGEMENT' AND LOWER(w.management_email)=LOWER(?)))
     ORDER BY r.id`,
    [email, email]
  );
  for (const row of incidents) {
    if (row.phase === 'HEAD')
      duties.push(
        makeDuty(
          'INCIDENT_CASE_HEAD',
          'INCIDENT',
          row.id,
          'head',
          email,
          `${row.case_number} · ${row.department} assigned reviewer`,
          { department: row.department }
        )
      );
    else
      duties.push(
        makeDuty(
          'INCIDENT_CASE_MANAGEMENT',
          'INCIDENT',
          row.id,
          'management',
          email,
          `${row.case_number} · Management approval`,
          { department: row.department }
        )
      );
  }

  const flags = await personalFlags(db, email, employee.record_id);
  for (const flag of flags)
    if (flag.count > 0)
      duties.push(
        makeDuty(
          'PERSONAL_OBLIGATION',
          'PERSONAL',
          flag.key,
          'employee',
          email,
          `${flag.label} (${flag.count}) · remains with the employee`,
          {
            employeeRecordId: employee.record_id,
            personalCount: flag.count
          }
        )
      );

  const [open] = await db.execute(
    `SELECT * FROM employee_responsibility_queue WHERE state='OPEN'
      AND (source_employee_id=? OR LOWER(source_email)=LOWER(?)) ORDER BY id`,
    [employee.record_id, email]
  );
  for (const item of open) {
    const live = duties.find((duty) => duty.dutyKey === item.duty_key);
    if (live) {
      live.queueId = Number(item.id);
      live.revision = Number(item.revision);
    } else
      duties.push({
        dutyKey: item.duty_key,
        rawKey: item.duty_key,
        kind: item.duty_kind,
        resourceType: item.resource_type,
        resourceId: item.resource_id,
        slot: item.slot,
        sourceEmail: cleanEmail(item.source_email),
        detail: item.detail,
        queueId: Number(item.id),
        revision: Number(item.revision),
        queueOnly: true,
        employeeRecordId: item.source_employee_id,
        ownerEmail:
          item.duty_kind === 'REPORTING_ACCOUNT' ? item.resource_id : undefined,
        taskType: item.duty_kind === 'HR_TASK' ? item.resource_type : undefined
      });
  }
  return duties;
}

async function personalFlags(db, email, employeeRecordId) {
  const [[forms]] = await db.execute(
    `SELECT COUNT(*) AS pending,
      SUM(template_key IN ('nexus-accountability','nexus-returns')) AS propertyForms,
      SUM(template_key='leave-2026') AS leaveForms
     FROM user_forms WHERE LOWER(user_email)=LOWER(?) AND status='PENDING'`,
    [email]
  );
  const [[incidents]] = await db.execute(
    `SELECT COUNT(*) AS cases FROM incident_reports WHERE status <> 'CLOSED'
      AND (LOWER(reporter_email)=LOWER(?) OR LOWER(reported_employee_email)=LOWER(?)
        OR EXISTS (SELECT 1 FROM incident_participants p WHERE p.incident_id=incident_reports.id AND p.employee_record_id=?))`,
    [email, email, employeeRecordId]
  );
  const [[responses]] = await db.execute(
    `SELECT COUNT(*) AS total FROM incident_information_requests
     WHERE status='PENDING' AND LOWER(recipient_email)=LOWER(?)`,
    [email]
  );
  const heldAssets = await require('./AssetService').getCurrentAssetCount(
    db,
    employeeRecordId
  );
  return [
    {
      key: 'forms',
      label: 'Pending personal forms',
      count: Number(forms.pending || 0)
    },
    {
      key: 'property',
      label: 'Pending property or return forms',
      count: Number(forms.propertyForms || 0)
    },
    {
      key: 'heldAssets',
      label: 'Currently held property assets',
      count: heldAssets
    },
    {
      key: 'leave',
      label: 'Pending leave or Offset forms',
      count: Number(forms.leaveForms || 0)
    },
    {
      key: 'incidents',
      label: 'Open incident participation or response',
      count: Number(incidents.cases || 0) + Number(responses.total || 0)
    }
  ];
}

function snapshotRevision(employee, duties) {
  return hash(
    JSON.stringify({
      recordId: employee.record_id,
      status: employee.record_status,
      separationDate: employee.separation_date,
      duties: duties.map(
        ({ dutyKey, sourceEmail, resourceId, slot, revision, detail }) => ({
          dutyKey,
          sourceEmail,
          resourceId,
          slot,
          revision: revision || 0,
          detail
        })
      )
    })
  );
}

async function preview(req, recordId) {
  const actor = await authorized(req);
  recordId = validateRecordId(recordId);
  const [rows] = await pool.execute(
    `SELECT record_id, name, status, separation_date, record_status
     FROM employees WHERE record_id=?`,
    [recordId]
  );
  if (!rows.length) throw httpError('Employee not found.', 404);
  const employee = rows[0];
  const account = await accountForEmployee(pool, employee);
  const duties = await collectLiveDuties(pool, employee, account);
  const candidates = await candidateList(pool);
  return {
    employee: {
      recordId: employee.record_id,
      name: employee.name,
      status: employee.status,
      separationDate: employee.separation_date,
      archived: employee.record_status === 'Archived',
      futureSeparation:
        SEPARATED_STATUSES.includes(employee.status) &&
        employee.separation_date &&
        String(employee.separation_date).slice(0, 10) > manilaDate()
    },
    revision: snapshotRevision(employee, duties),
    duties: await Promise.all(
      duties.map(async (item) => ({
        dutyKey: item.dutyKey,
        kind: item.kind,
        slot: item.slot,
        detail: item.detail,
        suggestedReplacement: item.suggestedReplacement || '',
        candidates: (
          await Promise.all(
            candidates.map(async (candidate) =>
              (await eligibleForDuty(
                pool,
                item,
                candidate.email,
                account?.email
              ))
                ? candidate
                : null
            )
          )
        ).filter(Boolean)
      }))
    ),
    personalFlags: account
      ? await personalFlags(pool, account.email, employee.record_id)
      : [],
    unresolved: await listOpenForEmployee(pool, employee.record_id),
    mayArchive: actor.role === 'HR' || actor.role === 'ADMIN'
  };
}

async function candidateList(db) {
  const [rows] = await db.execute(
    `SELECT u.email, COALESCE(NULLIF(u.full_name,''),u.email) AS name,
      u.role, u.is_hr_head, u.employee_record_id, e.record_status, e.status, e.separation_date
     FROM user_roles u LEFT JOIN employees e ON e.record_id=u.employee_record_id
     WHERE u.active=1 AND (u.employee_record_id IS NULL AND u.role='ADMIN' AND u.is_setup_admin=1
       OR u.employee_record_id IS NOT NULL AND e.record_status <> 'Archived')
     ORDER BY name, u.email`
  );
  return rows
    .filter(
      (row) =>
        (row.role === 'ADMIN' &&
          row.is_setup_admin &&
          !row.employee_record_id) ||
        !isSeparationDue(row, manilaDate())
    )
    .map((row) => ({
      email: row.email,
      name: row.name,
      role: row.role,
      isHeadHr: Boolean(row.is_hr_head)
    }));
}

async function listOpenForEmployee(db, recordId) {
  const [rows] = await db.execute(
    `SELECT id, duty_key, duty_kind, resource_type, resource_id, slot,
      detail, source_email, revision, created_at
     FROM employee_responsibility_queue WHERE state='OPEN'
       AND source_employee_id=? ORDER BY created_at,id LIMIT ?`,
    [recordId, MAX_ITEMS]
  );
  return rows.map((row) => ({
    id: Number(row.id),
    dutyKey: row.duty_key,
    kind: row.duty_kind,
    reference: row.detail,
    slot: row.slot,
    sourceEmail: row.source_email,
    revision: Number(row.revision),
    createdAt: row.created_at
  }));
}

async function listOpen(req) {
  await authorized(req);
  const [rows] = await pool.execute(
    `SELECT q.id, q.source_employee_id AS employeeId, q.source_email AS sourceEmail,
      q.duty_kind AS kind, q.resource_type AS resourceType, q.resource_id AS resourceId,
      q.slot, q.detail, q.revision, q.created_at AS createdAt,
      COALESCE(NULLIF(e.name,''),q.source_email) AS employeeName
     FROM employee_responsibility_queue q LEFT JOIN employees e ON e.record_id=q.source_employee_id
     WHERE q.state='OPEN' ORDER BY q.created_at,q.id`
  );
  return rows.map((row) => ({
    ...row,
    id: Number(row.id),
    revision: Number(row.revision)
  }));
}

async function ensureQueueRow(db, employee, duty, actor) {
  const key =
    duty.dutyKey ||
    dutyKey(
      duty.rawKey ||
        `${duty.kind}:${duty.resourceType}:${duty.resourceId}:${duty.slot}`
    );
  const [[existing]] = await db.execute(
    "SELECT id FROM employee_responsibility_queue WHERE active_key=? AND state='OPEN' FOR UPDATE",
    [key]
  );
  if (existing) {
    const [[current]] = await db.execute(
      'SELECT source_employee_id,source_email,detail FROM employee_responsibility_queue WHERE id=? FOR UPDATE',
      [existing.id]
    );
    if (
      String(current?.source_employee_id || '') ===
        String(employee.record_id) &&
      same(current?.source_email, duty.sourceEmail)
    ) {
      if (current?.detail !== duty.detail)
        await db.execute(
          'UPDATE employee_responsibility_queue SET detail=?,revision=revision+1 WHERE id=?',
          [duty.detail, existing.id]
        );
      return Number(existing.id);
    }
    await db.execute(
      `UPDATE employee_responsibility_queue SET state='OBSOLETE',active_key=NULL,
        revision=revision+1,resolved_by=?,resolved_at=CURRENT_TIMESTAMP WHERE id=?`,
      [actor, existing.id]
    );
    await logAudit(
      actor,
      'EMPLOYEE_RESPONSIBILITY_OBSOLETE',
      duty.resourceId,
      'An unresolved queue entry was superseded by a new current holder.',
      db,
      'EMPLOYEE'
    );
  }
  const [result] = await db.execute(
    `INSERT INTO employee_responsibility_queue
      (duty_key,active_key,source_employee_id,source_email,duty_kind,resource_type,resource_id,slot,detail,state,created_by)
     VALUES (?,?,?,?,?,?,?,?,?,'OPEN',?)`,
    [
      key,
      key,
      employee.record_id,
      duty.sourceEmail,
      duty.kind,
      duty.resourceType,
      duty.resourceId,
      duty.slot,
      duty.detail,
      actor
    ]
  );
  await logAudit(
    actor,
    'EMPLOYEE_RESPONSIBILITY_QUEUED',
    duty.resourceId,
    `${duty.kind} ${duty.slot} recorded for unresolved handover (${duty.detail}).`,
    db,
    duty.resourceType === 'FORM'
      ? 'FORM'
      : duty.resourceType === 'INCIDENT'
        ? 'INCIDENT'
        : 'EMPLOYEE'
  );
  return Number(result.insertId);
}

async function lockDutyResources(db, duties) {
  const forms = duties
    .filter((item) => item.kind === 'FORM_REVIEW')
    .map((item) => Number(item.resourceId))
    .filter(Number.isSafeInteger)
    .sort((a, b) => a - b);
  const incidents = duties
    .filter((item) =>
      ['INCIDENT_CASE_HEAD', 'INCIDENT_CASE_MANAGEMENT'].includes(item.kind)
    )
    .map((item) => Number(item.resourceId))
    .filter(Number.isSafeInteger)
    .sort((a, b) => a - b);
  if (forms.length)
    await db.execute(
      `SELECT id FROM user_forms WHERE id IN (${forms.map(() => '?').join(',')}) ORDER BY id FOR UPDATE`,
      forms
    );
  if (incidents.length)
    await db.execute(
      `SELECT id FROM incident_reports WHERE id IN (${incidents.map(() => '?').join(',')}) ORDER BY id FOR UPDATE`,
      incidents
    );
  if (duties.some((item) => item.kind === 'INCIDENT_DEPARTMENT'))
    await db.execute(
      'SELECT department FROM incident_department_reviewers ORDER BY department,reviewer_email FOR UPDATE'
    );
  if (duties.some((item) => item.kind === 'INCIDENT_MANAGEMENT_DEFAULT'))
    await db.execute(
      'SELECT id FROM incident_workflow_settings WHERE id=1 FOR UPDATE'
    );
  const taskIds = duties
    .filter((item) => item.kind === 'HR_TASK')
    .map((item) => Number(item.resourceId))
    .filter(Number.isSafeInteger)
    .sort((a, b) => a - b);
  if (taskIds.length)
    await db.execute(
      `SELECT id FROM hr_tasks WHERE id IN (${taskIds.map(() => '?').join(',')}) ORDER BY id FOR UPDATE`,
      taskIds
    );
}

async function clearDuty(db, employee, duty, actor) {
  const from = duty.sourceEmail;
  if (duty.queueOnly) return '';
  switch (duty.kind) {
    case 'REPORTING_ACCOUNT':
      if (duty.slot === 'primary') {
        const [[row]] = await db.execute(
          'SELECT assigned_head_email,secondary_head_email FROM user_roles WHERE email=? FOR UPDATE',
          [duty.ownerEmail]
        );
        const keep = row?.secondary_head_email;
        const backup = keep && (await eligibleForDuty(db, duty, keep, from));
        if (backup) {
          await db.execute(
            'UPDATE user_roles SET assigned_head_email=secondary_head_email,secondary_head_email=NULL WHERE email=?',
            [duty.ownerEmail]
          );
          return backup.email;
        }
        await db.execute(
          'UPDATE user_roles SET assigned_head_email=NULL WHERE email=? AND LOWER(assigned_head_email)=LOWER(?)',
          [duty.ownerEmail, from]
        );
      } else
        await db.execute(
          'UPDATE user_roles SET secondary_head_email=NULL WHERE email=? AND LOWER(secondary_head_email)=LOWER(?)',
          [duty.ownerEmail, from]
        );
      break;
    case 'ACCOUNT_REQUEST':
      if (duty.slot === 'primary') {
        const [[row]] = await db.execute(
          'SELECT assigned_head_email,secondary_head_email FROM account_requests WHERE id=? FOR UPDATE',
          [duty.resourceId]
        );
        const backup =
          row?.secondary_head_email &&
          (await eligibleForDuty(db, duty, row.secondary_head_email, from));
        if (backup) {
          await db.execute(
            'UPDATE account_requests SET assigned_head_email=secondary_head_email,secondary_head_email=NULL WHERE id=?',
            [duty.resourceId]
          );
          return backup.email;
        }
        await db.execute(
          'UPDATE account_requests SET assigned_head_email=NULL WHERE id=? AND LOWER(assigned_head_email)=LOWER(?)',
          [duty.resourceId, from]
        );
      } else
        await db.execute(
          'UPDATE account_requests SET secondary_head_email=NULL WHERE id=? AND LOWER(secondary_head_email)=LOWER(?)',
          [duty.resourceId, from]
        );
      break;
    case 'FORM_REVIEW':
      if (duty.slot === 'primary') {
        const [[row]] = await db.execute(
          'SELECT head_reviewer_email,secondary_head_reviewer_email FROM user_forms WHERE id=? FOR UPDATE',
          [duty.resourceId]
        );
        const backup =
          row?.secondary_head_reviewer_email &&
          (await eligibleForDuty(
            db,
            duty,
            row.secondary_head_reviewer_email,
            from
          ));
        if (backup) {
          await db.execute(
            'UPDATE user_forms SET head_reviewer_email=secondary_head_reviewer_email,secondary_head_reviewer_email=NULL,review_revision=review_revision+1 WHERE id=?',
            [duty.resourceId]
          );
          return backup.email;
        }
        await db.execute(
          'UPDATE user_forms SET head_reviewer_email=NULL,review_revision=review_revision+1 WHERE id=? AND LOWER(head_reviewer_email)=LOWER(?)',
          [duty.resourceId, from]
        );
      } else
        await db.execute(
          'UPDATE user_forms SET secondary_head_reviewer_email=NULL,review_revision=review_revision+1 WHERE id=? AND LOWER(secondary_head_reviewer_email)=LOWER(?)',
          [duty.resourceId, from]
        );
      break;
    case 'HR_TASK': {
      const [[row]] = await db.execute(
        'SELECT * FROM hr_tasks WHERE id=? FOR UPDATE',
        [duty.resourceId]
      );
      if (row?.owner_email)
        await Tasks.releaseOwnerInTransaction(
          db,
          row,
          actor,
          'Employee responsibility moved to the unresolved handover queue.'
        );
      break;
    }
    case 'HEAD_HR':
      await db.execute(
        'UPDATE user_roles SET is_hr_head=0 WHERE email=? AND is_hr_head=1',
        [from]
      );
      break;
    case 'INCIDENT_DEPARTMENT':
      await db.execute(
        'DELETE FROM incident_department_reviewers WHERE LOWER(department)=LOWER(?) AND LOWER(reviewer_email)=LOWER(?)',
        [duty.department || duty.resourceId, from]
      );
      break;
    case 'INCIDENT_MANAGEMENT_DEFAULT':
      await db.execute(
        'UPDATE incident_workflow_settings SET management_email=NULL WHERE id=1 AND LOWER(management_email)=LOWER(?)',
        [from]
      );
      break;
    case 'INCIDENT_CASE_HEAD':
      await db.execute(
        'UPDATE incident_reports SET assigned_head_email=NULL WHERE id=? AND LOWER(assigned_head_email)=LOWER(?)',
        [duty.resourceId, from]
      );
      await db.execute(
        'UPDATE incident_workflows SET revision=revision+1 WHERE incident_id=?',
        [duty.resourceId]
      );
      break;
    case 'INCIDENT_CASE_MANAGEMENT':
      await db.execute(
        'UPDATE incident_workflows SET management_email=NULL,revision=revision+1 WHERE incident_id=? AND LOWER(management_email)=LOWER(?)',
        [duty.resourceId, from]
      );
      break;
  }
  return '';
}

async function queuedDutyStillOpen(db, duty) {
  const slotColumn =
    duty.slot === 'secondary' ? 'secondary_head_email' : 'assigned_head_email';
  switch (duty.kind) {
    case 'REPORTING_ACCOUNT': {
      const [[row]] = await db.execute(
        `SELECT ${slotColumn} AS current FROM user_roles WHERE email=?`,
        [duty.ownerEmail || duty.resourceId]
      );
      return Boolean(row && !row.current);
    }
    case 'ACCOUNT_REQUEST': {
      const [[row]] = await db.execute(
        `SELECT ${slotColumn} AS current FROM account_requests WHERE id=?`,
        [duty.resourceId]
      );
      return Boolean(row && !row.current);
    }
    case 'FORM_REVIEW': {
      const column =
        duty.slot === 'secondary'
          ? 'secondary_head_reviewer_email'
          : 'head_reviewer_email';
      const [[row]] = await db.execute(
        `SELECT ${column} AS current,status,review_stage,head_signature FROM user_forms WHERE id=?`,
        [duty.resourceId]
      );
      return Boolean(
        row &&
        row.status === 'PENDING' &&
        row.review_stage === 'HEAD' &&
        !row.head_signature &&
        !row.current
      );
    }
    case 'HR_TASK': {
      const [[row]] = await db.execute(
        'SELECT state,owner_email FROM hr_tasks WHERE id=?',
        [duty.resourceId]
      );
      return Boolean(
        row &&
        !['COMPLETED', 'ARCHIVED'].includes(row.state) &&
        !row.owner_email
      );
    }
    case 'HEAD_HR': {
      const [[row]] = await db.execute(
        "SELECT COUNT(*) AS total FROM user_roles WHERE role='HR' AND is_hr_head=1"
      );
      return Number(row.total) === 0;
    }
    case 'INCIDENT_DEPARTMENT': {
      const [[row]] = await db.execute(
        'SELECT COUNT(*) AS total FROM incident_department_reviewers WHERE LOWER(department)=LOWER(?)',
        [duty.department || duty.resourceId]
      );
      return (
        (String(duty.department || duty.resourceId).toLowerCase() === 'heads' &&
          Number(row.total) < 2) ||
        Number(row.total) === 0
      );
    }
    case 'INCIDENT_MANAGEMENT_DEFAULT': {
      const [[row]] = await db.execute(
        'SELECT management_email FROM incident_workflow_settings WHERE id=1'
      );
      return !row?.management_email;
    }
    case 'INCIDENT_CASE_HEAD': {
      const [[row]] = await db.execute(
        'SELECT r.assigned_head_email,w.phase,r.status FROM incident_reports r JOIN incident_workflows w ON w.incident_id=r.id WHERE r.id=? AND r.workflow_version=2',
        [duty.resourceId]
      );
      return Boolean(
        row &&
        row.status !== 'CLOSED' &&
        row.phase === 'HEAD' &&
        !row.assigned_head_email
      );
    }
    case 'INCIDENT_CASE_MANAGEMENT': {
      const [[row]] = await db.execute(
        'SELECT w.management_email,w.phase,r.status FROM incident_workflows w JOIN incident_reports r ON r.id=w.incident_id WHERE r.id=? AND r.workflow_version=2',
        [duty.resourceId]
      );
      return Boolean(
        row &&
        row.status !== 'CLOSED' &&
        row.phase === 'MANAGEMENT' &&
        !row.management_email
      );
    }
    case 'PERSONAL_OBLIGATION': {
      const employeeRecordId = duty.employeeRecordId;
      if (!employeeRecordId) return true;
      const flags = await personalFlags(db, duty.sourceEmail, employeeRecordId);
      return (
        Number(flags.find((item) => item.key === duty.resourceId)?.count || 0) >
        0
      );
    }
    default:
      return false;
  }
}

async function resolveQueueRow(db, id, actor, replacement) {
  await db.execute(
    `UPDATE employee_responsibility_queue SET state='RESOLVED',replacement_email=?,
      active_key=NULL,revision=revision+1,resolved_by=?,resolved_at=CURRENT_TIMESTAMP WHERE id=? AND state='OPEN'`,
    [replacement || null, actor, id]
  );
}

async function transferDuty(db, employee, duty, recipient, actor) {
  const target = await eligibleForDuty(
    db,
    duty,
    recipient,
    employee.accountEmail
  );
  if (!target)
    throw httpError(
      `The selected replacement is not eligible for ${duty.detail}.`,
      400
    );
  switch (duty.kind) {
    case 'REPORTING_ACCOUNT': {
      const column =
        duty.slot === 'primary'
          ? 'assigned_head_email'
          : 'secondary_head_email';
      const other =
        duty.slot === 'primary'
          ? 'secondary_head_email'
          : 'assigned_head_email';
      const [[row]] = await db.execute(
        `SELECT ${column} AS current,${other} AS other FROM user_roles WHERE email=? FOR UPDATE`,
        [duty.ownerEmail]
      );
      if (
        !row ||
        (!same(row.current, duty.sourceEmail) &&
          !(duty.queueOnly && !row.current))
      )
        throw httpError(
          'An account reviewer assignment changed; preview again.',
          409
        );
      if (same(row.other, target.email)) {
        if (duty.slot === 'primary')
          await db.execute(
            'UPDATE user_roles SET assigned_head_email=secondary_head_email,secondary_head_email=NULL WHERE email=?',
            [duty.ownerEmail]
          );
        else
          await db.execute(
            'UPDATE user_roles SET secondary_head_email=NULL WHERE email=?',
            [duty.ownerEmail]
          );
      } else
        await db.execute(`UPDATE user_roles SET ${column}=? WHERE email=?`, [
          target.email,
          duty.ownerEmail
        ]);
      break;
    }
    case 'ACCOUNT_REQUEST': {
      const column =
        duty.slot === 'primary'
          ? 'assigned_head_email'
          : 'secondary_head_email';
      const other =
        duty.slot === 'primary'
          ? 'secondary_head_email'
          : 'assigned_head_email';
      const [[row]] = await db.execute(
        `SELECT ${column} AS current,${other} AS other FROM account_requests WHERE id=? FOR UPDATE`,
        [duty.resourceId]
      );
      if (
        !row ||
        (!same(row.current, duty.sourceEmail) &&
          !(duty.queueOnly && !row.current))
      )
        throw httpError(
          'An account request assignment changed; preview again.',
          409
        );
      if (same(row.other, target.email)) {
        if (duty.slot === 'primary')
          await db.execute(
            'UPDATE account_requests SET assigned_head_email=secondary_head_email,secondary_head_email=NULL WHERE id=?',
            [duty.resourceId]
          );
        else
          await db.execute(
            'UPDATE account_requests SET secondary_head_email=NULL WHERE id=?',
            [duty.resourceId]
          );
      } else
        await db.execute(`UPDATE account_requests SET ${column}=? WHERE id=?`, [
          target.email,
          duty.resourceId
        ]);
      break;
    }
    case 'FORM_REVIEW': {
      const column =
        duty.slot === 'primary'
          ? 'head_reviewer_email'
          : 'secondary_head_reviewer_email';
      const other =
        duty.slot === 'primary'
          ? 'secondary_head_reviewer_email'
          : 'head_reviewer_email';
      const [[row]] = await db.execute(
        `SELECT ${column} AS current,${other} AS other,status,review_stage,head_signature FROM user_forms WHERE id=? FOR UPDATE`,
        [duty.resourceId]
      );
      if (
        !row ||
        row.status !== 'PENDING' ||
        row.review_stage !== 'HEAD' ||
        row.head_signature ||
        (!same(row.current, duty.sourceEmail) &&
          !(duty.queueOnly && !row.current))
      )
        throw httpError(
          'The pending form reviewer stage changed; preview again.',
          409
        );
      if (same(row.other, target.email)) {
        if (duty.slot === 'primary')
          await db.execute(
            'UPDATE user_forms SET head_reviewer_email=secondary_head_reviewer_email,secondary_head_reviewer_email=NULL,review_revision=review_revision+1 WHERE id=?',
            [duty.resourceId]
          );
        else
          await db.execute(
            'UPDATE user_forms SET secondary_head_reviewer_email=NULL,review_revision=review_revision+1 WHERE id=?',
            [duty.resourceId]
          );
      } else
        await db.execute(
          `UPDATE user_forms SET ${column}=?,review_revision=review_revision+1 WHERE id=?`,
          [target.email, duty.resourceId]
        );
      await db.execute(
        "DELETE FROM inbox_views WHERE user_email=? AND item_type='FORM' AND item_id=?",
        [target.email, duty.resourceId]
      );
      break;
    }
    case 'HR_TASK':
      await Tasks.transferOwnerInTransaction(
        db,
        duty.taskType || duty.resourceType,
        Number(duty.resourceId),
        target,
        actor,
        'Employee responsibility handover',
        duty.sourceEmail
      );
      break;
    case 'HEAD_HR':
      await db.execute('UPDATE user_roles SET is_hr_head=0 WHERE email=?', [
        duty.sourceEmail
      ]);
      await db.execute(
        "UPDATE user_roles SET is_hr_head=1 WHERE email=? AND role='HR' AND active=1",
        [target.email]
      );
      break;
    case 'INCIDENT_DEPARTMENT': {
      const department = duty.department || duty.resourceId;
      const [[exists]] = await db.execute(
        'SELECT reviewer_email FROM incident_department_reviewers WHERE LOWER(department)=LOWER(?) AND LOWER(reviewer_email)=LOWER(?) FOR UPDATE',
        [department, target.email]
      );
      if (!exists) {
        const [[count]] = await db.execute(
          'SELECT COUNT(*) AS total FROM incident_department_reviewers WHERE LOWER(department)=LOWER(?)',
          [department]
        );
        if (department.toLowerCase() === 'heads' && Number(count.total) >= 2)
          throw httpError(
            'The Heads department already has two reviewers.',
            409
          );
        if (department.toLowerCase() !== 'heads' && Number(count.total) >= 1)
          throw httpError('The department already has a reviewer.', 409);
        await db.execute(
          'INSERT INTO incident_department_reviewers(department,reviewer_email,updated_by) VALUES(?,?,?)',
          [department, target.email, actor]
        );
      }
      await db.execute(
        'DELETE FROM incident_department_reviewers WHERE LOWER(department)=LOWER(?) AND LOWER(reviewer_email)=LOWER(?)',
        [department, duty.sourceEmail]
      );
      break;
    }
    case 'INCIDENT_MANAGEMENT_DEFAULT':
      await db.execute(
        'UPDATE incident_workflow_settings SET management_email=?,updated_by=? WHERE id=1 AND (management_email IS NULL OR LOWER(management_email)=LOWER(?))',
        [target.email, actor, duty.sourceEmail]
      );
      break;
    case 'INCIDENT_CASE_HEAD': {
      const [[row]] = await db.execute(
        "SELECT case_number,assigned_head_email FROM incident_reports WHERE id=? AND workflow_version=2 AND status <> 'CLOSED' FOR UPDATE",
        [duty.resourceId]
      );
      if (
        !row ||
        (!same(row.assigned_head_email, duty.sourceEmail) &&
          !(duty.queueOnly && !row.assigned_head_email))
      )
        throw httpError(
          'The incident reviewer assignment changed; preview again.',
          409
        );
      await db.execute(
        'UPDATE incident_reports SET assigned_head_email=?,updated_at=CURRENT_TIMESTAMP WHERE id=?',
        [target.email, duty.resourceId]
      );
      await db.execute(
        'UPDATE incident_workflows SET revision=revision+1 WHERE incident_id=?',
        [duty.resourceId]
      );
      await db.execute(
        'INSERT INTO incident_activity(incident_id,actor_email,action,details) VALUES(?,?,?,?)',
        [
          duty.resourceId,
          actor,
          'REVIEWER_HANDOVER',
          'Assigned reviewer changed to ' + target.email + '.'
        ]
      );
      await require('./incident-management/Notifications').notifyAccount(
        db,
        Number(duty.resourceId),
        target.email,
        'HEAD_SIGNATURE',
        actor
      );
      break;
    }
    case 'INCIDENT_CASE_MANAGEMENT': {
      const [[row]] = await db.execute(
        'SELECT case_number,management_email FROM incident_workflows WHERE incident_id=? FOR UPDATE',
        [duty.resourceId]
      );
      if (
        !row ||
        (!same(row.management_email, duty.sourceEmail) &&
          !(duty.queueOnly && !row.management_email))
      )
        throw httpError(
          'The Management assignment changed; preview again.',
          409
        );
      await db.execute(
        'UPDATE incident_workflows SET management_email=?,revision=revision+1 WHERE incident_id=?',
        [target.email, duty.resourceId]
      );
      await db.execute(
        'INSERT INTO incident_activity(incident_id,actor_email,action,details) VALUES(?,?,?,?)',
        [
          duty.resourceId,
          actor,
          'MANAGEMENT_HANDOVER',
          'Management approver changed to ' + target.email + '.'
        ]
      );
      await require('./incident-management/Notifications').notifyAccount(
        db,
        Number(duty.resourceId),
        target.email,
        'MANAGEMENT_HANDOVER',
        actor
      );
      break;
    }
    default:
      throw httpError('This responsibility type cannot be transferred.', 400);
  }
  return target.email;
}

async function applyItemsInTransaction(
  db,
  employee,
  actor,
  duties,
  selections,
  sourceEmail,
  reason = ''
) {
  employee.accountEmail =
    cleanEmail(sourceEmail) || cleanEmail(duties[0]?.sourceEmail);
  const byKey = new Map(duties.map((duty) => [duty.dutyKey, duty]));
  const selected = new Map();
  for (const item of selections) {
    if (
      !item ||
      typeof item.dutyKey !== 'string' ||
      typeof item.replacementEmail !== 'string' ||
      selected.has(item.dutyKey)
    )
      throw httpError('Choose one replacement per responsibility.', 400);
    const duty = byKey.get(item.dutyKey);
    if (!duty)
      throw httpError('A selected responsibility changed; preview again.', 409);
    selected.set(item.dutyKey, cleanEmail(item.replacementEmail));
  }
  await lockDutyResources(db, duties);
  for (const duty of duties) {
    const queueId = await ensureQueueRow(db, employee, duty, actor);
    duty.queueId = queueId;
  }
  for (const duty of duties) {
    if (duty.queueOnly && !(await queuedDutyStillOpen(db, duty))) {
      await db.execute(
        "UPDATE employee_responsibility_queue SET state='OBSOLETE',active_key=NULL,revision=revision+1,resolved_by=?,resolved_at=CURRENT_TIMESTAMP WHERE id=? AND state='OPEN'",
        [actor, duty.queueId]
      );
      await logAudit(
        actor,
        'EMPLOYEE_RESPONSIBILITY_OBSOLETE',
        duty.resourceId,
        `${duty.kind} ${duty.slot} is no longer open; queue entry closed without reassignment.${reason ? ` ${reason}` : ''}`,
        db,
        'EMPLOYEE'
      );
      continue;
    }
    if (duty.kind === 'PERSONAL_OBLIGATION') continue;
    const requested = selected.get(duty.dutyKey);
    let replacement = '';
    if (requested)
      replacement = await transferDuty(db, employee, duty, requested, actor);
    else if (duty.suggestedReplacement) {
      try {
        replacement = await transferDuty(
          db,
          employee,
          duty,
          duty.suggestedReplacement,
          actor
        );
      } catch (error) {
        if (error.status !== 400 && error.status !== 409) throw error;
      }
    }
    if (!replacement && !duty.queueOnly)
      replacement = await clearDuty(db, employee, duty, actor);
    if (duty.queueId && replacement)
      await resolveQueueRow(db, duty.queueId, actor, replacement);
    await logAudit(
      actor,
      replacement
        ? 'EMPLOYEE_RESPONSIBILITY_TRANSFERRED'
        : 'EMPLOYEE_RESPONSIBILITY_UNASSIGNED',
      duty.resourceId,
      `${duty.kind} ${duty.slot}: ${sourceEmail} -> ${replacement || 'unresolved queue'} (${duty.detail})${reason ? `; ${reason}` : ''}`,
      db,
      duty.resourceType === 'FORM'
        ? 'FORM'
        : duty.resourceType === 'INCIDENT'
          ? 'INCIDENT'
          : 'EMPLOYEE'
    );
  }
}

async function prepareArchiveInTransaction(db, employee, actor, input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw httpError('Enter valid handover choices.', 400);
  if (input.selections !== undefined && !Array.isArray(input.selections))
    throw httpError('Enter valid responsibility selections.', 400);
  const reason = String(input.reason || '').trim();
  if (
    input.revision &&
    (!reason || reason.length > 500 || /[\u0000-\u001f\u007f]/.test(reason))
  )
    throw httpError('Enter a handover reason of 1 to 500 characters.', 400);
  const account = await accountForEmployee(db, employee);
  const duties = await collectLiveDuties(db, employee, account);
  const revision = snapshotRevision(employee, duties);
  if (input.revision && input.revision !== revision)
    throw httpError(
      'Employee responsibilities changed; refresh the handover preview.',
      409
    );
  await applyItemsInTransaction(
    db,
    employee,
    actor,
    duties,
    input.selections || [],
    account?.email || '',
    reason
  );
  return { duties: duties.length };
}

async function captureAndClear(db, employee, actor) {
  return prepareArchiveInTransaction(db, employee, actor, {});
}

async function apply(req, recordId, input = {}) {
  const actor = await authorized(req);
  recordId = validateRecordId(recordId);
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw httpError('Enter valid handover choices.', 400);
  const reason = String(input.reason || '').trim();
  if (!reason || reason.length > 500 || /[\u0000-\u001f\u007f]/.test(reason))
    throw httpError('Enter a handover reason of 1 to 500 characters.', 400);
  const selections = Array.isArray(input.selections) ? input.selections : [];
  if (input.selections !== undefined && !Array.isArray(input.selections))
    throw httpError('Enter valid responsibility selections.', 400);
  if (selections.length > MAX_ITEMS)
    throw httpError('Select no more than 200 responsibilities.', 400);
  const connection = await pool.getConnection();
  let unlock;
  try {
    unlock = await acquireEmployeeIdentityLockForService(connection);
    await connection.beginTransaction();
    const [[employee]] = await connection.execute(
      'SELECT record_id,name,status,separation_date,record_status FROM employees WHERE record_id=? FOR UPDATE',
      [recordId]
    );
    if (!employee) throw httpError('Employee not found.', 404);
    const account = await accountForEmployee(connection, employee);
    const duties = await collectLiveDuties(connection, employee, account);
    const revision = snapshotRevision(employee, duties);
    if (input.revision !== revision)
      throw httpError(
        'Employee responsibilities changed; refresh the handover preview.',
        409
      );
    const futureSeparation =
      SEPARATED_STATUSES.includes(employee.status) &&
      employee.separation_date &&
      String(employee.separation_date).slice(0, 10) > manilaDate();
    if (employee.record_status !== 'Archived' && !futureSeparation)
      throw httpError(
        'For an active employee, save a future separation or use the archive action before transferring responsibilities.',
        409
      );
    await applyItemsInTransaction(
      connection,
      employee,
      actor.email,
      duties,
      selections,
      account?.email || '',
      reason
    );
    await logAudit(
      actor.email,
      'EMPLOYEE_RESPONSIBILITY_HANDOVER',
      employee.record_id,
      `Processed ${duties.length} current responsibility item(s): ${reason}`,
      connection,
      'EMPLOYEE'
    );
    await connection.commit();
    return {
      ok: true,
      processed: duties.length,
      archived: employee.record_status === 'Archived'
    };
  } catch (error) {
    try {
      await connection.rollback();
    } catch {}
    throw error;
  } finally {
    await unlock?.();
    connection.release();
  }
}

async function listCorrections(req, applicantEmails) {
  await authorized(req);
  if (
    applicantEmails !== undefined &&
    (!Array.isArray(applicantEmails) || applicantEmails.length > 500)
  )
    throw httpError('Invalid HR form applicant filter.', 400);
  const applicants = [
    ...new Set((applicantEmails || []).map(cleanEmail).filter(Boolean))
  ];
  if (
    applicants.some(
      (email) => email.length > 191 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    )
  )
    throw httpError('Invalid HR form applicant filter.', 400);
  if (applicantEmails !== undefined && !applicants.length) return [];
  const applicantFilter = applicants.length
    ? ` AND LOWER(f.user_email) IN (${applicants.map(() => 'LOWER(?)').join(',')})`
    : '';
  const [rows] = await pool.execute(
    `SELECT f.id,f.control_no,f.template_key,f.review_revision,f.user_email,
      COALESCE(NULLIF(e.name,''),NULLIF(u.full_name,''),f.user_email) AS applicant_name,
      f.head_reviewer_email,f.secondary_head_reviewer_email,
      f.review_stage, f.form_data,
      u.assigned_head_email AS current_head_email,
      u.secondary_head_email AS current_secondary_head_email
     FROM user_forms f LEFT JOIN user_roles u ON u.email=f.user_email
     LEFT JOIN employees e ON e.record_id=u.employee_record_id
     WHERE f.status='PENDING'
       AND COALESCE(NULLIF(JSON_UNQUOTE(JSON_EXTRACT(f.form_data,'$._workflow.submitterRole')),''),u.role)='HR'
       AND f.template_key NOT IN ('nexus-accountability','nexus-returns')
       AND (COALESCE(JSON_UNQUOTE(JSON_EXTRACT(f.form_data,'$._workflow.policy')),'') <> 'HR_ASSIGNED'
         OR COALESCE(JSON_UNQUOTE(JSON_EXTRACT(f.form_data,'$._workflow.conversionVersion')),'') <> '1'
         OR f.review_stage <> 'HEAD'
         OR COALESCE(JSON_UNQUOTE(JSON_EXTRACT(f.form_data,'$._workflow.assignmentState')),'')='NEEDS_ASSIGNMENT'
         OR COALESCE(f.head_reviewer_email,'') <> COALESCE(u.assigned_head_email,'')
         OR COALESCE(f.secondary_head_reviewer_email,'') <> COALESCE(u.secondary_head_email,'')
         OR f.head_signature IS NOT NULL OR f.head_signed_by IS NOT NULL
         OR f.head_signed_at IS NOT NULL OR f.hr_signature IS NOT NULL
         OR f.reviewed_by IS NOT NULL OR f.reviewed_at IS NOT NULL)${applicantFilter}
     ORDER BY f.submitted_at,f.id${applicants.length ? '' : ' LIMIT ?'}`,
    applicants.length ? applicants : [MAX_ITEMS]
  );
  if (!rows.length) return [];
  const assessments = await HrFormReviewMigration.inspectPendingForms(pool, {
    includeCurrent: true,
    formIds: rows.map((row) => Number(row.id))
  });
  const assessmentById = new Map(assessments.map((item) => [item.id, item]));
  const candidates = await candidateList(pool);
  const corrections = [];
  for (const row of rows) {
    const assessment = assessmentById.get(Number(row.id));
    if (!assessment?.needsCorrection || assessment.action === 'SKIP') continue;
    const reason =
      assessment.reason ||
      (assessment.hasValidSignature
        ? row.review_stage !== 'HR'
          ? 'A valid immediate signature is saved, but the form was rolled back to the reviewer stage.'
          : 'A valid immediate signature is saved, but the restored HR review policy is missing.'
        : assessment.oldPolicy !== 'HR_ASSIGNED'
          ? 'Restore the assigned reviewer signature stage and confirm the reviewer for this submitted form.'
          : !assessment.assignmentsMatch
            ? 'The submitted reviewer snapshot differs from the current Reports To assignment.'
            : 'The pending HR form requires its immediate reviewer signature stage.');
    const evidenceHold = Boolean(assessment.held);
    const canCorrect = !evidenceHold;
    const duty = {
      kind: 'FORM_REVIEW',
      resourceId: String(row.id),
      sourceEmail: row.user_email
    };
    const eligible = canCorrect
      ? (
          await Promise.all(
            candidates.map(async (candidate) =>
              (await eligibleForDuty(
                pool,
                duty,
                candidate.email,
                row.user_email
              ))
                ? candidate
                : null
            )
          )
        ).filter(Boolean)
      : [];
    const byEmail = new Map(
      eligible.map((candidate) => [candidate.email.toLowerCase(), candidate])
    );
    const currentPrimary = String(row.current_head_email || '').toLowerCase();
    const currentSecondary = String(
      row.current_secondary_head_email || ''
    ).toLowerCase();
    const suggestedPrimary = byEmail.has(currentPrimary)
      ? currentPrimary
      : byEmail.has(currentSecondary)
        ? currentSecondary
        : '';
    const suggestedSecondary =
      currentSecondary &&
      currentSecondary !== suggestedPrimary &&
      byEmail.has(currentSecondary)
        ? currentSecondary
        : '';
    corrections.push({
      id: Number(row.id),
      controlNo: row.control_no,
      templateKey: row.template_key,
      revision: Number(row.review_revision || 1),
      applicant: row.applicant_name,
      applicantEmail: row.user_email,
      reason,
      policy: assessment.oldPolicy || '',
      stage: row.review_stage || '',
      nextStage: assessment.nextStage,
      hasValidSignature: Boolean(assessment.hasValidSignature),
      recoverLegacyForwarding: Boolean(assessment.recoverLegacyForwarding),
      held: evidenceHold,
      currentReviewers: [
        row.head_reviewer_email,
        row.secondary_head_reviewer_email
      ].filter(Boolean),
      proposedReviewers: [
        row.current_head_email,
        row.current_secondary_head_email
      ].filter(Boolean),
      suggestedPrimary,
      suggestedSecondary,
      candidates: eligible
    });
  }
  return corrections;
}

async function correctForm(
  req,
  formId,
  reviewerEmail,
  secondaryReviewerEmail,
  reason,
  expectedRevision,
  expectedPolicy,
  expectedStage
) {
  const actor = await authorized(req);
  const targetEmail = cleanEmail(reviewerEmail);
  const secondaryEmail = cleanEmail(secondaryReviewerEmail);
  if (typeof reason !== 'string' || !reason.trim() || reason.length > 500)
    throw httpError('Choose a reviewer and enter a correction reason.', 400);
  const connection = await pool.getConnection();
  let unlock;
  try {
    unlock = await acquireEmployeeIdentityLockForService(connection);
    await connection.beginTransaction();
    const [[form]] = await connection.execute(
      `SELECT f.*,u.role AS submitter_role,
        u.assigned_head_email AS current_head_email,
        u.secondary_head_email AS current_secondary_head_email
       FROM user_forms f LEFT JOIN user_roles u ON u.email=f.user_email
       WHERE f.id=? FOR UPDATE`,
      [formId]
    );
    if (!form || form.status !== 'PENDING')
      throw httpError(
        'The pending HR form is no longer available for correction.',
        409
      );
    const data = parseJson(form.form_data);
    if ((data?._workflow?.submitterRole || form.submitter_role) !== 'HR')
      throw httpError(
        'The pending HR form is no longer available for correction.',
        409
      );
    const [assessment] = await HrFormReviewMigration.inspectPendingForms(
      connection,
      { includeCurrent: true, formIds: [Number(formId)] }
    );
    if (!assessment || assessment.held || !assessment.needsCorrection)
      throw httpError(
        'This form is not eligible for reviewer correction.',
        409
      );
    if (
      Number(form.review_revision || 1) !== Number(expectedRevision) ||
      (data?._workflow?.policy || '') !== String(expectedPolicy || '') ||
      String(form.review_stage || '') !== String(expectedStage || '')
    )
      throw httpError(
        'The form changed; reload the correction list before confirming.',
        409
      );
    const template = require('../../shared/FormTemplates').find(
      (item) => item.key === form.template_key
    );
    if (!template || template.headReviewRequired === false)
      throw httpError('This form uses a direct HR review exception.', 409);
    let candidate = null;
    let secondaryCandidate = null;
    if (!assessment.hasValidSignature) {
      if (!targetEmail)
        throw httpError('Choose the actual first reviewer.', 400);
      candidate = await eligibleAccount(
        connection,
        targetEmail,
        ['HR', 'ADMIN'],
        true
      );
      if (!candidate || same(candidate.email, form.user_email))
        throw httpError(
          'Choose an active, linked HR or ADMIN reviewer other than the applicant.',
          400
        );
      if (secondaryEmail) {
        secondaryCandidate = await eligibleAccount(
          connection,
          secondaryEmail,
          ['HR', 'ADMIN'],
          true
        );
        if (
          !secondaryCandidate ||
          same(secondaryCandidate.email, form.user_email) ||
          same(secondaryCandidate.email, candidate.email)
        )
          throw httpError(
            'Choose a different eligible secondary reviewer, or leave it blank.',
            400
          );
      }
    }
    const nextStage = assessment.hasValidSignature ? 'HR' : 'HEAD';
    const updated = {
      ...assessment.nextData,
      _workflow: {
        ...assessment.nextData._workflow,
        assignmentState: undefined,
        holdReason: undefined,
        correctedAt: new Date().toISOString(),
        correctedBy: actor.email
      }
    };
    delete updated._workflow.assignmentState;
    delete updated._workflow.holdReason;
    if (assessment.hasValidSignature) {
      updated._workflow.conversionStageEvidence = 'VALID_SIGNATURE';
    }
    const primaryValue = candidate?.email || form.head_reviewer_email || null;
    const secondaryValue =
      secondaryCandidate?.email ||
      (candidate ? null : form.secondary_head_reviewer_email || null);
    await connection.execute(
      `UPDATE user_forms SET head_reviewer_email=?,secondary_head_reviewer_email=?,
        form_data=?,review_stage=?,
        head_signed_by=IF(?,NULL,head_signed_by),
        head_signed_at=IF(?,NULL,head_signed_at),
        review_revision=review_revision+1
       WHERE id=? AND status='PENDING'`,
      [
        primaryValue,
        secondaryValue,
        JSON.stringify(updated),
        nextStage,
        assessment.recoverLegacyForwarding ? 1 : 0,
        assessment.recoverLegacyForwarding ? 1 : 0,
        formId
      ]
    );
    if (nextStage === 'HEAD')
      await Tasks.settleFormPhase(
        connection,
        Number(formId),
        'HR',
        'ARCHIVED',
        actor.email,
        'The pending request was restored to its immediate reviewer signature stage.'
      );
    else
      await Tasks.settleFormPhase(
        connection,
        Number(formId),
        'HEAD',
        'COMPLETED',
        actor.email,
        'The saved valid immediate reviewer signature was preserved.'
      );
    await Tasks.sync(
      connection,
      'FORM',
      Number(formId),
      actor.email,
      'HR reviewer correction'
    );
    if (nextStage === 'HEAD')
      await Tasks.releaseChangedHeadTasks(connection, actor.email, [
        Number(formId)
      ]);
    if (nextStage === 'HEAD') {
      for (const email of [candidate?.email, secondaryCandidate?.email])
        if (email && !same(email, actor.email))
          await connection.execute(
            "DELETE FROM inbox_views WHERE user_email=? AND item_type='FORM' AND item_id=?",
            [email, formId]
          );
    } else {
      await connection.execute(
        `DELETE FROM inbox_views WHERE item_type='FORM' AND item_id=?
         AND LOWER(user_email)<>LOWER(?) AND user_email IN (
           SELECT email FROM user_roles WHERE active=1 AND role IN ('HR','ADMIN')
         )`,
        [formId, actor.email]
      );
    }
    await logAudit(
      actor.email,
      assessment.hasValidSignature
        ? 'HR_FORM_REVIEW_STAGE_RESTORED'
        : 'HR_FORM_REVIEWER_CORRECTED',
      String(formId),
      assessment.hasValidSignature
        ? `Restored the saved immediate signature stage and preserved reviewer evidence: ${reason.trim()}`
        : `Restored the immediate signature stage; assigned first reviewer ${primaryValue}${secondaryValue ? ` and secondary reviewer ${secondaryValue}` : ''}: ${reason.trim()}`,
      connection,
      'FORM'
    );
    await connection.commit();
    return {
      ok: true,
      id: Number(formId),
      reviewStage: nextStage,
      reviewRevision: Number(form.review_revision || 1) + 1
    };
  } catch (error) {
    try {
      await connection.rollback();
    } catch {}
    throw error;
  } finally {
    await unlock?.();
    connection.release();
  }
}

module.exports = {
  preview,
  apply,
  listOpen,
  listCorrections,
  correctForm,
  prepareArchiveInTransaction,
  captureAndClear,
  accountForEmployee,
  collectLiveDuties,
  snapshotRevision
};
