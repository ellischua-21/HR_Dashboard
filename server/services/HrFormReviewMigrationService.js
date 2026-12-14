const crypto = require('node:crypto');
const FORM_TEMPLATES = require('../../shared/FormTemplates');
const { manilaDate } = require('../../shared/DateUtils');
const { isSeparationDue } = require('../utils/Validation');
const { logAudit } = require('./AuditService');
const { httpError } = require('../utils/HttpError');

const digest = (value) =>
  crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const text = (value) => String(value || '').trim();
const same = (left, right) =>
  text(left).toLowerCase() === text(right).toLowerCase();
const parseData = (value) =>
  typeof value === 'string' ? JSON.parse(value || '{}') : { ...(value || {}) };

function validSignature(value) {
  return (
    typeof value === 'string' &&
    value.length <= 200000 &&
    /^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/.test(value)
  );
}

async function eligibleSavedReviewers(db, form, primary, secondary) {
  const emails = [
    primary === undefined ? form.head_reviewer_email : primary,
    secondary === undefined ? form.secondary_head_reviewer_email : secondary
  ]
    .map(text)
    .filter(Boolean);
  if (!emails.length) return [];
  const [accounts] = await db.execute(
    `SELECT u.email, u.role, u.active, u.is_setup_admin, u.employee_record_id,
      e.record_status, e.status, e.separation_date
     FROM user_roles u LEFT JOIN employees e ON e.record_id = u.employee_record_id
     WHERE LOWER(u.email) IN (${emails.map(() => 'LOWER(?)').join(',')})`,
    emails
  );
  return accounts.filter((account) => {
    if (
      !account.active ||
      !['HR', 'ADMIN'].includes(account.role) ||
      same(account.email, form.user_email)
    )
      return false;
    if (
      account.role === 'ADMIN' &&
      account.is_setup_admin &&
      !account.employee_record_id
    )
      return true;
    if (!account.employee_record_id || account.record_status === 'Archived')
      return false;
    return !isSeparationDue(account, manilaDate());
  });
}

async function readHeadSigningAudits(db, forms) {
  const ids = forms.map((form) => String(form.id));
  if (!ids.length) return new Map();
  const [rows] = await db.execute(
    `SELECT a.record_id, a.user_email, a.action, a.detail, u.role AS actor_role
     FROM audit_logs a LEFT JOIN user_roles u ON LOWER(u.email)=LOWER(a.user_email)
     WHERE a.record_type='FORM' AND a.action='FORM_HEAD_SIGNED'
       AND a.record_id IN (${ids.map(() => '?').join(',')})`,
    ids
  );
  const indexed = new Map();
  for (const row of rows) {
    const key = String(row.record_id);
    if (!indexed.has(key)) indexed.set(key, []);
    indexed.get(key).push(row);
  }
  return indexed;
}

function matchingHeadAudit(form, audits) {
  return (audits || []).find(
    (audit) =>
      same(audit.user_email, form.head_signed_by) &&
      /forwarded to HR/i.test(String(audit.detail || ''))
  );
}

function signatureEvidence(form, policy, audit) {
  const hasImage = Boolean(form.head_signature);
  const hasAttribution = Boolean(form.head_signed_by || form.head_signed_at);
  const hasOtherEvidence = Boolean(
    form.hr_signature || form.reviewed_by || form.reviewed_at
  );
  if (!hasImage && !hasAttribution && !hasOtherEvidence)
    return { valid: false, held: false, recoverLegacyForwarding: false };
  if (policy === 'HR_DIRECT' || hasOtherEvidence)
    return { valid: false, held: true, recoverLegacyForwarding: false };

  const reviewers = [
    form.head_reviewer_email,
    form.secondary_head_reviewer_email
  ]
    .map((email) => text(email).toLowerCase())
    .filter(Boolean);
  const auditMatches = Boolean(
    audit && same(audit.user_email, form.head_signed_by)
  );
  if (
    hasImage &&
    validSignature(form.head_signature) &&
    form.head_signed_by &&
    form.head_signed_at &&
    (reviewers.includes(text(form.head_signed_by).toLowerCase()) ||
      auditMatches)
  )
    return { valid: true, held: false, recoverLegacyForwarding: false };

  if (
    !hasImage &&
    form.head_signed_by &&
    form.head_signed_at &&
    auditMatches &&
    audit.actor_role === 'ADMIN'
  )
    return { valid: false, held: false, recoverLegacyForwarding: true };

  return { valid: false, held: true, recoverLegacyForwarding: false };
}

