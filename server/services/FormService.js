const Tasks = require('./TaskService');
const { pool } = require('../db/database');
const { requirePerm, getCurrentUser } = require('../middleware/Auth');
const requireFormView = (req, user) =>
  requirePerm(req, user?.role === 'ADMIN' ? 'forms.view' : 'forms.review');
const { logAudit } = require('./AuditService');
const {
  sanitize,
  normalizeEmployeeId,
  isValidDate
} = require('../utils/Validation');
const FORM_TEMPLATES = require('../../shared/FormTemplates');
const {
  hasSufficientExplanation,
  duplicateAssetTagIndexes,
  calculateOvertimeHours
} = require('../../shared/FormValidation');
const {
  canEditForm,
  assignedReviewerRole,
  assignedReviewerRoles,
  canReviewHeadStage,
  approvalSignatureRequired,
  workflowPolicy,
  usesAssignedReviewStage
} = require('../../shared/FormStatus');
const {
  acquireEmployeeIdentityLockForService
} = require('../utils/EmployeeIdentityLock');
const { httpError } = require('../utils/HttpError');
const { buildReviewScope } = require('./FormReviewScope');
const { reviewOutcomeSql } = require('./FormReviewOutcome');
const LeaveService = require('./LeaveService');
const LeaveRules = require('./LeaveRules');
const {
  getAccountEmployee,
  isArchivedEmployee,
  normalizeEmail
} = require('../utils/EmployeeIdentity');
const AssetService = require('./AssetService');
const { hasFirstReviewEvidence } = require('./FormReviewEligibility');

const OVERTIME_CUTOFF_MARKS = new Set(['WITHIN_CUTOFF', 'MISSED_CUTOFF']);
const OVERTIME_CUTOFF_STATES = new Set(['UNMARKED', ...OVERTIME_CUTOFF_MARKS]);

const { manilaDate } = require('../../shared/DateUtils');
const currentSerialYear = (date = new Date()) =>
  Number(manilaDate(date).slice(0, 4));

const LEAVE_TYPES = [
  'Vacation Leave (VL)',
  'Sick Leave (SL)',
  'SIL (Service Incentive Leave)',
  'Emergency Leave',
  'Maternity/Paternity Leave',
  'Offset',
  'Others'
];

function validSignature(value) {
  return (
    typeof value === 'string' &&
    value.length <= 200000 &&
    /^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/.test(value)
  );
}

function canonicalLeavePeriods(data) {
  return LeaveRules.periods(data).map((period) => ({
    dateFrom: String(period.dateFrom || ''),
    dateTo: String(period.dateTo || ''),
    days: Number(period.days),
    yearAllocation: period.yearAllocation || null
  }));
}

function validateLeaveForm(data = {}) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) data = {};
  const errors = [];
  const position = sanitize(data.position);
  const department = sanitize(data.department);
  const leaveType = sanitize(data.leaveType);
  const periods = LeaveRules.periods(data);
  const reason = sanitize(data.reason);
  const payType = data.payType;

  if (sanitize(data.name).length > 191)
    errors.push('Employee name must be 191 characters or fewer.');
  const employeeNo = normalizeEmployeeId(data.employeeNo);
  if (!employeeNo)
    errors.push(
      'Your EmployeeID is not set. Contact HR before submitting this form.'
    );
  else if (employeeNo.length > 191 || /[\u0000-\u001f\u007f]/.test(employeeNo))
    errors.push(
      'EmployeeID must be 191 characters or fewer and contain no control characters.'
    );
  if (!position || position.length > 191)
    errors.push('Enter your position (up to 191 characters).');
  if (!department || department.length > 191)
    errors.push('Enter your department (up to 191 characters).');
  if (!LEAVE_TYPES.includes(leaveType))
    errors.push('Choose a valid leave type.');
  if (Object.hasOwn(data, 'periods') && !Array.isArray(data.periods))
    errors.push('Enter valid duration rows.');
  errors.push(...LeaveRules.validatePeriods(data));
  if (!hasSufficientExplanation(reason))
    errors.push('Insufficient explanation.');
  if (String(data.reason || '').length > 500)
    errors.push('Enter a reason (up to 500 characters).');
  if (!['WITH_PAY', 'WITHOUT_PAY'].includes(payType))
    errors.push('Choose with pay or without pay.');
  if (leaveType === 'Others' && !sanitize(data.otherLeaveType))
    errors.push('Specify the other leave type.');
  if (leaveType === 'Others' && sanitize(data.otherLeaveType).length > 100)
    errors.push('Other leave type must be 100 characters or fewer.');
  if (!validSignature(data.signature))
    errors.push('Add your signature before submitting.');
  return errors;
}

