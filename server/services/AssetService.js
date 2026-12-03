const { pool } = require('../db/database');
const { requireEmployeeAccess, requirePerm } = require('../middleware/Auth');
const { httpError } = require('../utils/HttpError');
const { isValidDate, sanitize } = require('../utils/Validation');
const {
  normalizeAssetTag,
  duplicateAssetTagIndexes
} = require('../../shared/FormValidation');

const TEMPLATE_KEY = 'nexus-accountability';
const lockName = "CONCAT('hris:asset-tags:', MD5(DATABASE()))";
const recordFields = [
  'particulars',
  'quantity',
  'tagNumber',
  'dateIssued',
  'dateReturned',
  'remarks'
];
const approvedRecordsSql = `SELECT id, user_email, control_no,
    JSON_EXTRACT(form_data, '$._assetEmployeeId') AS asset_employee_id,
    JSON_EXTRACT(form_data, '$.propertyRecords') AS property_records,
    ${recordFields
      .map(
        (field) => `JSON_EXTRACT(form_data, '$.${field}') AS legacy_${field}`
      )
      .join(',\n    ')}
  FROM user_forms WHERE template_key = ? AND status = 'APPROVED'`;

function parseJson(value) {
  if (Buffer.isBuffer(value)) value = value.toString('utf8');
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch (_) {
    return value;
  }
}

function propertyRows(form) {
  const data = parseJson(form.form_data) || {};
  const rows = parseJson(form.property_records ?? data.propertyRecords);
  if (Array.isArray(rows)) return rows;
  const legacy = Object.fromEntries(
    recordFields.map((field) => [
      field,
      parseJson(form[`legacy_${field}`] ?? data[field]) ?? ''
    ])
  );
  return recordFields.some((field) => String(legacy[field] ?? '').trim())
    ? [legacy]
    : [];
}

function employeeForForm(form, employees) {
  const data = parseJson(form.form_data) || {};
  const reference = parseJson(form.asset_employee_id ?? data._assetEmployeeId);
  if (reference !== null && reference !== undefined && String(reference))
    return (
      employees.find((employee) => employee.record_id === String(reference)) ||
      null
    );
  const owner = String(form.user_email || '')
    .trim()
    .toLowerCase();
  const matches = employees.filter(
    (employee) =>
      String(employee.personal_email || '')
        .trim()
        .toLowerCase() === owner
  );
  return matches.length === 1 ? matches[0] : null;
}

function validQuantity(value) {
  const quantity = Number(value);
  return Number.isSafeInteger(quantity) && quantity > 0 ? quantity : null;
}

function projectAssets(employees, forms) {
  const grouped = new Map();
  for (const form of forms) {
    const employee = employeeForForm(form, employees);
    if (!employee) continue;
    let group = grouped.get(employee.record_id);
    if (!group) {
      group = {
        employee: {
          recordId: employee.record_id,
          no: employee.seq_no,
          name: employee.name || '',
          employeeId: employee.emp_no || '',
          archived: (employee.record_status || 'Active') === 'Archived'
        },
        currentAssets: [],
        returnedAssets: [],
        forms: [],
        currentCount: 0
      };
      grouped.set(employee.record_id, group);
    }
    group.forms.push({
      id: String(form.id),
      controlNo: form.control_no || ''
    });
    propertyRows(form).forEach((record, index) => {
      const rawReturnDate = String(record?.dateReturned || '').trim();
      const returned = Boolean(rawReturnDate && isValidDate(rawReturnDate));
      const quantity = validQuantity(record?.quantity);
      const asset = {
        formId: String(form.id),
        controlNo: form.control_no || '',
        rowIndex: index,
        particulars: String(record?.particulars || ''),
        quantity,
        tagNumber: String(record?.tagNumber || ''),
        dateIssued: String(record?.dateIssued || ''),
        dateReturned: rawReturnDate,
        remarks: String(record?.remarks || '')
      };
      if (returned) group.returnedAssets.push(asset);
      else {
        group.currentAssets.push(asset);
        if (quantity) group.currentCount += quantity;
      }
    });
  }
  return [...grouped.values()].sort(
    (left, right) =>
      Number(left.employee.no || 0) - Number(right.employee.no || 0) ||
      String(left.employee.recordId).localeCompare(
        String(right.employee.recordId)
      )
  );
}

async function loadApprovedRecords(connection) {
  const [forms] = await connection.execute(approvedRecordsSql, [TEMPLATE_KEY]);
  return forms;
}

async function loadEmployees(connection) {
  const [employees] = await connection.execute(
    `SELECT record_id, seq_no, name, emp_no, personal_email, record_status
     FROM employees`
  );
  return employees;
}

async function acquireAssetTagLock(connection) {
  let acquired;
  try {
    [[{ acquired }]] = await connection.execute(
      `SELECT GET_LOCK(${lockName}, 5) AS acquired`
    );
  } catch (error) {
    connection.destroy();
    throw error;
  }
  if (Number(acquired) !== 1)
    throw httpError(
      'Company asset tags are being checked. Please try again.',
      409
    );
  return async () => {
    try {
      const [[{ released }]] = await connection.execute(
        `SELECT RELEASE_LOCK(${lockName}) AS released`
      );
      if (Number(released) !== 1)
        throw new Error('Could not release the company asset tag lock.');
    } catch (error) {
      connection.destroy();
      throw error;
    }
  };
}

