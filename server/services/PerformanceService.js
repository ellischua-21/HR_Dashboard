const { pool } = require('../db/database');
const { requirePerm } = require('../middleware/Auth');
const { httpError } = require('../utils/HttpError');
const { isValidDate } = require('../utils/Validation');
const DateUtils = require('../../shared/DateUtils');
const Tasks = require('./TaskService');
const templates = require('../../shared/FormTemplates');
const { incidentAccessScope } = require('./incident-management/Tracking');
const {
  activeFormTaskSql,
  sameCollationEqualsSql,
  submitterRoleSql
} = require('./FormReviewEligibility');

async function admin(req) {
  const user = await requirePerm(req, 'admin.manage');
  if (user.role !== 'ADMIN')
    throw httpError('Only ADMIN can view HR performance.', 403);
  return user;
}
const median = (values) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b),
    middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
};
const sameEmail = (left, right) =>
  String(left || '')
    .trim()
    .toLowerCase() ===
  String(right || '')
    .trim()
    .toLowerCase();
function completedReviewer(row) {
  if (row.resource_type !== 'FORM' || row.state !== 'COMPLETED') return null;
  const eventActor =
    row.completionActorEmail &&
    row.completionActorEmail.toUpperCase() !== 'SYSTEM'
      ? row.completionActorEmail
      : '';
  if (row.phase === 'HR') {
    const reviewer = row.finalReviewerEmail;
    if (
      !reviewer ||
      !row.finalReviewedAt ||
      !['APPROVED', 'REJECTED'].includes(row.parentFormStatus) ||
      !row.hasFinalReviewEvidence ||
      (eventActor && !sameEmail(eventActor, reviewer))
    )
      return null;
    return { email: reviewer, name: row.finalReviewerName || reviewer };
  }
  if (row.phase !== 'HEAD') return null;
  const signer = row.headSignedBy;
  const metadataSupported =
    signer &&
    row.headSignedAt &&
    (row.hasHeadReviewAudit ||
      (row.hasValidHeadSignature && row.headSignerMatchesReviewer));
  if (eventActor && signer && !sameEmail(eventActor, signer)) return null;
  const email = eventActor || (metadataSupported ? signer : '');
  if (!email) return null;
  return {
    email,
    name:
      (sameEmail(email, row.completionActorEmail) && row.completionActorName) ||
      row.headSignerName ||
      email
  };
}
async function getDashboard(req, input = {}) {
  const user = await admin(req);
  const incidentOversight =
    await require('./incident-management/WorkflowAccess').adminHead(
      pool,
      user.email
    );
  const incidentScope = incidentAccessScope(user, 'i');
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw httpError('Choose valid performance filters.', 400);
  const today = DateUtils.manilaDate();
  const from = input.from || `${today.slice(0, 7)}-01`,
    to = input.to || today;
  if (
    !isValidDate(from) ||
    !isValidDate(to) ||
    from > to ||
    Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`) >
      366 * 86400000
  )
    throw httpError('Choose a valid date range of up to one year.', 400);
  const type = input.type || 'ALL',
    state = input.state || 'ALL',
    email = String(input.email || '').toLowerCase();
  if (!['DAY', 'WEEK', 'MONTH'].includes(input.interval || 'WEEK'))
    throw httpError('Choose a valid chart interval.', 400);
  if (
    !['ALL', 'FORM', 'INCIDENT'].includes(type) ||
    !['ALL', 'UNASSIGNED', 'READY', 'WAITING', 'COMPLETED'].includes(state)
  )
    throw httpError('Choose valid performance filters.', 400);
  const start = Date.parse(`${from}T00:00:00+08:00`),
    end = Date.parse(`${to}T23:59:59.999+08:00`);
  const [[accounts], [formRows], [incidentReviews], [assignments], [tracked]] =
    await Promise.all([
      pool.execute(
        `SELECT u.email, COALESCE(NULLIF(e.name, ''), NULLIF(u.full_name, ''), u.email) AS name,
          u.role, u.active FROM user_roles u
        LEFT JOIN employees e ON ${sameCollationEqualsSql('e.record_id', 'u.employee_record_id')}
        WHERE u.role = 'HR' ORDER BY name, u.email`
      ),
      pool.execute(
        `SELECT f.id, f.reviewed_by AS email, f.reviewed_at AS completedAt, f.status,
          COALESCE(NULLIF(e.name, ''), NULLIF(u.full_name, ''), f.reviewed_by) AS reviewerName
        FROM user_forms f
        LEFT JOIN user_roles u ON ${sameCollationEqualsSql('LOWER(u.email)', 'LOWER(f.reviewed_by)')}
        LEFT JOIN employees e ON ${sameCollationEqualsSql('e.record_id', 'u.employee_record_id')}
        WHERE f.status IN ('APPROVED', 'REJECTED') AND f.reviewed_by IS NOT NULL
          AND f.reviewed_at >= ? AND f.reviewed_at < DATE_ADD(?, INTERVAL 1 DAY)
          AND EXISTS (
            SELECT 1 FROM audit_logs a WHERE a.record_type = 'FORM'
              AND a.action = 'FORM_REVIEWED' AND ${sameCollationEqualsSql('a.record_id', 'CAST(f.id AS CHAR)')}
              AND ${sameCollationEqualsSql('LOWER(TRIM(a.user_email))', 'LOWER(TRIM(f.reviewed_by))')}
              AND LOWER(a.detail) COLLATE utf8mb4_unicode_ci LIKE CONCAT('% marked ', LOWER(f.status)) COLLATE utf8mb4_unicode_ci
          )
          AND NOT EXISTS (
            SELECT 1 FROM hr_tasks completed_hr_task
            JOIN hr_task_events completed_hr_event
              ON completed_hr_event.task_id = completed_hr_task.id
              AND completed_hr_event.action = 'COMPLETED'
            WHERE completed_hr_task.resource_type = 'FORM'
              AND completed_hr_task.resource_id = f.id
              AND completed_hr_task.phase = 'HR'
              AND completed_hr_task.state = 'COMPLETED'
              AND completed_hr_event.actor_email <> 'SYSTEM'
              AND NOT (${sameCollationEqualsSql('LOWER(TRIM(completed_hr_event.actor_email))', 'LOWER(TRIM(f.reviewed_by))')})
          )`,
        [from, to]
      ),
      pool.execute(
        `SELECT a.incident_id AS incidentId, i.case_number AS caseNumber, a.actor_email AS email, MIN(a.created_at) AS reviewedAt
      FROM incident_activity a JOIN user_roles u ON ${sameCollationEqualsSql('u.email', 'a.actor_email')} AND u.role = 'HR'
      JOIN incident_reports i ON i.id = a.incident_id
      WHERE a.action IN ('HR_REVIEW_STARTED', 'INVESTIGATION_STARTED', 'INVESTIGATION_NOTE',
        'INFORMATION_REQUESTED', 'NTE_DRAFT_SAVED', 'NTE_ISSUED', 'EVALUATION_STARTED', 'EVALUATION_SAVED',
        'DECISION_ISSUED', 'CLOSED_FOR_DOCUMENTATION', 'INVESTIGATION_CLOSED', 'DECISION_CASE_CLOSED', 'MANAGEMENT_REQUESTED', 'CASE_CLOSED')
      AND a.created_at >= ? AND a.created_at < DATE_ADD(?, INTERVAL 1 DAY) GROUP BY a.incident_id, i.case_number, a.actor_email`,
        [from, to]
      ),
      pool.execute(
        `SELECT t.id AS taskId, t.resource_id AS incidentId, i.case_number AS caseNumber, i.subject,
          e.owner_email AS email, COALESCE(NULLIF(u.full_name, ''), e.owner_email) AS reviewerName,
          MAX(e.event_ms) AS takenMs, t.owner_email AS currentOwner, t.state,
          MAX(CASE WHEN ${incidentScope.sql} THEN 1 ELSE 0 END) AS canViewCase
        FROM hr_task_events e JOIN hr_tasks t ON t.id = e.task_id AND t.resource_type = 'INCIDENT'
        JOIN incident_reports i ON i.id = t.resource_id
        JOIN user_roles u ON ${sameCollationEqualsSql('u.email', 'e.owner_email')} AND u.role = 'HR'
        WHERE e.action IN ('TAKEN', 'REASSIGNED') AND e.event_ms BETWEEN ? AND ?
        GROUP BY t.id, t.resource_id, i.case_number, i.subject, e.owner_email, u.full_name, t.owner_email, t.state
        ORDER BY takenMs DESC, t.id DESC`,
        [...incidentScope.values, start, end]
      ),
      pool.execute(
        `SELECT t.*, COALESCE(NULLIF(owner_employee.name, ''), NULLIF(u.full_name, ''), t.owner_email) AS ownerName,
      COALESCE(f.control_no, i.case_number) AS reference,
      COALESCE(i.subject, f.template_key) AS title,
      COALESCE(i.reported_employee_name, applicant.full_name, f.user_email) AS employeeName,
      ${submitterRoleSql('f')} AS submitterRole,
      f.status AS parentFormStatus, f.review_stage AS parentReviewStage,
      f.reviewed_by AS finalReviewerEmail, f.reviewed_at AS finalReviewedAt,
      COALESCE(NULLIF(final_employee.name, ''), NULLIF(final_reviewer.full_name, ''), f.reviewed_by) AS finalReviewerName,
      f.head_signed_by AS headSignedBy, f.head_signed_at AS headSignedAt,
      (${sameCollationEqualsSql('LOWER(TRIM(f.head_signed_by))', 'LOWER(TRIM(f.head_reviewer_email))')}
        OR ${sameCollationEqualsSql('LOWER(TRIM(f.head_signed_by))', 'LOWER(TRIM(f.secondary_head_reviewer_email))')}) AS headSignerMatchesReviewer,
      COALESCE(NULLIF(head_employee.name, ''), NULLIF(head_signer.full_name, ''), f.head_signed_by) AS headSignerName,
      (f.head_signature IS NOT NULL AND CHAR_LENGTH(f.head_signature) <= 200000
        AND f.head_signature REGEXP '^data:image/png;base64,iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$') AS hasValidHeadSignature,
      EXISTS (SELECT 1 FROM audit_logs head_audit WHERE head_audit.record_type = 'FORM'
        AND head_audit.action = 'FORM_HEAD_SIGNED' AND ${sameCollationEqualsSql('head_audit.record_id', 'CAST(f.id AS CHAR)')}
        AND ${sameCollationEqualsSql('LOWER(TRIM(head_audit.user_email))', 'LOWER(TRIM(f.head_signed_by))')}
        AND LOWER(head_audit.detail) LIKE '%forwarded to hr%') AS hasHeadReviewAudit,
      EXISTS (SELECT 1 FROM audit_logs final_audit WHERE final_audit.record_type = 'FORM'
        AND final_audit.action = 'FORM_REVIEWED' AND ${sameCollationEqualsSql('final_audit.record_id', 'CAST(f.id AS CHAR)')}
        AND ${sameCollationEqualsSql('LOWER(TRIM(final_audit.user_email))', 'LOWER(TRIM(f.reviewed_by))')}
        AND LOWER(final_audit.detail) COLLATE utf8mb4_unicode_ci LIKE CONCAT('% marked ', LOWER(f.status)) COLLATE utf8mb4_unicode_ci) AS hasFinalReviewEvidence,
      completion_event.actor_email AS completionActorEmail,
      COALESCE(NULLIF(completion_employee.name, ''), NULLIF(completion_actor.full_name, ''), completion_event.actor_email) AS completionActorName,
      (SELECT MAX(e.event_ms) FROM hr_task_events e WHERE e.task_id = t.id AND e.action IN ('TAKEN', 'REASSIGNED', 'ACTIVITY', 'COMPLETED')) AS lastActionMs
      , i.assigned_head_email AS incidentHead, iw.management_email AS incidentManager,
      (${incidentScope.sql}) AS canViewCase
      FROM hr_tasks t LEFT JOIN user_roles u ON ${sameCollationEqualsSql('u.email', 't.owner_email')}
      LEFT JOIN employees owner_employee ON ${sameCollationEqualsSql('owner_employee.record_id', 'u.employee_record_id')}
      LEFT JOIN user_forms f ON t.resource_type = 'FORM' AND f.id = t.resource_id
      LEFT JOIN user_roles applicant ON ${sameCollationEqualsSql('applicant.email', 'f.user_email')}
      LEFT JOIN user_roles final_reviewer ON ${sameCollationEqualsSql('LOWER(final_reviewer.email)', 'LOWER(f.reviewed_by)')}
      LEFT JOIN employees final_employee ON ${sameCollationEqualsSql('final_employee.record_id', 'final_reviewer.employee_record_id')}
      LEFT JOIN user_roles head_signer ON ${sameCollationEqualsSql('LOWER(head_signer.email)', 'LOWER(f.head_signed_by)')}
      LEFT JOIN employees head_employee ON ${sameCollationEqualsSql('head_employee.record_id', 'head_signer.employee_record_id')}
      LEFT JOIN hr_task_events completion_event ON completion_event.id = (
        SELECT MAX(completed.id) FROM hr_task_events completed
        WHERE completed.task_id = t.id AND completed.action = 'COMPLETED'
      )
      LEFT JOIN user_roles completion_actor ON ${sameCollationEqualsSql('LOWER(completion_actor.email)', 'LOWER(completion_event.actor_email)')}
      LEFT JOIN employees completion_employee ON ${sameCollationEqualsSql('completion_employee.record_id', 'completion_actor.employee_record_id')}
      LEFT JOIN incident_reports i ON t.resource_type = 'INCIDENT' AND i.id = t.resource_id
      LEFT JOIN incident_workflows iw ON iw.incident_id = i.id
      WHERE (t.owner_email IS NULL OR u.role = 'HR' OR t.state = 'COMPLETED')
        AND t.state <> 'ARCHIVED'
        AND (t.resource_type <> 'INCIDENT' OR i.workflow_version = 2 OR t.state = 'COMPLETED')
        AND ${activeFormTaskSql('t', 'f')}
        AND (t.resource_type <> 'FORM' OR t.phase <> 'HEAD' OR f.id IS NULL
          OR ${submitterRoleSql('f')} = 'HR')
        AND (t.state <> 'COMPLETED' OR t.completed_ms BETWEEN ? AND ?)`,
        [...incidentScope.values, start, end]
      )
    ]);
  const visibleTracked = tracked.filter(
    (row) =>
      row.resource_type !== 'FORM' ||
      row.phase !== 'HEAD' ||
      !row.parentFormStatus ||
      row.submitterRole === 'HR'
  );
  const projectedTasks = visibleTracked.map((row) => {
    const completedBy = completedReviewer(row);
    return { ...row, completedBy };
  });
  const knownEmails = new Set(
    accounts.map((account) => account.email.toLowerCase())
  );
  for (const row of [...formRows, ...projectedTasks]) {
    const email = row.completedBy?.email || row.email;
    if (!email || knownEmails.has(email.toLowerCase())) continue;
    accounts.push({
      email,
      name: row.completedBy?.name || row.reviewerName || email,
      role: 'Historical HR',
      active: 0
    });
    knownEmails.add(email.toLowerCase());
  }
  if (
    email &&
    !accounts.some((account) => account.email.toLowerCase() === email)
  )
    throw httpError('Choose a valid reviewer.', 400);
  const now = Date.now();
  const taskIds = visibleTracked.map((row) => row.id);
  const [credits] = taskIds.length
    ? await pool.execute(
        `SELECT e.task_id, e.credit_owner, SUM(e.active_ms) AS activeMs
    FROM hr_task_events e
    WHERE e.task_id IN (${taskIds.map(() => '?').join(',')})
    GROUP BY e.task_id, e.credit_owner`,
        taskIds
      )
    : [[]];
  const creditMap = new Map(
    credits
      .filter((row) => row.credit_owner != null)
      .map((row) => [
        `${row.task_id}:${row.credit_owner.toLowerCase()}`,
        Number(row.activeMs)
      ])
  );
  const hrTotals = new Map();
  for (const row of credits)
    hrTotals.set(
      String(row.task_id),
      (hrTotals.get(String(row.task_id)) || 0) + Number(row.activeMs)
    );
  const tasks = projectedTasks.map((row) => {
    const accrued = hrTotals.get(String(row.id)) || 0;
    const live = Tasks.elapsed(row, now),
      duration = accrued + live;
    const ownerMs =
      (creditMap.get(`${row.id}:${row.owner_email?.toLowerCase()}`) || 0) +
      live;
    return {
      id: Number(row.id),
      type: row.resource_type,
      resourceId: Number(row.resource_id),
      phase: row.phase,
      reference: row.reference,
      title:
        row.resource_type === 'FORM'
          ? templates.find((template) => template.key === row.title)?.title ||
            row.title
          : row.canViewCase
            ? row.title
            : 'Restricted Incident',
      employeeName:
        row.resource_type === 'FORM' || row.canViewCase ? row.employeeName : '',
      canViewCase: row.resource_type === 'FORM' || Boolean(row.canViewCase),
      owner: row.owner_email,
      ownerName: row.ownerName,
      completedBy: row.completedBy?.email || null,
      completedByName: row.completedBy?.name || null,
      stage: row.stage,
      phase: row.phase,
      parentFormStatus: row.parentFormStatus || null,
      parentReviewStage: row.parentReviewStage || null,
      state: row.state,
      waitingReason: row.waiting_reason,
      canReassign:
        row.resource_type === 'FORM' ||
        (incidentOversight &&
          [row.incidentHead, row.incidentManager].some(
            (email) => email?.toLowerCase() === user.email.toLowerCase()
          )),
      activeMs: accrued,
      runStartedMs:
        row.run_started_ms == null ? null : Number(row.run_started_ms),
      duration,
      ownerMs,
      ownerActiveMs: ownerMs - live,
      takenMs: row.taken_ms == null ? null : Number(row.taken_ms),
      lastActionMs: row.lastActionMs == null ? null : Number(row.lastActionMs),
      completedMs: row.completed_ms == null ? null : Number(row.completed_ms),
      serverNow: now
    };
  });
  const selected = (resource) => type === 'ALL' || resource === type;
  const waitingForEmployee = (task) =>
    task.state === 'WAITING' &&
    task.waitingReason === 'Awaiting requested information';
  const uniqueIncidentReviews = new Map();
  for (const review of incidentReviews) {
    if (email && review.email.toLowerCase() !== email) continue;
    const id = String(review.incidentId);
    const previous = uniqueIncidentReviews.get(id);
    if (!previous || String(review.reviewedAt) < String(previous.reviewedAt))
      uniqueIncidentReviews.set(id, review);
  }
  const completions = [
    ...formRows.map((row) => ({ ...row, type: 'FORM' })),
    ...[...uniqueIncidentReviews.values()].map((row) => ({
      ...row,
      completedAt: row.reviewedAt,
      type: 'INCIDENT'
    }))
  ].filter(
    (row) => selected(row.type) && (!email || row.email.toLowerCase() === email)
  );
  const selectedTasks = tasks.filter(
    (task) =>
      selected(task.type) &&
      (!email ||
        (task.type === 'FORM' && task.state === 'COMPLETED'
          ? task.completedBy?.toLowerCase() === email
          : task.owner?.toLowerCase() === email))
  );
  // Backlog is the current HR-wide queue, including work with no reviewer yet.
  // Reviewer and completion-date filters must not hide that unassigned work.
  const backlog = tasks.filter(
    (task) => selected(task.type) && task.state !== 'COMPLETED'
  );
  // Count reports, not activity rows. Multiple stages/actions on the same report
  // earn one reviewed-report count per HR in the selected period.
  const reviewedIncidents = new Map();
  if (type !== 'FORM') {
    for (const entry of incidentReviews) {
      const reviewer = entry.email.toLowerCase();
      if (!reviewedIncidents.has(reviewer))
        reviewedIncidents.set(reviewer, new Set());
      reviewedIncidents.get(reviewer).add(String(entry.incidentId));
    }
  }
  const comparison = accounts
    .filter((account) => !email || account.email.toLowerCase() === email)
    .map((account) => {
      const key = account.email.toLowerCase(),
        owned = selectedTasks.filter(
          (task) => task.owner?.toLowerCase() === key
        );
      const completed = owned.filter(
        (task) =>
          task.state === 'COMPLETED' &&
          task.takenMs != null &&
          task.completedMs >= start &&
          task.completedMs <= end
      );
      return {
        ...account,
        forms: completions.filter(
          (row) => row.email.toLowerCase() === key && row.type === 'FORM'
        ).length,
        incidentsReviewed: reviewedIncidents.get(key)?.size || 0,
        assigned: owned.filter((task) => task.state !== 'COMPLETED').length,
        waiting: owned.filter(waitingForEmployee).length,
        medianMs: median(completed.map((task) => task.ownerMs))
      };
    });
  const allCompleted = selectedTasks.filter(
    (task) => task.state === 'COMPLETED'
  );
  const buckets = new Map();
  for (const row of completions) {
    const day = String(row.completedAt).slice(0, 10);
    const key =
      input.interval === 'MONTH'
        ? day.slice(0, 7)
        : input.interval === 'WEEK'
          ? (() => {
              const date = new Date(`${day}T00:00:00Z`);
              date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
              return date.toISOString().slice(0, 10);
            })()
          : day;
    const bucket = buckets.get(key) || { period: key, forms: 0, incidents: 0 };
    bucket[row.type === 'FORM' ? 'forms' : 'incidents']++;
    buckets.set(key, bucket);
  }
  return {
    from,
    to,
    accounts,
    comparison,
    serverNow: now,
    summary: {
      forms: completions.filter((row) => row.type === 'FORM').length,
      incidentsReviewed: completions.filter((row) => row.type === 'INCIDENT')
        .length,
      totalBacklog: backlog.length,
      unassignedBacklog: backlog.filter((task) => !task.owner).length,
      waiting: selectedTasks.filter(waitingForEmployee).length,
      medianMs: median(
        allCompleted
          .filter((task) => task.takenMs != null)
          .map((task) => task.duration)
      )
    },
    tasks: selectedTasks
      .filter(
        (task) =>
          state === 'ALL' ||
          (state === 'UNASSIGNED'
            ? !task.owner && task.state !== 'COMPLETED'
            : task.state === state)
      )
      .sort((a, b) => b.duration - a.duration),
    trend: [...buckets.values()].sort((a, b) =>
      a.period.localeCompare(b.period)
    ),
    incidentAssignments:
      type === 'FORM'
        ? []
        : assignments
            .filter((row) => !email || row.email.toLowerCase() === email)
            .map((row) => ({
              ...row,
              subject: row.canViewCase ? row.subject : '',
              canViewCase: Boolean(row.canViewCase),
              takenMs: Number(row.takenMs)
            }))
  };
}
async function history(req, taskId) {
  const user = await admin(req);
  const id = Number(taskId);
  if (!Number.isSafeInteger(id) || id < 1)
    throw httpError('Choose a valid task.', 400);
  const [tasks] = await pool.execute(
    'SELECT resource_type, resource_id FROM hr_tasks WHERE id = ? LIMIT 1',
    [id]
  );
  if (!tasks.length) throw httpError('Task not found.', 404);
  if (tasks[0].resource_type === 'INCIDENT') {
    const scope = incidentAccessScope(user, 'i');
    const [incidents] = await pool.execute(
      `SELECT i.id, (${scope.sql}) AS canViewCase
      FROM incident_reports i WHERE i.id = ? LIMIT 1`,
      [...scope.values, tasks[0].resource_id]
    );
    if (!incidents.length) throw httpError('Incident not found.', 404);
    if (!incidents[0].canViewCase)
      throw httpError('You cannot view this incident history.', 403);
  }
  const [rows] = await pool.execute(
    `SELECT e.*, COALESCE(NULLIF(u.full_name, ''), e.actor_email) AS actorName
    FROM hr_task_events e LEFT JOIN user_roles u ON ${sameCollationEqualsSql('u.email', 'e.actor_email')} WHERE e.task_id = ? ORDER BY e.id`,
    [id]
  );
  return rows;
}
module.exports = { getDashboard, history };
