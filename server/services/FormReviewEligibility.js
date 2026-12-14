const FORM_TEMPLATES = require('../../shared/FormTemplates');
const {
  workflowPolicy,
  workflowSubmitterRole
} = require('../../shared/FormStatus');
const {
  matchingHeadAudit,
  signatureEvidence,
  validSignature
} = require('./HrFormReviewMigrationService');

function sameCollationEqualsSql(left, right) {
  return `(${left}) COLLATE utf8mb4_unicode_ci = (${right}) COLLATE utf8mb4_unicode_ci`;
}

const text = (value) => String(value || '').trim();
const templateFor = (form) =>
  FORM_TEMPLATES.find((item) => item.key === form.template_key);

function requiresFirstReview(form, template = templateFor(form)) {
  if (template?.headReviewRequired === false) return false;
  const reviewers = [
    form.head_reviewer_email,
    form.secondary_head_reviewer_email
  ]
    .map(text)
    .filter(Boolean);
  return !(
    workflowSubmitterRole(form) === 'ADMIN' &&
    workflowPolicy(form) === 'ADMIN_DIRECT' &&
    reviewers.length === 0
  );
}

async function matchingAudit(db, form) {
  if (!form.id || !form.head_signed_by) return null;
  const [rows] = await db.execute(
    `SELECT a.record_id, a.user_email, a.action, a.detail, u.role AS actor_role
     FROM audit_logs a LEFT JOIN user_roles u ON ${sameCollationEqualsSql('LOWER(u.email)', 'LOWER(a.user_email)')}
     WHERE a.record_type='FORM' AND a.action='FORM_HEAD_SIGNED'
       AND a.record_id=? AND ${sameCollationEqualsSql('LOWER(TRIM(a.user_email))', 'LOWER(TRIM(?))')}
     ORDER BY a.id DESC LIMIT 20`,
    [String(form.id), form.head_signed_by]
  );
  return matchingHeadAudit(form, rows);
}

async function hasFirstReviewEvidence(db, form, template = templateFor(form)) {
  if (!requiresFirstReview(form, template)) return true;
  const policy = workflowPolicy(form);
  if (template?.headSignatureRequired !== false) {
    if (signatureEvidence(form, policy, null).valid) return true;
    const audit = await matchingAudit(db, form);
    return signatureEvidence(form, policy, audit).valid;
  }

  if (
    form.hr_signature ||
    form.reviewed_by ||
    form.reviewed_at ||
    !form.head_signed_by ||
    !form.head_signed_at ||
    (form.head_signature && !validSignature(form.head_signature))
  )
    return false;
  return Boolean(await matchingAudit(db, form));
}

function workflowPolicySql(alias = 'f') {
  return `COALESCE(JSON_UNQUOTE(JSON_EXTRACT(${alias}.form_data, '$._workflow.policy')), '')`;
}

function submitterRoleSql(alias = 'f') {
  return `COALESCE(NULLIF(JSON_UNQUOTE(JSON_EXTRACT(${alias}.form_data, '$._workflow.submitterRole')), ''), (SELECT role FROM user_roles WHERE ${sameCollationEqualsSql('email', `${alias}.user_email`)}), '')`;
}

function assignmentStateSql(alias = 'f') {
  return `COALESCE(JSON_UNQUOTE(JSON_EXTRACT(${alias}.form_data, '$._workflow.assignmentState')), '')`;
}

function expectedPhaseSql(alias = 'f') {
  const directTemplates = FORM_TEMPLATES.filter(
    (item) => item.headReviewRequired === false
  ).map((item) => `'${item.key}'`);
  const directTemplateSql = directTemplates.length
    ? `(${alias}.template_key IN (${directTemplates.join(', ')}))`
    : '0';
  return `CASE WHEN ${alias}.review_stage = 'HEAD' AND (${workflowPolicySql(alias)} IN ('ADMIN_ASSIGNED', 'HR_ASSIGNED', 'HR_HEAD_EXECUTIVE') OR NOT ${directTemplateSql}) THEN 'HEAD' ELSE 'HR' END`;
}