function validateUserForm(templateKey, data = {}) {
  const template = FORM_TEMPLATES.find(
    (item) => item.key === templateKey && item.key !== 'leave-2026'
  );
  if (!template) return { errors: ['Choose a valid form template.'], data: {} };
  if (!data || typeof data !== 'object' || Array.isArray(data)) data = {};
  const errors = [];
  const clean = {};
  if (!validSignature(data.signature))
    errors.push('Add your signature before submitting.');

  template.fields.forEach((field) => {
    if (templateKey === 'ot-slip' && field.name === 'overtimeHours') return;
    if (
      field.type === 'time-records' ||
      field.type === 'asset-selection' ||
      field.legacyTimeRecordColumn
    ) {
      if (field.type === 'asset-selection') {
        const selected = data[field.name];
        if (
          !Array.isArray(selected) ||
          !selected.length ||
          selected.length > 100
        ) {
          errors.push('Select between 1 and 100 assets to return.');
          clean[field.name] = [];
          return;
        }
        const references = [];
        const seen = new Set();
        selected.forEach((item) => {
          const formId = Number(item?.formId);
          const rowIndex = Number(item?.rowIndex);
          const key = `${formId}:${rowIndex}`;
          if (
            !item ||
            typeof item !== 'object' ||
            Array.isArray(item) ||
            Object.keys(item).some(
              (name) => !['formId', 'rowIndex', 'returnRemarks'].includes(name)
            ) ||
            !Number.isSafeInteger(formId) ||
            formId < 1 ||
            !Number.isSafeInteger(rowIndex) ||
            rowIndex < 0 ||
            seen.has(key)
          ) {
            errors.push('Choose valid, unique company assets to return.');
            return;
          }
          const returnRemarks = item.returnRemarks ?? '';
          if (typeof returnRemarks !== 'string' || returnRemarks.length > 500) {
            errors.push(
              'Return remarks must be text of 500 characters or fewer.'
            );
            return;
          }
          seen.add(key);
          references.push({
            formId,
            rowIndex,
            returnRemarks: sanitize(returnRemarks)
          });
        });
        clean[field.name] = references;
      }
      return;
    }
    if (field.type === 'checkbox') {
      const checked =
        data[field.name] === true ||
        data[field.name] === 'true' ||
        data[field.name] === 'on';
      if (field.required && !checked)
        errors.push(`${field.label} must be acknowledged.`);
      clean[field.name] = checked;
      return;
    }
    const raw =
      data[field.name] === null || data[field.name] === undefined
        ? ''
        : String(data[field.name]).trim();
    const value =
      field.name === 'employeeNo' ? normalizeEmployeeId(raw) : sanitize(raw);
    if (field.explanation && !hasSufficientExplanation(value))
      errors.push('Insufficient explanation.');
    else if (field.required && !value)
      errors.push(`${field.label} is required.`);
    if (raw.length > (field.maxLength || 191))
      errors.push(`${field.label} is too long.`);
    if (field.type === 'date' && value && !isValidDate(value))
      errors.push(`${field.label} must be a valid date.`);
    if (
      field.type === 'time' &&
      value &&
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)
    )
      errors.push(`${field.label} must be a valid time.`);
    if (field.type === 'datetime-local' && value) {
      const [date, time] = value.split('T');
      if (!isValidDate(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time || ''))
        errors.push(`${field.label} must be a valid date and time.`);
    }
    if (field.type === 'number' && value) {
      const number = Number(value);
      if (
        !Number.isFinite(number) ||
        number < field.min ||
        number > field.max
      ) {
        errors.push(
          `${field.label} must be between ${field.min} and ${field.max}.`
        );
      } else {
        const stepPosition = (number - field.min) / field.step;
        if (Math.abs(stepPosition - Math.round(stepPosition)) > 1e-8)
          errors.push(`${field.label} has an invalid increment.`);
        clean[field.name] = number;
        return;
      }
    }
    clean[field.name] = value;
  });

  if (templateKey === 'ot-slip') {
    const field = template.fields.find((item) => item.name === 'overtimeHours');
    const result = calculateOvertimeHours(clean.timeFrom, clean.timeTo, field);
    clean.overtimeHours = result.hours ?? '';
    if (result.error === 'order')
      errors.push(
        'Authorized Time To must be later than Authorized Time From.'
      );
    if (result.error === 'range')
      errors.push(
        `Overtime Hours must be between ${field.min} and ${field.max}.`
      );
  }

  const timeRecordField = template.fields.find(
    (field) => field.type === 'time-records'
  );
  if (timeRecordField) {
    const legacyRecord =
      Array.isArray(data[timeRecordField.name]) ||
      !timeRecordField.columns.some((column) =>
        Object.prototype.hasOwnProperty.call(data, column.name)
      )
        ? null
        : Object.fromEntries(
            timeRecordField.columns.map((column) => [
              column.name,
              data[column.name]
            ])
          );
    const submittedRecords = Array.isArray(data[timeRecordField.name])
      ? data[timeRecordField.name]
      : legacyRecord
        ? [legacyRecord]
        : [];
    const recordsToValidate =
      submittedRecords.length === 1 &&
      ['time-in-out', 'nexus-no-in-out'].includes(templateKey)
        ? [
            Object.fromEntries(
              timeRecordField.columns.map((column) => [
                column.name,
                submittedRecords[0]?.[column.name] || data[column.name] || ''
              ])
            )
          ]
        : submittedRecords;
    if (
      templateKey === AssetService.TEMPLATE_KEY &&
      (String(data.dateReturned || '').trim() ||
        submittedRecords.some((record) =>
          String(record?.dateReturned || '').trim()
        ))
    )
      errors.push('Use Company Property Returns to record returned assets.');
    if (recordsToValidate.length > 100)
      errors.push('A form can include up to 100 day records.');
    const records = [];
    recordsToValidate.slice(0, 100).forEach((record, index) => {
      const cleanRecord = {};
      timeRecordField.columns.forEach((column) => {
        const raw = String(
          templateKey === AssetService.TEMPLATE_KEY &&
            column.name === 'quantity' &&
            (record?.[column.name] === '' || record?.[column.name] == null)
            ? '1'
            : (record?.[column.name] ?? '')
        ).trim();
        const value = sanitize(raw);
        if (column.type === 'date' && value && !isValidDate(value))
          errors.push(`Day record ${index + 1}: enter a valid date.`);
        if (
          column.type === 'time' &&
          value &&
          !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)
        )
          errors.push(`Day record ${index + 1}: enter a valid time.`);
        if (column.type === 'number' && value) {
          const number = Number(value);
          if (
            !Number.isFinite(number) ||
            number < (column.min ?? Number.NEGATIVE_INFINITY) ||
            number > (column.max ?? Number.POSITIVE_INFINITY)
          ) {
            errors.push(
              `Row ${index + 1}: ${column.label} must be a valid number.`
            );
          } else if (column.step) {
            const position = (number - (column.min || 0)) / column.step;
            if (Math.abs(position - Math.round(position)) > 1e-8)
              errors.push(
                `Row ${index + 1}: ${column.label} has an invalid increment.`
              );
          }
          cleanRecord[column.name] = number;
        } else {
          cleanRecord[column.name] = value;
        }
      });
      const substantiveColumns = timeRecordField.columns.filter(
        (column) =>
          templateKey !== AssetService.TEMPLATE_KEY ||
          column.name !== 'quantity'
      );
      if (!substantiveColumns.some((column) => cleanRecord[column.name]))
        return;
      timeRecordField.columns.forEach((column) => {
        if (column.required && !cleanRecord[column.name])
          errors.push(`Row ${index + 1}: ${column.label} is required.`);
      });
      records.push(cleanRecord);
    });
    if (!records.length) errors.push('Add at least one completed row.');
    if (templateKey === AssetService.TEMPLATE_KEY) {
      duplicateAssetTagIndexes(
        records.map((record) => record.tagNumber)
      ).forEach((index) =>
        errors.push(`Row ${index + 1}: Tag # must be unique in this form.`)
      );
    }
    if (
      templateKey === 'time-in-out' &&
      !records.some((record) =>
        timeRecordField.columns
          .filter((column) => column.type === 'time')
          .some((column) => record[column.name])
      )
    ) {
      errors.push('Enter at least one time-in, break, or time-out value.');
    }
    clean[timeRecordField.name] = records;
  }
  if (
    templateKey === 'official-business-trip' &&
    clean.departure &&
    clean.return &&
    clean.return < clean.departure
  ) {
    errors.push('Date/time of return must not be before departure.');
  }
  clean.signature = data.signature;
  return { errors, data: clean };
}

async function getApplicantIdentity(user, connection = pool) {
  const employee = await getAccountEmployee(user.email, connection);
  if (!employee)
    throw httpError(
      'A unique employee record must be linked to this account. Contact HR.',
      403
    );
  return {
    recordId: employee.record_id,
    name: employee?.name || user.full_name || user.email,
    employeeNo: normalizeEmployeeId(employee?.emp_no || ''),
    position: employee?.position || '',
    department: employee?.department || ''
  };
}

function applyApplicantIdentity(data, identity) {
  const result = { ...data };
  delete result.hrApprovalNoticeTo;
  delete result._workflow;
  delete result._assetEmployeeId;
  for (const field of ['name', 'employeeNo', 'position', 'department']) {
    result[field] = sanitize(identity[field]);
  }
  return result;
}

function preserveApplicantIdentity(data, savedData, identity) {
  const result = { ...data };
  for (const field of ['name', 'employeeNo', 'position', 'department']) {
    if (Object.prototype.hasOwnProperty.call(result, field)) {
      const savedValue = savedData?.[field];
      result[field] = sanitize(
        savedValue === undefined || savedValue === null
          ? identity[field]
          : savedValue
      );
    }
  }
  return result;
}

async function searchFormEmployees(req, query) {
  await requirePerm(req, 'forms.self');
  const term = String(query || '')
    .trim()
    .slice(0, 100)
    .toLowerCase()
    .replace(/[!%_]/g, '!$&');
  if (term.length < 2) return [];
  const like = `%${term}%`;
  const idLike = `%${normalizeEmployeeId(term)}%`;
  const [rows] = await pool.execute(
    `SELECT name, emp_no AS employeeNo, department
     FROM employees
     WHERE record_status <> 'Archived'
       AND (LOWER(name) LIKE ? ESCAPE '!' OR REPLACE(LOWER(emp_no), '-', '') LIKE ? ESCAPE '!')
     ORDER BY name, record_id LIMIT 12`,
    [like, idLike]
  );
  return rows.map((row) => ({
    ...row,
    employeeNo: normalizeEmployeeId(row.employeeNo)
  }));
}

function validateApprovalSignature(
  isHead,
  decision,
  signature,
  templateKey,
  submitterRole,
  reviewerRole,
  policy = ''
) {
  const template = FORM_TEMPLATES.find((item) => item.key === templateKey);
  const signatureRequired = approvalSignatureRequired(
    template,
    isHead,
    submitterRole,
    reviewerRole,
    policy
  );
  if (
    decision === 'APPROVED' &&
    signatureRequired &&
    !validSignature(signature)
  ) {
    throw httpError(
      policy === 'HR_HEAD_EXECUTIVE'
        ? 'Add your signature before giving Executive Approval.'
        : isHead
          ? 'Add your signature before forwarding this form.'
          : 'Add your signature before approving this form.',
      400
    );
  }
}

function formatSerialNumber(template, year, sequence) {
  const width = Number(template.sequenceWidth);
  const serialSequence = BigInt(sequence);
  if (
    !template.prefix ||
    !Number.isInteger(width) ||
    width < 1 ||
    serialSequence < 1n
  ) {
    throw new Error(
      `Invalid serial number configuration for form template "${template.key}".`
    );
  }
  return `${template.prefix}-${year}-${serialSequence.toString().padStart(width, '0')}`;
}

