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
  const hrQueueStageFilter = `(f.review_stage = 'HR' OR (f.template_key IN ('nexus-accountability', 'nexus-returns') AND f.review_stage = 'HEAD' AND ${workflowPolicy} = ''))`;
  const assignedSubmitterRoles =
    reviewer.role === 'OFFICER'
      ? ['USER', 'OFFICER']
      : reviewer.role === 'HEAD'
        ? ['USER', 'OFFICER', 'HEAD']
        : reviewer.role === 'ADMIN'
          ? ['USER', 'OFFICER', 'HEAD', 'HR', 'ADMIN']
          : ['HR'];

  function addBranch(where, values, pendingStage) {
    if (reviewer.role === 'ADMIN') {
      where = `(${where}) AND f.user_email <> ? AND EXISTS (
        SELECT 1 FROM user_roles reporting_account
        WHERE reporting_account.email = f.user_email
          AND (LOWER(TRIM(reporting_account.assigned_head_email)) = LOWER(?)
            OR LOWER(TRIM(reporting_account.secondary_head_email)) = LOWER(?))
      )`;
      values = [...values, reviewer.email, reviewer.email, reviewer.email];
    }
    branches.push({ where, values, pendingStage });
  }

  if (
    ['ALL', 'HEAD'].includes(scope) &&
    (['OFFICER', 'HEAD', 'HR'].includes(reviewer.role) ||
      (reviewer.role === 'ADMIN' && hasReviewAccess))
  ) {
    const isHr = reviewer.role === 'HR';
    const globalHrHead = isHr && reviewer.is_hr_head;
    const assigned =
      '(f.head_reviewer_email = ? OR f.secondary_head_reviewer_email = ?)';
    const assignment = globalHrHead
      ? `(${workflowPolicy} <> 'HR_HEAD_EXECUTIVE' OR ${assigned})`
      : assigned;
    const submitterFilter = assignedSubmitterRoles
      .map((role) => `'${role}'`)
      .join(', ');
    addBranch(
      `((f.template_key <> 'nexus-accountability' AND f.template_key <> 'nexus-returns') OR ${workflowPolicy} IN ('ADMIN_ASSIGNED', 'HR_HEAD_EXECUTIVE')) AND ${isHr ? 'f.user_email <> ? AND ' : ''}${assignment} AND COALESCE(JSON_UNQUOTE(JSON_EXTRACT(f.form_data, '$._workflow.submitterRole')), (SELECT role FROM user_roles WHERE email = f.user_email)) IN (${submitterFilter})`,
      [...(isHr ? [reviewer.email] : []), reviewer.email, reviewer.email],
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
      `${hrQueueStageFilter}${excludeOwn ? ' AND f.user_email <> ?' : ''}`,
      excludeOwn ? [reviewer.email] : [],
      'HR_OR_NEXUS'
    );
  }

  return {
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
