(function (root, factory) {
  const status = factory();
  if (typeof module === 'object' && module.exports) module.exports = status;
  if (root) root.FormStatus = status;
})(typeof window === 'undefined' ? globalThis : window, function () {
  function titleCase(value) {
    return String(value || '')
      .toLowerCase()
      .replaceAll('_', ' ')
      .replace(/\b\w/g, (letter) => letter.toUpperCase())
      .replace(/\b(?:IR|NTE|HR|HRIS|FTE|HMO|SIL|SL|VL|CSV|PDF)\b/gi, (word) =>
        word.toUpperCase()
      );
  }

  function assignedReviewerRole(accountRole) {
    if (['USER', 'OFFICER'].includes(accountRole)) return 'OFFICER';
    return accountRole === 'HEAD' ? 'HEAD' : null;
  }

  function assignedReviewerRoles(accountRole) {
    if (accountRole === 'ADMIN') return ['ADMIN'];
    if (accountRole === 'HR') return ['HR', 'ADMIN'];
    const primary = assignedReviewerRole(accountRole);
    if (!primary) return [];
    return ['USER', 'OFFICER'].includes(accountRole)
      ? ['OFFICER', 'HEAD', 'ADMIN']
      : [primary, 'ADMIN'];
  }

  function reviewerLabel(submitterRole) {
    return assignedReviewerRole(submitterRole) === 'OFFICER'
      ? 'Officer'
      : submitterRole === 'HR'
        ? 'Assigned Reviewer'
        : 'Head';
  }

  function formatFormStatus(status, reviewStage, submitterRole) {
    const normalized = String(status || 'PENDING')
      .trim()
      .toUpperCase();
    if (normalized === 'PENDING') {
      if (submitterRole === 'HR') return 'Pending HR Approval';
      return String(reviewStage || '').toUpperCase() === 'HEAD'
        ? `Pending ${reviewerLabel(submitterRole)} Signature`
        : 'Pending HR/Admin Review';
    }
    return titleCase(normalized);
  }

  function isAssignedReviewer(form, email) {
    const normalized = String(email || '')
      .trim()
      .toLowerCase();
    return (
      Boolean(normalized) &&
      [form.head_reviewer_email, form.secondary_head_reviewer_email].some(
        (value) =>
          String(value || '')
            .trim()
            .toLowerCase() === normalized
      )
    );
  }

  function canEditForm(role, form) {
    return (
      ['USER', 'OFFICER', 'HEAD', 'HR'].includes(role) &&
      form.status === 'PENDING' &&
      !Number(form.task_taken || 0) &&
      form.review_stage === 'HEAD' &&
      Boolean(form.head_reviewer_email)
    );
  }

  function canReviewHeadStage(reviewer, form) {
    if (reviewer.active === 0 || form.review_stage !== 'HEAD' ||
        form.template_key === 'nexus-accountability' ||
        String(form.user_email || '').toLowerCase() === String(reviewer.email || '').toLowerCase())
      return false;
    return (form.submitter_role === 'HR' && reviewer.role === 'HR' && Boolean(reviewer.is_hr_head)) ||
      (isAssignedReviewer(form, reviewer.email) && assignedReviewerRoles(form.submitter_role).includes(reviewer.role));
  }

  function approvalSignatureRequired(template, isHead, submitterRole, reviewerRole) {
    if (submitterRole === 'HR') return reviewerRole === 'HR';
    return !template || (isHead ? template.headSignatureRequired !== false : template.hrSignatureRequired !== false);
  }

  function signatureFields(data, metadata, template) {
    const fields = [['Employee Signature', data.signature]];
    if (metadata.submitterRole === 'HR') {
      const historicalApproval = metadata.status === 'APPROVED' &&
        metadata.reviewedByRole === 'HR' && metadata.headSignedBy &&
        String(metadata.headSignedBy).toLowerCase() === String(metadata.reviewedBy || '').toLowerCase();
      fields.push(['HR Approval', metadata.hrSignature || (historicalApproval ? metadata.headSignature : null)]);
      return fields;
    }
    if (template.headSignatureRequired !== false)
      fields.push([`${reviewerLabel(metadata.submitterRole)} Signature`, metadata.headSignature]);
    if (template.hrSignatureRequired !== false) fields.push(['HR Approval', metadata.hrSignature]);
    return fields;
  }

  return {
    assignedReviewerRole,
    assignedReviewerRoles,
    canReviewHeadStage,
    approvalSignatureRequired,
    signatureFields,
    titleCase,
    reviewerLabel,
    formatFormStatus,
    canEditForm,
    isAssignedReviewer
  };
});