function parseForm(row) {
  const template = FORM_TEMPLATES.find((item) => item.key === row.template_key);
  const formData =
    typeof row.form_data === 'string'
      ? JSON.parse(row.form_data)
      : row.form_data;
  const form = { ...row, form_data: formData };
  return {
    ...form,
    submitter_role: formData?._workflow?.submitterRole || row.submitter_role,
    review_stage: usesAssignedReviewStage(form, template)
      ? row.review_stage
      : template && template.headReviewRequired === false
        ? 'HR'
        : row.review_stage
  };
}

async function getAssignedFormReviewer(email) {
  const [[head]] = await pool.execute(
    `SELECT h.email,
            COALESCE(NULLIF(h.full_name, ''), h.email) AS full_name,
            h2.email AS secondary_email, h2.full_name AS secondary_name, h2.active AS secondary_active,
            h.active AS active
     FROM user_roles owner
     LEFT JOIN user_roles h ON h.email = owner.assigned_head_email
     LEFT JOIN user_roles h2 ON h2.email = owner.secondary_head_email AND owner.role IN ('USER', 'OFFICER', 'HEAD', 'HR', 'ADMIN')
     WHERE owner.email = ? AND owner.active = 1 LIMIT 1`,
    [email]
  );
  return head && head.email
    ? {
        email: head.email,
        full_name: [head.full_name, head.secondary_name || head.secondary_email]
          .filter(Boolean)
          .join(' / '),
        active: Boolean(head.active),
        reviewers: [
          {
            email: head.email,
            full_name: head.full_name,
            active: Boolean(head.active)
          },
          ...(head.secondary_email
            ? [
                {
                  email: head.secondary_email,
                  full_name: head.secondary_name || head.secondary_email,
                  active: Boolean(head.secondary_active)
                }
              ]
            : [])
        ]
      }
    : null;
}

async function listMyForms(req) {
  const user = await requirePerm(req, 'forms.self');
  const employee = await getAccountEmployee(user.email);
  const employeeProfile = employee
    ? {
        name: employee.name,
        position: employee.position,
        department: employee.department,
        emp_no: employee.emp_no
      }
    : null;
  const [[summary]] = await pool.execute(
    `SELECT COUNT(*) AS total,
            COALESCE(SUM(status = 'PENDING'), 0) AS pending,
            COALESCE(SUM(status = 'APPROVED'), 0) AS approved,
            COALESCE(SUM(status = 'REJECTED'), 0) AS rejected
     FROM user_forms WHERE user_email = ?`,
    [user.email]
  );
  const [rows] = await pool.execute(
    `SELECT f.id, f.control_no, f.template_key, f.form_data, f.status, f.review_stage, f.review_revision,
            f.payroll_cutoff_state,
            f.head_signature, f.head_signed_by, f.head_signed_at, f.hr_signature,
            COALESCE(NULLIF(applicant_employee.name, ''), NULLIF(applicant.full_name, ''), '') AS applicant_name,
            f.submitted_at, f.reviewed_by, f.reviewed_at, f.review_notes, f.head_reviewer_email, f.secondary_head_reviewer_email,
            EXISTS (SELECT 1 FROM hr_tasks task WHERE task.resource_type = 'FORM' AND task.resource_id = f.id AND task.phase = IF(f.review_stage = 'HEAD' AND (f.template_key NOT IN ('nexus-accountability', 'nexus-returns') OR JSON_UNQUOTE(JSON_EXTRACT(f.form_data, '$._workflow.policy')) IN ('ADMIN_ASSIGNED', 'HR_ASSIGNED')), 'HEAD', 'HR') AND task.owner_email IS NOT NULL) AS task_taken,
            COALESCE(NULLIF(reviewer_employee.name, ''), NULLIF(reviewer.full_name, ''), '') AS reviewed_by_name,
            COALESCE(NULLIF(head_signer_employee.name, ''), NULLIF(head_signer.full_name, ''), '') AS head_signed_by_name,
            reviewer.role AS reviewed_by_role,
            CASE WHEN f.status = 'PENDING' THEN DATEDIFF(CURRENT_DATE(), DATE(f.submitted_at)) ELSE NULL END AS days_pending
     FROM user_forms f
     LEFT JOIN user_roles applicant ON applicant.email = f.user_email
     LEFT JOIN employees applicant_employee ON applicant_employee.record_id = applicant.employee_record_id
     LEFT JOIN user_roles reviewer ON reviewer.email = f.reviewed_by
     LEFT JOIN employees reviewer_employee ON reviewer_employee.record_id = reviewer.employee_record_id
     LEFT JOIN user_roles head_signer ON head_signer.email = f.head_signed_by
     LEFT JOIN employees head_signer_employee ON head_signer_employee.record_id = head_signer.employee_record_id
     WHERE f.user_email = ? ORDER BY f.submitted_at DESC, f.id DESC`,
    [user.email]
  );
  const assignedHead = await getAssignedFormReviewer(user.email);
  return {
    forms: rows.map((row) => {
      const form = parseForm(row);
      return { ...form, submitter_role: form.submitter_role || user.role };
    }),
    employeeProfile: employeeProfile || null,
    assignedHead,
    summary: {
      total: Number(summary.total),
      pending: Number(summary.pending),
      approved: Number(summary.approved),
      rejected: Number(summary.rejected)
    }
  };
}

async function getSubmissionHeads(email, role, db = pool) {
  const [rows] = await db.execute(
    `SELECT u.assigned_head_email, u.secondary_head_email, u.is_hr_head,
            h.role AS head_role, h.active AS head_active,
            h2.role AS secondary_role, h2.active AS secondary_active
     FROM user_roles u LEFT JOIN user_roles h ON h.email = u.assigned_head_email
     LEFT JOIN user_roles h2 ON h2.email = u.secondary_head_email
     WHERE u.email = ? AND u.active = 1 LIMIT 1`,
    [email]
  );
  if (!rows.length) throw httpError('Your account is not active.', 401);
  const headIsRequired = role === 'HR';
  const assignedHead = rows[0].assigned_head_email;
  if (!assignedHead) {
    if (assignedReviewerRole(role) || headIsRequired)
      throw httpError(
        `An Admin must assign an active Reports To reviewer (${assignedReviewerRoles(role).join(', ')}) before you can submit forms.`,
        409
      );
    return [];
  }
  const allowedRoles = assignedReviewerRoles(role);
  const candidates = [
    {
      email: assignedHead,
      role: rows[0].head_role,
      active: rows[0].head_active
    },
    {
      email: rows[0].secondary_head_email,
      role: rows[0].secondary_role,
      active: rows[0].secondary_active
    }
  ];
  const available = [
    ...new Set(
      candidates
        .filter(
          (head) =>
            head.email &&
            head.email.toLowerCase() !== email.toLowerCase() &&
            allowedRoles.includes(head.role) &&
            head.active
        )
        .map((head) => head.email)
    )
  ];
  const activeAndLinked = [];
  for (const reviewerEmail of available) {
    if (!(await isArchivedEmployee(reviewerEmail, db)))
      activeAndLinked.push(reviewerEmail);
  }
  if (!activeAndLinked.length && (headIsRequired || assignedHead))
    throw httpError(
      'Your assigned reviewer is inactive or has an invalid role. Contact an Admin before submitting.',
      409
    );
  return activeAndLinked;
}

function submissionWorkflowPolicy(user, headEmails) {
  if (user.role === 'ADMIN')
    return headEmails.length ? 'ADMIN_ASSIGNED' : 'ADMIN_DIRECT';
  if (user.role === 'HR')
    return headEmails.length ? 'HR_ASSIGNED' : 'HR_DIRECT';
  return '';
}

function addWorkflowPolicy(data, policy, role) {
  if (policy)
    data._workflow = { policy, submitterRole: role, policyVersion: 1 };
  return data;
}

async function lockApplicantIdentity(connection, email, expectedId = '') {
  const [rows] = await connection.execute(
    `SELECT e.record_id FROM user_roles u JOIN employees e
       ON e.record_id = u.employee_record_id
     WHERE LOWER(TRIM(u.email)) = LOWER(TRIM(?))
       AND COALESCE(e.record_status, 'Active') <> 'Archived'
     LIMIT 2 FOR UPDATE`,
    [email]
  );
  if (expectedId && (rows.length !== 1 || rows[0].record_id !== expectedId))
    throw httpError(
      'Your employee record changed. Reload the page and try again.',
      409
    );
  if (rows.length > 1)
    throw httpError('Your employee record is ambiguous. Contact HR.', 409);
  return rows[0]?.record_id || '';
}