function assertTagRows(rows) {
  if (!Array.isArray(rows) || rows.length > 100)
    throw httpError('Check tags for at most 100 property rows.', 400);
  return rows.map((row) => {
    if (!row || typeof row !== 'object' || Array.isArray(row))
      throw httpError('Enter valid property rows.', 400);
    const tag = row.tagNumber ?? '';
    if (typeof tag !== 'string' || tag.length > 500)
      throw httpError('Tag # must be 500 characters or fewer.', 400);
    return sanitize(tag);
  });
}

async function duplicateIndexes(connection, tags, excludeFormId = null) {
  const forms = await loadApprovedRecords(connection);
  const heldTags = forms
    .filter((form) => String(form.id) !== String(excludeFormId ?? ''))
    .flatMap((form) =>
      propertyRows(form)
        .filter((row) => {
          const returned = String(row?.dateReturned || '').trim();
          return !returned || !isValidDate(returned);
        })
        .map((row) => normalizeAssetTag(row?.tagNumber))
        .filter(Boolean)
    );
  return duplicateAssetTagIndexes(tags, heldTags);
}

async function checkAccountabilityTags(req, rows) {
  await requirePerm(req, 'forms.self');
  const tags = assertTagRows(rows);
  const conflictIndexes = await duplicateIndexes(pool, tags);
  return { conflictIndexes };
}

async function assertAccountabilityTagsAvailable(
  connection,
  rows,
  excludeFormId = null
) {
  const tags = rows.map((row) => String(row?.tagNumber || ''));
  const conflicts = await duplicateIndexes(connection, tags, excludeFormId);
  if (conflicts.length)
    throw httpError(
      `Row ${conflicts[0] + 1}: Tag # is already used by a currently held asset. Change duplicate tags before submitting, saving, or approving this form.`,
      409
    );
}

async function listEmployeeAssets(req) {
  await requireEmployeeAccess(req, 'emp.read');
  const forms = await loadApprovedRecords(pool);
  const employees = await loadEmployees(pool);
  return projectAssets(employees, forms).map((group) => ({
    no: group.employee.no,
    recordId: group.employee.recordId,
    name: group.employee.name,
    employeeId: group.employee.employeeId,
    assetCount: group.currentCount
  }));
}

async function getEmployeeAssets(req, recordId) {
  await requireEmployeeAccess(req, 'emp.read');
  if (
    typeof recordId !== 'string' ||
    !recordId.trim() ||
    recordId.length > 191 ||
    /[\u0000-\u001f\u007f]/.test(recordId)
  )
    throw httpError('Choose a valid employee record.', 400);
  const forms = await loadApprovedRecords(pool);
  const employees = await loadEmployees(pool);
  const group = projectAssets(employees, forms).find(
    (item) => item.employee.recordId === recordId
  );
  if (!group)
    throw httpError('No approved assets were found for this employee.', 404);
  const ids = [...new Set(group.forms.map((form) => form.id))];
  const approvedForms = [];
  for (let start = 0; start < ids.length; start += 500) {
    const batch = ids.slice(start, start + 500);
    const placeholders = batch.map(() => '?').join(',');
    const [rows] = await pool.execute(
      `SELECT f.id, f.control_no, f.user_email, f.template_key, f.form_data,
              f.status, f.review_stage, f.head_reviewer_email, f.head_signature,
              f.head_signed_by, f.head_signed_at, f.hr_signature, f.submitted_at,
              f.reviewed_by, f.reviewed_at, f.review_notes,
              COALESCE(NULLIF(reviewer.full_name, ''), 'HR/Admin') AS reviewed_by_name,
              reviewer.role AS reviewed_by_role,
              COALESCE(JSON_UNQUOTE(JSON_EXTRACT(f.form_data, '$._workflow.submitterRole')), applicant.role) AS submitter_role
       FROM user_forms f LEFT JOIN user_roles applicant ON applicant.email = f.user_email
       LEFT JOIN user_roles reviewer ON reviewer.email = f.reviewed_by
       WHERE f.id IN (${placeholders}) AND f.template_key = ? AND f.status = 'APPROVED'
       ORDER BY f.submitted_at, f.id`,
      [...batch, TEMPLATE_KEY]
    );
    approvedForms.push(
      ...rows.map((form) => ({
        ...form,
        form_data: parseJson(form.form_data)
      }))
    );
  }
  return {
    employee: group.employee,
    currentCount: group.currentCount,
    currentAssets: group.currentAssets,
    returnedAssets: group.returnedAssets,
    forms: approvedForms
  };
}

module.exports = {
  TEMPLATE_KEY,
  acquireAssetTagLock,
  assertAccountabilityTagsAvailable,
  checkAccountabilityTags,
  listEmployeeAssets,
  getEmployeeAssets,
  projectAssets,
  propertyRows
};
