const { firstReviewEligibleSql } = require('./FormReviewEligibility');

function buildReviewScope(reviewer, requestedScope = null) {
  const hasReviewAccess = Boolean(
    reviewer.perms &&
    (reviewer.perms.includes('forms.review') ||
      reviewer.perms.includes('forms.view'))
  );
  const defaultScope =
    reviewer &&
    (['OFFICER', 'HEAD'].includes(reviewer.role) ||
      (reviewer.role === 'HR' && reviewer.is_hr_head))
      ? 'HEAD'
      : 'HR';
  const scope = String(requestedScope || defaultScope).toUpperCase();
  const branches = [];
  const workflowPolicy =
    "COALESCE(JSON_UNQUOTE(JSON_EXTRACT(f.form_data, '$._workflow.policy')), '')";
  const submitterRole =
    "COALESCE(JSON_UNQUOTE(JSON_EXTRACT(f.form_data, '$._workflow.submitterRole')), (SELECT role FROM user_roles WHERE email = f.user_email), '')";
  const assignmentState =
    "COALESCE(JSON_UNQUOTE(JSON_EXTRACT(f.form_data, '$._workflow.assignmentState')), '')";
  const hrQueueStageFilter = `(f.review_stage = 'HR' OR (f.template_key IN ('nexus-accountability', 'nexus-returns') AND f.review_stage = 'HEAD' AND ${workflowPolicy} = ''))`;
  const assignedSubmitterRoles =
    reviewer.role === 'OFFICER'
      ? ['USER', 'OFFICER']
      : reviewer.role === 'HEAD'
        ? ['USER', 'OFFICER', 'HEAD']
        : reviewer.role === 'ADMIN'
          ? ['USER', 'OFFICER', 'HEAD', 'HR', 'ADMIN']
          : ['HR'];

  function addBranch(where, values, pendingStage, reviewContext) {
    if (pendingStage === 'HR_OR_NEXUS')
      where = `(${where}) AND (f.status <> 'PENDING' OR f.review_stage <> 'HR' OR ${firstReviewEligibleSql('f')})`;
    if (reviewer.role === 'ADMIN') {
      where = `f.user_email <> ? AND EXISTS (
        SELECT 1 FROM user_roles reporting_account
        WHERE reporting_account.email = f.user_email
          AND (LOWER(TRIM(reporting_account.assigned_head_email)) = LOWER(TRIM(?))
            OR LOWER(TRIM(reporting_account.secondary_head_email)) = LOWER(TRIM(?)))
      ) AND (${where})`;
      values = [reviewer.email, reviewer.email, reviewer.email, ...values];
    }
    branches.push({ where, values, pendingStage, reviewContext });
  }

  if (
    ['ALL', 'HEAD'].includes(scope) &&
    (['OFFICER', 'HEAD', 'HR'].includes(reviewer.role) ||
      (reviewer.role === 'ADMIN' && hasReviewAccess))
  ) {
    const isHr = reviewer.role === 'HR';
    const assigned =
      '(f.head_reviewer_email = ? OR f.secondary_head_reviewer_email = ?)';
    const submitterFilter = assignedSubmitterRoles
      .map((role) => `'${role}'`)
      .join(', ');
    addBranch(
      `((f.template_key <> 'nexus-accountability' AND f.template_key <> 'nexus-returns') OR ${workflowPolicy} IN ('ADMIN_ASSIGNED', 'HR_ASSIGNED')) AND ${isHr ? 'f.user_email <> ? AND ' : ''}${assigned} AND ${submitterRole} IN (${submitterFilter}) AND (${submitterRole} <> 'HR' OR ${workflowPolicy} = 'HR_ASSIGNED') AND ${assignmentState} <> 'NEEDS_ASSIGNMENT'`,
      [...(isHr ? [reviewer.email] : []), reviewer.email, reviewer.email],
      'HEAD',
      'HEAD'
    );
  }
  if (
    scope !== 'HEAD' &&
    (scope !== 'ALL' ||
      (hasReviewAccess && ['HR', 'ADMIN'].includes(reviewer.role)))
  ) {
    const excludeOwn = reviewer.role === 'HR';
    addBranch(
      `${hrQueueStageFilter} AND (${submitterRole} <> 'HR' OR ${workflowPolicy} IN ('HR_ASSIGNED', 'HR_DIRECT')) AND ${assignmentState} <> 'NEEDS_ASSIGNMENT'${excludeOwn ? ' AND f.user_email <> ?' : ''}`,
      excludeOwn ? [reviewer.email] : [],
      'HR_OR_NEXUS',
      'HR'
    );
  }

  const reviewContextBranches = [...branches].sort(
    (left, right) =>
      (left.reviewContext === 'HR' ? 0 : 1) -
      (right.reviewContext === 'HR' ? 0 : 1)
  );
  const reviewContexts = [
    ...new Set(branches.map((branch) => branch.reviewContext))
  ];
  const reviewContextSql =
    scope === 'HEAD'
      ? "'HEAD'"
      : scope !== 'ALL' || reviewContexts.length <= 1
        ? `'${reviewContexts[0] || 'HR'}'`
        : `CASE ${reviewContextBranches
            .map(
              (branch) =>
                `WHEN (${branch.where}) THEN '${branch.reviewContext}'`
            )
            .join(' ')} ELSE 'HR' END`;

  return {
    reviewContextSql,
    reviewContextValues:
      scope === 'ALL' && reviewContexts.length > 1
        ? reviewContextBranches.flatMap((branch) => branch.values)
        : [],
    whereSql: branches.length
      ? `(${branches.map((branch) => `(${branch.where})`).join(' OR ')})`
      : '1 = 0',
    whereValues: branches.flatMap((branch) => branch.values),
    pendingSql: branches.length
      ? `(${branches
          .map(
            (branch) =>
              `((${branch.where}) AND f.status = 'PENDING' AND ${
                branch.pendingStage === 'HR_OR_NEXUS'
                  ? hrQueueStageFilter
                  : `f.review_stage = '${branch.pendingStage}'`
              })`
          )
          .join(' OR ')})`
      : '0',
    pendingValues: branches.flatMap((branch) => branch.values)
  };
}

module.exports = { buildReviewScope };
