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
      .replace(/\b(?:IR|NTE|HR|HRIS|HMO|SIL|SL|VL|CSV|PDF)\b/gi, (word) =>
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

  function workflowData(form = {}) {
    const value = form.form_data || form;
    if (typeof value !== 'string') return value;
    try {
      return JSON.parse(value);
    } catch {
      return {};
    }
  }

  function workflowPolicy(form = {}) {
    const data = workflowData(form);
    return data?._workflow?.policy || '';
  }

  function workflowSubmitterRole(form = {}) {
    const data = workflowData(form);
    return data?._workflow?.submitterRole || form.submitter_role || '';
  }

  function usesAssignedReviewStage(form, template) {
    return Boolean(
      form.review_stage === 'HEAD' &&
      (['ADMIN_ASSIGNED', 'HR_ASSIGNED', 'HR_HEAD_EXECUTIVE'].includes(
        workflowPolicy(form)
      ) ||
        template?.headReviewRequired !== false)
    );
  }

  function formatFormStatus(status, reviewStage, submitterRole, policy = '') {
    const normalized = String(status || 'PENDING')
      .trim()
      .toUpperCase();
    if (normalized === 'PENDING') {
      if (policy === 'HR_HEAD_EXECUTIVE')
        return 'Pending HR workflow conversion';
      if (policy === 'HR_ASSIGNED')
        return reviewStage === 'HEAD'
          ? 'Pending Assigned Reviewer Signature'
          : 'Pending HR Approval';
      if (policy === 'HR_DIRECT') return 'Pending HR Approval';
      if (policy === 'ADMIN_ASSIGNED' && reviewStage === 'HEAD')
        return 'Pending Reports To Signature';
      if (['ADMIN_ASSIGNED', 'ADMIN_DIRECT'].includes(policy))
        return 'Pending HR Approval';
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
      ['USER', 'OFFICER', 'HEAD', 'HR', 'ADMIN'].includes(role) &&
      form.status === 'PENDING' &&
      !Number(form.task_taken || 0) &&
      (usesAssignedReviewStage(form, { headReviewRequired: true }) ||
        (form.review_stage === 'HEAD' && workflowPolicy(form) === '')) &&
      Boolean(form.head_reviewer_email)
    );
  }

  function canReviewHeadStage(reviewer, form) {
    const policy = workflowPolicy(form);
    if (
      reviewer.active === 0 ||
      form.review_stage !== 'HEAD' ||
      (['nexus-accountability', 'nexus-returns'].includes(form.template_key) &&
        !policy) ||
      String(form.user_email || '').toLowerCase() ===
        String(reviewer.email || '').toLowerCase()
    )
      return false;
    if (policy === 'HR_ASSIGNED')
      return (
        workflowSubmitterRole(form) === 'HR' &&
        isAssignedReviewer(form, reviewer.email) &&
        ['HR', 'ADMIN'].includes(reviewer.role)
      );
    if (policy === 'HR_HEAD_EXECUTIVE') return false;
    if (policy === 'ADMIN_ASSIGNED')
      return (
        isAssignedReviewer(form, reviewer.email) && reviewer.role === 'ADMIN'
      );
    const submitterRole = workflowSubmitterRole(form);
    return (
      isAssignedReviewer(form, reviewer.email) &&
      assignedReviewerRoles(submitterRole).includes(reviewer.role)
    );
  }

  function approvalSignatureRequired(
    template,
    isHead,
    submitterRole,
    reviewerRole,
    policy = ''
  ) {
    if (
      ['ADMIN_ASSIGNED', 'ADMIN_DIRECT', 'HR_HEAD_EXECUTIVE'].includes(policy)
    )
      return true;
    if (policy === 'HR_ASSIGNED')
      return isHead
        ? template?.headSignatureRequired !== false
        : template?.hrSignatureRequired !== false;
    if (policy === 'HR_DIRECT')
      return !isHead && template?.hrSignatureRequired !== false;
    if (submitterRole === 'HR') return reviewerRole === 'HR';
    return (
      !template ||
      (isHead
        ? template.headSignatureRequired !== false
        : template.hrSignatureRequired !== false)
    );
  }

  function signatureFields(data, metadata, template) {
    const fields = [['Employee Signature', data.signature]];
    const policy = metadata.workflowPolicy || workflowPolicy(data);
    if (policy === 'HR_HEAD_EXECUTIVE') {
      fields.push(['Executive Approval', metadata.headSignature]);
      return fields;
    }
    if (policy === 'HR_DIRECT') return fields;
    if (policy === 'HR_ASSIGNED') {
      if (template?.headSignatureRequired !== false)
        fields.push(['Assigned Reviewer Signature', metadata.headSignature]);
      if (template?.hrSignatureRequired !== false)
        fields.push(['HR Approval', metadata.hrSignature]);
      return fields;
    }
    if (policy === 'ADMIN_DIRECT') {
      fields.push(['HR Approval', metadata.hrSignature]);
      return fields;
    }
    if (policy === 'ADMIN_ASSIGNED') {
      fields.push(['Reports To Signature', metadata.headSignature]);
      fields.push(['HR Approval', metadata.hrSignature]);
      return fields;
    }
    if (metadata.submitterRole === 'HR') {
      const historicalApproval =
        metadata.status === 'APPROVED' &&
        metadata.reviewedByRole === 'HR' &&
        metadata.headSignedBy &&
        String(metadata.headSignedBy).toLowerCase() ===
          String(metadata.reviewedBy || '').toLowerCase();
      fields.push([
        'HR Approval',
        metadata.hrSignature ||
          (historicalApproval ? metadata.headSignature : null)
      ]);
      return fields;
    }
    if (template.headSignatureRequired !== false)
      fields.push([
        `${reviewerLabel(metadata.submitterRole)} Signature`,
        metadata.headSignature
      ]);
    if (template.hrSignatureRequired !== false)
      fields.push(['HR Approval', metadata.hrSignature]);
    return fields;
  }

  return {
    assignedReviewerRole,
    assignedReviewerRoles,
    workflowPolicy,
    workflowSubmitterRole,
    usesAssignedReviewStage,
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
