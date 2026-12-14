const { notificationTitle } = require('./incident-management/Notifications');
const {
  incidentNotificationTarget,
  incidentAccessScope
} = require('./incident-management/Tracking');
const { pool } = require('../db/database');
const { requirePerm } = require('../middleware/Auth');
const FORM_TEMPLATES = require('../../shared/FormTemplates');
const FormStatus = require('../../shared/FormStatus');
const { buildReviewScope } = require('./FormReviewScope');
const { firstReviewEligibleSql } = require('./FormReviewEligibility');

function formTitle(templateKey) {
  const template = FORM_TEMPLATES.find((item) => item.key === templateKey);
  return template ? template.title : 'Submitted form';
}

async function getInbox(req) {
  const user = await requirePerm(req, 'inbox.read');
  const items = [];

  if (['USER', 'OFFICER', 'HEAD', 'HR', 'ADMIN'].includes(user.role)) {
    const [announcements] = await pool.execute(
      `SELECT a.id, a.title, a.message, a.created_at,
              COALESCE(NULLIF(u.full_name, ''), a.created_by) AS created_by_name,
              CASE WHEN v.announcement_id IS NULL THEN 'NEW' ELSE 'PREVIOUS' END AS status
       FROM hr_announcements a
       LEFT JOIN user_roles u ON u.email = a.created_by
       LEFT JOIN announcement_views v
         ON v.announcement_id = a.id AND v.user_email = ?
       WHERE LOWER(a.created_by) <> LOWER(?)
       ORDER BY a.created_at DESC, a.id DESC LIMIT 500`,
      [user.email, user.email]
    );
    announcements.forEach((announcement) => {
      items.push({
        id: `announcement-${announcement.id}`,
        type: 'ANNOUNCEMENT',
        status: announcement.status,
        unseen: announcement.status === 'NEW',
        title: announcement.title,
        message: announcement.message,
        createdAt: announcement.created_at,
        createdBy: announcement.created_by_name,
        announcementId: announcement.id
      });
    });
  }

  if (user.role === 'ADMIN') {
    const [requests] = await pool.execute(
      `SELECT r.id, r.requested_at,
              COALESCE(NULLIF(TRIM(e.name), ''), NULLIF(TRIM(r.full_name), ''), 'Employee') AS applicant_name,
              CASE WHEN v.item_id IS NULL THEN 1 ELSE 0 END AS unseen
       FROM account_requests r
       LEFT JOIN employees e ON e.record_id = r.employee_record_id
       LEFT JOIN inbox_views v
         ON v.user_email = ? AND v.item_type = 'ACCOUNT_REQUEST' AND v.item_id = r.id
       ORDER BY r.requested_at DESC, r.id DESC LIMIT 500`,
      [user.email]
    );
    requests.forEach((request) => {
      items.push({
        id: `account-request-${request.id}`,
        type: 'ACCOUNT_REQUEST',
        status: 'ACTION_REQUIRED',
        unseen: Boolean(Number(request.unseen)),
        title: 'Account request requires review',
        message: `${request.applicant_name} requested an account.`,
        createdAt: request.requested_at,
        accountRequestId: request.id
      });
    });
  }

  const targets = [];
  if (['HR', 'ADMIN'].includes(user.role)) {
    targets.push({
      target: 'leave-requests',
      stage: user.role === 'ADMIN' ? 'ALL' : 'HR'
    });
  }
  if (['OFFICER', 'HEAD'].includes(user.role) || user.role === 'HR') {
    targets.push({ target: 'leave-requests', stage: 'HEAD' });
  }
  for (const { target, stage } of targets) {
    const reviewScope = buildReviewScope(user, stage);
    const [forms] = await pool.execute(
      `SELECT f.id, f.control_no, f.template_key, f.user_email, f.submitted_at,
              f.status, f.review_stage, f.reviewed_at, task.owner_email AS task_owner,
              JSON_UNQUOTE(JSON_EXTRACT(f.form_data, '$._workflow.policy')) AS workflow_policy,
              JSON_CONTAINS(COALESCE(JSON_EXTRACT(f.form_data, '$.hrApprovalNoticeTo'), JSON_ARRAY()), JSON_QUOTE(?)) AS approval_notice,
              COALESCE(NULLIF(approver.full_name, ''), 'HR reviewer') AS approver_name,
              CASE WHEN v.item_id IS NULL THEN 1 ELSE 0 END AS unseen,
              COALESCE(NULLIF(u.full_name, ''), f.user_email) AS applicant_name
       FROM user_forms f
       LEFT JOIN user_roles u ON u.email = f.user_email
       LEFT JOIN user_roles approver ON approver.email = f.reviewed_by
       LEFT JOIN hr_tasks task ON task.resource_type = 'FORM' AND task.resource_id = f.id
         AND task.phase = IF(f.review_stage = 'HEAD' AND (f.template_key NOT IN ('nexus-accountability', 'nexus-returns') OR JSON_UNQUOTE(JSON_EXTRACT(f.form_data, '$._workflow.policy')) IN ('ADMIN_ASSIGNED', 'HR_ASSIGNED')), 'HEAD', 'HR')
       LEFT JOIN inbox_views v
         ON v.user_email = ? AND v.item_type = IF(JSON_CONTAINS(COALESCE(JSON_EXTRACT(f.form_data, '$.hrApprovalNoticeTo'), JSON_ARRAY()), JSON_QUOTE(?)), 'HR_APPROVAL', 'FORM') AND v.item_id = f.id
       WHERE ${reviewScope.whereSql}
         AND (f.status <> 'PENDING' OR f.review_stage <> 'HR' OR ${firstReviewEligibleSql('f')})
         AND LOWER(f.user_email) <> LOWER(?)
       ORDER BY f.submitted_at DESC, f.id DESC LIMIT 500`,
      [
        user.email,
        user.email,
        user.email,
        ...reviewScope.whereValues,
        user.email
      ]
    );
    forms.forEach((form) => {
      const approvalNotice =
        user.role === 'HR' &&
        user.is_hr_head &&
        form.status === 'APPROVED' &&
        Boolean(Number(form.approval_notice));
      const actionable =
        form.status === 'PENDING' &&
        (stage === 'ALL' ||
          form.review_stage === stage ||
          (stage === 'HR' &&
            ['nexus-accountability', 'nexus-returns'].includes(
              form.template_key
            )));
      items.push({
        id: `form-${form.id}`,
        type: 'FORM',
        approvalNotice,
        status: actionable
          ? 'ACTION_REQUIRED'
          : form.status === 'PENDING'
            ? 'FORWARDED'
            : form.status,
        unseen:
          Boolean(form.unseen) &&
          (approvalNotice ||
            user.role !== 'HR' ||
            !form.task_owner ||
            form.task_owner.toLowerCase() === user.email.toLowerCase()),
        title: approvalNotice
          ? `${formTitle(form.template_key)} approved`
          : `${formTitle(form.template_key)}${actionable ? (form.workflow_policy === 'HR_HEAD_EXECUTIVE' ? ' requires Executive Approval' : ' requires review') : form.status === 'PENDING' ? ' forwarded to HR' : ' reviewed'}`,
        message: approvalNotice
          ? `${form.approver_name} approved the form submitted by ${form.applicant_name}. Serial Number ${form.control_no}.`
          : `${form.applicant_name} submitted Serial Number ${form.control_no}.${form.workflow_policy === 'HR_HEAD_EXECUTIVE' && actionable ? ' It is awaiting Executive Approval.' : form.status === 'PENDING' ? '' : ` Status: ${FormStatus.titleCase(form.status)}.`}`,
        createdAt: approvalNotice ? form.reviewed_at : form.submitted_at,
        formId: form.id,
        controlNo: form.control_no,
        target,
        reviewPermission: user.role === 'ADMIN' ? 'forms.view' : 'forms.review'
      });
    });
  }

  const incidentScope = incidentAccessScope(user, 'i');
  const [incidentNotifications] = await pool.execute(
    `SELECT n.id AS notificationId, n.notification_type AS notificationType,
            n.created_at AS createdAt, n.viewed_at AS viewedAt,
            i.id AS incidentId, i.case_number AS caseNumber, i.subject,
            i.reported_employee_name AS reportedEmployeeName,
            i.reported_employee_email AS reportedEmployeeEmail, i.status, i.workflow_version AS workflowVersion, task.owner_email AS taskOwner,
            CASE
              WHEN i.workflow_version <> 2 OR i.status = 'CLOSED' THEN 0
              WHEN n.notification_type = 'IR_SUBMITTED' AND w.phase = 'HEAD' AND
                (LOWER(i.assigned_head_email) = LOWER(n.recipient_email) OR
                  (w.head_pool = 1 AND i.assigned_head_email IS NULL AND ${user.role === 'ADMIN' ? 1 : 0} = 1
                    AND EXISTS (SELECT 1 FROM incident_department_reviewers hd WHERE hd.department = 'Heads'
                      AND LOWER(hd.reviewer_email) = LOWER(n.recipient_email)))) THEN 1
              WHEN n.notification_type = 'NTE_ISSUED' AND w.phase = 'EMPLOYEE'
                AND LOWER(i.reported_employee_email) = LOWER(n.recipient_email) THEN 1
              WHEN n.notification_type = 'EXPLANATION_SENT' AND w.phase = 'HR' AND ${user.role === 'HR' ? 1 : 0} = 1
                AND LOWER(i.reporter_email) <> LOWER(n.recipient_email) AND LOWER(i.reported_employee_email) <> LOWER(n.recipient_email)
                AND NOT EXISTS (SELECT 1 FROM incident_participants ip JOIN user_roles pu ON pu.employee_record_id=ip.employee_record_id
                  WHERE ip.incident_id=i.id AND LOWER(pu.email)=LOWER(n.recipient_email)) THEN 1
              WHEN n.notification_type LIKE 'MANAGEMENT_%' AND w.phase = 'MANAGEMENT' AND LOWER(w.management_email) = LOWER(n.recipient_email) THEN 1
              WHEN n.notification_type LIKE 'INFO_REQ_%' AND information_request.status = 'PENDING' THEN 1
              ELSE 0
            END AS requiresAction
     FROM incident_notifications n
     JOIN incident_reports i ON i.id = n.incident_id
     LEFT JOIN hr_tasks task ON task.resource_type = 'INCIDENT' AND task.resource_id = i.id AND task.phase = 'HR'
     LEFT JOIN incident_workflows w ON w.incident_id = i.id
     LEFT JOIN incident_information_requests information_request ON information_request.incident_id = i.id
       AND n.notification_type = CONCAT('INFO_REQ_', information_request.id)
     WHERE n.recipient_email = ? AND ${incidentScope.sql}
       AND NOT EXISTS (
         SELECT 1 FROM incident_activity actor_activity
         WHERE actor_activity.incident_id = i.id
           AND LOWER(actor_activity.actor_email) = LOWER(n.recipient_email)
           AND (
             (n.notification_type = 'INVESTIGATION_STARTED' AND actor_activity.action = 'INVESTIGATION_STARTED') OR
             (n.notification_type = 'HR_REVIEW_STARTED' AND actor_activity.action = 'HR_REVIEW_STARTED') OR
             (n.notification_type = 'HR_REVIEW_READY' AND actor_activity.action = 'SIGNATURES_COMPLETED') OR
             (n.notification_type = 'NTE_ISSUED' AND actor_activity.action = 'NTE_ISSUED') OR
             (n.notification_type = 'EXPLANATION_SENT' AND actor_activity.action IN ('EXPLANATION_SENT', 'EXPLANATION_RECEIVED_EXTERNALLY')) OR
             (n.notification_type = 'EVALUATION_STARTED' AND actor_activity.action = 'EVALUATION_STARTED') OR
             (n.notification_type = 'DECISION_PENDING' AND actor_activity.action = 'EVALUATION_SAVED') OR
             (n.notification_type = 'DECISION_ISSUED' AND actor_activity.action = 'DECISION_ISSUED') OR
             (n.notification_type = 'CASE_CLOSED' AND actor_activity.action IN ('CLOSED_FOR_DOCUMENTATION', 'INVESTIGATION_CLOSED', 'DECISION_CASE_CLOSED')) OR
             (n.notification_type = CONCAT('EVIDENCE_', actor_activity.id) AND actor_activity.action = 'EVIDENCE_SUBMITTED')
           )
       )
     ORDER BY n.created_at DESC, n.id DESC LIMIT 500`,
    [user.email, ...incidentScope.values]
  );
  const signatureCases = new Set(
    incidentNotifications
      .filter((notification) =>
        ['EMPLOYEE_SIGNATURE', 'HEAD_SIGNATURE'].includes(
          notification.notificationType
        )
      )
      .map((notification) => Number(notification.incidentId))
  );
  incidentNotifications.forEach((notification) => {
    const isReportedEmployee =
      notification.reportedEmployeeEmail?.toLowerCase() ===
      user.email.toLowerCase();
    if (
      notification.notificationType === 'IR_SUBMITTED' &&
      signatureCases.has(Number(notification.incidentId))
    )
      return;
    const needsAction = Boolean(notification.requiresAction);
    const isEmployeeSignature =
      notification.notificationType === 'EMPLOYEE_SIGNATURE' &&
      isReportedEmployee;
    const isHeadSignature = notification.notificationType === 'HEAD_SIGNATURE';
    items.push({
      id: `incident-${notification.notificationId}`,
      type: 'INCIDENT',
      status:
        Number(notification.workflowVersion) !== 2
          ? 'LEGACY'
          : needsAction
            ? 'ACTION_REQUIRED'
            : notification.status,
      unseen:
        !notification.viewedAt &&
        (user.role !== 'HR' ||
          !notification.taskOwner ||
          notification.taskOwner.toLowerCase() === user.email.toLowerCase() ||
          isReportedEmployee ||
          isHeadSignature ||
          notification.notificationType.startsWith('INFO_REQ_')),
      title:
        Number(notification.workflowVersion) === 2
          ? notification.notificationType === 'IR_SUBMITTED' && needsAction
            ? 'Incident Report filed. Requires your review'
            : notificationTitle(notification.notificationType)
          : isEmployeeSignature || isHeadSignature
            ? needsAction
              ? isHeadSignature
                ? 'Incident Report filed. Requires your review and signature'
                : 'Incident Report filed. Requires your acknowledgment and signature'
              : 'Incident Report filed'
            : notificationTitle(notification.notificationType),
      message:
        notification.notificationType === 'NTE_ISSUED'
          ? `${notification.caseNumber} has advanced. Open NexSyncHR to view information available to your account.`
          : `${notification.caseNumber}: ${notification.subject} — ${notification.reportedEmployeeName}`,
      createdAt: notification.createdAt,
      notificationId: notification.notificationId,
      incidentId: notification.incidentId,
      target: incidentNotificationTarget(user.role, notification.status)
    });
  });

  return [...new Map(items.map((item) => [item.id, item])).values()].sort(
    (first, second) =>
      new Date(second.createdAt).getTime() - new Date(first.createdAt).getTime()
  );
}