async function checkPaidLeave(email, data) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const employee = await LeaveService.employeeForEmail(
      connection,
      email,
      true
    );
    await LeaveService.validatePaidLeave(connection, employee, email, data);
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function submitLeaveForm(req, data = {}) {
  const user = await requirePerm(req, 'forms.self');
  const identity = await getApplicantIdentity(user);
  const formData = applyApplicantIdentity(data, identity);
  const errors = validateLeaveForm(formData);
  if (errors.length) throw httpError(errors.join(' '), 400);
  await checkPaidLeave(user.email, formData);

  const headEmails = await getSubmissionHeads(user.email, user.role);
  const cleanData = {
    ...formData,
    name: sanitize(formData.name),
    position: sanitize(formData.position),
    department: sanitize(formData.department),
    employeeNo: normalizeEmployeeId(formData.employeeNo),
    leaveType: sanitize(formData.leaveType),
    otherLeaveType:
      formData.leaveType === 'Others' ? sanitize(formData.otherLeaveType) : '',
    periods: canonicalLeavePeriods(formData),
    reason: sanitize(formData.reason),
    payType: formData.payType,
    signature: formData.signature
  };

  addWorkflowPolicy(
    cleanData,
    submissionWorkflowPolicy(user, headEmails),
    user.role
  );
  return persistUserForm(
    user.email,
    user.role,
    headEmails,
    'leave-2026',
    cleanData,
    'Leave Application',
    identity.recordId
  );
}

async function submitUserForm(req, templateKey, data = {}) {
  const user = await requirePerm(req, 'forms.self');
  const identity = await getApplicantIdentity(user);
  const normalizedData = applyApplicantIdentity(data, identity);
  const template = FORM_TEMPLATES.find((item) => item.key === templateKey);
  if (!template) throw httpError('Choose a valid form template.', 400);
  if (
    template.fields.some(
      (field) => field.name === 'employeeNo' && field.required
    ) &&
    !normalizeEmployeeId(normalizedData.employeeNo)
  )
    throw httpError(
      'Your EmployeeID is not set. Contact HR before submitting this form.',
      409
    );
  if (templateKey === 'nexus-no-in-out') {
    const reviewer = await getAssignedFormReviewer(user.email);
    if (reviewer?.full_name) normalizedData.reportsTo = reviewer.full_name;
  }
  if (templateKey === AssetService.RETURNS_TEMPLATE_KEY)
    normalizedData.returnDate = manilaDate();
  const { errors, data: cleanData } = validateUserForm(
    templateKey,
    normalizedData
  );
  if (errors.length) throw httpError(errors.join(' '), 400);
  if (
    [AssetService.TEMPLATE_KEY, AssetService.RETURNS_TEMPLATE_KEY].includes(
      templateKey
    )
  )
    cleanData._assetEmployeeId = identity.recordId;
  if (templateKey === AssetService.RETURNS_TEMPLATE_KEY)
    cleanData.returnDate = manilaDate();

  const usesAssignedStage =
    template.headReviewRequired !== false || user.role === 'ADMIN';
  const headEmails = usesAssignedStage
    ? await getSubmissionHeads(user.email, user.role)
    : [];
  addWorkflowPolicy(
    cleanData,
    submissionWorkflowPolicy(user, headEmails),
    user.role
  );
  return persistUserForm(
    user.email,
    user.role,
    headEmails,
    templateKey,
    cleanData,
    template.title,
    identity.recordId
  );
}

async function updateMyForm(req, formId, templateKey, data = {}) {
  const user = await requirePerm(req, 'forms.self');
  const identity = await getApplicantIdentity(user);
  const normalizedData = applyApplicantIdentity(data, identity);
  if (templateKey === 'nexus-no-in-out') {
    const reviewer = await getAssignedFormReviewer(user.email);
    if (reviewer?.full_name) normalizedData.reportsTo = reviewer.full_name;
  }

  const template = FORM_TEMPLATES.find((item) => item.key === templateKey);
  if (!template) throw httpError('Choose a valid form template.', 400);
  if (
    template.fields.some(
      (field) => field.name === 'employeeNo' && field.required
    ) &&
    !normalizeEmployeeId(normalizedData.employeeNo)
  )
    throw httpError(
      'Your EmployeeID is not set. Contact HR before editing this form.',
      409
    );
  let cleanData;
  if (templateKey === 'leave-2026') {
    const errors = validateLeaveForm(normalizedData);
    if (errors.length) throw httpError(errors.join(' '), 400);
    await checkPaidLeave(user.email, normalizedData);
    cleanData = {
      name: sanitize(normalizedData.name),
      position: sanitize(normalizedData.position),
      department: sanitize(normalizedData.department),
      employeeNo: normalizeEmployeeId(normalizedData.employeeNo),
      leaveType: sanitize(normalizedData.leaveType),
      otherLeaveType:
        normalizedData.leaveType === 'Others'
          ? sanitize(normalizedData.otherLeaveType)
          : '',
      periods: canonicalLeavePeriods(normalizedData),
      reason: sanitize(normalizedData.reason),
      payType: normalizedData.payType,
      signature: normalizedData.signature
    };
  } else {
    const result = validateUserForm(templateKey, normalizedData);
    if (result.errors.length) throw httpError(result.errors.join(' '), 400);
    cleanData = result.data;
  }

  const connection = await pool.getConnection();
  let releaseAssetTagLock;
  let unlockIdentity;
  let transactionStarted = false;
  try {
    const [candidate] = await connection.execute(
      'SELECT template_key FROM user_forms WHERE id = ? AND user_email = ?',
      [formId, user.email]
    );
    if (
      [AssetService.TEMPLATE_KEY, AssetService.RETURNS_TEMPLATE_KEY].includes(
        candidate[0]?.template_key
      )
    )
      releaseAssetTagLock = await AssetService.acquireAssetTagLock(connection);
    unlockIdentity = await acquireEmployeeIdentityLockForService(connection);
    await connection.beginTransaction();
    transactionStarted = true;
    await lockApplicantIdentity(connection, user.email, identity.recordId);
    const [rows] = await connection.execute(
      `SELECT id, control_no, template_key, form_data, status, review_stage, head_reviewer_email,
        EXISTS (SELECT 1 FROM hr_tasks task WHERE task.resource_type = 'FORM' AND task.resource_id = user_forms.id AND task.owner_email IS NOT NULL) AS task_taken
       FROM user_forms WHERE id = ? AND user_email = ? FOR UPDATE`,
      [formId, user.email]
    );
    if (!rows.length)
      throw httpError('This form does not exist in your submissions.', 404);
    const existingForm = rows[0];
    if (candidate[0]?.template_key !== existingForm.template_key)
      throw httpError(
        'The form changed while you were editing it. Reload and try again.',
        409
      );
    if (Number(existingForm.task_taken))
      throw httpError(
        'This form is being reviewed and can no longer be edited.',
        409
      );
    if (existingForm.template_key !== templateKey) {
      throw httpError('The form type cannot be changed while editing.', 400);
    }
    const savedData =
      typeof existingForm.form_data === 'string'
        ? JSON.parse(existingForm.form_data)
        : existingForm.form_data;
    if (!canEditForm(user.role, { ...existingForm, form_data: savedData })) {
      throw httpError(
        'This form can no longer be edited. It must still be pending with its assigned reviewer.',
        409
      );
    }

    const preservedData = preserveApplicantIdentity(
      cleanData,
      savedData,
      identity
    );
    if (templateKey === 'nexus-no-in-out') {
      if (Object.hasOwn(savedData, 'reportsTo'))
        preservedData.reportsTo = savedData.reportsTo;
      if (Object.hasOwn(savedData, 'witnessName'))
        preservedData.witnessName = savedData.witnessName;
    }
    if (savedData?._workflow) preservedData._workflow = savedData._workflow;
    if (templateKey === 'leave-2026') {
      const employee = await LeaveService.employeeForEmail(
        connection,
        user.email,
        true
      );
      await LeaveService.reserveOffset(
        connection,
        employee,
        Number(existingForm.id),
        preservedData
      );
    }
    if (templateKey === AssetService.TEMPLATE_KEY) {
      preservedData._assetEmployeeId =
        savedData?._assetEmployeeId || identity.recordId;
      await AssetService.assertAccountabilityTagsAvailable(
        connection,
        preservedData.propertyRecords || [],
        existingForm.id
      );
    }
    if (templateKey === AssetService.RETURNS_TEMPLATE_KEY) {
      if (savedData?._assetEmployeeId !== identity.recordId)
        throw httpError(
          'This Returns form no longer matches your employee record.',
          409
        );
      preservedData._assetEmployeeId = identity.recordId;
      preservedData.returnDate = savedData.returnDate;
      preservedData.propertyRecords = await AssetService.prepareReturnAssets(
        connection,
        identity.recordId,
        cleanData.propertyRecords,
        existingForm.id
      );
    }

    await connection.execute(
      'UPDATE user_forms SET form_data = ? WHERE id = ?',
      [JSON.stringify(preservedData), existingForm.id]
    );
    await logAudit(
      user.email,
      'FORM_UPDATED',
      String(existingForm.id),
      `${existingForm.control_no} updated before reviewer approval`,
      connection,
      'FORM'
    );
    await connection.commit();
    transactionStarted = false;
    return {
      ok: true,
      id: existingForm.id,
      controlNo: existingForm.control_no,
      status: existingForm.status
    };
  } catch (error) {
    if (transactionStarted) await connection.rollback();
    throw error;
  } finally {
    await releaseAssetTagLock?.();
    await unlockIdentity?.();
    connection.release();
  }
}

