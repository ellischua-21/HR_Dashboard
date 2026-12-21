let mySubmittedForms = [];
let formsForReview = [];
let formToSign = null;
let formToApprove = null;
let hrApprovalDraft = null;
let formBeingEdited = null;
let activeReviewScope = 'HR';
let reviewLoadVersion = 0;
let employeeProfile = {};
let assignedFormReviewer = null;
let leaveBalanceRequest = 0;
let leavePayChangeVersion = 0;
const pendingFormSubmissions = new WeakSet();

function confirmFormSubmission(isEdit) {
  return window.appConfirm('', {
    title: isEdit ? 'SAVE these changes?' : 'SUBMIT this request?',
    confirmText: 'Yes',
    cancelText: 'No',
    confirmFirst: true,
    separateActions: true
  });
}

const APPLICANT_IDENTITY_FIELDS = new Set([
  'name',
  'employeeNo',
  'position',
  'department'
]);

function applyApplicantIdentity(input, fieldName) {
  if (!APPLICANT_IDENTITY_FIELDS.has(fieldName)) return;
  const profileKey = fieldName === 'employeeNo' ? 'emp_no' : fieldName;
  if (!formBeingEdited) {
    if (fieldName === 'name') {
      input.value = employeeProfile.name || session.full_name || session.email;
    } else if (fieldName === 'employeeNo') {
      input.value = AppUI.employeeId(employeeProfile.emp_no);
    } else {
      input.value = employeeProfile[profileKey] || '';
    }
  }
  input.readOnly = true;
}

const userCell = window.AppUI.tableCell;
const userEmptyRow = window.AppUI.emptyRow;

function fillFormTypeFilter(select) {
  select.replaceChildren();
  const allTypes = document.createElement('option');
  allTypes.value = '';
  allTypes.textContent = 'All Form Types';
  select.appendChild(allTypes);
  FORM_TEMPLATES.forEach((template) => {
    const option = document.createElement('option');
    option.value = template.key;
    option.textContent = template.title;
    select.appendChild(option);
  });
}

const userDate = window.AppUI.dateTime;

function leaveLabel(form) {
  const data = form.form_data;
  return data.leaveType === 'Others' && data.otherLeaveType
    ? `Other: ${data.otherLeaveType}`
    : data.leaveType;
}

function leaveRange(form) {
  const data = form.form_data;
  return leavePeriods(data)
    .map(
      (period) =>
        `${DateUtils.formatDate(period.dateFrom)} to ${DateUtils.formatDate(period.dateTo)}`
    )
    .join(', ');
}

function leavePeriods(data = {}) {
  if (Array.isArray(data.periods)) return data.periods;
  return data.dateFrom || data.dateTo || data.days
    ? [
        {
          dateFrom: data.dateFrom || '',
          dateTo: data.dateTo || '',
          days: data.days || '',
          yearAllocation: data.yearAllocation || null
        }
      ]
    : [{}];
}

function formTemplate(templateKey) {
  return (
    FORM_TEMPLATES.find((template) => template.key === templateKey) || {
      key: templateKey,
      title: 'Submitted Form',
      fields: []
    }
  );
}

function formSummary(form) {
  const data = form.form_data;
  if (form.template_key === 'leave-2026')
    return `${leaveLabel(form)} · ${leaveRange(form)} · ${leavePeriods(data).reduce((sum, period) => sum + Number(period.days || 0), 0)} day(s)`;
  return formTemplate(form.template_key)
    .fields.filter(
      (field) =>
        data[field.name] !== '' &&
        data[field.name] !== null &&
        data[field.name] !== undefined
    )
    .slice(0, 3)
    .map(
      (field) =>
        `${field.label}: ${String(DateUtils.formatField(data[field.name], field.type)).slice(0, 80)}`
    )
    .join(' · ');
}

function matchesFormFilters(form, status, search, templateKey = '') {
  if (status && form.status !== status) return false;
  if (templateKey && form.template_key !== templateKey) return false;
  if (!search) return true;
  const { signature, _workflow, ...searchableFormData } = form.form_data || {};
  const searchable = [
    form.control_no,
    formTemplate(form.template_key).title,
    formSummary(form),
    form.status,
    form.review_notes,
    form.applicant_name,
    form.user_email,
    JSON.stringify(searchableFormData)
  ]
    .filter(Boolean)
    .join(' ')
    .toLocaleLowerCase();
  return searchable.includes(search.toLocaleLowerCase());
}

function reviewStatusText(form) {
  if (!form.review_context || !form.review_outcome)
    return FormStatus.formatFormStatus(
      form.status,
      form.review_stage,
      form.submitter_role,
      FormStatus.workflowPolicy(form)
    );
  if (form.review_context === 'HR') {
    if (form.review_outcome === 'PENDING') return 'For HR';
    return form.review_outcome === 'APPROVED' ? 'HR Approved' : 'HR Rejected';
  }
  if (form.review_outcome === 'PENDING' && form.status !== 'PENDING')
    return 'Review evidence unavailable';
  if (form.review_outcome === 'PENDING')
    return FormStatus.formatFormStatus(
      form.status,
      form.review_stage,
      form.submitter_role,
      FormStatus.workflowPolicy(form)
    );
  if (form.review_outcome === 'REJECTED') return 'Rejected';
  if (form.status === 'PENDING') return 'For HR';
  if (form.status === 'APPROVED') return 'HR Approved';
  if (form.status === 'REJECTED') return 'HR Rejected';
  return 'For HR';
}

function matchesReviewFormFilters(form, status, search, templateKey = '') {
  const outcome = form.review_outcome || form.status;
  if (status && outcome !== status) return false;
  return matchesFormFilters(
    { ...form, status: reviewStatusText(form) },
    '',
    search,
    templateKey
  );
}

function updateFormSummary(summary) {
  $('uf_total').textContent = String(summary.total);
  $('uf_pending').textContent = String(summary.pending);
  $('uf_approved').textContent = String(summary.approved);
  $('uf_rejected').textContent = String(summary.rejected);
}

function canEditSubmittedForm(form) {
  return FormStatus.canEditForm(session.role, form);
}

function appendFormField(parent, label, value, className = '') {
  const item = document.createElement('div');
  item.className = 'leave-sheet-field' + (className ? ` ${className}` : '');
  const caption = document.createElement('span');
  caption.className = 'leave-sheet-label';
  caption.textContent = label;
  const content = document.createElement('strong');
  content.textContent =
    value === null || value === undefined || value === ''
      ? '\u00a0'
      : String(value);
  item.append(caption, content);
  parent.appendChild(item);
}

function appendFormAcknowledgment(parent, wording, state) {
  const item = document.createElement('div');
  item.className = 'leave-sheet-field leave-sheet-acknowledgment';
  const statement = document.createElement('p');
  statement.className = 'leave-sheet-acknowledgment-copy';
  statement.textContent = wording;
  const value = document.createElement('strong');
  value.className = 'leave-sheet-acknowledgment-state';
  value.textContent = state;
  item.append(statement, value);
  parent.appendChild(item);
}

function appendFormSheetRow(container, fields) {
  const row = document.createElement('div');
  row.className = `leave-sheet-row leave-sheet-row-${fields.length}`;
  if (fields.some((field) => field.acknowledgment))
    row.classList.add('leave-sheet-acknowledgment-row');
  fields.forEach((field) =>
    field.acknowledgment
      ? appendFormAcknowledgment(row, field.label, field.value)
      : appendFormField(
          row,
          field.label.toUpperCase(),
          field.value,
          field.className
        )
  );
  container.appendChild(row);
}

const leaveSignaturePad = window.createSignaturePad(
  $('leave-signature-pad'),
  $('leave-signature-clear')
);
const templateSignaturePad = window.createSignaturePad(
  $('template-signature-pad'),
  $('template-signature-clear')
);
const headSignaturePad = window.createSignaturePad(
  $('head-signature-pad'),
  $('head-signature-clear')
);
const hrSignaturePad = window.createSignaturePad(
  $('hr-signature-pad'),
  $('hr-signature-clear')
);
const signaturePadDialogs = new Map([
  [$('user-template-dialog'), templateSignaturePad],
  [$('leave-form-dialog'), leaveSignaturePad],
  [$('head-signature-dialog'), headSignaturePad],
  [$('hr-signature-dialog'), hrSignaturePad]
]);
const signatureLoadCancels = new Map();
signaturePadDialogs.forEach((pad, dialog) =>
  dialog.addEventListener('close', () => {
    signatureLoadCancels.get(pad)?.();
    signatureLoadCancels.delete(pad);
    pad.clear();
  })
);

function loadDialogSignature(pad, dialog) {
  signatureLoadCancels.get(pad)?.();
  pad.clear();
  signatureLoadCancels.set(pad, fillSavedSignature(pad, dialog));
}

function appendSignatureFields(container, data, metadata, template) {
  const fields = FormStatus.signatureFields(data, metadata, template);
  container.classList.toggle('two-signatures', fields.length === 2);
  fields.forEach(([label, signature]) => {
    const field = document.createElement('div');
    field.className = 'leave-sheet-signature';
    if (signature) {
      const image = document.createElement('img');
      image.src = signature;
      image.alt = label;
      field.appendChild(image);
    }
    const line = document.createElement('span');
    const caption = document.createElement('small');
    caption.textContent = label;
    field.append(line, caption);
    const signerName =
      label === 'Employee Signature'
        ? data.name || metadata.applicantName
        : label === 'HR Approval'
          ? metadata.reviewedByName
          : metadata.headSignedByName;
    if (signature && signerName) {
      const name = document.createElement('small');
      name.className = 'leave-sheet-signer-name';
      name.textContent = signerName;
      field.appendChild(name);
    }
    container.appendChild(field);
  });
}

function buildLeaveSheet(data, metadata = {}) {
  const sheet = document.createElement('article');
  sheet.className = 'leave-sheet';
  const heading = document.createElement('header');
  heading.className = 'leave-sheet-heading';
  const title = document.createElement('h1');
  title.textContent = 'LEAVE APPLICATION FORM';
  heading.appendChild(title);
  sheet.appendChild(heading);

  const control = document.createElement('div');
  control.className = 'leave-sheet-topline';
  control.textContent = `SERIAL NUMBER: ${metadata.controlNo || ''}    DATE FILED: ${userDate(metadata.submittedAt)}`;
  sheet.appendChild(control);

  const identity = document.createElement('div');
  identity.className = 'leave-sheet-grid';
  appendFormField(
    identity,
    'NAME',
    data.name || session.full_name || session.email,
    'wide'
  );
  appendFormField(identity, 'EMPLOYEEID', data.employeeNo);
  appendFormField(identity, 'POSITION', data.position);
  appendFormField(identity, 'DEPARTMENT', data.department);
  sheet.appendChild(identity);

  const requestHeading = document.createElement('h2');
  requestHeading.textContent = 'LEAVE APPLICATION';
  sheet.appendChild(requestHeading);
  const leave = document.createElement('div');
  leave.className = 'leave-sheet-grid leave-sheet-duration-layout';
  appendFormField(
    leave,
    'TYPE OF LEAVE',
    leaveLabel({ form_data: data }),
    'wide'
  );
  const periods = leavePeriods(data);
  periods.forEach((period, index) => {
    appendFormField(
      leave,
      periods.length > 1 ? `DURATION ${index + 1} FROM` : 'FROM',
      DateUtils.formatDate(period.dateFrom)
    );
    appendFormField(
      leave,
      periods.length > 1 ? `DURATION ${index + 1} TO` : 'TO',
      DateUtils.formatDate(period.dateTo)
    );
    appendFormField(
      leave,
      periods.length > 1 ? `DURATION ${index + 1} DAYS` : 'NO. OF DAYS',
      period.days,
      'leave-sheet-row-end'
    );
  });
  if (periods.length > 1)
    appendFormField(
      leave,
      'TOTAL DAYS',
      periods.reduce((sum, period) => sum + Number(period.days || 0), 0),
      'wide'
    );
  appendFormField(leave, 'REASON', data.reason, 'wide');
  const payRow = document.createElement('div');
  payRow.className = 'leave-sheet-row leave-sheet-row-two';
  appendFormField(payRow, 'WITH PAY', data.payType === 'WITH_PAY' ? 'X' : '');
  appendFormField(
    payRow,
    'WITHOUT PAY',
    data.payType === 'WITHOUT_PAY' ? 'X' : ''
  );
  leave.appendChild(payRow);
  sheet.appendChild(leave);

  const status = document.createElement('p');
  status.className = 'leave-sheet-status';
  status.textContent = `Status: ${FormStatus.formatFormStatus(metadata.status, metadata.reviewStage, metadata.submitterRole, metadata.workflowPolicy)}`;
  sheet.appendChild(status);

  const signatures = document.createElement('div');
  signatures.className = 'leave-sheet-signatures';
  appendSignatureFields(signatures, data, metadata, formTemplate('leave-2026'));
  sheet.appendChild(signatures);

  const hr = document.createElement('section');
  hr.className = 'leave-sheet-hr';
  const hrTitle = document.createElement('h2');
  hrTitle.textContent = 'FOR HR USE ONLY';
  hr.appendChild(hrTitle);
  const balances = document.createElement('div');
  balances.className = 'leave-sheet-grid';
  const balanceLabels = {
    VL: 'VACATION LEAVE BALANCE',
    SL: 'SICK LEAVE BALANCE',
    SIL: 'SERVICE INCENTIVE LEAVE BALANCE',
    EMERGENCY: 'EMERGENCY LEAVE BALANCE',
    MATERNITY_PATERNITY: 'MATERNITY/PATERNITY LEAVE BALANCE',
    OTHER: 'MISCELLANEOUS (OTHER) LEAVE BALANCE',
    OFFSET: 'OFFSET BALANCE'
  };
  if (data.leaveBalances) {
    Object.entries(data.leaveBalances).forEach(([type, item]) =>
      appendFormField(
        balances,
        balanceLabels[type],
        item.balance ?? item.available ?? ''
      )
    );
  } else {
    appendFormField(balances, 'VL BALANCE', data.vlBalance ?? '');
    appendFormField(balances, 'SL BALANCE', data.slBalance ?? '');
    appendFormField(balances, 'SIL BALANCE', data.silBalance || '');
  }
  hr.appendChild(balances);
  sheet.appendChild(hr);
  return sheet;
}