async function getInboxNotificationCount(req) {
  const items = await getInbox(req);
  return items.reduce((count, item) => count + (item.unseen ? 1 : 0), 0);
}

async function markInboxSeen(req) {
  const user = await requirePerm(req, 'inbox.read');
  const items = await getInbox(req);
  const announcementIds = items
    .filter((item) => item.type === 'ANNOUNCEMENT')
    .map((item) => Number(item.announcementId));
  const formIds = items
    .filter((item) => item.type === 'FORM' && !item.approvalNotice)
    .map((item) => Number(item.formId));
  const accountRequestIds = items
    .filter((item) => item.type === 'ACCOUNT_REQUEST')
    .map((item) => Number(item.accountRequestId));
  const incidentNotificationIds = items
    .filter((item) => item.type === 'INCIDENT')
    .map((item) => Number(item.notificationId));

  if (announcementIds.length) {
    const placeholders = announcementIds.map(() => '?').join(', ');
    await pool.execute(
      `INSERT IGNORE INTO announcement_views (announcement_id, user_email)
       SELECT id, ? FROM hr_announcements WHERE id IN (${placeholders})`,
      [user.email, ...announcementIds]
    );
  }
  if (formIds.length) {
    const values = formIds.map(() => "(?, 'FORM', ?)").join(', ');
    const params = formIds.flatMap((id) => [user.email, id]);
    await pool.execute(
      `INSERT IGNORE INTO inbox_views (user_email, item_type, item_id) VALUES ${values}`,
      params
    );
  }
  if (accountRequestIds.length) {
    const values = accountRequestIds
      .map(() => "(?, 'ACCOUNT_REQUEST', ?)")
      .join(', ');
    await pool.execute(
      `INSERT IGNORE INTO inbox_views (user_email, item_type, item_id) VALUES ${values}`,
      accountRequestIds.flatMap((id) => [user.email, id])
    );
  }
  const approvalIds = items
    .filter((item) => item.type === 'FORM' && item.approvalNotice)
    .map((item) => Number(item.formId));
  if (approvalIds.length) {
    const values = approvalIds.map(() => "(?, 'HR_APPROVAL', ?)").join(', ');
    await pool.execute(
      `INSERT IGNORE INTO inbox_views (user_email, item_type, item_id) VALUES ${values}`,
      approvalIds.flatMap((id) => [user.email, id])
    );
  }
  let incidentCount = 0;
  if (incidentNotificationIds.length) {
    const placeholders = incidentNotificationIds.map(() => '?').join(', ');
    const [result] = await pool.execute(
      `UPDATE incident_notifications
       SET viewed_at = COALESCE(viewed_at, CURRENT_TIMESTAMP)
       WHERE recipient_email = ? AND id IN (${placeholders})`,
      [user.email, ...incidentNotificationIds]
    );
    incidentCount = result.affectedRows;
  }
  return {
    ok: true,
    count:
      announcementIds.length +
      formIds.length +
      accountRequestIds.length +
      approvalIds.length +
      incidentCount
  };
}

module.exports = { getInbox, getInboxNotificationCount, markInboxSeen };