async function persistUserForm(
  email,
  role,
  headEmails,
  templateKey,
  formData,
  description,
  employeeId
) {
  const [headEmail = null, secondaryHeadEmail = null] = headEmails;
  const template = FORM_TEMPLATES.find((item) => item.key === templateKey);
  if (!template) throw httpError('Choose a valid form template.', 400);
  const connection = await pool.getConnection();
  let releaseAssetTagLock;
  let unlockIdentity;
  let transactionStarted = false;
  try {
    if (
      [AssetService.TEMPLATE_KEY, AssetService.RETURNS_TEMPLATE_KEY].includes(
        templateKey
      )
    )
      releaseAssetTagLock = await AssetService.acquireAssetTagLock(connection);
    unlockIdentity = await acquireEmployeeIdentityLockForService(connection);
    await connection.beginTransaction();
    transactionStarted = true;
    if (!employeeId)
      throw httpError(
        'Your employee record is unavailable. Contact HR before submitting a form.',
        409
      );
    await lockApplicantIdentity(connection, email, employeeId);
    const usesAssignedStage =
      template.headReviewRequired !== false || role === 'ADMIN';
    headEmails = usesAssignedStage
      ? await getSubmissionHeads(email, role, connection)
      : [];
    if (['HR', 'ADMIN'].includes(role))
      addWorkflowPolicy(
        formData,
        submissionWorkflowPolicy({ role }, headEmails),
        role
      );
    if (templateKey === AssetService.TEMPLATE_KEY)
      await AssetService.assertAccountabilityTagsAvailable(
        connection,
        formData.propertyRecords || []
      );
    if (templateKey === AssetService.RETURNS_TEMPLATE_KEY) {
      formData.propertyRecords = await AssetService.prepareReturnAssets(
        connection,
        formData._assetEmployeeId,
        formData.propertyRecords
      );
    }
    const [result] = await connection.execute(
      `INSERT INTO user_forms
         (control_no, user_email, template_key, form_data, status, review_stage, head_reviewer_email, secondary_head_reviewer_email, payroll_cutoff_state)
       VALUES (NULL, ?, ?, ?, 'PENDING', ?, ?, ?, ?)`,
      [
        email,
        templateKey,
        JSON.stringify(formData),
        headEmail ? 'HEAD' : 'HR',
        headEmail,
        secondaryHeadEmail,
        templateKey === 'ot-slip' ? 'UNMARKED' : null
      ]
    );
    const id = result.insertId;
    if (templateKey === 'leave-2026' && formData.leaveType === 'Offset') {
      const employee = await LeaveService.employeeForEmail(
        connection,
        email,
        true
      );
      await LeaveService.reserveOffset(
        connection,
        employee,
        Number(id),
        formData
      );
    }
    const year = currentSerialYear();
    const [[existingSequence]] = await connection.execute(
      `SELECT COALESCE(MAX(CAST(SUBSTRING_INDEX(control_no, '-', -1) AS UNSIGNED)), 0) AS sequence_value
       FROM user_forms WHERE template_key = ? AND control_no LIKE ?`,
      [templateKey, `${template.prefix}-${year}-%`]
    );
    await connection.execute(
      `INSERT IGNORE INTO form_serial_sequences (template_key, serial_year, sequence_value)
       VALUES (?, ?, ?)`,
      [templateKey, year, String(existingSequence.sequence_value)]
    );
    const [[sequenceRow]] = await connection.execute(
      `SELECT sequence_value FROM form_serial_sequences
       WHERE template_key = ? AND serial_year = ? FOR UPDATE`,
      [templateKey, year]
    );
    const sequence = BigInt(sequenceRow.sequence_value) + 1n;
    const serialNumber = formatSerialNumber(template, year, sequence);
    await connection.execute(
      'UPDATE form_serial_sequences SET sequence_value = ? WHERE template_key = ? AND serial_year = ?',
      [sequence.toString(), templateKey, year]
    );
    await connection.execute(
      'UPDATE user_forms SET control_no = ? WHERE id = ?',
      [serialNumber, id]
    );
    const [[savedForm]] = await connection.execute(
      'SELECT submitted_at FROM user_forms WHERE id = ?',
      [id]
    );
    await logAudit(
      email,
      'FORM_SUBMITTED',
      String(id),
      `${description} submitted: ${serialNumber}`,
      connection,
      'FORM'
    );
    await Tasks.sync(connection, 'FORM', Number(id), email);
    await connection.commit();
    transactionStarted = false;
    return {
      ok: true,
      id,
      controlNo: serialNumber,
      status: 'PENDING',
      submittedAt: savedForm.submitted_at
    };
  } catch (error) {
    if (transactionStarted) await connection.rollback();
    throw error;
  } finally {
    await releaseAssetTagLock?.();
    await unlockIdentity?.();
    connection.release();
  }
}

function classifiedReviewRowsQuery(reviewScope, columns, joins = '') {
  return `SELECT scoped_review.*, ${reviewOutcomeSql('scoped_review')} AS review_outcome
    FROM (
      SELECT ${columns}, ${reviewScope.reviewContextSql} AS review_context
      FROM user_forms f${joins}
      WHERE ${reviewScope.whereSql}
    ) scoped_review`;
}

async function getFormReviewSummary(reviewer, scope = null, builtScope = null) {
  const reviewScope = builtScope || buildReviewScope(reviewer, scope);
  const ownedFilter =
    reviewer.role === 'HR'
      ? ` AND NOT EXISTS (
          SELECT 1 FROM hr_tasks t
          WHERE t.resource_type = 'FORM'
            AND t.resource_id = scoped_review.id
            AND t.phase = IF(
              scoped_review.review_stage = 'HEAD'
              AND (scoped_review.template_key NOT IN ('nexus-accountability', 'nexus-returns')
                OR JSON_UNQUOTE(JSON_EXTRACT(scoped_review.form_data, '$._workflow.policy')) IN ('ADMIN_ASSIGNED', 'HR_ASSIGNED')),
              'HEAD', 'HR'
            )
            AND t.owner_email IS NOT NULL
            AND LOWER(t.owner_email) <> LOWER(?)
        )`
      : '';
  const summaryColumns = `f.id, f.template_key, f.form_data, f.status, f.review_stage,
    f.head_signature, f.head_signed_by, f.head_signed_at,
    f.head_reviewer_email, f.secondary_head_reviewer_email,
    f.reviewed_by, f.reviewed_at`;
  const [[summary]] = await pool.execute(
    `SELECT COUNT(*) AS total,
            COALESCE(SUM((scoped_review.review_outcome = 'PENDING')${ownedFilter}), 0) AS pending,
            COALESCE(SUM(scoped_review.review_outcome = 'APPROVED'), 0) AS approved,
            COALESCE(SUM(scoped_review.review_outcome = 'REJECTED'), 0) AS rejected
     FROM (${classifiedReviewRowsQuery(reviewScope, summaryColumns)}) scoped_review`,
    [
      ...(ownedFilter ? [reviewer.email] : []),
      ...reviewScope.reviewContextValues,
      ...reviewScope.whereValues
    ]
  );
  return {
    total: Number(summary.total),
    pending: Number(summary.pending),
    approved: Number(summary.approved),
    rejected: Number(summary.rejected)
  };
}