function templateFor(form) {
  return FORM_TEMPLATES.find((item) => item.key === form.template_key);
}

function isHrForm(form, data) {
  const storedRole = data?._workflow?.submitterRole || '';
  return storedRole === 'HR' || (!storedRole && form.submitter_role === 'HR');
}

function currentAssignmentsMatch(form, reviewers) {
  const eligible = new Set(reviewers.map((item) => item.email.toLowerCase()));
  const currentPrimary = text(form.current_head_email).toLowerCase();
  const currentSecondary = text(
    form.current_secondary_head_email
  ).toLowerCase();
  const expected = [currentPrimary, currentSecondary].filter(
    (email, index, all) =>
      email && all.indexOf(email) === index && eligible.has(email)
  );
  const saved = [form.head_reviewer_email, form.secondary_head_reviewer_email]
    .map((email) => text(email).toLowerCase())
    .filter((email, index, all) => email && all.indexOf(email) === index);
  return (
    expected.length === saved.length &&
    expected.every((email, index) => email === saved[index])
  );
}

async function inspectPendingForm(db, form, audits, includeCurrent) {
  const data = parseData(form.form_data);
  const oldPolicy = data?._workflow?.policy || '';
  const storedRole = data?._workflow?.submitterRole || '';
  if (storedRole && storedRole !== 'HR')
    return {
      id: Number(form.id),
      action: 'FLAG',
      reason:
        'Stored submitter role conflicts with the current HR account mapping.'
    };
  if (!isHrForm(form, data)) return { id: Number(form.id), action: 'SKIP' };

  const template = templateFor(form);
  if (!template)
    return {
      id: Number(form.id),
      action: 'HOLD',
      reason: 'Unknown form template.'
    };

  const direct = template.headReviewRequired === false;
  const policy = direct ? 'HR_DIRECT' : 'HR_ASSIGNED';
  if (direct && oldPolicy === 'HR_DIRECT')
    return { id: Number(form.id), action: 'SKIP' };
  if (
    !includeCurrent &&
    ['HR_ASSIGNED', 'HR_DIRECT'].includes(oldPolicy) &&
    Number(data?._workflow?.conversionVersion) >= 1
  )
    return {
      id: Number(form.id),
      action: 'SKIP',
      reason: 'Already converted.'
    };
  if (
    !includeCurrent &&
    ['HR_ASSIGNED', 'HR_DIRECT'].includes(oldPolicy) &&
    oldPolicy === policy
  )
    return { id: Number(form.id), action: 'SKIP', reason: 'Current policy.' };

  const audit = matchingHeadAudit(form, audits);
  const evidence = signatureEvidence(form, policy, audit);
  const reviewers = direct ? [] : await eligibleSavedReviewers(db, form);
  const nextStage = direct || evidence.valid ? 'HR' : 'HEAD';
  const evidenceHold = evidence.held;
  const needsAssignment = !direct && !evidence.valid && !reviewers.length;
  const storedHold =
    data?._workflow?.assignmentState === 'NEEDS_ASSIGNMENT' &&
    /signature evidence|attribution|conflict/i.test(
      String(data?._workflow?.holdReason || '')
    );
  const held = evidenceHold || storedHold;
  const reason = held
    ? evidenceHold
      ? 'Signature or final-decision evidence requires reviewed correction.'
      : String(
          data?._workflow?.holdReason || 'Conflicting correction evidence.'
        )
    : needsAssignment
      ? 'No eligible saved reviewer; choose and confirm the current reviewer.'
      : '';
  const alreadyCurrent =
    oldPolicy === policy &&
    Number(data?._workflow?.conversionVersion) >= 1 &&
    form.review_stage === nextStage &&
    !data?._workflow?.assignmentState &&
    !data?._workflow?.holdReason;
  const currentEligible = direct
    ? []
    : await eligibleSavedReviewers(
        db,
        form,
        form.current_head_email,
        form.current_secondary_head_email
      );
  const assignmentsMatch = currentAssignmentsMatch(form, currentEligible);
  const needsCorrection =
    !direct &&
    (held ||
      (evidence.valid
        ? !alreadyCurrent || form.review_stage !== 'HR'
        : !alreadyCurrent || !assignmentsMatch || needsAssignment));
  const sourcePolicy =
    data?._workflow?.conversionSourcePolicy || oldPolicy || 'LEGACY';
  const sourceStage =
    data?._workflow?.conversionSourceStage || form.review_stage;
  const nextData = {
    ...data,
    _workflow: {
      ...(data._workflow || {}),
      policy,
      submitterRole: 'HR',
      policyVersion: 1,
      conversionVersion: 1,
      conversionSourcePolicy: sourcePolicy,
      conversionSourceStage: sourceStage,
      conversionStageEvidence: evidence.valid
        ? 'VALID_SIGNATURE'
        : evidence.recoverLegacyForwarding
          ? 'LEGACY_ADMIN_FORWARDING'
          : held
            ? 'INCONSISTENT'
            : 'NONE',
      ...(needsAssignment || held
        ? { assignmentState: 'NEEDS_ASSIGNMENT', holdReason: reason }
        : {})
    }
  };
  if (!needsAssignment && !held) {
    delete nextData._workflow.assignmentState;
    delete nextData._workflow.holdReason;
  }
  if (evidence.recoverLegacyForwarding) {
    nextData._workflow.legacyForwardingProvenance = {
      actor: form.head_signed_by,
      signedAt: form.head_signed_at,
      auditAction: 'FORM_HEAD_SIGNED',
      capturedAt: new Date().toISOString()
    };
  }

  return {
    id: Number(form.id),
    controlNo: form.control_no,
    templateKey: form.template_key,
    applicantEmail: form.user_email,
    action: held
      ? 'HOLD'
      : includeCurrent
        ? 'REPAIR'
        : needsAssignment
          ? 'HOLD'
          : 'CONVERT',
    reason,
    oldPolicy,
    nextPolicy: policy,
    oldStage: form.review_stage,
    nextStage,
    oldRevision: Number(form.review_revision || 1),
    nextData,
    hasValidSignature: evidence.valid,
    recoverLegacyForwarding: evidence.recoverLegacyForwarding,
    held,
    needsCorrection,
    assignmentsMatch,
    storedReviewers: [
      form.head_reviewer_email,
      form.secondary_head_reviewer_email
    ].filter(Boolean),
    proposedReviewers: currentEligible.map((item) => item.email),
    reviewerCount: reviewers.length,
    currentReviewerCount: currentEligible.length
  };
}