async function centerSignatureImages(container) {
  const images = Array.from(
    container.querySelectorAll('.leave-sheet-signature img')
  );
  await Promise.all(
    images.map(async (image) => {
      try {
        if (!image.complete)
          await new Promise((resolve, reject) => {
            image.onload = resolve;
            image.onerror = reject;
          });
        const source = document.createElement('canvas');
        source.width = image.naturalWidth;
        source.height = image.naturalHeight;
        const sourceContext = source.getContext('2d', {
          willReadFrequently: true
        });
        sourceContext.drawImage(image, 0, 0);
        const { data, width, height } = sourceContext.getImageData(
          0,
          0,
          source.width,
          source.height
        );
        let minX = width,
          minY = height,
          maxX = -1,
          maxY = -1;
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) {
            const offset = (y * width + x) * 4;
            if (
              data[offset + 3] > 0 &&
              (data[offset] < 245 ||
                data[offset + 1] < 245 ||
                data[offset + 2] < 245)
            ) {
              minX = Math.min(minX, x);
              minY = Math.min(minY, y);
              maxX = Math.max(maxX, x);
              maxY = Math.max(maxY, y);
            }
          }
        }
        if (maxX < minX || maxY < minY) return;
        const normalized = document.createElement('canvas');
        normalized.width = 560;
        normalized.height = 112;
        const context = normalized.getContext('2d');
        context.fillStyle = '#fff';
        context.fillRect(0, 0, normalized.width, normalized.height);
        const sourceWidth = maxX - minX + 1;
        const sourceHeight = maxY - minY + 1;
        const scale = Math.min(520 / sourceWidth, 90 / sourceHeight);
        const drawWidth = sourceWidth * scale;
        const drawHeight = sourceHeight * scale;
        context.drawImage(
          source,
          minX,
          minY,
          sourceWidth,
          sourceHeight,
          (normalized.width - drawWidth) / 2,
          (normalized.height - drawHeight) / 2,
          drawWidth,
          drawHeight
        );
        image.src = normalized.toDataURL('image/png');
        await image.decode();
      } catch (_) {
        // Keep the original signature if the browser cannot normalize its image.
      }
    })
  );
}

async function showFormContents(form, review = false) {
  const content = $('uf_form_view');
  const template = formTemplate(form.template_key);
  setFormViewReviewActions(form, review);
  $('leave-view-dialog').setAttribute('aria-label', template.title);
  const metadata = {
    controlNo: form.control_no,
    submittedAt: form.submitted_at,
    status: form.status,
    reviewStage: form.review_stage,
    submitterRole: form.submitter_role || session.role,
    headSignature: form.head_signature,
    headSignedBy: form.head_signed_by,
    headSignedByName: form.head_signed_by_name,
    applicantName: form.applicant_name,
    reviewedBy: form.reviewed_by,
    headSignedAt: form.head_signed_at,
    hrSignature: form.hr_signature,
    reviewedByName: form.reviewed_by_name,
    reviewedByRole: form.reviewed_by_role,
    reviewedAt: form.reviewed_at,
    reviewNotes: form.status === 'REJECTED' ? form.review_notes : '',
    workflowPolicy: FormStatus.workflowPolicy(form)
  };
  content.replaceChildren(
    form.template_key === 'leave-2026'
      ? buildLeaveSheet(form.form_data, metadata)
      : buildGenericFormSheet(form.form_data, metadata, template)
  );
  await centerSignatureImages(content);
  $('leave-view-dialog').showModal();
}

window.showSubmittedFormContents = showFormContents;

async function loadMyForms() {
  const result = await api('listMyForms');
  employeeProfile = result.employeeProfile || {};
  assignedFormReviewer = result.assignedHead || null;
  mySubmittedForms = result.forms;
  const assignedHeadLabel = $('uf_assigned_head');
  if (result.assignedHead) {
    assignedHeadLabel.textContent = `Your ${FormStatus.reviewerLabel(session.role)}: ${(result.assignedHead.reviewers || [result.assignedHead]).map((head) => `${head.full_name || head.email}${head.active ? '' : ' - inactive'}`).join(' / ')}`;
    assignedHeadLabel.hidden = false;
  } else if (session.role === 'HR' && session.is_hr_head) {
    assignedHeadLabel.textContent =
      'Your forms go directly to the HR review queue.';
    assignedHeadLabel.hidden = false;
  } else if (session.role === 'HR') {
    assignedHeadLabel.textContent =
      'No assigned reviewer is available. Contact an Admin.';
    assignedHeadLabel.hidden = false;
  } else if (FormStatus.assignedReviewerRole(session.role)) {
    assignedHeadLabel.textContent = `No assigned ${FormStatus.reviewerLabel(session.role)} yet`;
    assignedHeadLabel.hidden = false;
  } else {
    assignedHeadLabel.textContent = '';
    assignedHeadLabel.hidden = true;
  }
  updateFormSummary(result.summary);
  renderMyForms();
}

function renderMyForms() {
  const body = $('uf_history');
  const status = $('uf_history_status').value;
  const templateKey = $('uf_history_type').value;
  const search = $('uf_history_search').value.trim();
  const forms = mySubmittedForms
    .filter((form) => matchesFormFilters(form, status, search, templateKey))
    .sort(
      (left, right) =>
        new Date(right.submitted_at) - new Date(left.submitted_at) ||
        right.id - left.id
    );
  body.replaceChildren();
  if (!mySubmittedForms.length) {
    userEmptyRow(body, 7, 'You have not submitted any forms yet.');
    return;
  }
  if (!forms.length) {
    userEmptyRow(body, 7, 'No forms match the selected filters.');
    return;
  }
  forms.forEach((form) => {
    const row = document.createElement('tr');
    let cutoffDescription = '';
    if (form.template_key === 'ot-slip' && form.status === 'APPROVED') {
      if (form.payroll_cutoff_state === 'WITHIN_CUTOFF') {
        row.className = 'is-overtime-within-cutoff';
        cutoffDescription = 'Cutoff: within cutoff.';
      } else if (form.payroll_cutoff_state === 'MISSED_CUTOFF') {
        row.className = 'is-overtime-missed-cutoff';
        cutoffDescription = 'Cutoff: did not reach cutoff.';
      }
    }
    const statusCell = userCell(
      FormStatus.formatFormStatus(
        form.status,
        form.review_stage,
        form.submitter_role || session.role,
        FormStatus.workflowPolicy(form)
      )
    );
    if (cutoffDescription) {
      const accessibleMark = document.createElement('span');
      accessibleMark.className = 'visually-hidden';
      accessibleMark.textContent = ` ${cutoffDescription}`;
      statusCell.appendChild(accessibleMark);
    }
    row.append(
      userCell(form.control_no),
      userCell(formTemplate(form.template_key).title),
      userCell(form.days_pending === null ? '—' : form.days_pending),
      userCell(userDate(form.submitted_at)),
      statusCell
    );
    const notes = document.createElement('td');
    notes.textContent =
      form.status === 'REJECTED' ? form.review_notes || '' : '';
    const actions = document.createElement('td');
    const actionGroup = document.createElement('div');
    actionGroup.className = 'actions user-submission-actions';
    actionGroup.setAttribute('role', 'group');
    actionGroup.setAttribute(
      'aria-label',
      `Actions for form ${form.control_no}`
    );
    const view = document.createElement('button');
    view.type = 'button';
    view.className = 'ghost';
    view.textContent = 'View';
    view.setAttribute('aria-label', `View form ${form.control_no}`);
    view.onclick = () => showFormContents(form);
    const print = document.createElement('button');
    print.type = 'button';
    print.className = 'ghost';
    print.textContent = 'Print';
    print.setAttribute('aria-label', `Print form ${form.control_no}`);
    print.onclick = () => printSavedForm(form);
    actionGroup.append(view);
    if (canEditSubmittedForm(form)) {
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'ghost';
      edit.textContent = 'Edit';
      edit.setAttribute('aria-label', `Edit form ${form.control_no}`);
      edit.onclick = () =>
        form.template_key === 'leave-2026'
          ? openLeaveForm(form)
          : openTemplateForm(formTemplate(form.template_key), form);
      actionGroup.appendChild(edit);
    }
    actionGroup.appendChild(print);
    actions.appendChild(actionGroup);
    row.append(notes, actions);
    body.appendChild(row);
  });
}

const FORM_CATALOG_ICONS = {
  'leave-2026':
    '<rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/><path d="m9 16 2 2 4-4"/>',
  'authority-to-deduct':
    '<path d="M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1"/><path d="M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4"/>',
  'nexus-no-in-out':
    '<circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15 14"/><path d="m17 3 4 4"/>',
  'official-business-trip':
    '<rect x="2" y="7" width="20" height="14" rx="2"/><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/>',
  'ot-slip':
    '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2 2"/><path d="M5 3 2 6"/><path d="m22 6-3-3"/><path d="M12 2v3"/>',
  'time-in-out':
    '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M3 10h18"/><path d="M8 2v4"/><path d="M16 2v4"/><circle cx="12" cy="16" r="2"/>',
  'nexus-accountability':
    '<rect x="3" y="4" width="18" height="12" rx="2"/><line x1="2" y1="20" x2="22" y2="20"/>',
  'nexus-returns':
    '<path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l2-1.14"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/><path d="m16 18 2 2 4-4"/>',
  default:
    '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/>'
};

function buildFormCatalog() {
  const catalog = $('uf_form_catalog');
  catalog.replaceChildren();
  FORM_TEMPLATES.forEach((template) => {
    const card = document.createElement('article');
    card.className = 'panel form-template';
    card.dataset.template = template.key;
    const icon = document.createElement('span');
    icon.className = 'form-catalog-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.innerHTML = `<svg viewBox="0 0 24 24">${FORM_CATALOG_ICONS[template.key] || FORM_CATALOG_ICONS.default}</svg>`;
    const title = document.createElement('h2');
    title.textContent = template.title;
    const description = document.createElement('p');
    description.textContent = template.description;
    const actions = document.createElement('div');
    actions.className = 'actions';
    const open = document.createElement('button');
    open.type = 'button';
    open.textContent = 'Open';
    open.setAttribute('aria-label', `Open ${template.title} form`);
    open.onclick = () =>
      template.key === 'leave-2026'
        ? openLeaveForm()
        : openTemplateForm(template);
    card.onclick = (event) => {
      if (event.target.closest('button')) return;
      open.click();
    };
    actions.appendChild(open);
    card.append(icon, title, description, actions);
    catalog.appendChild(card);
  });
}

function getTimeRecordRows(formData, field) {
  if (Array.isArray(formData?.[field.name])) return formData[field.name];
  const hasLegacyRow = field.columns.some((column) =>
    Object.prototype.hasOwnProperty.call(formData || {}, column.name)
  );
  if (hasLegacyRow) {
    return [
      Object.fromEntries(
        field.columns.map((column) => [
          column.name,
          formData[column.name] || ''
        ])
      )
    ];
  }
  return [{}];
}

let assetTagEditorSequence = 0;

