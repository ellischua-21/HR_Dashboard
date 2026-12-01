function buildReviewScope(reviewer, requestedScope = null) {
  const hasReviewAccess = Boolean(
    reviewer.perms && (reviewer.perms.includes('forms.review') || reviewer.perms.includes('forms.view'))
  );
  const defaultScope =
    reviewer &&
    (['OFFICER', 'HEAD'].includes(reviewer.role) ||
      (reviewer.role === 'HR' && reviewer.is_hr_head))
      ? 'HEAD'
      : 'HR';
  const scope = String(requestedScope || defaultScope).toUpperCase();
  const branches = [];
  const hrQueueStageFilter =
    "(f.review_stage = 'HR' OR (f.template_key = 'nexus-accountability' AND f.review_stage = 'HEAD'))";
  const assignedSubmitters =
    reviewer.role === 'OFFICER'
      ? "role IN ('USER', 'OFFICER')"
      : reviewer.role === 'HEAD'
        ? "role IN ('USER', 'OFFICER', 'HEAD')"
        : "role = 'HR'";

  function addBranch(where, values, pendingStage) {
    branches.push({ where, values, pendingStage });
  }

  if (['ALL', 'HEAD'].includes(scope) &&
      (['OFFICER', 'HEAD', 'HR'].includes(reviewer.role) || (reviewer.role === 'ADMIN' && hasReviewAccess))) {
    const isHr = reviewer.role === 'HR';
    const globalHrHead = isHr && reviewer.is_hr_head;
    const assignment = globalHrHead ? '1 = 1' : '(f.head_reviewer_email = ? OR f.secondary_head_reviewer_email = ?)';
    const submitters = reviewer.role === 'ADMIN'
      ? "role IN ('USER', 'OFFICER', 'HEAD', 'HR')" : assignedSubmitters;
    addBranch(
      `f.template_key <> 'nexus-accountability' AND ${isHr ? 'f.user_email <> ? AND ' : ''}${assignment} AND f.user_email IN (SELECT email FROM user_roles WHERE ${submitters})`,
      [...(isHr ? [reviewer.email] : []), ...(globalHrHead ? [] : [reviewer.email, reviewer.email])],
      'HEAD'
    );
  }
  if (scope !== 'HEAD' && (scope !== 'ALL' || (hasReviewAccess && ['HR', 'ADMIN'].includes(reviewer.role)))) {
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
