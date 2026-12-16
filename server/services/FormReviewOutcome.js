const FORM_TEMPLATES = require('../../shared/FormTemplates');
const {
  sameCollationEqualsSql,
  workflowPolicySql
} = require('./FormReviewEligibility');

const optionalHeadSignatureTemplates = FORM_TEMPLATES.filter(
  (template) => template.headSignatureRequired === false
).map((template) => `'${template.key}'`);
const optionalHeadSignatureTemplateSql = optionalHeadSignatureTemplates.length
  ? `(${optionalHeadSignatureTemplates.map((key) => `f.template_key = ${key}`).join(' OR ')})`
  : '0';

function firstReviewApprovalEvidenceSql(alias = 'reviewed') {
  const policy = workflowPolicySql(alias);
  const matchingAudit = `EXISTS (
    SELECT 1 FROM audit_logs head_signed_audit
    WHERE head_signed_audit.record_type = 'FORM'
      AND head_signed_audit.action = 'FORM_HEAD_SIGNED'
      AND ${sameCollationEqualsSql('head_signed_audit.record_id', `CAST(${alias}.id AS CHAR)`)}
      AND ${sameCollationEqualsSql('LOWER(TRIM(head_signed_audit.user_email))', `LOWER(TRIM(${alias}.head_signed_by))`)}
      AND LOWER(head_signed_audit.detail) LIKE '%forwarded to hr%'
  )`;
  const assignedSigner = `(
    ${sameCollationEqualsSql(`LOWER(TRIM(${alias}.head_signed_by))`, `LOWER(TRIM(${alias}.head_reviewer_email))`)}
    OR ${sameCollationEqualsSql(`LOWER(TRIM(${alias}.head_signed_by))`, `LOWER(TRIM(${alias}.secondary_head_reviewer_email))`)}
  )`;
  const validSignature = `(${alias}.head_signature IS NOT NULL
    AND CHAR_LENGTH(${alias}.head_signature) <= 200000
    AND ${alias}.head_signature REGEXP '^data:image/png;base64,iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$')`;
  const signatureOptional = `(${policy} = 'HR_ASSIGNED' AND ${optionalHeadSignatureTemplateSql.replaceAll('f.', `${alias}.`)})`;

  return `(
    COALESCE(NULLIF(TRIM(${alias}.head_signed_by), ''), '') <> ''
    AND ${alias}.head_signed_at IS NOT NULL
    AND (
      (${validSignature} AND (${assignedSigner} OR ${matchingAudit}))
      OR (${signatureOptional} AND ${matchingAudit})
    )
  )`;
}

function reviewOutcomeSql(alias = 'reviewed') {
  return `CASE
    WHEN ${alias}.review_context = 'HR' THEN
      CASE
        WHEN ${alias}.status = 'APPROVED' THEN 'APPROVED'
        WHEN ${alias}.status = 'REJECTED' THEN 'REJECTED'
        ELSE 'PENDING'
      END
    WHEN ${alias}.status = 'REJECTED'
      AND ${alias}.review_stage = 'HEAD'
      AND COALESCE(NULLIF(TRIM(${alias}.reviewed_by), ''), '') <> ''
      AND ${alias}.reviewed_at IS NOT NULL THEN 'REJECTED'
    WHEN ${alias}.review_stage = 'HR'
      AND ${firstReviewApprovalEvidenceSql(alias)} THEN 'APPROVED'
    ELSE 'PENDING'
  END`;
}

module.exports = { firstReviewApprovalEvidenceSql, reviewOutcomeSql };