function createTimeRecordEditor(field, formData) {
  const section = document.createElement('section');
  section.className = 'time-record-editor';
  if (field.showRowNumber)
    section.classList.add('property-accountability-editor');
  section.dataset.timeRecords = field.name;
  const checksAssetTags =
    field.name === 'propertyRecords' &&
    field.columns.some((column) => column.name === 'tagNumber');
  const columns = field.columns;
  const editorId = checksAssetTags ? ++assetTagEditorSequence : 0;
  const heading = document.createElement('h3');
  heading.textContent = field.label;
  const scroll = document.createElement('div');
  scroll.className = 'time-record-scroll';
  const table = document.createElement('table');
  table.className = 'time-record-table';
  const thead = document.createElement('thead');
  const header = document.createElement('tr');
  if (field.showRowNumber) {
    const cell = document.createElement('th');
    cell.scope = 'col';
    cell.textContent = '#';
    header.appendChild(cell);
  }
  columns.forEach((column) => {
    const cell = document.createElement('th');
    cell.scope = 'col';
    cell.textContent = column.label;
    header.appendChild(cell);
  });
  thead.appendChild(header);
  const tbody = document.createElement('tbody');
  let addButton;
  let deleteButton;
  let tagCheckTimer;
  let tagCheckVersion = 0;
  let tagCheckPending = checksAssetTags;
  let tagCheckFailed = false;
  let submitBusy = false;
  let localTagConflicts = new Set();
  let heldTagConflicts = new Set();
  let tagStatus;
  const readTags = () =>
    Array.from(
      tbody.rows,
      (row) =>
        row.querySelector('[data-time-record-field="tagNumber"]')?.value || ''
    );
  const updateTagState = () => {
    if (!checksAssetTags) return;
    Array.from(tbody.rows).forEach((row, index) => {
      const input = row.querySelector('[data-time-record-field="tagNumber"]');
      const message = row.querySelector('.asset-tag-row-message');
      const text = localTagConflicts.has(index)
        ? 'Tag # is repeated in this form.'
        : heldTagConflicts.has(index)
          ? 'Tag # is already assigned to a currently held asset.'
          : '';
      input.setAttribute('aria-invalid', String(Boolean(text)));
      message.textContent = text;
    });
    tagStatus.textContent = tagCheckFailed
      ? 'Could not check Tag # values. Try again.'
      : localTagConflicts.size || heldTagConflicts.size
        ? 'Change duplicate Tag # values before submitting.'
        : tagCheckPending
          ? 'Checking Tag # values…'
          : '';
    const submit = $('user-template-submit');
    if (submit)
      submit.disabled =
        submitBusy ||
        tagCheckPending ||
        tagCheckFailed ||
        localTagConflicts.size > 0 ||
        heldTagConflicts.size > 0;
  };
  const currentCheck = (version) =>
    version === tagCheckVersion &&
    section.isConnected &&
    $('user-template-dialog')?.open;
  const checkAssetTagsNow = async () => {
    if (!checksAssetTags) return true;
    clearTimeout(tagCheckTimer);
    const version = ++tagCheckVersion;
    const tags = readTags();
    localTagConflicts = new Set(FormValidation.duplicateAssetTagIndexes(tags));
    heldTagConflicts = new Set();
    tagCheckPending = true;
    tagCheckFailed = false;
    updateTagState();
    try {
      const result = await apiBackground(
        'checkAccountabilityTags',
        tags.map((tagNumber) => ({ tagNumber }))
      );
      if (!currentCheck(version)) return false;
      heldTagConflicts = new Set(result.conflictIndexes || []);
      tagCheckPending = false;
      updateTagState();
      return !heldTagConflicts.size && !localTagConflicts.size;
    } catch (_) {
      if (!currentCheck(version)) return false;
      tagCheckPending = false;
      tagCheckFailed = true;
      updateTagState();
      return false;
    }
  };
  const scheduleTagCheck = () => {
    if (!checksAssetTags) return;
    clearTimeout(tagCheckTimer);
    tagCheckVersion++;
    const tags = readTags();
    localTagConflicts = new Set(FormValidation.duplicateAssetTagIndexes(tags));
    heldTagConflicts = new Set();
    tagCheckPending = true;
    tagCheckFailed = false;
    updateTagState();
    tagCheckTimer = setTimeout(() => checkAssetTagsNow(), 250);
  };
  if (checksAssetTags) {
    tagStatus = document.createElement('p');
    tagStatus.className = 'note asset-tag-status';
    tagStatus.id = `asset-tag-status-${editorId}`;
    tagStatus.setAttribute('role', 'status');
    tagStatus.setAttribute('aria-live', 'polite');
    section.checkAssetTagsNow = checkAssetTagsNow;
    section.setAssetTagSubmitBusy = (busy) => {
      submitBusy = Boolean(busy);
      updateTagState();
    };
    section.focusAssetTagConflict = () => {
      const index = [...localTagConflicts, ...heldTagConflicts][0];
      if (index !== undefined)
        tbody.rows[index]
          ?.querySelector('[data-time-record-field="tagNumber"]')
          ?.focus();
    };
    section.cancelAssetTagCheck = () => {
      clearTimeout(tagCheckTimer);
      tagCheckVersion++;
      tagCheckPending = false;
    };
  }
  const updateRows = () => {
    Array.from(tbody.rows).forEach((row, index) => {
      const number = row.querySelector('.time-record-row-number');
      if (number) number.textContent = String(index + 1);
      row
        .querySelectorAll('[data-time-record-field]')
        .forEach((input) =>
          input.setAttribute(
            'aria-label',
            `${input.dataset.timeRecordLabel}, day record ${index + 1}`
          )
        );
      if (checksAssetTags) {
        const input = row.querySelector('[data-time-record-field="tagNumber"]');
        const message = row.querySelector('.asset-tag-row-message');
        message.id = `${tagStatus.id}-row-${index + 1}`;
        input.setAttribute('aria-describedby', `${tagStatus.id} ${message.id}`);
      }
    });
    if (addButton) addButton.disabled = tbody.rows.length >= 100;
    if (deleteButton) deleteButton.disabled = tbody.rows.length <= 1;
  };
  const addRecord = (record = {}) => {
    const row = document.createElement('tr');
    if (field.showRowNumber) {
      const numberCell = document.createElement('td');
      numberCell.textContent = String(tbody.rows.length + 1);
      numberCell.className = 'time-record-row-number';
      row.appendChild(numberCell);
    }
    columns.forEach((column) => {
      const cell = document.createElement('td');
      const input = document.createElement('input');
      input.type = column.type;
      input.value = String(record[column.name] ?? column.default ?? '');
      if (column.required) input.required = true;
      if (column.min !== undefined) input.min = String(column.min);
      if (column.max !== undefined) input.max = String(column.max);
      if (column.step !== undefined) input.step = String(column.step);
      if (column.maxLength) input.maxLength = column.maxLength;
      input.dataset.timeRecordField = column.name;
      input.dataset.timeRecordLabel = column.label;
      input.setAttribute(
        'aria-label',
        `${column.label}, day record ${tbody.rows.length + 1}`
      );
      if (checksAssetTags && column.name === 'tagNumber') {
        input.setAttribute('aria-describedby', tagStatus.id);
        input.addEventListener('input', scheduleTagCheck);
        input.addEventListener('change', scheduleTagCheck);
        const message = document.createElement('small');
        message.className = 'asset-tag-row-message';
        cell.append(input, message);
      } else {
        cell.appendChild(input);
      }
      row.appendChild(cell);
    });
    tbody.appendChild(row);
    updateRows();
  };
  getTimeRecordRows(formData, field).forEach(addRecord);
  table.append(thead, tbody);
  scroll.appendChild(table);
  addButton = document.createElement('button');
  addButton.type = 'button';
  addButton.className = 'ghost';
  addButton.textContent = 'Add';
  addButton.setAttribute('aria-label', 'Add time record row');
  addButton.onclick = () => {
    if (tbody.rows.length >= 100) return;
    addRecord();
    window.AppOutsideDismiss.markDirty($('user-template-dialog'));
    scheduleTagCheck();
  };
  deleteButton = document.createElement('button');
  deleteButton.type = 'button';
  deleteButton.className = 'ghost';
  deleteButton.textContent = 'Delete';
  deleteButton.setAttribute('aria-label', 'Delete the last row');
  deleteButton.onclick = async () => {
    const row = tbody.rows[tbody.rows.length - 1];
    if (!row || tbody.rows.length <= 1) return;
    const populated = Array.from(
      row.querySelectorAll('[data-time-record-field]')
    ).some((input) => {
      const column = columns.find(
        (item) => item.name === input.dataset.timeRecordField
      );
      return (
        input.value.trim() && input.value !== String(column?.default ?? '')
      );
    });
    deleteButton.disabled = true;
    try {
      if (
        populated &&
        !(await window.appConfirm(
          'Delete the last row and its entered values?',
          {
            title: 'Delete form row',
            confirmText: 'Delete',
            danger: true
          }
        ))
      )
        return;
      if (row.parentElement === tbody && tbody.rows.length > 1) {
        row.remove();
        window.AppOutsideDismiss.markDirty($('user-template-dialog'));
      }
    } finally {
      updateRows();
      scheduleTagCheck();
    }
  };
  const actions = document.createElement('div');
  actions.className = 'actions';
  actions.append(addButton, deleteButton);
  section.append(heading, scroll, actions);
  if (checksAssetTags) section.appendChild(tagStatus);
  updateRows();
  return section;
}

let assetSelectionSequence = 0;

function createAssetSelectionEditor(field, formData, existingForm) {
  const section = document.createElement('section');
  section.className = 'time-record-editor asset-selection-editor';
  section.dataset.assetSelection = field.name;
  const heading = document.createElement('h3');
  heading.textContent = field.label;
  const status = document.createElement('p');
  status.className = 'note';
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  status.textContent = 'Loading your currently held assets…';
  const scroll = document.createElement('div');
  scroll.className = 'time-record-scroll';
  const table = document.createElement('table');
  table.className = 'time-record-table';
  const head = document.createElement('thead');
  const header = document.createElement('tr');
  const selectHeading = document.createElement('th');
  selectHeading.scope = 'col';
  selectHeading.textContent = 'Return';
  header.appendChild(selectHeading);
  const columns = [
    ...field.columns.filter((column) => column.name !== 'returnRemarks'),
    { name: 'availability', label: 'Availability', type: 'text' },
    ...field.columns.filter((column) => column.name === 'returnRemarks')
  ];
  columns.forEach((column) => {
    const cell = document.createElement('th');
    cell.scope = 'col';
    cell.textContent = column.label;
    header.appendChild(cell);
  });
  head.appendChild(header);
  const body = document.createElement('tbody');
  table.append(head, body);
  scroll.appendChild(table);
  section.append(heading, status, scroll);

  const requestVersion = ++assetSelectionSequence;
  let loaded = false;
  let failed = false;
  const savedRows = new Map(
    (formData[field.name] || []).map((asset) => [
      `${asset.sourceFormId}:${asset.sourceRowIndex}`,
      asset
    ])
  );
  const saved = new Set(savedRows.keys());
  const ownerEmail = session.email;
  section.getAssetSelection = () =>
    Array.from(
      body.querySelectorAll('input[type="checkbox"]:checked'),
      (input) => ({
        formId: Number(input.dataset.formId),
        rowIndex: Number(input.dataset.rowIndex),
        returnRemarks: input
          .closest('tr')
          .querySelector('[data-return-remarks]').value
      })
    );
  section.assetSelectionReady = () => loaded && !failed;
  const isCurrent = () =>
    requestVersion === assetSelectionSequence &&
    section.isConnected &&
    $('user-template-dialog')?.open &&
    $('user-template-form')?.dataset.templateKey === 'nexus-returns' &&
    session.email === ownerEmail;

  (async () => {
    try {
      const assets = await api('getMyReturnableAssets', existingForm?.id || '');
      if (!isCurrent()) return;
      if (!assets.length) {
        if (saved.size) {
          failed = true;
          status.textContent =
            'A previously selected asset is no longer available. Reload the form and select current assets.';
        } else {
          status.textContent = 'There are no currently held assets.';
        }
        loaded = true;
        return;
      }
      assets.forEach((asset) => {
        const row = document.createElement('tr');
        const selectCell = document.createElement('td');
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.dataset.formId = String(asset.formId);
        checkbox.dataset.rowIndex = String(asset.rowIndex);
        checkbox.setAttribute(
          'aria-label',
          `Return ${asset.particulars}, Tag # ${asset.tagNumber || 'not set'}`
        );
        const key = `${asset.formId}:${asset.rowIndex}`;
        checkbox.checked = saved.has(key) && asset.available;
        checkbox.disabled = !asset.available;
        if (checkbox.checked) saved.delete(key);
        checkbox.addEventListener('change', () => {
          const selected = section.getAssetSelection();
          if (selected.length > 100) checkbox.checked = false;
          status.textContent =
            selected.length > 100
              ? 'Select no more than 100 assets.'
              : `${section.getAssetSelection().length} selected. Select at least one asset.`;
        });
        selectCell.appendChild(checkbox);
        row.appendChild(selectCell);
        columns.forEach((column) => {
          const cell = document.createElement('td');
          if (column.name === 'returnRemarks') {
            const input = document.createElement('input');
            input.type = 'text';
            input.dataset.returnRemarks = '';
            input.maxLength = column.maxLength;
            input.value = savedRows.get(key)?.returnRemarks || '';
            input.disabled = !asset.available;
            input.setAttribute(
              'aria-label',
              `Return remarks for ${asset.particulars}, Tag # ${asset.tagNumber || 'not set'}`
            );
            cell.appendChild(input);
            row.appendChild(cell);
            return;
          }
          if (column.name === 'availability') {
            cell.textContent = asset.available ? 'Available' : 'Pending return';
            row.appendChild(cell);
            return;
          }
          const value = asset[column.name];
          cell.textContent =
            column.type === 'date'
              ? DateUtils.formatDate(value)
              : value == null
                ? ''
                : String(value);
          row.appendChild(cell);
        });
        if (!asset.available) row.classList.add('asset-pending-return');
        body.appendChild(row);
      });
      if (saved.size) {
        failed = true;
        status.textContent =
          'A previously selected asset is no longer available. Reload the form and select current assets.';
      } else {
        status.textContent = `${section.getAssetSelection().length} selected. Select at least one asset.`;
      }
      loaded = true;
    } catch (error) {
      if (!isCurrent()) return;
      failed = true;
      status.textContent =
        error.message ||
        'Could not load your assets. Close and reopen the form to try again.';
    }
  })();
  return section;
}

function formatOvertimeHours(value) {
  if (value === null || value === undefined || value === '') return '';
  const hours = Number(value);
  if (!Number.isFinite(hours) || hours < 0) return '';
  // Recover whole minutes from stored decimal hours for display only.
  const minutes = Math.round(hours * 60);
  const wholeHours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  return `${wholeHours} ${wholeHours === 1 ? 'hour' : 'hours'} ${remainingMinutes} ${remainingMinutes === 1 ? 'min' : 'mins'}`;
}

function updateOvertimeHours(form, template) {
  const field = template.fields.find((item) => item.name === 'overtimeHours');
  const input = form.elements.overtimeHours;
  if (!field || !input) return;
  const result = FormValidation.calculateOvertimeHours(
    form.elements.timeFrom?.value,
    form.elements.timeTo?.value,
    field
  );
  input.value =
    result.hours === null ? 'Invalid' : formatOvertimeHours(result.hours);
  input.setAttribute('aria-invalid', String(Boolean(result.error)));
  const status = form.querySelector('[data-overtime-status]');
  if (status) {
    status.textContent = overtimeValidationMessage(result, field);
    status.hidden = !result.error;
  }
  return result;
}

function overtimeValidationMessage(result, field) {
  if (result.error === 'time')
    return 'Enter valid Authorized Time From and To.';
  if (result.error === 'order')
    return 'Authorized Time To must be later than Authorized Time From.';
  if (result.error === 'range')
    return `Overtime Hours must be between ${field.min} and ${field.max}.`;
  return '';
}

