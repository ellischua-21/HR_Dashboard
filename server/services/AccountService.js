const { pool, getLists } = require('../db/database');
const { httpError } = require('../utils/HttpError');
const { ACCOUNT_ROLE_MAP } = require('../config/Permissions');
const { requirePerm } = require('../middleware/Auth');
const {
  acquireEmployeeIdentityLock
} = require('../utils/EmployeeIdentityLock');
const {
  hasDuplicateEmployeeEmail,
  DUPLICATE_EMAIL,
  preferredLoginEmail,
  validatePreferredLoginEmail
} = require('./EmployeeEmailService');
const { logAudit } = require('./AuditService');
const { hashPassword, verifyPassword } = require('../utils/Password');
const { sanitize, isSeparationDue } = require('../utils/Validation');
const { getAccountEmployee } = require('../utils/EmployeeIdentity');
const { canAssignDepartmentHead } = require('../../shared/IncidentWorkflow');
const {
  assignedReviewerRole,
  assignedReviewerRoles
} = require('../../shared/FormStatus');

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function reassignOrRejectPendingHrForms(
  connection,
  oldHeadEmail,
  newHeadEmail,
  errorMessage
) {
  if (newHeadEmail) {
    await connection.execute(
      `UPDATE user_forms f
       INNER JOIN user_roles submitter ON submitter.email = f.user_email
       SET f.head_reviewer_email = ?
       WHERE f.status = 'PENDING' AND f.review_stage = 'HEAD'
         AND f.template_key <> 'nexus-accountability' AND f.template_key <> 'nexus-returns'
         AND COALESCE(JSON_UNQUOTE(JSON_EXTRACT(f.form_data, '$._workflow.policy')), '') = ''
         AND f.head_reviewer_email = ? AND submitter.role = 'HR'
         AND NULLIF(TRIM(submitter.assigned_head_email), '') IS NULL`,
      [newHeadEmail, oldHeadEmail]
    );
    // The replacement's own submission must be reviewed by another HR.
    await connection.execute(
      `UPDATE user_forms SET review_stage = 'HR', head_reviewer_email = NULL
       WHERE status = 'PENDING' AND review_stage = 'HEAD'
         AND template_key <> 'nexus-accountability' AND template_key <> 'nexus-returns'
         AND COALESCE(JSON_UNQUOTE(JSON_EXTRACT(form_data, '$._workflow.policy')), '') = ''
         AND user_email = ? AND head_reviewer_email = ?`,
      [newHeadEmail, newHeadEmail]
    );
    return;
  }

  const [[pending]] = await connection.execute(
    `SELECT COUNT(*) AS total FROM user_forms f
     INNER JOIN user_roles submitter ON submitter.email = f.user_email
     WHERE f.status = 'PENDING' AND f.review_stage = 'HEAD'
       AND f.template_key <> 'nexus-accountability' AND f.template_key <> 'nexus-returns'
       AND COALESCE(JSON_UNQUOTE(JSON_EXTRACT(f.form_data, '$._workflow.policy')), '') = ''
       AND f.head_reviewer_email = ? AND submitter.role = 'HR'
         AND NULLIF(TRIM(submitter.assigned_head_email), '') IS NULL`,
    [oldHeadEmail]
  );
  if (Number(pending.total)) throw httpError(errorMessage, 409);
}

function validateHeadAssignment(
  accountEmail,
  accountRole,
  headEmail,
  accounts
) {
  const ownerEmail = String(accountEmail || '')
    .trim()
    .toLowerCase();
  const assignedEmail = String(headEmail || '')
    .trim()
    .toLowerCase();
  const allowedRoles = assignedReviewerRoles(accountRole);
  if (!allowedRoles.length) {
    return {
      error: 'This account role cannot be assigned a reviewer.'
    };
  }
  if (!assignedEmail && assignedReviewerRole(accountRole)) {
    return {
      error: `Assign a reviewer (${assignedReviewerRoles(accountRole).join(', ')}) to this ${accountRole} account.`
    };
  }
  if (ownerEmail === assignedEmail)
    return { error: 'An account cannot be assigned to itself.' };

  const accountByEmail = new Map(
    accounts.map((account) => [account.email.toLowerCase(), account])
  );
  const owner = accountByEmail.get(ownerEmail);
  const head = accountByEmail.get(assignedEmail);
  if (!owner || !owner.active) return { error: 'This account is not active.' };
  if (!assignedEmail) return { headEmail: null };
  if (!head || !head.active || !allowedRoles.includes(head.role)) {
    return { error: `Choose an active ${allowedRoles.join(', ')} account.` };
  }
  return { headEmail: assignedEmail };
}