async function listFormsForReview(req, scope = 'HR', filters = {}) {
  const current = await getCurrentUser(req);
  if (!current) await requireFormView(req, current);
  const normalizedScope = String(scope).toUpperCase();
  const isCombinedQueue = normalizedScope === 'ALL';
  const isHead = normalizedScope === 'HEAD';
  const reviewer = await requireFormView(req, current);
  if (
    isHead &&
    !['HEAD', 'OFFICER', 'ADMIN'].includes(reviewer.role) &&
    reviewer.role !== 'HR'
  ) {
    throw httpError('This account cannot view the assigned review queue.', 403);
  }
  if (!isCombinedQueue && !isHead && !['HR', 'ADMIN'].includes(reviewer.role)) {
    throw httpError('This account cannot view the HR review queue.', 403);
  }
  const reviewScopeName = isCombinedQueue ? 'ALL' : isHead ? 'HEAD' : 'HR';
  const reviewScope = buildReviewScope(reviewer, reviewScopeName);
  if (!filters || typeof filters !== 'object' || Array.isArray(filters))
    throw httpError('Choose valid submission dates.', 400);
  const dateFrom = filters.dateFrom || '';
  const dateTo = filters.dateTo || '';
  if (
    (dateFrom && !isValidDate(dateFrom)) ||
    (dateTo && !isValidDate(dateTo)) ||
    (dateFrom && dateTo && dateFrom > dateTo)
  ) {
    throw httpError('Choose a valid submission date range.', 400);
  }
  const dateClauses = [];
  const dateValues = [];
  if (dateFrom) {
    dateClauses.push('scoped_review.submitted_at >= ?');
    dateValues.push(`${dateFrom} 00:00:00`);
  }
  if (dateTo) {
    dateClauses.push(
      'scoped_review.submitted_at < DATE_ADD(?, INTERVAL 1 DAY)'
    );
    dateValues.push(`${dateTo} 00:00:00`);
  }
  const summary = await getFormReviewSummary(
    reviewer,
    reviewScopeName,
    reviewScope
  );
  const listColumns = `f.id, f.control_no, f.user_email, f.review_revision, u.role AS submitter_role,
    COALESCE(NULLIF(applicant_employee.name, ''), NULLIF(u.full_name, ''), '') AS applicant_name,
    f.template_key, f.form_data, f.status, f.review_stage, f.head_reviewer_email, f.secondary_head_reviewer_email,
    f.head_signature, f.head_signed_by, f.head_signed_at, f.hr_signature, f.submitted_at,
    f.payroll_cutoff_state, f.payroll_cutoff_revision,
    f.reviewed_by, f.reviewed_at, f.review_notes,
    COALESCE(NULLIF(reviewer_employee.name, ''), NULLIF(reviewer.full_name, ''), '') AS reviewed_by_name,
    COALESCE(NULLIF(head_signer_employee.name, ''), NULLIF(head_signer.full_name, ''), '') AS head_signed_by_name,
    reviewer.role AS reviewed_by_role`;
  const listJoins = `
    LEFT JOIN user_roles u ON u.email = f.user_email
    LEFT JOIN employees applicant_employee ON applicant_employee.record_id = u.employee_record_id
    LEFT JOIN user_roles reviewer ON reviewer.email = f.reviewed_by
    LEFT JOIN employees reviewer_employee ON reviewer_employee.record_id = reviewer.employee_record_id
    LEFT JOIN user_roles head_signer ON head_signer.email = f.head_signed_by
    LEFT JOIN employees head_signer_employee ON head_signer_employee.record_id = head_signer.employee_record_id`;
  const [rows] = await pool.execute(
    `${classifiedReviewRowsQuery(reviewScope, listColumns, listJoins)}
     ${dateClauses.length ? 'WHERE ' + dateClauses.join(' AND ') : ''}
     ORDER BY scoped_review.submitted_at ASC, scoped_review.id ASC`,
    [
      ...reviewScope.reviewContextValues,
      ...reviewScope.whereValues,
      ...dateValues
    ]
  );
  return {
    forms: await Tasks.attachForms(rows.map(parseForm), reviewer),
    summary
  };
}

async function getFormReviewSummaryForUser(req, scope = 'HR') {
  const current = await getCurrentUser(req);
  if (!current) await requireFormView(req, current);
  const normalizedScope = String(scope).toUpperCase();
  const isCombinedQueue = normalizedScope === 'ALL';
  if (isCombinedQueue) {
    const reviewer = await requireFormView(req, current);
    return getFormReviewSummary(reviewer, 'ALL');
  }
  const isHead = normalizedScope === 'HEAD';
  if (isHead) {
    const reviewer = await requireFormView(req, current);
    if (
      !['HEAD', 'OFFICER', 'ADMIN'].includes(reviewer.role) &&
      reviewer.role !== 'HR'
    ) {
      throw httpError(
        'Only an authorized assigned reviewer or Head HR can review this queue.',
        403
      );
    }
    return getFormReviewSummary(reviewer, 'HEAD');
  }
  if (
    !current.perms.some((permission) =>
      ['forms.review', 'forms.view'].includes(permission)
    ) ||
    !['HR', 'ADMIN'].includes(current.role)
  ) {
    return { total: 0, pending: 0, approved: 0, rejected: 0 };
  }
  const reviewer = await requireFormView(req, current);
  return getFormReviewSummary(reviewer, 'HR');
}

async function getPerformanceForm(req, formId) {
  const user = await requirePerm(req, 'admin.manage');
  if (user.role !== 'ADMIN')
    throw httpError('Only ADMIN can open performance records.', 403);
  const id = Number(formId);
  if (!Number.isSafeInteger(id) || id < 1)
    throw httpError('Choose a valid form.', 400);
  const [[row]] = await pool.execute(
    `SELECT f.*, applicant.role AS submitter_role,
    COALESCE(NULLIF(applicant_employee.name, ''), NULLIF(applicant.full_name, ''), '') AS applicant_name,
    COALESCE(NULLIF(reviewer_employee.name, ''), NULLIF(reviewer.full_name, ''), '') AS reviewed_by_name,
    COALESCE(NULLIF(head_signer_employee.name, ''), NULLIF(head_signer.full_name, ''), '') AS head_signed_by_name,
    reviewer.role AS reviewed_by_role FROM user_forms f
    LEFT JOIN user_roles applicant ON applicant.email = f.user_email
    LEFT JOIN employees applicant_employee ON applicant_employee.record_id = applicant.employee_record_id
    LEFT JOIN user_roles reviewer ON reviewer.email = f.reviewed_by
    LEFT JOIN employees reviewer_employee ON reviewer_employee.record_id = reviewer.employee_record_id
    LEFT JOIN user_roles head_signer ON head_signer.email = f.head_signed_by
    LEFT JOIN employees head_signer_employee ON head_signer_employee.record_id = head_signer.employee_record_id
    WHERE f.id = ?`,
    [id]
  );
  if (!row) throw httpError('Form not found.', 404);
  await logAudit(
    user.email,
    'READ',
    String(id),
    'Viewed form from HR Performance.',
    'FORM'
  );
  return parseForm(row);
}