function setupOvertimeHours(form, template) {
  if (template.key !== 'ot-slip') return;
  // A number input cannot display the required Invalid state.
  const hours = form.elements.overtimeHours;
  hours.type = 'text';
  const status = document.createElement('small');
  status.className = 'note';
  status.id = 'overtime-hours-status';
  status.dataset.overtimeStatus = 'true';
  status.setAttribute('role', 'status');
  hours.setAttribute('aria-describedby', status.id);
  hours.parentElement.appendChild(status);
  const recalculate = () => updateOvertimeHours(form, template);
  ['timeFrom', 'timeTo'].forEach((name) => {
    const input = form.elements[name];
    if (!input) return;
    input.addEventListener('input', recalculate);
    input.addEventListener('change', recalculate);
  });
  recalculate();
}

function openTemplateForm(template, existingForm = null) {
  const form = $('user-template-form');
  const confirmation = $('user-template-confirmation');
  form.reset();
  formBeingEdited = existingForm;
  form.dataset.templateKey = template.key;
  $('user-template-title').textContent = existingForm
    ? `Edit ${template.title}`
    : template.title;
  $('user-template-dialog').classList.toggle(
    'time-record-dialog',
    template.fields.some((field) =>
      ['time-records', 'asset-selection'].includes(field.type)
    )
  );
  const fields = $('user-template-fields');
  fields.replaceChildren();
  const confirmationInput = confirmation.querySelector('input');
  confirmationInput.name = template.fields.some(
    (field) => field.name === 'confirmation'
  )
    ? 'confirmation'
    : '';
  confirmationInput.checked = Boolean(existingForm?.form_data?.confirmation);
  const deferredFields = [];
  let correctionReason = null;
  template.fields.forEach((field) => {
    if (field.type === 'time-records') {
      fields.appendChild(
        createTimeRecordEditor(field, existingForm?.form_data || {})
      );
      return;
    }
    if (field.type === 'asset-selection') {
      fields.appendChild(
        createAssetSelectionEditor(
          field,
          existingForm?.form_data || {},
          existingForm
        )
      );
      return;
    }
    if (field.legacyTimeRecordColumn) return;
    if (field.afterConfirmation) {
      deferredFields.push(field);
      return;
    }
    const label = document.createElement('label');
    if (field.name === 'confirmation') return;
    if (field.type === 'checkbox') {
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.className = 'acknowledgment-checkbox';
      input.name = field.name;
      input.required = Boolean(field.required);
      input.checked = Boolean(
        existingForm && existingForm.form_data[field.name]
      );
      const text = document.createElement('span');
      text.textContent = field.label;
      label.className = 'form-acknowledgment';
      label.append(input, text);
      fields.appendChild(label);
      return;
    }
    const input = document.createElement(
      field.type === 'textarea' ? 'textarea' : 'input'
    );
    if (field.type === 'textarea') {
      label.classList.add('form-narrative-field');
      input.rows = 3;
    }
    if (field.placeholder) input.placeholder = field.placeholder;
    if (field.explanation) input.dataset.explanation = 'true';
    if (field.type !== 'textarea') input.type = field.type;
    input.name = field.name;
    label.textContent = field.label;
    label.appendChild(input);
    if (template.key === 'nexus-no-in-out' && field.name === 'reason')
      correctionReason = label;
    else fields.appendChild(label);
    input.required = Boolean(field.required);
    if (field.maxLength) input.maxLength = field.maxLength;
    if (field.min !== undefined) input.min = String(field.min);
    if (field.max !== undefined) input.max = String(field.max);
    if (field.step !== undefined) input.step = String(field.step);
    if (field.readOnly) input.readOnly = true;
    if (field.name === 'reportsTo') {
      input.value =
        existingForm?.form_data?.reportsTo ??
        assignedFormReviewer?.full_name ??
        '';
      input.readOnly = true;
    } else if (existingForm) {
      input.value =
        existingForm.form_data[field.name] === undefined
          ? ''
          : String(existingForm.form_data[field.name]);
    } else if (field.defaultToday && field.type === 'date') {
      input.value = DateUtils.manilaDate();
    } else if (
      Object.prototype.hasOwnProperty.call(
        employeeProfile,
        field.name === 'employeeNo' ? 'emp_no' : field.name
      )
    ) {
      input.value =
        field.name === 'employeeNo'
          ? AppUI.employeeId(employeeProfile.emp_no)
          : employeeProfile[field.name] || '';
    } else if (field.name === 'name') {
      input.value = session.full_name || session.email;
    }
    applyApplicantIdentity(input, field.name);
  });
  confirmation.className = 'form-acknowledgment';
  confirmationInput.type = 'checkbox';
  confirmationInput.className = 'acknowledgment-checkbox';
  confirmationInput.required = true;
  fields.appendChild(confirmation);
  if (correctionReason) fields.appendChild(correctionReason);
  deferredFields.forEach((field) => {
    const label = document.createElement('label');
    label.className = 'form-acknowledgment';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.className = 'acknowledgment-checkbox';
    input.name = field.name;
    input.required = Boolean(field.required);
    input.checked = Boolean(existingForm?.form_data?.[field.name]);
    const text = document.createElement('span');
    text.textContent = field.label;
    label.append(input, text);
    fields.appendChild(label);
  });
  setupOvertimeHours(form, template);
  $('user-template-submit').textContent = existingForm ? 'Save' : 'Submit';
  $('user-template-dialog').showModal();
  form
    .querySelectorAll('[data-time-records]')
    .forEach((editor) => editor.checkAssetTagsNow?.());
  loadDialogSignature(templateSignaturePad, $('user-template-dialog'));
}

function setOtherLeaveVisibility() {
  const isOther = $('leave-form').elements.leaveType.value === 'Others';
  const input = $('leave-form').elements.otherLeaveType;
  input.disabled = !isOther;
  input.required = isOther;
  if (!isOther) input.value = '';
}

function updateLeaveDurationTotal() {
  const periods = [...$('leave-duration-rows').children].map((row) =>
    Number(row.querySelector('[data-duration-field="days"]').value)
  );
  $('leave-total-days').value = periods.reduce(
    (sum, days) => sum + (Number.isFinite(days) ? days : 0),
    0
  );
}

function readLeavePeriods() {
  return [...$('leave-duration-rows').children].map((row) => {
    const value = (name) =>
      row.querySelector(`[data-duration-field="${name}"]`).value;
    const yearAllocation = Object.fromEntries(
      [...row.querySelectorAll('[data-leave-year]')].map((input) => [
        input.dataset.leaveYear,
        input.value
      ])
    );
    return {
      dateFrom: value('dateFrom'),
      dateTo: value('dateTo'),
      days: value('days'),
      yearAllocation: Object.keys(yearAllocation).length ? yearAllocation : null
    };
  });
}

function updateLeaveAllocation() {
  const form = $('leave-form');
  const isPaidAllowance =
    form.elements.payType.value === 'WITH_PAY' &&
    [
      'Vacation Leave (VL)',
      'Sick Leave (SL)',
      'SIL (Service Incentive Leave)',
      'Emergency Leave',
      'Maternity/Paternity Leave',
      'Others'
    ].includes(form.elements.leaveType.value);
  [...$('leave-duration-rows').children].forEach((row) => {
    const oldAllocation = Object.fromEntries(
      [...row.querySelectorAll('[data-leave-year]')].map((input) => [
        input.dataset.leaveYear,
        input.value
      ])
    );
    row._yearAllocation = Object.keys(oldAllocation).length
      ? oldAllocation
      : row._yearAllocation || {};
    row.querySelector('.leave-period-allocation').replaceChildren();
    if (!isPaidAllowance) return;
    const start = row.querySelector('[data-duration-field="dateFrom"]').value;
    const end = row.querySelector('[data-duration-field="dateTo"]').value;
    const first = Number(start.slice(0, 4));
    const last = Number(end.slice(0, 4));
    if (!first || !last || last !== first + 1) return;
    [first, last].forEach((year) => {
      const label = document.createElement('label');
      label.textContent = `Leave Days In ${year}`;
      const input = document.createElement('input');
      input.type = 'number';
      input.min = '0';
      input.step = '0.5';
      input.required = true;
      input.dataset.leaveYear = String(year);
      input.value = row._yearAllocation[year] || '';
      label.appendChild(input);
      row.querySelector('.leave-period-allocation').appendChild(label);
    });
  });
}

function addLeaveDurationRow(period = {}) {
  const rows = $('leave-duration-rows');
  if (rows.children.length >= 100) return;
  const row = document.createElement('div');
  row.className = 'leave-duration-row';
  row._yearAllocation = period.yearAllocation || {};
  [
    ['dateFrom', 'From', 'date'],
    ['dateTo', 'To', 'date'],
    ['days', 'No. Of Days', 'number']
  ].forEach(([name, caption, type]) => {
    const label = document.createElement('label');
    label.append(document.createTextNode(caption));
    const input = document.createElement('input');
    input.type = type;
    input.required = true;
    input.dataset.durationField = name;
    if (name === 'days') {
      input.min = '0.5';
      input.max = '365';
      input.step = '0.5';
    }
    input.value = period[name] ?? '';
    label.appendChild(input);
    row.appendChild(label);
  });
  const allocation = document.createElement('div');
  allocation.className = 'leave-period-allocation';
  row.appendChild(allocation);
  rows.appendChild(row);
  row.querySelectorAll('[data-duration-field]').forEach((input) => {
    input.addEventListener('input', updateLeaveDurationTotal);
    input.addEventListener('change', () => {
      updateLeaveDurationTotal();
      updateLeaveAllocation();
      if (
        input.dataset.durationField === 'dateFrom' &&
        rows.firstElementChild === row
      )
        refreshLeaveBalances(false);
    });
  });
  updateLeaveDurationTotal();
  updateLeaveAllocation();
  $('leave-add-duration').disabled = rows.children.length >= 100;
  $('leave-delete-duration').disabled = rows.children.length <= 1;
}

async function deleteLeaveDurationRow() {
  const rows = $('leave-duration-rows');
  const row = rows.lastElementChild;
  if (!row || rows.children.length <= 1) return;
  const populated = [...row.querySelectorAll('[data-duration-field]')].some(
    (input) => input.value
  );
  const button = $('leave-delete-duration');
  button.disabled = true;
  try {
    if (
      populated &&
      !(await window.appConfirm('Delete the last row and its entered values?', {
        title: 'Delete form row',
        confirmText: 'Delete',
        danger: true
      }))
    )
      return;
    row.remove();
    window.AppOutsideDismiss.markDirty($('leave-form-dialog'));
  } finally {
    button.disabled = rows.children.length <= 1;
    $('leave-add-duration').disabled = rows.children.length >= 100;
    updateLeaveDurationTotal();
    updateLeaveAllocation();
  }
}

async function refreshLeaveBalances(selectPay = false) {
  const form = $('leave-form');
  const firstPeriod = $('leave-duration-rows').firstElementChild;
  const dateFrom = firstPeriod?.querySelector(
    '[data-duration-field="dateFrom"]'
  )?.value;
  const year =
    Number(dateFrom?.slice(0, 4)) || Number(DateUtils.manilaDate().slice(0, 4));
  const request = ++leaveBalanceRequest;
  const payChangeVersion = leavePayChangeVersion;
  const balanceStatus = $('leave-available-balances');
  $('leave-balance-summary').textContent = 'Loading leave balances…';
  balanceStatus.hidden = false;
  try {
    const balances = await api('getMyLeaveBalances', year);
    if (request !== leaveBalanceRequest) return;
    const balanceType = {
      'Sick Leave (SL)': 'SL',
      'Vacation Leave (VL)': 'VL',
      'SIL (Service Incentive Leave)': 'SIL',
      'Emergency Leave': 'EMERGENCY',
      'Maternity/Paternity Leave': 'MATERNITY_PATERNITY',
      Others: 'OTHER',
      Offset: 'OFFSET'
    };
    const selectedBalance =
      balances.balances?.[balanceType[form.elements.leaveType.value]];
    const showBalance = Boolean(
      selectedBalance?.eligible &&
      (form.elements.leaveType.value !== 'Offset' ||
        selectedBalance.available > 0)
    );
    $('leave-balance-summary').textContent = showBalance
      ? `${selectedBalance.available} days left · ${year}`
      : '';
    $('leave-available-balances').hidden = !showBalance;
    if (selectPay && payChangeVersion === leavePayChangeVersion) {
      const available = selectedBalance ? selectedBalance.available : null;
      form.elements.payType.value =
        available === null || (selectedBalance.eligible && available > 0)
          ? 'WITH_PAY'
          : 'WITHOUT_PAY';
      updateLeaveAllocation();
    }
  } catch (error) {
    if (request === leaveBalanceRequest) {
      $('leave-balance-summary').textContent = '';
      balanceStatus.hidden = true;
      showErr(error.message || String(error));
    }
  }
}