async function listAssignableHeads(req) {
  const user = await requirePerm(req, 'emp.write');
  if (!['HR', 'ADMIN'].includes(user.role)) {
    throw httpError(
      'Only HR and ADMIN can assign a reviewer during employee registration.',
      403
    );
  }
  const [rows] = await pool.query(
    `SELECT email, login_email, full_name, role, 'ACTIVE' AS assignment_status
     FROM user_roles WHERE role IN ('HEAD', 'OFFICER', 'HR', 'ADMIN') AND active = 1
     UNION ALL
     SELECT r.email, COALESCE(NULLIF(TRIM(e.corp_email), ''), e.personal_email, r.email) AS login_email,
       r.full_name, r.assigned_role AS role, 'PENDING' AS assignment_status
     FROM account_requests r LEFT JOIN employees e ON e.record_id = r.employee_record_id
     WHERE r.assigned_role IN ('HEAD', 'OFFICER', 'HR', 'ADMIN')
       AND r.email NOT IN (SELECT email FROM user_roles)
     ORDER BY full_name, email`
  );
  return rows;
}

async function createEmployeeAccountRequest(
  req,
  employee,
  accountData,
  connection,
  allowExisting = false,
  previousEmployee = null
) {
  const user = await requirePerm(req, 'emp.write');
  if (!['HR', 'ADMIN'].includes(user.role)) {
    throw httpError('Only HR and ADMIN can create account requests.', 403);
  }
  const role = String((accountData && accountData.role) || '')
    .trim()
    .toUpperCase();
  if (role === 'ADMIN' && user.role !== 'ADMIN')
    throw httpError('Only ADMIN can assign the ADMIN role.', 403);
  const assignedHeadEmail =
    sanitize(accountData && accountData.assignedHeadEmail).toLowerCase() ||
    null;
  const secondaryHeadEmail =
    sanitize(accountData && accountData.secondaryHeadEmail).toLowerCase() ||
    null;
  const password = (accountData && accountData.password) ?? '';
  const email = preferredLoginEmail(employee);
  const name = sanitize(employee.name);
  let account = null;
  let pending = null;
  let previous = null;
  let principalEmail = email;
  if (allowExisting) {
    if (
      await hasDuplicateEmployeeEmail(
        connection,
        employee.personal_email,
        employee.record_id
      )
    )
      throw httpError(DUPLICATE_EMAIL, 409);
    [[account]] = await connection.execute(
      'SELECT email, role, password_hash FROM user_roles WHERE employee_record_id = ? FOR UPDATE',
      [employee.record_id]
    );
    [[pending]] = await connection.execute(
      'SELECT email, assigned_role AS role, password_hash FROM account_requests WHERE employee_record_id = ? FOR UPDATE',
      [employee.record_id]
    );
    previous = pending || account;
    principalEmail = account?.email || pending?.email || email;
    if (account?.role === 'ADMIN' && user.role !== 'ADMIN')
      throw httpError(
        'Only ADMIN can request changes to an ADMIN account.',
        403
      );
  }
  if (!['USER', 'OFFICER', 'HEAD', 'HR', 'ADMIN'].includes(role)) {
    throw httpError('Choose a valid account role.', 400);
  }
  if (!EMAIL_PATTERN.test(email) || email.length > 191) {
    throw httpError('Enter a valid Corporate Email or Primary Email.', 400);
  }
  const loginError = await validatePreferredLoginEmail(
    connection,
    employee,
    previous ? previousEmployee : null
  );
  if (loginError) throw httpError(loginError, 409);
  if (
    typeof password !== 'string' ||
    ((password || !previous) && (password.length < 12 || password.length > 128))
  ) {
    throw httpError(
      'Initial password must be between 12 and 128 characters.',
      400
    );
  }
  if (assignedReviewerRole(role) && !assignedHeadEmail) {
    throw httpError(
      `Select a Reports To reviewer (${assignedReviewerRoles(role).join(', ')}) for this ${role} account.`,
      400
    );
  }
  if (
    !assignedReviewerRoles(role).length &&
    (assignedHeadEmail || secondaryHeadEmail)
  ) {
    throw httpError('This account role cannot be assigned a reviewer.', 400);
  }
  if (secondaryHeadEmail && !assignedHeadEmail)
    throw httpError(
      'Choose a primary Reports To reviewer before a second reviewer.',
      400
    );
  if (secondaryHeadEmail && secondaryHeadEmail === assignedHeadEmail)
    throw httpError('Choose two different reviewers.', 400);
  const reviewerRoles = assignedReviewerRoles(role);
  const reviewerPlaceholders = reviewerRoles.map(() => '?').join(', ');
  for (const headEmail of [assignedHeadEmail, secondaryHeadEmail].filter(
    Boolean
  )) {
    const [headRows] = await connection.execute(
      `SELECT email FROM user_roles WHERE email = ? AND role IN (${reviewerPlaceholders}) AND active = 1
       UNION
       SELECT email FROM account_requests WHERE email = ? AND assigned_role IN (${reviewerPlaceholders})`,
      [headEmail, ...reviewerRoles, headEmail, ...reviewerRoles]
    );
    if (!headRows.length || headEmail === principalEmail) {
      throw httpError(
        `Choose an active or pending ${reviewerRoles.join(', ')} account in Reports To.`,
        400
      );
    }
  }

  const [existing] = await connection.execute(
    `SELECT email FROM user_roles WHERE email = ?
     UNION SELECT email FROM account_requests WHERE email = ?`,
    [principalEmail, principalEmail]
  );
  if (existing.length && !allowExisting && !pending) {
    throw httpError(
      'An account or pending request already exists for this employee.',
      409
    );
  }
  if (pending) {
    await connection.execute(
      `UPDATE account_requests SET full_name = ?, assigned_role = ?,
         assigned_head_email = ?, secondary_head_email = ?, password_hash = ?
       WHERE employee_record_id = ?`,
      [
        name,
        role,
        assignedHeadEmail,
        secondaryHeadEmail,
        password ? hashPassword(password) : previous.password_hash,
        employee.record_id
      ]
    );
  } else {
    await connection.execute(
      `INSERT INTO account_requests
         (full_name, email, employee_record_id, assigned_role, assigned_head_email, secondary_head_email, password_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        name,
        principalEmail,
        employee.record_id,
        role,
        assignedHeadEmail,
        secondaryHeadEmail,
        password ? hashPassword(password) : previous?.password_hash
      ]
    );
  }
  await logAudit(
    user.email,
    allowExisting && previous
      ? 'ACCOUNT_UPDATE_REQUESTED'
      : 'ACCOUNT_REQUESTED',
    '',
    `${email} requested as ${role}${assignedHeadEmail ? `; Reviewers ${[assignedHeadEmail, secondaryHeadEmail].filter(Boolean).join(', ')}` : ''}`,
    connection
  );
  if (user.role === 'ADMIN') {
    const [[request]] = await connection.execute(
      'SELECT id FROM account_requests WHERE employee_record_id = ? FOR UPDATE',
      [employee.record_id]
    );
    await applyAccountRequest(user, request.id, connection);
    return { accountRequestSubmitted: false, accountAccessApplied: true };
  }
  return { accountRequestSubmitted: true, accountAccessApplied: false };
}

async function getEmployeeAccountAccess(employee) {
  const [[accounts], [requests]] = await Promise.all([
    pool.execute(
      'SELECT email, login_email, role, assigned_head_email AS assignedHeadEmail, secondary_head_email AS secondaryHeadEmail FROM user_roles WHERE employee_record_id = ?',
      [employee.record_id]
    ),
    pool.execute(
      `SELECT r.email, COALESCE(NULLIF(TRIM(e.corp_email), ''), e.personal_email, r.email) AS login_email,
         r.assigned_role AS role, r.assigned_head_email AS assignedHeadEmail,
         r.secondary_head_email AS secondaryHeadEmail
       FROM account_requests r LEFT JOIN employees e ON e.record_id = r.employee_record_id
       WHERE r.employee_record_id = ?`,
      [employee.record_id]
    )
  ]);
  const selected = requests[0] || accounts[0];
  return selected
    ? {
        ...selected,
        email: selected.email,
        existingRole: accounts[0]?.role || null,
        pending: Boolean(requests.length)
      }
    : null;
}

async function addEmployeeLookupValue(req, listName, value) {
  const admin = await requirePerm(req, 'admin.manage');
  if (admin.role !== 'ADMIN')
    throw httpError('Only ADMIN can add organization choices.', 403);
  if (!['Company_List', 'Location_List', 'Department_List'].includes(listName))
    throw httpError('Choose Company Name, Work Location, or Department.', 400);
  if (typeof value !== 'string') throw httpError('Enter a valid name.', 400);
  const name = value.trim().replace(/\s+/g, ' ');
  if (!name || name.length > 191 || sanitize(name) !== name)
    throw httpError(
      'Enter a name of 1 to 191 characters without unsupported symbols.',
      400
    );
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    await connection.execute(
      'INSERT INTO lookup_values (list_name, `value`, active) VALUES (?, ?, 1) ON DUPLICATE KEY UPDATE active = 1',
      [listName, name]
    );
    const [[stored]] = await connection.execute(
      'SELECT `value` FROM lookup_values WHERE list_name = ? AND `value` = ?',
      [listName, name]
    );
    await logAudit(
      admin.email,
      'LOOKUP_ADDED',
      '',
      `${listName}: ${stored.value}`,
      connection
    );
    await connection.commit();
    return { ok: true, value: stored.value };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function getAccountRequestCount(req) {
  await requirePerm(req, 'admin.manage');
  const [[row]] = await pool.query(
    'SELECT COUNT(*) AS total FROM account_requests'
  );
  return Number(row.total);
}

async function getAccountManagement(req) {
  await requirePerm(req, 'admin.manage');
  const [requests] = await pool.query(
    `SELECT r.id, r.full_name, r.email,
            COALESCE(NULLIF(TRIM(e.corp_email), ''), e.personal_email, r.email) AS login_email,
            r.assigned_role, r.assigned_head_email, r.secondary_head_email,
            COALESCE(NULLIF(h.full_name, ''), NULLIF(p.full_name, ''), r.assigned_head_email, '') AS assigned_head_name,
            COALESCE(NULLIF(h2.full_name, ''), NULLIF(p2.full_name, ''), r.secondary_head_email, '') AS secondary_head_name,
            r.requested_at
     FROM account_requests r
     LEFT JOIN employees e ON e.record_id = r.employee_record_id
     LEFT JOIN user_roles h ON h.email = r.assigned_head_email
     LEFT JOIN account_requests p ON p.email = r.assigned_head_email
     LEFT JOIN user_roles h2 ON h2.email = r.secondary_head_email
     LEFT JOIN account_requests p2 ON p2.email = r.secondary_head_email
     ORDER BY r.requested_at, r.id`
  );
  const [accounts] = await pool.query(
    `SELECT u.email, u.login_email, u.full_name, u.role, u.active, u.created_at, u.assigned_head_email, u.secondary_head_email, u.is_hr_head,
            h.full_name AS assigned_head_name, h2.full_name AS secondary_head_name
     FROM user_roles u LEFT JOIN user_roles h ON h.email = u.assigned_head_email
     LEFT JOIN user_roles h2 ON h2.email = u.secondary_head_email
     ORDER BY u.role, u.email`
  );

  const userAccounts = [];
  const headAccounts = [];
  const supervisorAccounts = [];
  const hrAccounts = [];
  const adminAccounts = [];
  const availableHeads = [];
  const availableOfficers = [];
  accounts.forEach((account) => {
    if (account.role === 'ADMIN') {
      adminAccounts.push(account);
      if (account.active) {
        const reviewer = { email: account.email, full_name: account.full_name };
        availableHeads.push(reviewer);
        availableOfficers.push(reviewer);
      }
    } else if (account.role === 'HR') hrAccounts.push(account);
    else if (account.role === 'OFFICER') {
      supervisorAccounts.push(account);
      if (account.active)
        availableOfficers.push({
          email: account.email,
          full_name: account.full_name
        });
    } else if (account.role === 'HEAD') {
      headAccounts.push(account);
      if (account.active)
        availableHeads.push({
          email: account.email,
          full_name: account.full_name
        });
    } else if (account.role === 'USER') userAccounts.push(account);
  });

  return {
    requests,
    lookupLists: await getLists(),
    accounts: {
      users: userAccounts,
      heads: headAccounts,
      supervisors: supervisorAccounts,
      hr: hrAccounts,
      admins: adminAccounts
    },
    availableHeads,
    availableOfficers
  };
}

// Keep the existing API while using the same validation, transaction and audit path as bulk saves.
async function assignAccountHead(req, accountEmail, headEmail) {
  const email = sanitize(accountEmail).toLowerCase();
  const assignedHead = sanitize(headEmail).toLowerCase() || null;
  await saveAccountChanges(req, {
    headAssignments: [{ email, headEmail: assignedHead }]
  });
  return { ok: true, email, headEmail: assignedHead };
}

async function saveAccountChanges(req, changes) {
  const admin = await requirePerm(req, 'admin.manage');
  const input = changes && typeof changes === 'object' ? changes : {};
  const assignments = Array.isArray(input.headAssignments)
    ? input.headAssignments
    : [];
  const hrHeadChanged = input.hrHeadChanged === true;
  if (
    assignments.length > 500 ||
    (input.headAssignments !== undefined &&
      !Array.isArray(input.headAssignments))
  ) {
    throw httpError('Invalid account assignments.', 400);
  }
  if (
    input.hrHeadChanged !== undefined &&
    typeof input.hrHeadChanged !== 'boolean'
  ) {
    throw httpError('Invalid Head HR setting.', 400);
  }

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [accounts] = await connection.query(
      'SELECT email, role, active, assigned_head_email, secondary_head_email, is_hr_head FROM user_roles FOR UPDATE'
    );
    const byEmail = new Map(
      accounts.map((account) => [account.email.toLowerCase(), account])
    );
    const normalizedAssignments = [];
    const seen = new Set();
    for (const item of assignments) {
      if (!item || typeof item !== 'object') {
        throw httpError('Invalid account assignment.', 400);
      }
      const email = sanitize(item.email).toLowerCase();
      const headEmail = sanitize(item.headEmail).toLowerCase();
      if (!EMAIL_PATTERN.test(email) || seen.has(email)) {
        throw httpError(
          'Choose a valid account for each Head assignment.',
          400
        );
      }
      seen.add(email);
      const owner = byEmail.get(email);
      if (!owner) throw httpError(`Account ${email} no longer exists.`, 404);
      const assignment = validateHeadAssignment(
        email,
        owner.role,
        headEmail,
        accounts
      );
      if (assignment.error) throw httpError(assignment.error, 400);
      const secondaryHeadEmail = Object.prototype.hasOwnProperty.call(
        item,
        'secondaryHeadEmail'
      )
        ? sanitize(item.secondaryHeadEmail).toLowerCase()
        : owner.secondary_head_email || '';
      if (secondaryHeadEmail) {
        if (!assignment.headEmail)
          throw httpError(
            'Choose a primary Reports To reviewer before a second reviewer.',
            400
          );
        if (secondaryHeadEmail === assignment.headEmail)
          throw httpError('Choose two different reviewers.', 400);
        const secondary = validateHeadAssignment(
          email,
          owner.role,
          secondaryHeadEmail,
          accounts
        );
        if (secondary.error) throw httpError(secondary.error, 400);
      }
      normalizedAssignments.push({
        email,
        headEmail: assignment.headEmail,
        secondaryHeadEmail: secondaryHeadEmail || null
      });
    }

    let targetHrHead = null;
    if (hrHeadChanged) {
      targetHrHead = sanitize(input.hrHeadEmail).toLowerCase() || null;
      if (targetHrHead) {
        const target = byEmail.get(targetHrHead);
        if (
          !EMAIL_PATTERN.test(targetHrHead) ||
          !target ||
          target.role !== 'HR' ||
          !target.active
        ) {
          throw httpError('Choose an active HR account as Head HR.', 400);
        }
      }
    }

    for (const assignment of normalizedAssignments) {
      await connection.execute(
        'UPDATE user_roles SET assigned_head_email = ?, secondary_head_email = ? WHERE email = ?',
        [assignment.headEmail, assignment.secondaryHeadEmail, assignment.email]
      );
      await logAudit(
        admin.email,
        'HEAD_ASSIGNED',
        '',
        `${assignment.email} assigned to reviewer ${[assignment.headEmail, assignment.secondaryHeadEmail].filter(Boolean).join(', ') || 'none'}`,
        connection
      );
    }

    if (hrHeadChanged) {
      const oldHeads = accounts.filter(
        (account) => account.role === 'HR' && account.is_hr_head
      );
      if (targetHrHead) {
        for (const oldHead of oldHeads) {
          if (oldHead.email.toLowerCase() === targetHrHead) continue;
          await reassignOrRejectPendingHrForms(
            connection,
            oldHead.email,
            targetHrHead,
            'Pending HR forms are assigned to the current Head HR. Choose another active HR account to reassign them first.'
          );
        }
      } else {
        for (const oldHead of oldHeads) {
          await reassignOrRejectPendingHrForms(
            connection,
            oldHead.email,
            null,
            'Pending HR forms are assigned to the current Head HR. Choose another active HR account to reassign them first.'
          );
        }
      }
      await connection.execute(
        "UPDATE user_roles SET is_hr_head = 0 WHERE role = 'HR'"
      );
      if (targetHrHead) {
        await connection.execute(
          'UPDATE user_roles SET is_hr_head = 1 WHERE email = ?',
          [targetHrHead]
        );
      }
      await logAudit(
        admin.email,
        'HR_HEAD_ASSIGNED',
        '',
        `Head HR set to ${targetHrHead || 'none'}`,
        connection
      );
    }

    if (input.incidentConfiguration)
      await require('./incident-management/WorkflowConfiguration').save(
        req,
        input.incidentConfiguration,
        connection
      );
    await require('./TaskService').releaseChangedHeadTasks(
      connection,
      admin.email
    );
    await connection.commit();
    return {
      ok: true,
      assignments: normalizedAssignments.length,
      hrHeadEmail: hrHeadChanged ? targetHrHead : undefined
    };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function applyAccountRequest(admin, requestId, connection) {
  const [requests] = await connection.execute(
    `SELECT id, full_name, email, employee_record_id, assigned_role, assigned_head_email, secondary_head_email, password_hash
     FROM account_requests WHERE id = ? FOR UPDATE`,
    [requestId]
  );
  if (!requests.length) {
    throw httpError('This account request no longer exists.', 404);
  }

  const accountRequest = requests[0];
  const employee = await getAccountEmployee(
    accountRequest.email,
    connection,
    true
  );
  if (!employee)
    throw httpError(
      'A unique employee record must exist before this account can be approved.',
      409
    );
  if (isSeparationDue(employee))
    throw httpError(
      'This employee is due to be archived and cannot receive account access.',
      409
    );
  if (
    await hasDuplicateEmployeeEmail(
      connection,
      employee.personal_email,
      employee.record_id
    )
  )
    throw httpError(DUPLICATE_EMAIL, 409);
  const role = Object.prototype.hasOwnProperty.call(
    ACCOUNT_ROLE_MAP,
    accountRequest.assigned_role
  )
    ? ACCOUNT_ROLE_MAP[accountRequest.assigned_role]
    : null;
  const [accounts] = await connection.query(
    'SELECT email, login_email, employee_record_id, role, active, is_hr_head FROM user_roles FOR UPDATE'
  );
  const existingAccount = accounts.find(
    (account) => account.employee_record_id === accountRequest.employee_record_id
  );
  const principalEmail = existingAccount?.email || accountRequest.email;
  const loginEmail = existingAccount?.login_email || preferredLoginEmail(employee);
  const loginError = existingAccount
    ? null
    : await validatePreferredLoginEmail(connection, employee);
  if (loginError) throw httpError(loginError, 409);
  if (!['USER', 'OFFICER', 'HEAD', 'HR', 'ADMIN'].includes(role)) {
    throw httpError(
      'This request has no valid assigned role; reject it and recreate it from Employee Registration.',
      400
    );
  }
  if (existingAccount && existingAccount.role !== role) {
    if (
      existingAccount.role === 'ADMIN' &&
      existingAccount.active &&
      accounts.filter((account) => account.role === 'ADMIN' && account.active)
        .length <= 1
    )
      throw httpError(
        'The last active ADMIN cannot be changed to another role.',
        409
      );
    if (existingAccount.is_hr_head)
      throw httpError(
        'Designate another Head HR before changing this account role.',
        409
      );
    const email = principalEmail;
    const [reportingAssignments] = await connection.execute(
      `SELECT email, role FROM user_roles WHERE assigned_head_email = ? OR secondary_head_email = ?
       UNION SELECT email, assigned_role AS role FROM account_requests WHERE email <> ? AND (assigned_head_email = ? OR secondary_head_email = ?)`,
      Array(5).fill(email)
    );
    if (
      reportingAssignments.some(
        (account) => !assignedReviewerRoles(account.role).includes(role)
      )
    )
      throw httpError(
        'Reassign accounts or pending account requests whose Reports To reviewer cannot have the new role.',
        409
      );
    const [dependencies] = await connection.execute(
      `SELECT user_email FROM user_forms WHERE status = 'PENDING' AND
         (user_email = ? OR head_reviewer_email = ? OR secondary_head_reviewer_email = ?)
       UNION SELECT management_email FROM incident_workflow_settings WHERE management_email = ?
       UNION SELECT assigned_head_email FROM incident_reports WHERE status <> 'CLOSED' AND assigned_head_email = ?
         AND ? NOT IN ('HEAD', 'ADMIN') LIMIT 1`,
      [...Array(5).fill(email), role]
    );
    if (dependencies.length)
      throw httpError(
        'Resolve pending forms, Management duties, or incompatible open incident reviews before changing this account role.',
        409
      );
  }
  if (assignedReviewerRole(role) && !accountRequest.assigned_head_email) {
    throw httpError(
      `This ${role} request has no assigned reviewer. Reject it and recreate it from Employee Registration.`,
      400
    );
  }
  if (
    !assignedReviewerRoles(role).length &&
    (accountRequest.assigned_head_email || accountRequest.secondary_head_email)
  ) {
    throw httpError(
      'This request has an invalid reviewer assignment. Reject it and recreate it from Employee Registration.',
      400
    );
  }
  if (
    accountRequest.secondary_head_email &&
    !accountRequest.assigned_head_email
  )
    throw httpError(
      'Choose a primary Reports To reviewer before a second reviewer.',
      400
    );
  if (
    accountRequest.secondary_head_email &&
    accountRequest.secondary_head_email === accountRequest.assigned_head_email
  )
    throw httpError('Choose two different reviewers.', 400);
  const reviewerRoles = assignedReviewerRoles(role);
  const reviewerPlaceholders = reviewerRoles.map(() => '?').join(', ');
  for (const headEmail of [
    accountRequest.assigned_head_email,
    accountRequest.secondary_head_email
  ].filter(Boolean)) {
    if (headEmail === principalEmail)
      throw httpError('An account cannot be assigned to itself.', 400);
    const [heads] = await connection.execute(
      `SELECT email FROM user_roles WHERE email = ? AND role IN (${reviewerPlaceholders}) AND active = 1`,
      [headEmail, ...reviewerRoles]
    );
    if (!heads.length) {
      throw httpError(
        'Approve the assigned reviewer account first, then approve this request.',
        409
      );
    }
  }
  await connection.execute(
    `INSERT INTO user_roles
       (email, login_email, employee_record_id, full_name, role, assigned_head_email, secondary_head_email, active, extra_perms, password_hash)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, '', ?)
     ON DUPLICATE KEY UPDATE full_name = VALUES(full_name),
       extra_perms = IF(role = VALUES(role), extra_perms, ''), role = VALUES(role),
       login_email = VALUES(login_email), employee_record_id = VALUES(employee_record_id),
       assigned_head_email = VALUES(assigned_head_email), secondary_head_email = VALUES(secondary_head_email), password_hash = VALUES(password_hash)`,
    [
      principalEmail,
      loginEmail,
      employee.record_id,
      employee.name,
      role,
      accountRequest.assigned_head_email,
      accountRequest.secondary_head_email || null,
      accountRequest.password_hash
    ]
  );
  if (existingAccount && existingAccount.role !== role) {
    const [assignments] = await connection.execute(
      'SELECT department FROM incident_department_reviewers WHERE reviewer_email = ? FOR UPDATE',
      [accountRequest.email]
    );
    const removed = assignments.filter(
      ({ department }) =>
        !canAssignDepartmentHead(
          { role, is_hr_head: existingAccount.is_hr_head },
          department
        )
    );
    for (const { department } of removed)
      await connection.execute(
        'DELETE FROM incident_department_reviewers WHERE reviewer_email = ? AND department = ?',
        [accountRequest.email, department]
      );
    if (removed.length) {
      await connection.execute(
        'UPDATE hr_task_revision SET revision = revision + 1 WHERE id = 1'
      );
      await logAudit(
        admin.email,
        'INCIDENT_REVIEWER_ASSIGNMENTS_CLEARED',
        '',
        `${accountRequest.email}: ${removed.length} incompatible assignment(s) cleared after role change to ${role}`,
        connection
      );
    }
  }
  await connection.execute('DELETE FROM account_requests WHERE id = ?', [
    accountRequest.id
  ]);
  await logAudit(
    admin.email,
    'ACCOUNT_APPROVED',
    '',
    `${accountRequest.email} approved as ${role}`,
    connection
  );
  return { ok: true, email: accountRequest.email, role };
}

async function approveAccountRequest(req, requestId) {
  const admin = await requirePerm(req, 'admin.manage');
  const connection = await pool.getConnection();
  let unlock;
  try {
    unlock = await acquireEmployeeIdentityLock(connection);
    await connection.beginTransaction();
    const result = await applyAccountRequest(admin, requestId, connection);
    await connection.commit();
    return result;
  } catch (error) {
    if (unlock) await connection.rollback();
    throw error;
  } finally {
    await unlock?.();
    connection.release();
  }
}

async function rejectAccountRequest(req, requestId) {
  const admin = await requirePerm(req, 'admin.manage');
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [requests] = await connection.execute(
      'SELECT id, email FROM account_requests WHERE id = ? FOR UPDATE',
      [requestId]
    );
    if (!requests.length) {
      throw httpError('This account request no longer exists.', 404);
    }
    await connection.execute('DELETE FROM account_requests WHERE id = ?', [
      requestId
    ]);
    await logAudit(
      admin.email,
      'ACCOUNT_REJECTED',
      '',
      requests[0].email,
      connection
    );
    await connection.commit();
    return { ok: true };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function changeMyPassword(req, currentPassword, newPassword) {
  const user = await requirePerm(req, 'account.password');
  if (typeof currentPassword !== 'string' || !currentPassword) {
    throw httpError('Enter your current password.', 400);
  }
  if (
    typeof newPassword !== 'string' ||
    newPassword.length < 12 ||
    newPassword.length > 128
  ) {
    throw httpError('New password must be between 12 and 128 characters.', 400);
  }

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.execute(
      'SELECT password_hash FROM user_roles WHERE email = ? AND active = 1 FOR UPDATE',
      [user.email]
    );
    if (
      !rows.length ||
      !verifyPassword(currentPassword, rows[0].password_hash)
    ) {
      throw httpError('Current password is incorrect.', 400);
    }

    await connection.execute(
      'UPDATE user_roles SET password_hash = ? WHERE email = ? AND active = 1',
      [hashPassword(newPassword), user.email]
    );
    await logAudit(
      user.email,
      'ACCOUNT_PASSWORD_CHANGED',
      '',
      'User changed their password',
      connection
    );
    await connection.commit();
    return { ok: true, message: 'Password changed successfully.' };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

module.exports = {
  listAssignableHeads,
  createEmployeeAccountRequest,
  getEmployeeAccountAccess,
  getAccountManagement,
  getAccountRequestCount,
  addEmployeeLookupValue,
  approveAccountRequest,
  rejectAccountRequest,
  assignAccountHead,
  saveAccountChanges,
  validateHeadAssignment,
  changeMyPassword,
  reassignOrRejectPendingHrForms
};