async function reviewUserForm(
  req,
  formId,
  decision,
  reason = '',
  signature = '',
  hrFields = null,
  expectedReview = null,
  overtimeCutoffMark = null
) {
  const current = await getCurrentUser(req);
  if (!current) await requirePerm(req, 'forms.review');
  const reviewer = current;
  if (!['APPROVED', 'REJECTED'].includes(decision)) {
    throw httpError('Choose Approved or Rejected.', 400);
  }
  const reviewReason = decision === 'REJECTED' ? sanitize(reason) : '';
  if (decision === 'REJECTED' && !reviewReason)
    throw httpError('A reason is required to reject a form.', 400);
  if (String(reason || '').length > 500)
    throw httpError('The review reason must be 500 characters or fewer.', 400);
  const cutoffMark = overtimeCutoffMark == null ? '' : overtimeCutoffMark;
  if (
    typeof cutoffMark !== 'string' ||
    (cutoffMark !== '' && !OVERTIME_CUTOFF_MARKS.has(cutoffMark))
  )
    throw httpError('Choose a valid overtime cutoff mark.', 400);
  const connection = await pool.getConnection();
  let releaseAssetTagLock;
  let unlockIdentity;
  let transactionStarted = false;
  try {
    unlockIdentity = await acquireEmployeeIdentityLockForService(connection);
    const [candidate] = await connection.execute(
      'SELECT template_key, user_email FROM user_forms WHERE id = ?',
      [formId]
    );
    if (
      candidate[0]?.template_key === AssetService.RETURNS_TEMPLATE_KEY ||
      (decision === 'APPROVED' &&
        candidate[0]?.template_key === AssetService.TEMPLATE_KEY)
    )
      releaseAssetTagLock = await AssetService.acquireAssetTagLock(connection);
    await connection.beginTransaction();
    transactionStarted = true;
    if (candidate[0]?.user_email)
      await lockApplicantIdentity(connection, candidate[0].user_email);
    const [rows] = await connection.execute(
      `SELECT f.id, f.control_no, f.status, f.review_stage, f.review_revision,
              f.payroll_cutoff_state, f.payroll_cutoff_revision,
              f.head_reviewer_email, f.secondary_head_reviewer_email,
              f.head_signature, f.head_signed_by, f.head_signed_at, f.hr_signature, f.reviewed_by, f.reviewed_at,
              f.user_email, f.template_key, f.form_data, applicant.role AS submitter_role
       FROM user_forms f LEFT JOIN user_roles applicant ON applicant.email = f.user_email
       WHERE f.id = ? FOR UPDATE`,
      [formId]
    );
    if (!rows.length) throw httpError('This form does not exist.', 404);
    if (candidate[0]?.template_key !== rows[0].template_key)
      throw httpError(
        'The form changed while you were reviewing it. Reload and try again.',
        409
      );
    if (rows[0].status !== 'PENDING')
      throw httpError('This form has already been reviewed.', 409);
    if (normalizeEmail(rows[0].user_email) === normalizeEmail(reviewer.email))
      throw httpError('You cannot review your own form.', 403);
    const template = FORM_TEMPLATES.find(
      (item) => item.key === rows[0].template_key
    );
    const form = parseForm(rows[0]);
    const policy = workflowPolicy(form);
    const submitterRole = form.submitter_role || rows[0].submitter_role;
    if (
      submitterRole === 'HR' &&
      !['HR_ASSIGNED', 'HR_DIRECT'].includes(policy)
    )
      throw httpError(
        'This pending HR form must be converted or held for reviewer correction before it can be reviewed.',
        409
      );
    if (['HR_ASSIGNED', 'HR_DIRECT'].includes(policy)) {
      const expected = expectedReview || {};
      if (
        expected.policy !== policy ||
        expected.stage !== rows[0].review_stage ||
        Number(expected.revision) !== Number(rows[0].review_revision)
      )
        throw httpError(
          'This form changed while it was open. Reload it and review the current stage.',
          409
        );
      if (form.form_data?._workflow?.assignmentState === 'NEEDS_ASSIGNMENT')
        throw httpError(
          'Assign an eligible first reviewer before reviewing this form.',
          409
        );
    }
    const isHead = usesAssignedReviewStage(form, template);
    if (
      !isHead &&
      !(await hasFirstReviewEvidence(connection, rows[0], template))
    )
      throw httpError(
        'This form is missing required first-review evidence and must be corrected before final HR review.',
        409
      );
    if (isHead) {
      await requireFormView(req, reviewer);
      if (!canReviewHeadStage(reviewer, rows[0]))
        throw httpError(
          'Access denied: this form requires its assigned reviewer.',
          403
        );
      if (reviewer.role === 'ADMIN') {
        const [[reporting]] = await connection.execute(
          `SELECT EXISTS (
             SELECT 1 FROM user_roles reporting_account
             WHERE reporting_account.email = ?
               AND (LOWER(TRIM(reporting_account.assigned_head_email)) = LOWER(TRIM(?))
                 OR LOWER(TRIM(reporting_account.secondary_head_email)) = LOWER(TRIM(?)))
           ) AS is_current_report`,
          [rows[0].user_email, reviewer.email, reviewer.email]
        );
        if (!Number(reporting?.is_current_report))
          throw httpError(
            'Access denied: this employee no longer reports to this Admin.',
            403
          );
      }
    } else {
      await requirePerm(req, 'forms.review');
      if (reviewer.role !== 'HR') {
        throw httpError(
          'Only HR may review forms forwarded to the HR stage.',
          403
        );
      }
    }
    if (reviewer.role === 'HR')
      await Tasks.assertOwner(connection, 'FORM', Number(formId), reviewer);
    validateApprovalSignature(
      isHead,
      decision,
      signature,
      rows[0].template_key,
      submitterRole,
      reviewer.role,
      policy
    );
    const isForwarding = isHead && decision === 'APPROVED';
    let calculatedLeaveData = null;
    if (
      decision === 'APPROVED' &&
      rows[0].template_key === 'leave-2026' &&
      !isForwarding
    ) {
      calculatedLeaveData =
        typeof rows[0].form_data === 'string'
          ? JSON.parse(rows[0].form_data)
          : { ...rows[0].form_data };
      const employee = await LeaveService.employeeForEmail(
        connection,
        rows[0].user_email,
        true
      );
      await LeaveService.validatePaidLeave(
        connection,
        employee,
        rows[0].user_email,
        calculatedLeaveData,
        formId
      );
      const balances = await LeaveService.getBalances(
        connection,
        employee,
        rows[0].user_email,
        Number(
          String(
            LeaveRules.periods(calculatedLeaveData)[0]?.dateFrom || ''
          ).slice(0, 4)
        )
      );
      calculatedLeaveData.slBalance = balances.SL;
      calculatedLeaveData.vlBalance = balances.VL;
      calculatedLeaveData.leaveBalances = balances.balances;
    }
    const isHrFinal =
      !isHead && submitterRole === 'HR' && reviewer.role === 'HR';
    if (rows[0].template_key === 'leave-2026' && form.leaveType === 'Offset') {
      if (decision === 'REJECTED')
        await LeaveService.releaseOffsetReservation(connection, Number(formId));
      else if (!isForwarding && decision === 'APPROVED') {
        const data = calculatedLeaveData || form.form_data;
        await LeaveService.employeeForEmail(
          connection,
          rows[0].user_email,
          true
        );
        await LeaveService.consumeOffset(connection, Number(formId), data);
      }
    }
    if (
      decision === 'APPROVED' &&
      !isForwarding &&
      rows[0].template_key === 'official-business-trip' &&
      form.form_data?.forOffset === true
    ) {
      const employee = await LeaveService.employeeForEmail(
        connection,
        rows[0].user_email,
        true
      );
      await LeaveService.awardOffset(connection, employee, Number(formId));
    }
    if (
      decision === 'APPROVED' &&
      !isForwarding &&
      rows[0].template_key === AssetService.RETURNS_TEMPLATE_KEY
    )
      await AssetService.assertReturnAssetsAvailable(
        connection,
        form.form_data,
        formId
      );
    if (
      decision === 'APPROVED' &&
      rows[0].template_key === AssetService.TEMPLATE_KEY &&
      !isForwarding
    )
      await AssetService.assertAccountabilityTagsAvailable(
        connection,
        AssetService.propertyRows(rows[0]),
        formId
      );
    if (isForwarding) {
      await connection.execute(
        `UPDATE user_forms SET review_stage = 'HR', head_signature = ?, head_signed_by = ?,
           head_signed_at = CURRENT_TIMESTAMP, review_revision = review_revision + 1
         WHERE id = ?`,
        [signature, reviewer.email, formId]
      );
      await logAudit(
        reviewer.email,
        'FORM_HEAD_SIGNED',
        String(formId),
        `${rows[0].control_no} forwarded to HR`,
        connection,
        'FORM'
      );
      await Tasks.settleFormPhase(
        connection,
        Number(formId),
        'HEAD',
        'COMPLETED',
        reviewer.email,
        'Immediate reviewer signed and forwarded the form to HR.'
      );
      await Tasks.settleFormPhase(
        connection,
        Number(formId),
        'HR',
        'ARCHIVED',
        reviewer.email,
        'An HR phase row existed before the assigned reviewer signed.'
      );
      await Tasks.sync(
        connection,
        'FORM',
        Number(formId),
        reviewer.email,
        'FORM_REVIEWED'
      );
      await connection.commit();
      transactionStarted = false;
      return { ok: true, status: 'PENDING', reviewStage: 'HR' };
    }
    if (
      !isHead &&
      rows[0].review_stage !== 'HR' &&
      template?.headReviewRequired !== false
    )
      throw httpError(
        'This form has not yet been forwarded by its assigned reviewer.',
        409
      );
    if (cutoffMark) {
      const eligibleFinalApproval =
        decision === 'APPROVED' &&
        !isHead &&
        reviewer.role === 'HR' &&
        rows[0].review_stage === 'HR' &&
        rows[0].template_key === 'ot-slip' &&
        rows[0].payroll_cutoff_state === 'UNMARKED';
      if (!eligibleFinalApproval)
        throw httpError(
          'Only a new overtime request can be marked during final HR approval.',
          409
        );
    }

    let updatedFormData = calculatedLeaveData;
    if (hrFields !== null && hrFields !== undefined)
      throw httpError('Leave balances are managed from Leave Allowance.', 400);

    if (decision === 'APPROVED' && isHrFinal) {
      updatedFormData =
        updatedFormData ||
        (typeof rows[0].form_data === 'string'
          ? JSON.parse(rows[0].form_data)
          : { ...rows[0].form_data });
      // Snapshot the recipient only on successful new approvals; old forms get no synthetic notices.
      const [heads] = await connection.execute(
        "SELECT email FROM user_roles WHERE role = 'HR' AND active = 1 AND is_hr_head = 1"
      );
      updatedFormData.hrApprovalNoticeTo = heads
        .map((head) => head.email.toLowerCase())
        .filter(
          (email) =>
            email !== reviewer.email.toLowerCase() &&
            email !== rows[0].user_email.toLowerCase()
        );
    }

    if (updatedFormData) {
      await connection.execute(
        `UPDATE user_forms SET status = ?, reviewed_by = ?, reviewed_at = CURRENT_TIMESTAMP,
           review_notes = ?, hr_signature = ?, form_data = ?,
           review_revision = review_revision + 1
         WHERE id = ?`,
        [
          decision,
          reviewer.email,
          reviewReason,
          decision === 'APPROVED' ? signature : null,
          JSON.stringify(updatedFormData),
          formId
        ]
      );
    } else {
      await connection.execute(
        `UPDATE user_forms SET status = ?, reviewed_by = ?, reviewed_at = CURRENT_TIMESTAMP,
           review_notes = ?, hr_signature = ?, review_revision = review_revision + 1
         WHERE id = ?`,
        [
          decision,
          reviewer.email,
          reviewReason,
          decision === 'APPROVED' ? signature : null,
          formId
        ]
      );
    }
    if (cutoffMark)
      await saveOvertimeCutoffMark(connection, rows[0], reviewer, cutoffMark);
    await logAudit(
      reviewer.email,
      'FORM_REVIEWED',
      String(formId),
      `${rows[0].control_no} marked ${decision}`,
      connection,
      'FORM'
    );
    await Tasks.sync(
      connection,
      'FORM',
      Number(formId),
      reviewer.email,
      'FORM_REVIEWED'
    );
    await connection.commit();
    transactionStarted = false;
    return { ok: true, status: decision };
  } catch (error) {
    if (transactionStarted) await connection.rollback();
    throw error;
  } finally {
    await releaseAssetTagLock?.();
    await unlockIdentity?.();
    connection.release();
  }
}