function openLeaveForm(existingForm = null) {
  const form = $('leave-form');
  form.reset();
  $('leave-duration-rows').replaceChildren();
  formBeingEdited = existingForm;
  form.elements.name.value =
    employeeProfile.name || session.full_name || session.email;
  form.elements.employeeNo.value = AppUI.employeeId(employeeProfile.emp_no);
  form.elements.position.value = employeeProfile.position || '';
  form.elements.department.value = employeeProfile.department || '';
  $('leave-form-title').textContent = existingForm
    ? 'Edit Leave Application'
    : 'Leave Application';
  $('leave-form-submit').textContent = existingForm ? 'Save' : 'Submit';
  $('leave-form').elements.otherLeaveType.required = false;
  if (existingForm) {
    const data = existingForm.form_data;
    [
      'name',
      'employeeNo',
      'position',
      'department',
      'leaveType',
      'otherLeaveType',
      'reason'
    ].forEach((name) => {
      form.elements[name].value = data[name] === undefined ? '' : data[name];
    });
    leavePeriods(data).forEach(addLeaveDurationRow);
    form.querySelectorAll('[name="payType"]').forEach((option) => {
      option.checked = option.value === data.payType;
    });
  } else {
    addLeaveDurationRow();
    if (
      String(employeeProfile.rank || '')
        .toLowerCase()
        .replace(/&/g, 'and')
        .replace(/[-_]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim() === 'rank and file'
    )
      form.elements.leaveType.value = 'SIL (Service Incentive Leave)';
  }
  ['name', 'employeeNo', 'position', 'department'].forEach((name) => {
    form.elements[name].readOnly = true;
  });
  if (!existingForm) form.elements.payType.value = 'WITH_PAY';
  setOtherLeaveVisibility();
  updateLeaveAllocation();
  updateLeaveDurationTotal();
  refreshLeaveBalances(!existingForm);
  $('leave-form-dialog').showModal();
  loadDialogSignature(leaveSignaturePad, $('leave-form-dialog'));
}

async function submitLeaveRequest(event) {
  event.preventDefault();
  const form = $('leave-form');
  if (pendingFormSubmissions.has(form)) return;
  pendingFormSubmissions.add(form);
  const submit = form.querySelector('button[type="submit"]');
  const wasDisabled = submit.disabled;
  try {
    if (!form.reportValidity()) return;
    if (!FormValidation.hasSufficientExplanation(form.elements.reason.value)) {
      showErr('Insufficient explanation.');
      form.elements.reason.focus();
      return;
    }
    if (!leaveSignaturePad.hasSignature()) {
      showErr('Add your signature before submitting.');
      return;
    }
    const editing = formBeingEdited;
    submit.disabled = true;
    if (
      !(await confirmFormSubmission(Boolean(editing))) ||
      editing !== formBeingEdited ||
      !$('leave-form-dialog').open
    )
      return;

    const values = new FormData(form);
    const formData = {
      name: values.get('name'),
      employeeNo: values.get('employeeNo'),
      position: values.get('position'),
      department: values.get('department'),
      leaveType: values.get('leaveType'),
      otherLeaveType: values.get('otherLeaveType'),
      periods: readLeavePeriods(),
      reason: values.get('reason'),
      payType: values.get('payType'),
      signature: leaveSignaturePad.toDataURL()
    };
    if (editing) {
      await api('updateMyForm', editing.id, editing.template_key, formData);
    } else {
      await api('submitLeaveForm', formData);
    }
    $('leave-form-dialog').close();
    const wasEdited = Boolean(editing);
    formBeingEdited = null;
    if (wasEdited) await loadMyForms();
    else go(FORM_NAV.find(([id]) => id === 'user-dashboard'));
    AppFeedback.success(
      wasEdited ? 'Changes saved successfully.' : 'Submitted successfully.'
    );
  } catch (error) {
    showErr(error.message || String(error));
  } finally {
    submit.disabled = wasDisabled;
    pendingFormSubmissions.delete(form);
  }
}

async function printSavedLeaveForm(form) {
  await printLeaveForm(form.form_data, {
    controlNo: form.control_no,
    submittedAt: form.submitted_at,
    status: form.status,
    headSignature: form.head_signature,
    headSignedBy: form.head_signed_by,
    headSignedByName: form.head_signed_by_name,
    applicantName: form.applicant_name,
    reviewedBy: form.reviewed_by,
    hrSignature: form.hr_signature,
    reviewedByName: form.reviewed_by_name,
    reviewedByRole: form.reviewed_by_role,
    reviewedAt: form.reviewed_at,
    reviewStage: form.review_stage,
    submitterRole: form.submitter_role || session.role,
    reviewNotes: form.review_notes,
    workflowPolicy: FormStatus.workflowPolicy(form)
  });
}

function buildGenericFormSheet(formData, metadata, template) {
  const sheet = document.createElement('article');
  sheet.className = 'leave-sheet';
  const heading = document.createElement('header');
  heading.className = 'leave-sheet-heading';
  const title = document.createElement('h1');
  title.textContent = template.title.toUpperCase();
  heading.appendChild(title);
  sheet.appendChild(heading);

  const control = document.createElement('div');
  control.className = 'leave-sheet-topline';
  control.textContent = `SERIAL NUMBER: ${metadata.controlNo || ''}    DATE FILED: ${userDate(metadata.submittedAt)}`;
  sheet.appendChild(control);

  const fields = document.createElement('div');
  fields.className = 'leave-sheet-grid leave-sheet-form-fields';
  let timeRecordField = template.fields.find((field) =>
    ['time-records', 'asset-selection'].includes(field.type)
  );
  if (
    template.key === 'nexus-accountability' &&
    timeRecordField &&
    (Object.hasOwn(formData, 'dateReturned') ||
      (Array.isArray(formData.propertyRecords)
        ? formData.propertyRecords
        : []
      ).some((record) => Object.hasOwn(record || {}, 'dateReturned')))
  )
    timeRecordField = {
      ...timeRecordField,
      columns: [
        ...timeRecordField.columns,
        { name: 'dateReturned', label: 'Date Returned', type: 'date' }
      ]
    };

  const acknowledgmentFields =
    {
      'authority-to-deduct': ['employeeAcknowledgment'],
      'nexus-accountability': ['propertyAcknowledgment'],
      'nexus-returns': ['confirmation', 'undamagedAcknowledgment']
    }[template.key] || [];
  const timeRecordIndex = template.fields.findIndex((field) =>
    ['time-records', 'asset-selection'].includes(field.type)
  );
  const afterRecordsAcknowledgments = [];
  const fieldItems = [
    {
      name: 'name',
      type: 'text',
      label: 'NAME',
      value: formData.name || session.full_name || session.email,
      className: 'wide'
    }
  ];
  template.fields.forEach((field, fieldIndex) => {
    if (field.name === 'name') return;
    if (
      ['time-records', 'asset-selection'].includes(field.type) ||
      field.legacyTimeRecordColumn
    )
      return;
    if (field.name === 'reportsTo' && !formData.reportsTo) return;
    const value =
      field.type === 'checkbox'
        ? formData[field.name]
          ? 'Acknowledged'
          : 'Not acknowledged'
        : template.key === 'ot-slip' && field.name === 'overtimeHours'
          ? formatOvertimeHours(formData[field.name])
          : DateUtils.formatField(formData[field.name], field.type);
    const item = {
      name: field.name,
      type: field.type,
      label: field.label,
      value,
      className: field.type === 'textarea' ? 'wide' : '',
      acknowledgment: acknowledgmentFields.includes(field.name)
    };
    if (
      item.acknowledgment &&
      timeRecordIndex >= 0 &&
      fieldIndex > timeRecordIndex
    )
      afterRecordsAcknowledgments.push(item);
    else fieldItems.push(item);
  });
  if (template.key === 'nexus-no-in-out' && formData.witnessName)
    fieldItems.push({
      name: 'witnessName',
      type: 'text',
      label: 'WITNESS NAME',
      value: formData.witnessName
    });

  const rows = [];
  for (let index = 0; index < fieldItems.length;) {
    const item = fieldItems[index];
    if (item.className) {
      rows.push([item]);
      index++;
      continue;
    }
    if (item.acknowledgment) {
      const previousRow = rows[rows.length - 1];
      if (
        template.key === 'authority-to-deduct' &&
        previousRow?.length === 1 &&
        previousRow[0].name === 'amount'
      )
        previousRow.push(item);
      else if (
        template.key === 'nexus-returns' &&
        fieldItems[index + 1]?.acknowledgment
      ) {
        rows.push(fieldItems.slice(index, index + 2));
        index += 2;
        continue;
      } else rows.push([item]);
      index++;
      continue;
    }
    let end = index;
    while (
      end < fieldItems.length &&
      !fieldItems[end].className &&
      !fieldItems[end].acknowledgment &&
      end - index < 4
    )
      end++;
    rows.push(fieldItems.slice(index, end));
    index = end;
  }
  rows.forEach((row) => appendFormSheetRow(fields, row));
  sheet.appendChild(fields);
  if (timeRecordField)
    appendTimeRecordsToSheet(
      sheet,
      getTimeRecordRows(formData, timeRecordField),
      timeRecordField
    );
  if (afterRecordsAcknowledgments.length) {
    const acknowledgments = document.createElement('div');
    acknowledgments.className =
      'leave-sheet-grid leave-sheet-form-fields leave-sheet-acknowledgments';
    appendFormSheetRow(acknowledgments, afterRecordsAcknowledgments);
    sheet.appendChild(acknowledgments);
  }

  const status = document.createElement('p');
  status.className = 'leave-sheet-status';
  status.textContent = `Status: ${FormStatus.formatFormStatus(metadata.status, metadata.reviewStage, metadata.submitterRole, metadata.workflowPolicy)}`;
  sheet.appendChild(status);

  const signatures = document.createElement('div');
  signatures.className = 'leave-sheet-signatures';
  appendSignatureFields(signatures, formData, metadata, template);
  sheet.appendChild(signatures);

  if (metadata.status === 'REJECTED' && metadata.reviewNotes) {
    const reason = document.createElement('section');
    reason.className = 'leave-sheet-hr';
    const reasonTitle = document.createElement('h2');
    reasonTitle.textContent = 'REJECTION REASON';
    reason.append(reasonTitle);
    const value = document.createElement('p');
    value.textContent = metadata.reviewNotes;
    reason.appendChild(value);
    sheet.appendChild(reason);
  }
  return sheet;
}

function appendTimeRecordsToSheet(sheet, records, field) {
  const columns = field.columns.filter(
    (column) =>
      field.name !== 'propertyRecords' ||
      field.type !== 'time-records' ||
      column.name !== 'quantity' ||
      records.some((record) => Number(record.quantity) > 1)
  );
  const heading = document.createElement('h2');
  heading.textContent = field.label.toUpperCase();
  const scroll = document.createElement('div');
  scroll.className = 'time-record-print-scroll';
  const table = document.createElement('table');
  table.className = 'time-record-print-table';
  if (field.showRowNumber && field.type === 'time-records')
    table.classList.add('property-accountability-print-table');
  const thead = document.createElement('thead');
  const header = document.createElement('tr');
  columns.forEach((column) => {
    const cell = document.createElement('th');
    cell.textContent = column.label.toUpperCase();
    header.appendChild(cell);
  });
  if (field.showRowNumber) {
    const cell = document.createElement('th');
    cell.textContent = '#';
    header.insertBefore(cell, header.firstChild);
  }
  thead.appendChild(header);
  const tbody = document.createElement('tbody');
  records.forEach((record, index) => {
    const row = document.createElement('tr');
    if (field.showRowNumber) {
      const cell = document.createElement('td');
      cell.textContent = String(index + 1);
      row.appendChild(cell);
    }
    columns.forEach((column) => {
      const cell = document.createElement('td');
      cell.textContent =
        DateUtils.formatField(record[column.name], column.type) || '';
      row.appendChild(cell);
    });
    tbody.appendChild(row);
  });
  table.append(thead, tbody);
  scroll.appendChild(table);
  sheet.append(heading, scroll);
}

async function printSavedForm(form) {
  if (form.template_key === 'leave-2026') {
    await printSavedLeaveForm(form);
    return;
  }
  const template = formTemplate(form.template_key);
  const root = $('leave-print-root');
  root.replaceChildren(
    buildGenericFormSheet(
      form.form_data,
      {
        controlNo: form.control_no,
        submittedAt: form.submitted_at,
        status: form.status,
        headSignature: form.head_signature,
        headSignedBy: form.head_signed_by,
        headSignedByName: form.head_signed_by_name,
        applicantName: form.applicant_name,
        reviewedBy: form.reviewed_by,
        hrSignature: form.hr_signature,
        reviewedByName: form.reviewed_by_name,
        reviewedByRole: form.reviewed_by_role,
        reviewedAt: form.reviewed_at,
        reviewStage: form.review_stage,
        submitterRole: form.submitter_role || session.role,
        reviewNotes: form.status === 'REJECTED' ? form.review_notes : '',
        workflowPolicy: FormStatus.workflowPolicy(form)
      },
      template
    )
  );
  await centerSignatureImages(root);
  openPrintDialog();
}

async function printLeaveForm(data, metadata) {
  const root = $('leave-print-root');
  root.replaceChildren(buildLeaveSheet(data, metadata));
  await centerSignatureImages(root);
  openPrintDialog();
}

function openPrintDialog() {
  const cleanup = () => document.body.classList.remove('printing-leave-form');
  window.addEventListener('afterprint', cleanup, { once: true });
  document.body.classList.add('printing-leave-form');
  try {
    window.print();
  } catch (error) {
    cleanup();
    showErr(
      `The form was saved, but the print dialog could not be opened. ${error.message || String(error)}`
    );
  }
}

function reviewRow(form) {
  const row = document.createElement('tr');
  const reviewReason = userCell(
    form.status === 'REJECTED' ? form.review_notes || '-' : '-'
  );
  reviewReason.className = 'review-reason-cell';
  row.append(
    userCell(form.control_no),
    userCell(formTemplate(form.template_key).title),
    userCell(form.applicant_name || form.user_email),
    userCell(userDate(form.submitted_at)),
    userCell(reviewStatusText(form)),
    reviewReason
  );
  const actions = document.createElement('td');
  actions.className = 'form-review-actions';
  const section = document.createElement('section');
  section.className = 'form-review-action-section form-review-row-section';
  const controls = document.createElement('div');
  controls.className = 'form-review-controls';
  const details = document.createElement('div');
  details.className = 'form-review-details';
  const view = document.createElement('button');
  view.type = 'button';
  view.className = 'ghost';
  view.textContent = 'View';
  view.setAttribute('aria-label', `View form ${form.control_no}`);
  view.onclick = () => showFormContents(form, true);
  controls.appendChild(view);
  section.append(controls, details);
  const activeTemplate = formTemplate(form.template_key);
  const isHead = FormStatus.usesAssignedReviewStage(form, activeTemplate);
  const requiresTask =
    session.role === 'HR' || (session.role === 'ADMIN' && !isHead);
  if (requiresTask && form.task) {
    const ownership = TaskUI.render(
      form.task,
      () => loadFormsForReview(),
      true,
      true
    );
    const taskActions = ownership.querySelector('.actions');
    controls.append(...taskActions.children);
    taskActions.remove();
    details.appendChild(ownership);
  }
  const reviewDetails = [];
  if (form.head_signed_by && form.head_signed_at) {
    reviewDetails.push(
      `Signed and forwarded by ${form.head_signed_by_name || form.head_signed_by} \u00b7 ${userDate(form.head_signed_at)}`
    );
  }
  if (!form.review_context || !form.review_outcome) {
    const reviewerAction =
      form.status === 'APPROVED'
        ? `Approved by ${form.reviewed_by_role === 'ADMIN' ? 'Admin' : 'HR'}: ${form.reviewed_by_name || 'HR/Admin'}`
        : form.status === 'REJECTED'
          ? `Rejected by ${form.reviewed_by_role === 'OFFICER' ? 'Officer' : form.reviewed_by_role === 'HEAD' ? 'Head' : form.reviewed_by_role === 'ADMIN' ? 'Admin' : 'HR'}: ${form.reviewed_by_name || 'reviewer'}`
          : form.reviewed_by_name;
    reviewDetails.push(
      [reviewerAction, userDate(form.reviewed_at)]
        .filter(Boolean)
        .join(' \u00b7 ')
    );
  } else if (
    form.review_context === 'HEAD' &&
    form.review_outcome === 'PENDING' &&
    form.status !== 'PENDING'
  ) {
    reviewDetails.push(
      `Saved form status: ${FormStatus.titleCase(form.status)} \u00b7 ${form.reviewed_by_name || 'reviewer'} \u00b7 ${userDate(form.reviewed_at)}`
    );
  } else if (form.status === 'APPROVED' || form.status === 'REJECTED') {
    const isHrOutcome =
      form.review_context === 'HR' || form.review_outcome === 'APPROVED';
    const decisionLabel =
      form.status === 'APPROVED'
        ? isHrOutcome
          ? 'HR Approved'
          : 'Approved'
        : isHrOutcome
          ? 'HR Rejected'
          : 'Rejected';
    reviewDetails.push(
      `${decisionLabel} by ${form.reviewed_by_name || 'reviewer'} \u00b7 ${userDate(form.reviewed_at)}`
    );
  } else if (!reviewDetails.length && form.reviewed_by_name) {
    reviewDetails.push(form.reviewed_by_name);
  }
  if (reviewDetails.length) {
    const summary = document.createElement('span');
    summary.textContent = reviewDetails.join(' \u00b7 ');
    details.appendChild(summary);
  }
  actions.appendChild(section);
  row.appendChild(actions);
  return row;
}

function isOwnSubmittedForm(form) {
  return (
    String(form.user_email || '')
      .trim()
      .toLowerCase() ===
    String(session.email || '')
      .trim()
      .toLowerCase()
  );
}

function canMarkApprovedOvertime(form, review) {
  return Boolean(
    review &&
    session.role === 'HR' &&
    session.perms.includes('forms.review') &&
    !isOwnSubmittedForm(form) &&
    form.template_key === 'ot-slip' &&
    form.status === 'APPROVED' &&
    form.review_stage === 'HR' &&
    ['UNMARKED', 'WITHIN_CUTOFF', 'MISSED_CUTOFF'].includes(
      form.payroll_cutoff_state
    )
  );
}

function addOvertimeCutoffEditor(actions, form) {
  const editor = document.createElement('div');
  editor.className = 'form-cutoff-editor';
  const label = document.createElement('label');
  const labelText = document.createElement('span');
  labelText.textContent = 'Cutoff';
  const select = document.createElement('select');
  select.setAttribute('aria-label', `Cutoff mark for form ${form.control_no}`);
  if (form.payroll_cutoff_state === 'UNMARKED') {
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = 'Not marked';
    placeholder.disabled = true;
    select.appendChild(placeholder);
  }
  [
    ['WITHIN_CUTOFF', 'Within cutoff'],
    ['MISSED_CUTOFF', 'Did not reach cutoff']
  ].forEach(([value, text]) => {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = text;
    select.appendChild(option);
  });
  select.value =
    form.payroll_cutoff_state === 'UNMARKED' ? '' : form.payroll_cutoff_state;
  label.append(labelText, select);
  const save = document.createElement('button');
  save.type = 'button';
  save.className = 'ghost';
  save.textContent = 'Save';
  save.disabled = true;
  select.onchange = () => {
    save.disabled =
      !['WITHIN_CUTOFF', 'MISSED_CUTOFF'].includes(select.value) ||
      select.value === form.payroll_cutoff_state;
  };
  save.onclick = guard(() => saveOvertimeCutoffMark(form, select, save));
  editor.append(label, save);
  actions.appendChild(editor);
}

async function reloadOvertimeCutoffEditor(form, owner, dialog) {
  await loadFormsForReview();
  if (session?.email !== owner || !dialog.open) return;
  const current = formsForReview.find(
    (item) => Number(item.id) === Number(form.id)
  );
  const actions = $('form-view-actions');
  if (current) {
    setFormViewReviewActions(current, true);
  } else {
    actions.replaceChildren();
    actions.hidden = true;
  }
}

async function saveOvertimeCutoffMark(form, select, save) {
  const owner = session.email;
  const dialog = $('leave-view-dialog');
  save.disabled = true;
  select.disabled = true;
  try {
    const result = await api(
      'setOvertimeCutoffMark',
      form.id,
      select.value,
      Number(form.payroll_cutoff_revision)
    );
    if (session?.email !== owner || !dialog.open) return;
    form.payroll_cutoff_state = result.payroll_cutoff_state;
    form.payroll_cutoff_revision = result.payroll_cutoff_revision;
    setFormViewReviewActions(form, true);
    try {
      await reloadOvertimeCutoffEditor(form, owner, dialog);
    } catch (error) {
      showErr(
        `The cutoff mark was saved, but the review list could not be refreshed. ${error.message || String(error)}`
      );
      return;
    }
    AppFeedback.success('Cutoff mark saved.');
  } catch (error) {
    if (error.status === 409) {
      try {
        await reloadOvertimeCutoffEditor(form, owner, dialog);
      } catch (_) {
        // Keep the server's stale-mark message if the list cannot reload.
      }
    }
    showErr(error.message || String(error));
  } finally {
    select.disabled = false;
    save.disabled =
      !['WITHIN_CUTOFF', 'MISSED_CUTOFF'].includes(select.value) ||
      select.value === form.payroll_cutoff_state;
  }
}

function setFormViewReviewActions(form, review) {
  const actions = $('form-view-actions');
  actions.replaceChildren();
  actions.hidden = true;
  if (!review || isOwnSubmittedForm(form)) return;
  if (canMarkApprovedOvertime(form, review)) {
    actions.hidden = false;
    addOvertimeCutoffEditor(actions, form);
    return;
  }
  if (form.status !== 'PENDING') return;
  const template = formTemplate(form.template_key);
  const isHead = FormStatus.usesAssignedReviewStage(form, template);
  const canReview = isHead
    ? FormStatus.canReviewHeadStage(session, form)
    : session.role === 'HR' && session.perms.includes('forms.review');
  const requiresTask =
    session.role === 'HR' || (session.role === 'ADMIN' && !isHead);
  if (!canReview || (requiresTask && !form.task?.isMine)) return;
  const policy = FormStatus.workflowPolicy(form);
  const signatureRequired = FormStatus.approvalSignatureRequired(
    template,
    isHead,
    form.submitter_role,
    session.role,
    policy
  );
  const owner = session.email;
  actions.hidden = false;
  ['APPROVED', 'REJECTED'].forEach((decision) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = decision === 'APPROVED' ? 'Approve' : 'Reject';
    if (decision === 'REJECTED') button.className = 'ghost';
    button.onclick = guard(async () => {
      button.disabled = true;
      try {
        if (
          !(await window.appConfirm('', {
            title:
              decision === 'APPROVED'
                ? 'APPROVE this request?'
                : 'REJECT this request?',
            confirmText: 'Yes',
            cancelText: 'No',
            confirmFirst: true,
            danger: decision === 'REJECTED',
            separateActions: true
          })) ||
          session?.email !== owner ||
          !$('leave-view-dialog').open
        )
          return;
        if (decision === 'REJECTED') {
          openFormRejection(form);
        } else if (!signatureRequired) {
          await approveWithoutReviewerSignature(form, button);
        } else if (isHead) {
          openHeadSignature(form);
        } else {
          openHrSignature(form);
        }
      } finally {
        button.disabled = false;
      }
    });
    actions.appendChild(button);
  });
}