async function inspectPendingForms(
  db,
  { includeCurrent = false, formIds = [] } = {}
) {
  const idFilter = formIds.length
    ? ` AND f.id IN (${formIds.map(() => '?').join(',')})`
    : '';
  const [forms] = await db.execute(
    `SELECT f.id, f.control_no, f.user_email, f.template_key, f.form_data,
      f.status, f.review_stage, f.review_revision, f.head_reviewer_email,
      f.secondary_head_reviewer_email, f.head_signature, f.head_signed_by,
      f.head_signed_at, f.hr_signature, f.reviewed_by, f.reviewed_at,
      u.role AS submitter_role, u.assigned_head_email AS current_head_email,
      u.secondary_head_email AS current_secondary_head_email
     FROM user_forms f LEFT JOIN user_roles u ON u.email = f.user_email
     WHERE f.status = 'PENDING' AND (u.role = 'HR' OR
       JSON_UNQUOTE(JSON_EXTRACT(f.form_data,'$._workflow.submitterRole')) = 'HR' OR
       JSON_UNQUOTE(JSON_EXTRACT(f.form_data,'$._workflow.policy')) = 'HR_HEAD_EXECUTIVE')${idFilter}
     ORDER BY f.id`,
    formIds
  );
  const audits = await readHeadSigningAudits(db, forms);
  return Promise.all(
    forms.map((form) =>
      inspectPendingForm(
        db,
        form,
        audits.get(String(form.id)) || [],
        includeCurrent
      )
    )
  );
}