async function saveOvertimeCutoffMark(connection, form, reviewer, mark) {
  const previous = form.payroll_cutoff_state;
  const revision = Number(form.payroll_cutoff_revision ?? 0);
  if (
    !OVERTIME_CUTOFF_STATES.has(previous) ||
    !OVERTIME_CUTOFF_MARKS.has(mark) ||
    !Number.isSafeInteger(revision) ||
    revision < 0
  )
    throw httpError('This overtime request cannot be marked.', 409);
  if (previous === mark) return { state: previous, revision, unchanged: true };

  const [result] = await connection.execute(
    `UPDATE user_forms
     SET payroll_cutoff_state = ?, payroll_cutoff_by = ?,
         payroll_cutoff_at = CURRENT_TIMESTAMP,
         payroll_cutoff_revision = payroll_cutoff_revision + 1
     WHERE id = ? AND payroll_cutoff_state = ? AND payroll_cutoff_revision = ?`,
    [mark, reviewer.email, form.id, previous, revision]
  );
  if (Number(result.affectedRows) !== 1)
    throw httpError(
      'This overtime cutoff mark changed. Reload the form and try again.',
      409
    );
  await logAudit(
    reviewer.email,
    'FORM_OVERTIME_CUTOFF_CHANGED',
    String(form.id),
    `Overtime cutoff mark changed from ${previous} to ${mark}`,
    connection,
    'FORM'
  );
  return { state: mark, revision: revision + 1, unchanged: false };
}

async function setOvertimeCutoffMark(req, formId, mark, expectedRevision) {
  const reviewer = await requirePerm(req, 'forms.review');
  if (reviewer.role !== 'HR')
    throw httpError('Only HR may mark an overtime cutoff.', 403);
  const id = Number(formId);
  if (!Number.isSafeInteger(id) || id < 1)
    throw httpError('Choose a valid form.', 400);
  if (!OVERTIME_CUTOFF_MARKS.has(mark))
    throw httpError('Choose a valid overtime cutoff mark.', 400);
  const revision = expectedRevision;
  if (
    typeof revision !== 'number' ||
    !Number.isSafeInteger(revision) ||
    revision < 0
  )
    throw httpError('Reload the form and try again.', 400);

  const reviewScope = buildReviewScope(reviewer, 'ALL');
  const connection = await pool.getConnection();
  let transactionStarted = false;
  try {
    await connection.beginTransaction();
    transactionStarted = true;
    const [rows] = await connection.execute(
      `SELECT f.id, f.control_no, f.user_email, f.template_key, f.status,
              f.review_stage, f.payroll_cutoff_state, f.payroll_cutoff_revision
       FROM user_forms f
       WHERE f.id = ? AND ${reviewScope.whereSql}
       FOR UPDATE`,
      [id, ...reviewScope.whereValues]
    );
    if (!rows.length)
      throw httpError('This form is not available for cutoff marking.', 404);
    const form = rows[0];
    if (normalizeEmail(form.user_email) === normalizeEmail(reviewer.email))
      throw httpError('You cannot mark your own overtime request.', 403);
    if (
      form.template_key !== 'ot-slip' ||
      form.status !== 'APPROVED' ||
      form.review_stage !== 'HR' ||
      !OVERTIME_CUTOFF_STATES.has(form.payroll_cutoff_state)
    )
      throw httpError(
        'Only an approved, eligible overtime request can be marked.',
        409
      );
    if (Number(form.payroll_cutoff_revision) !== revision)
      throw httpError(
        'This overtime cutoff mark changed. Reload the form and try again.',
        409
      );

    const saved = await saveOvertimeCutoffMark(
      connection,
      form,
      reviewer,
      mark
    );
    await connection.commit();
    transactionStarted = false;
    return {
      ok: true,
      payroll_cutoff_state: saved.state,
      payroll_cutoff_revision: saved.revision,
      unchanged: saved.unchanged
    };
  } catch (error) {
    if (transactionStarted) await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

module.exports = {
  getPerformanceForm,
  LEAVE_TYPES,
  validateLeaveForm,
  validateUserForm,
  validateApprovalSignature,
  formatSerialNumber,
  currentSerialYear,
  canEditForm,
  listMyForms,
  searchFormEmployees,
  submitLeaveForm,
  submitUserForm,
  updateMyForm,
  listFormsForReview,
  getFormReviewSummaryForUser,
  reviewUserForm,
  setOvertimeCutoffMark
};