async function approveWithoutReviewerSignature(form, button) {
  button.disabled = true;
  try {
    const result = await api(
      'reviewUserForm',
      form.id,
      'APPROVED',
      '',
      '',
      null,
      ...expectedFormReviewArgs(form)
    );
    $('leave-view-dialog').close();
    await loadFormsForReview();
    AppFeedback.success(
      result.status === 'PENDING'
        ? 'Forwarded successfully.'
        : 'Approved successfully.'
    );
  } catch (error) {
    showErr(error.message || String(error));
    button.disabled = false;
  }
}

async function setHrLeaveBalances(containerId, form) {
  const container = $(containerId);
  const visible =
    form.template_key === 'leave-2026' &&
    (form.review_stage === 'HR' ||
      (form.submitter_role === 'HR' && session.role === 'HR'));
  container.hidden = !visible;
  const data = form.form_data || {};
  container.querySelector('[name="vlBalance"]').value = '';
  container.querySelector('[name="slBalance"]').value = '';
  container.querySelector('[name="otherBalance"]').value = '';
  if (!visible) return;
  try {
    const balances = await api('getReviewLeaveBalances', form.id);
    container.querySelector('[name="vlBalance"]').value = balances.VL;
    container.querySelector('[name="slBalance"]').value = balances.SL;
    container.querySelector('[name="otherBalance"]').value = balances.OTHER;
  } catch (error) {
    showErr(error.message || String(error));
  }
}

let formToReject = null;

function expectedFormReviewArgs(form) {
  const policy = FormStatus.workflowPolicy(form);
  if (!['HR_ASSIGNED', 'HR_DIRECT'].includes(policy)) return [];
  return [
    {
      policy,
      stage: form.review_stage,
      revision: Number(form.review_revision || 1)
    }
  ];
}

function openHeadSignature(form) {
  formToSign = form;
  $('head-signature-control').textContent = `Serial Number ${form.control_no}`;
  $('head-signature-dialog').querySelector('h2').textContent =
    'Sign and forward form';
  $('head-signature-pad').previousElementSibling.textContent =
    FormStatus.workflowPolicy(form) === 'HR_ASSIGNED'
      ? 'Assigned reviewer signature'
      : FormStatus.workflowPolicy(form) === 'ADMIN_ASSIGNED'
        ? 'Reports To signature'
        : session.is_hr_head
          ? 'HR Approval'
          : session.role === 'OFFICER'
            ? 'Officer signature'
            : 'Head signature';
  $('head-signature-form').querySelector('[type="submit"]').textContent =
    'Approve';
  $('head-signature-dialog').showModal();
  loadDialogSignature(headSignaturePad, $('head-signature-dialog'));
}

async function signAndForwardForm(event) {
  event.preventDefault();
  const form = $('head-signature-form');
  if (pendingFormSubmissions.has(form)) return;
  if (!formToSign) return;
  if (!headSignaturePad.hasSignature()) {
    showErr('Add your signature before forwarding this form.');
    return;
  }
  const submit = $('head-signature-form').querySelector('[type="submit"]');
  pendingFormSubmissions.add(form);
  submit.disabled = true;
  try {
    await api(
      'reviewUserForm',
      formToSign.id,
      'APPROVED',
      '',
      headSignaturePad.toDataURL(),
      null,
      ...expectedFormReviewArgs(formToSign)
    );
    $('head-signature-dialog').close();
    $('leave-view-dialog').close();
    formToSign = null;
    AppFeedback.success('Forwarded successfully.');
    await loadFormsForReview();
  } catch (error) {
    showErr(error.message || String(error));
  } finally {
    submit.disabled = false;
    pendingFormSubmissions.delete(form);
  }
}

function openFormRejection(form) {
  formToReject = form;
  $('form-rejection-control').textContent = `Serial Number ${form.control_no}`;
  $('form-rejection-reason').value = '';
  setHrLeaveBalances('form-rejection-leave-balances', form);
  $('form-rejection-dialog').showModal();
  $('form-rejection-reason').focus();
}

async function rejectSelectedForm(event) {
  event.preventDefault();
  const form = $('form-rejection-form');
  if (pendingFormSubmissions.has(form)) return;
  if (!formToReject) return;
  const reason = $('form-rejection-reason').value.trim();
  if (!reason) {
    showErr('Enter a reason for rejection.');
    return;
  }

  const submit = $('form-rejection-form').querySelector('[type="submit"]');
  pendingFormSubmissions.add(form);
  submit.disabled = true;
  try {
    await api(
      'reviewUserForm',
      formToReject.id,
      'REJECTED',
      reason,
      '',
      null,
      ...expectedFormReviewArgs(formToReject)
    );
    $('form-rejection-dialog').close();
    $('leave-view-dialog').close();
    formToReject = null;
    await loadFormsForReview();
    AppFeedback.success('Rejected successfully.');
  } catch (error) {
    showErr(error.message || String(error));
  } finally {
    submit.disabled = false;
    pendingFormSubmissions.delete(form);
  }
}

function cancelHrSignatureLoad() {
  signatureLoadCancels.get(hrSignaturePad)?.();
  signatureLoadCancels.delete(hrSignaturePad);
  hrSignaturePad.clear();
}