function firstReviewEligibleSql(alias = 'f') {
  const directTemplates = FORM_TEMPLATES.filter(
    (item) => item.headReviewRequired === false
  ).map((item) => `'${item.key}'`);
  const directTemplateSql = directTemplates.length
    ? `${alias}.template_key IN (${directTemplates.join(', ')})`
    : '0';
  const signatureOptionalTemplates = FORM_TEMPLATES.filter(
    (item) =>
      item.headReviewRequired !== false && item.headSignatureRequired === false
  ).map((item) => `'${item.key}'`);
  const signatureOptionalSql = signatureOptionalTemplates.length
    ? `${alias}.template_key IN (${signatureOptionalTemplates.join(', ')})`
    : '0';
  const policy = workflowPolicySql(alias);
  const submitterRole = submitterRoleSql(alias);
  const directAdmin = `(${submitterRole} = 'ADMIN' AND ${policy} = 'ADMIN_DIRECT' AND COALESCE(NULLIF(TRIM(${alias}.head_reviewer_email), ''), '') = '' AND COALESCE(NULLIF(TRIM(${alias}.secondary_head_reviewer_email), ''), '') = '')`;
  const signedAudit = `EXISTS (
    SELECT 1 FROM audit_logs head_signed_audit
    WHERE head_signed_audit.record_type = 'FORM'
      AND head_signed_audit.action = 'FORM_HEAD_SIGNED'
      AND ${sameCollationEqualsSql('head_signed_audit.record_id', `CAST(${alias}.id AS CHAR)`)}
      AND ${sameCollationEqualsSql('LOWER(TRIM(head_signed_audit.user_email))', `LOWER(TRIM(${alias}.head_signed_by))`)}
      AND LOWER(head_signed_audit.detail) LIKE '%forwarded to hr%'
  )`;
  const commonEvidence = `COALESCE(NULLIF(TRIM(${alias}.head_signed_by), ''), '') <> '' AND ${alias}.head_signed_at IS NOT NULL AND COALESCE(NULLIF(${alias}.hr_signature, ''), '') = '' AND COALESCE(NULLIF(TRIM(${alias}.reviewed_by), ''), '') = '' AND ${alias}.reviewed_at IS NULL AND ${policy} <> 'HR_DIRECT'`;
  const signedSignature = `(${alias}.head_signature IS NOT NULL AND CHAR_LENGTH(${alias}.head_signature) <= 200000 AND ${alias}.head_signature REGEXP '^data:image/png;base64,iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$' AND (${signedAudit} OR ${sameCollationEqualsSql(`LOWER(TRIM(${alias}.head_signed_by))`, `LOWER(TRIM(${alias}.head_reviewer_email))`)} OR ${sameCollationEqualsSql(`LOWER(TRIM(${alias}.head_signed_by))`, `LOWER(TRIM(${alias}.secondary_head_reviewer_email))`)}))`;
  const signedWithoutRequiredImage = `(${signatureOptionalSql} AND (${alias}.head_signature IS NULL OR (${alias}.head_signature REGEXP '^data:image/png;base64,iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$' AND CHAR_LENGTH(${alias}.head_signature) <= 200000)) AND ${signedAudit})`;
  return `((${directTemplateSql}) OR ${directAdmin} OR (${commonEvidence} AND (${signedWithoutRequiredImage} OR (NOT (${signatureOptionalSql}) AND ${signedSignature}))))`;
}

function activeFormTaskSql(taskAlias = 't', formAlias = 'f') {
  const role = submitterRoleSql(formAlias);
  const policy = workflowPolicySql(formAlias);
  const assignment = assignmentStateSql(formAlias);
  return `(${taskAlias}.resource_type <> 'FORM' OR ${taskAlias}.state = 'COMPLETED' OR (
    ${formAlias}.id IS NOT NULL AND ${formAlias}.status = 'PENDING'
    AND ${taskAlias}.phase = ${expectedPhaseSql(formAlias)}
    AND ${assignment} <> 'NEEDS_ASSIGNMENT'
    AND (
      (${taskAlias}.phase = 'HEAD' AND ${role} = 'HR' AND ${policy} = 'HR_ASSIGNED')
      OR (${taskAlias}.phase = 'HR' AND (${role} <> 'HR' OR ${policy} IN ('HR_ASSIGNED', 'HR_DIRECT'))
        AND (${formAlias}.review_stage <> 'HR' OR ${firstReviewEligibleSql(formAlias)}))
    )
  ))`;
}

module.exports = {
  requiresFirstReview,
  hasFirstReviewEvidence,
  sameCollationEqualsSql,
  workflowPolicySql,
  submitterRoleSql,
  assignmentStateSql,
  expectedPhaseSql,
  firstReviewEligibleSql,
  activeFormTaskSql
};