async function preview(connection, database) {
  const items = await inspectPendingForms(connection);
  const actionable = items.filter((item) =>
    ['CONVERT', 'HOLD'].includes(item.action)
  );
  const approval = `APPLY-${digest({ database, items: actionable })}`;
  return {
    database,
    pendingHrForms: items.length,
    toConvert: items.filter((item) => item.action === 'CONVERT').length,
    heldForCorrection: items.filter((item) => item.action === 'HOLD').length,
    ambiguous: items.filter((item) => item.action === 'FLAG').length,
    unchanged: items.filter((item) => item.action === 'SKIP').length,
    items: items.map(
      ({ id, action, reason, oldStage, nextStage, hasValidSignature }) => ({
        id,
        action,
        reason,
        oldStage,
        nextStage,
        hasValidSignature: Boolean(hasValidSignature)
      })
    ),
    approval
  };
}

async function apply(connection, database, approval) {
  await connection.beginTransaction();
  try {
    const current = await preview(connection, database);
    if (current.approval !== approval)
      throw httpError(
        'Pending forms changed after preview; create a fresh preview.',
        409
      );
    const items = await inspectPendingForms(connection);
    const changed = items.filter((item) =>
      ['CONVERT', 'HOLD'].includes(item.action)
    );
    for (const item of changed) {
      const [[form]] = await connection.execute(
        'SELECT status, review_revision FROM user_forms WHERE id = ? FOR UPDATE',
        [item.id]
      );
      if (
        !form ||
        form.status !== 'PENDING' ||
        Number(form.review_revision || 1) !== item.oldRevision
      )
        throw httpError(
          'A pending form changed during conversion; preview again.',
          409
        );
      const nextData = {
        ...item.nextData,
        _workflow: {
          ...item.nextData._workflow,
          convertedAt: new Date().toISOString()
        }
      };
      await connection.execute(
        `UPDATE user_forms SET form_data = ?, review_stage = ?,
         head_signed_by = IF(?, NULL, head_signed_by),
         head_signed_at = IF(?, NULL, head_signed_at),
         review_revision = review_revision + 1 WHERE id = ? AND status = 'PENDING'`,
        [
          JSON.stringify(nextData),
          item.nextStage,
          item.recoverLegacyForwarding ? 1 : 0,
          item.recoverLegacyForwarding ? 1 : 0,
          item.id
        ]
      );
      const tasks = require('./TaskService');
      if (item.action === 'HOLD') {
        await tasks.settleFormPhase(
          connection,
          item.id,
          'HEAD',
          'ARCHIVED',
          'SYSTEM',
          item.reason
        );
        await tasks.settleFormPhase(
          connection,
          item.id,
          'HR',
          'ARCHIVED',
          'SYSTEM',
          item.reason
        );
      } else {
        if (item.hasValidSignature)
          await tasks.settleFormPhase(
            connection,
            item.id,
            'HEAD',
            'COMPLETED',
            'SYSTEM',
            'Converted form already has a valid immediate reviewer signature.'
          );
        else if (item.nextStage !== 'HEAD')
          await tasks.settleFormPhase(
            connection,
            item.id,
            'HEAD',
            'ARCHIVED',
            'SYSTEM',
            'Converted to the direct HR workflow.'
          );
        if (item.nextStage === 'HEAD')
          await tasks.settleFormPhase(
            connection,
            item.id,
            'HR',
            'ARCHIVED',
            'SYSTEM',
            'Awaiting the restored assigned reviewer stage.'
          );
        await tasks.sync(
          connection,
          'FORM',
          item.id,
          'SYSTEM',
          'HR form review conversion'
        );
      }
      await logAudit(
        'SYSTEM',
        item.action === 'HOLD'
          ? 'HR_FORM_CONVERSION_HELD'
          : 'HR_FORM_CONVERTED',
        String(item.id),
        item.reason || 'Pending HR form converted to assigned-review routing.',
        connection,
        'FORM'
      );
    }
    await connection.commit();
    return {
      converted: changed.filter((item) => item.action === 'CONVERT').length,
      held: changed.filter((item) => item.action === 'HOLD').length
    };
  } catch (error) {
    await connection.rollback();
    throw error;
  }
}

module.exports = {
  preview,
  apply,
  inspectPendingForms,
  matchingHeadAudit,
  signatureEvidence,
  validSignature
};