function resetHrOvertimeCutoff() {
  cancelHrSignatureLoad();
  hrApprovalDraft = null;
  $('hr-overtime-cutoff-step').hidden = true;
  $('hr-signature-step').hidden = true;
  $('hr-signature-title').textContent = 'Sign And Approve Form';
  $('hr-overtime-cutoff').value = '';
  $('hr-overtime-cutoff').required = false;
  $('hr-overtime-cutoff-next').disabled = true;
  $('hr-overtime-cutoff-back').hidden = true;
  $('hr-signature-submit').disabled = false;
}

function currentHrApprovalDraft() {
  if (!hrApprovalDraft || !formToApprove) return null;
  const sameForm = Number(formToApprove.id) === hrApprovalDraft.formId;
  const sameActor =
    String(session?.email || '')
      .trim()
      .toLowerCase() === hrApprovalDraft.actorEmail &&
    session.role === hrApprovalDraft.actorRole &&
    session.perms?.includes('forms.review');
  if (sameForm && sameActor) return hrApprovalDraft;
  if ($('hr-signature-dialog').open) $('hr-signature-dialog').close();
  return null;
}

function showHrCutoffStep() {
  const draft = currentHrApprovalDraft();
  if (!draft?.requiresCutoff) return;
  cancelHrSignatureLoad();
  draft.step = 'cutoff';
  $('hr-signature-title').textContent = 'Overtime cutoff';
  $('hr-overtime-cutoff-step').hidden = false;
  $('hr-signature-step').hidden = true;
  $('hr-overtime-cutoff').required = true;
  $('hr-overtime-cutoff').value = draft.cutoffChoice || '';
  $('hr-overtime-cutoff-next').disabled = ![
    'WITHIN_CUTOFF',
    'MISSED_CUTOFF',
    'NOT_MARKED'
  ].includes($('hr-overtime-cutoff').value);
  $('hr-overtime-cutoff-back').hidden = true;
  $('hr-overtime-cutoff').focus();
}

function showHrSignatureStep() {
  const draft = currentHrApprovalDraft();
  if (!draft) return;
  draft.step = 'signature';
  $('hr-signature-title').textContent = 'Sign And Approve Form';
  $('hr-overtime-cutoff-step').hidden = true;
  $('hr-signature-step').hidden = false;
  $('hr-overtime-cutoff').required = false;
  $('hr-overtime-cutoff-back').hidden = !draft.requiresCutoff;
  loadDialogSignature(hrSignaturePad, $('hr-signature-dialog'));
  $('hr-signature-pad').focus();
}

function advanceHrCutoffStep() {
  const draft = currentHrApprovalDraft();
  if (!draft?.requiresCutoff || draft.step !== 'cutoff') return;
  const choice = $('hr-overtime-cutoff').value;
  if (!['WITHIN_CUTOFF', 'MISSED_CUTOFF', 'NOT_MARKED'].includes(choice)) {
    $('hr-overtime-cutoff').reportValidity();
    $('hr-overtime-cutoff').focus();
    return;
  }
  draft.cutoffChoice = choice;
  showHrSignatureStep();
}

function openHrSignature(form) {
  resetHrOvertimeCutoff();
  formToApprove = form;
  const requiresCutoff =
    session.role === 'HR' &&
    session.perms.includes('forms.review') &&
    !isOwnSubmittedForm(form) &&
    form.template_key === 'ot-slip' &&
    form.status === 'PENDING' &&
    form.review_stage === 'HR' &&
    form.payroll_cutoff_state === 'UNMARKED';
  hrApprovalDraft = {
    formId: Number(form.id),
    actorEmail: String(session.email || '')
      .trim()
      .toLowerCase(),
    actorRole: session.role,
    requiresCutoff,
    step: requiresCutoff ? 'cutoff' : 'signature',
    cutoffChoice: null
  };
  $('hr-signature-control').textContent = `Serial Number ${form.control_no}`;
  setHrLeaveBalances('hr-leave-balances', form);
  $('hr-signature-dialog').showModal();
  if (requiresCutoff) showHrCutoffStep();
  else showHrSignatureStep();
}

$('hr-overtime-cutoff').addEventListener('change', () => {
  const draft = currentHrApprovalDraft();
  if (!draft?.requiresCutoff || draft.step !== 'cutoff') return;
  $('hr-overtime-cutoff-next').disabled = ![
    'WITHIN_CUTOFF',
    'MISSED_CUTOFF',
    'NOT_MARKED'
  ].includes($('hr-overtime-cutoff').value);
});
$('hr-overtime-cutoff-next').onclick = advanceHrCutoffStep;
$('hr-overtime-cutoff-back').onclick = showHrCutoffStep;

$('hr-signature-dialog').addEventListener('close', () => {
  resetHrOvertimeCutoff();
  formToApprove = null;
});

async function signAndApproveForm(event) {
  event.preventDefault();
  const form = $('hr-signature-form');
  if (pendingFormSubmissions.has(form)) return;
  const draft = currentHrApprovalDraft();
  if (!formToApprove || !draft) return;
  if (draft.requiresCutoff && draft.step === 'cutoff') {
    advanceHrCutoffStep();
    return;
  }
  if (draft.step !== 'signature') return;
  if (
    draft.requiresCutoff &&
    !['WITHIN_CUTOFF', 'MISSED_CUTOFF', 'NOT_MARKED'].includes(
      draft.cutoffChoice
    )
  )
    return;
  const approvingForm = formToApprove;
  if (!hrSignaturePad.hasSignature()) {
    showErr('Add your signature before approving this form.');
    return;
  }
  const submit = $('hr-signature-submit');
  const cutoffMark =
    draft.requiresCutoff && draft.cutoffChoice !== 'NOT_MARKED'
      ? draft.cutoffChoice
      : null;
  const [expectedReview = null] = expectedFormReviewArgs(approvingForm);
  pendingFormSubmissions.add(form);
  submit.disabled = true;
  try {
    await api(
      'reviewUserForm',
      approvingForm.id,
      'APPROVED',
      '',
      hrSignaturePad.toDataURL(),
      null,
      expectedReview,
      cutoffMark
    );
    $('hr-signature-dialog').close();
    $('leave-view-dialog').close();
    await loadFormsForReview();
    AppFeedback.success('Approved successfully.');
  } catch (error) {
    showErr(error.message || String(error));
  } finally {
    submit.disabled = false;
    pendingFormSubmissions.delete(form);
  }
}

async function loadFormsForReview(scope = activeReviewScope) {
  const request = ++reviewLoadVersion;
  const owner = session.email;
  activeReviewScope = 'ALL';
  const dateFromInput = $('uf_review_date_from');
  const dateToInput = $('uf_review_date_to');
  for (const input of [dateFromInput, dateToInput]) {
    if (input.reportValidity && !input.reportValidity()) return;
  }
  const dateFrom = dateFromInput.value;
  const dateTo = dateToInput.value;
  if (dateFrom && dateTo && dateFrom > dateTo) {
    AppUI.feedback('The start date must be on or before the end date.', true);
    return;
  }
  const result = await api('listFormsForReview', activeReviewScope, {
    dateFrom,
    dateTo
  });
  if (request !== reviewLoadVersion || owner !== session.email) return;

  formsForReview = result.forms;
  const prefix = 'uf_review';
  $(`${prefix}_total`).textContent = String(result.summary.total);
  $(`${prefix}_pending`).textContent = String(result.summary.pending);
  $(`${prefix}_approved`).textContent = String(result.summary.approved);
  $(`${prefix}_rejected`).textContent = String(result.summary.rejected);
  setSubmittedFormsCount(result.summary.pending, activeReviewScope);
  renderFormsForReview();
}

function renderFormsForReview() {
  const prefix = 'uf_review';
  const body = $('uf_review');
  const status = $(`${prefix}_status`).value;
  const type = $(`${prefix}_type`).value;
  const search = $(`${prefix}_search`).value.trim();
  const dateMs = (value) => {
    if (value == null || value === '') return null;
    const date = DateUtils.displayTimestamp(value),
      timestamp = date.getTime();
    return Number.isFinite(timestamp) ? timestamp : null;
  };
  const taskMs = (value) => {
    const timestamp = value == null ? NaN : Number(value);
    return Number.isFinite(timestamp) ? timestamp : null;
  };
  const submittedMs = (form) =>
    dateMs(form.submitted_at) ?? taskMs(form.task?.registeredMs);
  const ownedSinceMs = (form) =>
    taskMs(form.task?.ownedSinceMs) ?? taskMs(form.task?.takenMs);
  const completedMs = (form) => {
    const reviewDecisionAt =
      form.review_context === 'HEAD' && form.review_outcome === 'APPROVED'
        ? form.head_signed_at
        : form.reviewed_at;
    return dateMs(reviewDecisionAt) ?? taskMs(form.task?.completedMs);
  };
  const rank = (form) => {
    if ((form.review_outcome || form.status) !== 'PENDING') return 3;
    const task = form.task;
    if (session.role === 'HR') {
      if (
        task?.isMine &&
        task.owner &&
        !['COMPLETED', 'ARCHIVED'].includes(task.state)
      )
        return 0;
      if (
        !task?.owner &&
        !['WAITING', 'ARCHIVED', 'COMPLETED'].includes(task?.state)
      )
        return 1;
      return 2;
    }
    return task?.state === 'WAITING' ||
      task?.state === 'ARCHIVED' ||
      task?.owner
      ? 2
      : 1;
  };
  const compareDate = (left, right, newestFirst) => {
    if (left == null && right == null) return 0;
    if (left == null) return 1;
    if (right == null) return -1;
    return newestFirst ? right - left : left - right;
  };
  const compareQueue = (left, right) => {
    const leftRank = rank(left),
      rightRank = rank(right);
    if (leftRank !== rightRank) return leftRank - rightRank;
    const dateOrder =
      leftRank === 0
        ? compareDate(ownedSinceMs(left), ownedSinceMs(right), true)
        : leftRank === 3
          ? compareDate(completedMs(left), completedMs(right), true)
          : compareDate(submittedMs(left), submittedMs(right), false);
    return (
      dateOrder ||
      String(left.task?.type || 'FORM').localeCompare(
        String(right.task?.type || 'FORM')
      ) ||
      Number(left.id) - Number(right.id) ||
      String(left.task?.stage || left.review_stage || '').localeCompare(
        String(right.task?.stage || right.review_stage || '')
      ) ||
      Number(left.task?.id || 0) - Number(right.task?.id || 0)
    );
  };
  const forms = formsForReview
    .filter((form) => matchesReviewFormFilters(form, status, search, type))
    .sort(compareQueue);
  body.replaceChildren();
  if (!formsForReview.length) {
    userEmptyRow(
      body,
      7,
      $('uf_review_date_from').value || $('uf_review_date_to').value
        ? 'No forms match the selected filters.'
        : 'No forms are available for your review permissions.'
    );
    return;
  }
  if (!forms.length) {
    userEmptyRow(body, 7, 'No forms match the selected filters.');
    return;
  }
  forms.forEach((form) => body.appendChild(reviewRow(form)));
}

async function submitTemplateForm(event) {
  event.preventDefault();
  const form = $('user-template-form');
  if (pendingFormSubmissions.has(form)) return;
  const template = FORM_TEMPLATES.find(
    (item) => item.key === form.dataset.templateKey
  );
  if (!template) return;
  pendingFormSubmissions.add(form);
  const submit = form.querySelector('[type="submit"]');
  const wasDisabled = submit.disabled;
  let assetEditor;
  try {
    if (template.key === 'ot-slip') {
      const result = updateOvertimeHours(form, template);
      const field = template.fields.find(
        (item) => item.name === 'overtimeHours'
      );
      const overtimeError = overtimeValidationMessage(result, field);
      if (overtimeError) {
        showErr(overtimeError);
        form.elements.timeTo.focus();
        return;
      }
    }
    if (!form.reportValidity()) return;
    const explanation = form.querySelector('[data-explanation]');
    if (
      explanation &&
      !FormValidation.hasSufficientExplanation(explanation.value)
    ) {
      showErr('Insufficient explanation.');
      explanation.focus();
      return;
    }
    if (!templateSignaturePad.hasSignature()) {
      showErr('Add your signature before submitting.');
      return;
    }
    assetEditor = form.querySelector('[data-time-records="propertyRecords"]');
    const returnEditor = form.querySelector('[data-asset-selection]');
    if (returnEditor && !returnEditor.assetSelectionReady()) {
      showErr(
        returnEditor.querySelector('[role="status"]')?.textContent ||
          'Your asset list is still loading.'
      );
      return;
    }
    if (returnEditor) {
      const selected = returnEditor.getAssetSelection();
      if (!selected.length || selected.length > 100) {
        showErr(
          selected.length > 100
            ? 'Select no more than 100 assets.'
            : 'Select at least one asset to return.'
        );
        return;
      }
      if (!formBeingEdited && form.elements.returnDate)
        form.elements.returnDate.value = DateUtils.manilaDate();
    }
    if (assetEditor && !(await assetEditor.checkAssetTagsNow?.())) {
      showErr(
        assetEditor.querySelector('.asset-tag-status')?.textContent ||
          'Change duplicate Tag # values before submitting.'
      );
      assetEditor.focusAssetTagConflict?.();
      return;
    }
    const editing = formBeingEdited;
    submit.disabled = true;
    assetEditor?.setAssetTagSubmitBusy(true);
    if (
      !(await confirmFormSubmission(Boolean(editing))) ||
      editing !== formBeingEdited ||
      !$('user-template-dialog').open
    )
      return;

    const values = new FormData(form);
    const data = {};
    template.fields.forEach((field) => {
      if (field.type === 'time-records' || field.legacyTimeRecordColumn) return;
      if (template.key === 'ot-slip' && field.name === 'overtimeHours') {
        data[field.name] = FormValidation.calculateOvertimeHours(
          values.get('timeFrom'),
          values.get('timeTo'),
          field
        ).hours;
        return;
      }
      data[field.name] =
        field.type === 'checkbox'
          ? values.get(field.name) === 'on'
          : values.get(field.name) || '';
    });
    form.querySelectorAll('[data-time-records]').forEach((editor) => {
      const records = Array.from(editor.querySelectorAll('tbody tr'), (row) =>
        Object.fromEntries(
          Array.from(
            row.querySelectorAll('[data-time-record-field]'),
            (input) => [input.dataset.timeRecordField, input.value]
          )
        )
      );
      data[editor.dataset.timeRecords] = records;
      if (
        ['time-in-out', 'nexus-no-in-out'].includes(template.key) &&
        records.length === 1
      ) {
        Object.assign(data, records[0]);
      }
    });
    if (returnEditor)
      data[returnEditor.dataset.assetSelection] =
        returnEditor.getAssetSelection();
    data.signature = templateSignaturePad.toDataURL();
    if (editing) {
      await api('updateMyForm', editing.id, template.key, data);
    } else {
      await api('submitUserForm', template.key, data);
    }
    $('user-template-dialog').close();
    form.dataset.templateKey = '';
    const wasEdited = Boolean(editing);
    formBeingEdited = null;
    if (wasEdited) await loadMyForms();
    else go(FORM_NAV.find(([id]) => id === 'user-dashboard'));
    AppFeedback.success(
      wasEdited ? 'Changes saved successfully.' : 'Submitted successfully.'
    );
  } catch (error) {
    if (assetEditor && /Tag #/i.test(error.message || ''))
      await assetEditor.checkAssetTagsNow?.();
    showErr(error.message || String(error));
  } finally {
    if (assetEditor) assetEditor.setAssetTagSubmitBusy(false);
    else submit.disabled = wasDisabled;
    pendingFormSubmissions.delete(form);
  }
}

async function refreshSubmittedFormsBadge(scope = 'HR') {
  const requestedScope = String(scope).toUpperCase();
  const normalizedScope = ['HEAD', 'ALL'].includes(requestedScope)
    ? requestedScope
    : 'HR';
  const summary = await api('getFormReviewSummary', normalizedScope);
  setSubmittedFormsCount(summary.pending, normalizedScope);
}

window.refreshSubmittedFormsBadge = refreshSubmittedFormsBadge;
window.cancelAccountabilityTagChecks = () =>
  document
    .querySelectorAll('[data-time-records]')
    .forEach((editor) => editor.cancelAssetTagCheck?.());

let pendingAnnouncements = [];
let pendingChangelogEntries = [];
let pendingIncidentNotifications = [];
let dailyNteReminders = [];

let announcementPopupLoading = false;
async function showPendingAnnouncements() {
  if (
    announcementPopupLoading ||
    !session ||
    document.hidden ||
    document.querySelector('dialog[open]')
  )
    return;
  announcementPopupLoading = true;
  try {
    await loadPendingAnnouncementsPopup();
  } finally {
    announcementPopupLoading = false;
  }
}
async function loadPendingAnnouncementsPopup() {
  const owner = session.email;
  const [announcements, changelogEntries, notifications, reminders] =
    await Promise.all([
      session.perms.includes('announcements.read')
        ? api('listUnseenAnnouncements')
        : Promise.resolve([]),
      session.perms.includes('changelog.read')
        ? api('listUnseenChangelogEntries')
        : Promise.resolve([]),
      api('listPendingIncidentNotifications'),
      api('listDailyNteReminders')
    ]);
  if (owner !== session?.email) return;
  pendingAnnouncements = announcements;
  pendingChangelogEntries = changelogEntries;
  pendingIncidentNotifications = notifications;
  dailyNteReminders = reminders;
  await window.refreshChangelogBadge?.();
  if (owner !== session?.email) return;
  if (
    !pendingAnnouncements.length &&
    !pendingChangelogEntries.length &&
    !pendingIncidentNotifications.length &&
    !dailyNteReminders.length
  )
    return;
  const list = $('staff-announcements-list');
  list.replaceChildren();
  pendingAnnouncements.forEach((announcement) => {
    const card = document.createElement('article');
    card.className = 'announcement-card';
    const title = document.createElement('h3');
    title.textContent = announcement.title;
    const message = document.createElement('p');
    message.className = 'announcement-message';
    message.textContent = announcement.message;
    const details = document.createElement('p');
    details.className = 'note';
    details.textContent = `From ${announcement.created_by_name} · ${userDate(announcement.created_at)}`;
    card.append(title, message, details);
    list.appendChild(card);
  });
  pendingChangelogEntries.forEach((entry) => {
    const card = document.createElement('article');
    card.className = 'announcement-card';
    const title = document.createElement('h3');
    title.textContent = 'Version Changelog';
    const message = document.createElement('p');
    message.className = 'announcement-message changelog-message';
    message.textContent = entry.message;
    const details = document.createElement('p');
    details.className = 'note';
    details.textContent = `Published ${DateUtils.formatDateTime(entry.created_at)}`;
    card.append(title, message, details);
    list.appendChild(card);
  });
  pendingIncidentNotifications.forEach((notification) => {
    const card = document.createElement('article');
    card.className = 'announcement-card';
    const title = document.createElement('h3');
    title.textContent = notification.title;
    const message = document.createElement('p');
    message.className = 'announcement-message';
    message.textContent = notification.type.startsWith('INFO_REQ_')
      ? `${notification.caseNumber}: ${notification.requestText}`
      : notification.type === 'INVESTIGATION_STARTED'
        ? `A further investigation has started for ${notification.caseNumber}. Review the case in TRACK and respond to any information request addressed to you.`
        : notification.type === 'NTE_ISSUED'
          ? `${notification.caseNumber} has advanced. Open NexSyncHR to view information available to your account.`
          : `${notification.caseNumber}: ${notification.subject} — ${notification.reportedEmployeeName}`;
    const open = document.createElement('button');
    open.type = 'button';
    open.textContent = 'Open';
    open.setAttribute('aria-label', 'Open Incident Report');
    open.onclick = async () => {
      open.disabled = true;
      try {
        $('staff-announcements-dialog').close();
        await window.openIncidentRoute(
          notification.incidentId,
          notification.type === 'CASE_CLOSED' &&
            ['HR', 'ADMIN'].includes(session.role)
            ? 'incident-review'
            : notification.target,
          notification.id
        );
      } catch (error) {
        open.disabled = false;
        $('staff-announcements-dialog').showModal();
        showErr(error.message || String(error));
      }
    };
    card.append(title, message, open);
    list.appendChild(card);
  });
  dailyNteReminders.forEach((reminder) => {
    const card = document.createElement('article');
    card.className = 'announcement-card';
    const title = document.createElement('h3');
    title.textContent = 'You have an NTE requiring an explanation';
    const message = document.createElement('p');
    message.className = 'announcement-message';
    const days = Number(reminder.daysRemaining);
    message.textContent = !reminder.deadlineDate
      ? `${reminder.caseNumber}: acknowledge receipt of your Notice To Explain to begin the five-calendar-day response period.`
      : reminder.overdueAt
        ? `${reminder.caseNumber}: your explanation is overdue. Please respond as soon as possible.`
        : days > 0
          ? `${reminder.caseNumber}: ${days} calendar day${days === 1 ? '' : 's'} remaining. Deadline: ${DateUtils.formatDate(reminder.deadlineDate)}.`
          : reminder.dueToday
            ? `${reminder.caseNumber}: your explanation is due today (${DateUtils.formatDate(reminder.deadlineDate)}).`
            : `${reminder.caseNumber}: 0 calendar days remaining. Deadline: ${DateUtils.formatDate(reminder.deadlineDate)}.`;
    const open = document.createElement('button');
    open.type = 'button';
    open.textContent = 'Open';
    open.setAttribute('aria-label', 'Open case in Track');
    open.onclick = async () => {
      $('staff-announcements-dialog').close();
      await window.openIncidentRoute(reminder.incidentId, 'incident-track');
    };
    card.append(title, message, open);
    list.appendChild(card);
  });
  $('staff-announcements-dialog').querySelector('h2').textContent =
    'Notifications';
  $('staff-announcements-acknowledge').textContent = pendingAnnouncements.length
    ? 'Acknowledge announcements'
    : pendingChangelogEntries.length
      ? 'Acknowledge updates'
      : 'Close';
  $('staff-announcements-dialog').dataset.outsideDismiss =
    pendingAnnouncements.length || pendingChangelogEntries.length
      ? 'never'
      : '';
  $('staff-announcements-dialog').showModal();
}

async function acknowledgePendingAnnouncements() {
  const button = $('staff-announcements-acknowledge');
  const owner = session?.email;
  button.disabled = true;
  try {
    if (owner !== session?.email) return;
    if (pendingAnnouncements.length)
      await api(
        'markAnnouncementsSeen',
        pendingAnnouncements.map((announcement) => announcement.id)
      );
    if (owner !== session?.email) return;
    if (pendingChangelogEntries.length)
      await api(
        'markChangelogEntriesRead',
        pendingChangelogEntries.map((entry) => entry.id)
      );
    await Promise.all(
      pendingIncidentNotifications.map((notification) =>
        api('markIncidentNotificationSeen', notification.id)
      )
    );
    if (owner !== session?.email) return;
    pendingAnnouncements = [];
    pendingChangelogEntries = [];
    pendingIncidentNotifications = [];
    $('staff-announcements-dialog').close();
    await window.refreshChangelogBadge?.();
  } catch (error) {
    showErr(error.message || String(error));
  } finally {
    button.disabled = false;
  }
}

window.showPendingAnnouncements = showPendingAnnouncements;

['leave-form', 'user-template-form'].forEach((id) => {
  $(id).addEventListener(
    'invalid',
    (event) => {
      if (event.target.dataset.explanation !== 'true') return;
      event.preventDefault();
      showErr('Insufficient explanation.');
      event.target.focus();
    },
    true
  );
});

VIEWS['user-dashboard'] = guard(loadMyForms);
VIEWS['user-forms'] = guard(loadMyForms);
VIEWS['leave-requests'] = guard(() => {
  $('uf_review_status').value = 'PENDING';
  return loadFormsForReview('ALL');
});
buildFormCatalog();
$('uf_history_type').replaceChildren();
fillFormTypeFilter($('uf_history_type'));
fillFormTypeFilter($('uf_review_type'));
$('uf_review_refresh').onclick = guard(() => loadFormsForReview('ALL'));
$('uf_history_status').onchange = renderMyForms;
$('uf_history_type').onchange = renderMyForms;
$('uf_history_search').oninput = renderMyForms;
$('uf_review_status').onchange = renderFormsForReview;
$('uf_review_type').onchange = renderFormsForReview;
$('uf_review_search').oninput = renderFormsForReview;
$('uf_review_date_from').onchange = guard(() => loadFormsForReview('ALL'));
$('uf_review_date_to').onchange = guard(() => loadFormsForReview('ALL'));
$('uf_review_clear_dates').onclick = guard(async () => {
  $('uf_review_date_from').value = '';
  $('uf_review_date_to').value = '';
  await loadFormsForReview('ALL');
});
$('leave-form').elements.leaveType.onchange = () => {
  setOtherLeaveVisibility();
  updateLeaveAllocation();
  refreshLeaveBalances(true);
};
$('leave-add-duration').onclick = () => {
  const rows = $('leave-duration-rows');
  const previousCount = rows.children.length;
  addLeaveDurationRow();
  if (rows.children.length !== previousCount)
    window.AppOutsideDismiss.markDirty($('leave-form-dialog'));
};
$('leave-delete-duration').onclick = deleteLeaveDurationRow;
$('leave-form')
  .querySelectorAll('[name="payType"]')
  .forEach((input) => {
    input.addEventListener('change', () => {
      leavePayChangeVersion++;
      updateLeaveAllocation();
    });
  });
$('leave-form').onsubmit = submitLeaveRequest;

function guardedFormClose(dialog, close) {
  return window.AppOutsideDismiss.guardClose(dialog, close, () =>
    pendingFormSubmissions.has(dialog.querySelector('form'))
  );
}

$('uf_cancel_leave').onclick = guardedFormClose($('leave-form-dialog'), () => {
  $('leave-form-dialog').close();
  formBeingEdited = null;
});
$('uf_close_view').onclick = () => $('leave-view-dialog').close();
$('user-template-form').onsubmit = submitTemplateForm;
$('head-signature-form').onsubmit = signAndForwardForm;
$('hr-signature-form').onsubmit = signAndApproveForm;
$('hr-signature-cancel').onclick = guardedFormClose(
  $('hr-signature-dialog'),
  () => {
    $('hr-signature-dialog').close();
    formToApprove = null;
  }
);
$('head-signature-cancel').onclick = guardedFormClose(
  $('head-signature-dialog'),
  () => {
    $('head-signature-dialog').close();
    formToSign = null;
  }
);
$('user-template-cancel').onclick = guardedFormClose(
  $('user-template-dialog'),
  () => {
    $('user-template-dialog').close();
    $('user-template-form').dataset.templateKey = '';
    formBeingEdited = null;
  }
);
$('user-template-dialog').addEventListener('close', () =>
  window.cancelAccountabilityTagChecks?.()
);
$('form-rejection-form').onsubmit = rejectSelectedForm;
$('form-rejection-cancel').onclick = guardedFormClose(
  $('form-rejection-dialog'),
  () => {
    $('form-rejection-dialog').close();
    formToReject = null;
  }
);
$('form-rejection-dialog').addEventListener('close', () => {
  $('form-rejection-reason').value = '';
});
$('staff-announcements-acknowledge').onclick = acknowledgePendingAnnouncements;
$('staff-announcements-dialog').addEventListener('cancel', (event) =>
  event.preventDefault()
);

window.addEventListener('review-tasks-changed', () => {
  if (
    !session ||
    !['HR', 'ADMIN'].includes(session.role) ||
    $('view-leave-requests').hidden ||
    document.querySelector('dialog[open]')
  )
    return;
  loadFormsForReview().catch((error) => showErr(error.message));
});
