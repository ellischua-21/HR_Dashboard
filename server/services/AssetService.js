const { pool } = require('../db/database');
const { requireEmployeeAccess, requirePerm } = require('../middleware/Auth');
const { httpError } = require('../utils/HttpError');
const { isValidDate, sanitize } = require('../utils/Validation');
const { getAccountEmployee } = require('../utils/EmployeeIdentity');
const { canEditForm } = require('../../shared/FormStatus');
const {
  normalizeAssetTag,
  duplicateAssetTagIndexes
} = require('../../shared/FormValidation');

const TEMPLATE_KEY = 'nexus-accountability';
const RETURNS_TEMPLATE_KEY = 'nexus-returns';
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
const approvedReturnsSql = `SELECT id, control_no,
    JSON_EXTRACT(form_data, '$._assetEmployeeId') AS asset_employee_id,
    JSON_EXTRACT(form_data, '$.returnDate') AS return_date,
    JSON_EXTRACT(form_data, '$.propertyRecords') AS property_records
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
      String(employee.account_email || '')
        .trim()
        .toLowerCase() === owner
  );
  return matches.length === 1 ? matches[0] : null;
}

function validQuantity(value) {
  const quantity = Number(value);
  return Number.isSafeInteger(quantity) && quantity > 0 ? quantity : null;
}

function employeeForReturn(form, employees) {
  const data = parseJson(form.form_data) || {};
  const recordId = String(
    parseJson(form.asset_employee_id ?? data._assetEmployeeId) || ''
  );
  return employees.find((employee) => employee.record_id === recordId) || null;
}

function projectAssets(employees, forms, returnForms = []) {
  const grouped = new Map();
  const sourceRows = new Map();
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
          company: employee.company || '',
          department: employee.department || '',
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
      sourceRows.set(`${asset.formId}:${asset.rowIndex}`, {
        group,
        asset,
        returned
      });
      if (returned) group.returnedAssets.push(asset);
      else {
        group.currentAssets.push(asset);
        if (quantity) group.currentCount += quantity;
      }
    });
  }
  const returnCandidates = new Map();
  for (const form of returnForms) {
    const employee = employeeForReturn(form, employees);
    const group = employee && grouped.get(employee.record_id);
    if (!group) continue;
    group.forms.push({ id: String(form.id), controlNo: form.control_no || '' });
    const data = parseJson(form.form_data) || {};
    const returnDate = parseJson(form.return_date ?? data.returnDate);
    if (!isValidDate(returnDate)) continue;
    propertyRows(form).forEach((record) => {
      const sourceFormId = String(record?.sourceFormId || '');
      const sourceRowIndex = Number(record?.sourceRowIndex);
      if (
        !/^\d+$/.test(sourceFormId) ||
        !Number.isSafeInteger(sourceRowIndex) ||
        sourceRowIndex < 0
      )
        return;
      const key = `${sourceFormId}:${sourceRowIndex}`;
      const source = sourceRows.get(key);
      if (!source || source.group !== group || source.returned) return;
      const candidates = returnCandidates.get(key) || [];
      candidates.push({ form, returnDate, source });
      returnCandidates.set(key, candidates);
    });
  }
  for (const candidates of returnCandidates.values()) {
    if (candidates.length !== 1) continue;
    const [{ form, returnDate, source }] = candidates;
    const { group, asset } = source;
    group.currentAssets.splice(group.currentAssets.indexOf(asset), 1);
    if (asset.quantity) group.currentCount -= asset.quantity;
    group.returnedAssets.push({
      ...asset,
      dateReturned: returnDate,
      returnFormId: String(form.id),
      returnControlNo: form.control_no || ''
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

async function loadApprovedReturns(connection) {
  const [forms] = await connection.execute(approvedReturnsSql, [
    RETURNS_TEMPLATE_KEY
  ]);
  return forms;
}

async function loadInventoryProjection(connection) {
  const forms = await loadApprovedRecords(connection);
  const returns = await loadApprovedReturns(connection);
  const employees = await loadEmployees(connection);
  return projectAssets(employees, forms, returns);
}

async function getCurrentAssetCount(connection, employeeRecordId) {
  const projection = await loadInventoryProjection(connection);
  const group = projection.find(
    (item) => item.employee.recordId === String(employeeRecordId)
  );
  return Number(group?.currentCount || 0);
}

async function loadEmployees(connection) {
  const [employees] = await connection.execute(
    `SELECT e.record_id, e.seq_no, e.name, e.emp_no, e.company, e.department,
            e.record_status, u.email AS account_email
     FROM employees e LEFT JOIN user_roles u ON u.employee_record_id = e.record_id`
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
  const groups = await loadInventoryProjection(connection);
  const heldTags = groups.flatMap((group) =>
    group.currentAssets
      .filter((asset) => String(asset.formId) !== String(excludeFormId ?? ''))
      .map((asset) => normalizeAssetTag(asset.tagNumber))
      .filter(Boolean)
  );
  return duplicateAssetTagIndexes(tags, heldTags);
}

function sourceKey(formId, rowIndex) {
  return `${formId}:${rowIndex}`;
}

async function pendingReturnReferences(connection, excludeFormId = null) {
  const [forms] = await connection.execute(
    `SELECT id, JSON_EXTRACT(form_data, '$.propertyRecords') AS property_records
     FROM user_forms WHERE template_key = ? AND status = 'PENDING'`,
    [RETURNS_TEMPLATE_KEY]
  );
  const reserved = new Set();
  forms.forEach((form) => {
    if (String(form.id) === String(excludeFormId ?? '')) return;
    propertyRows(form).forEach((row) => {
      const formId = Number(row?.sourceFormId);
      const rowIndex = Number(row?.sourceRowIndex);
      if (
        Number.isSafeInteger(formId) &&
        formId > 0 &&
        Number.isSafeInteger(rowIndex) &&
        rowIndex >= 0
      )
        reserved.add(sourceKey(formId, rowIndex));
    });
  });
  return reserved;
}

async function getMyReturnableAssets(req, excludeFormId = null) {
  const user = await requirePerm(req, 'forms.self');
  const employee = await getAccountEmployee(user.email);
  if (!employee)
    throw httpError(
      'A unique employee record must be linked to this account.',
      403
    );
  let excludedId = null;
  if (
    excludeFormId !== null &&
    excludeFormId !== undefined &&
    excludeFormId !== ''
  ) {
    excludedId = Number(excludeFormId);
    if (!Number.isSafeInteger(excludedId) || excludedId < 1)
      throw httpError('Choose a valid Returns form.', 400);
    const [[form]] = await pool.execute(
      `SELECT f.id, f.template_key, f.status, f.review_stage,
         f.head_reviewer_email, f.secondary_head_reviewer_email,
         JSON_EXTRACT(f.form_data, '$._workflow.policy') AS workflow_policy,
         JSON_EXTRACT(f.form_data, '$._workflow.submitterRole') AS submitter_role,
         EXISTS (SELECT 1 FROM hr_tasks t WHERE t.resource_type = 'FORM'
           AND t.resource_id = f.id AND t.owner_email IS NOT NULL) AS task_taken
       FROM user_forms f WHERE f.id = ? AND LOWER(f.user_email) = LOWER(?)`,
      [excludedId, user.email]
    );
    if (!form || form.template_key !== RETURNS_TEMPLATE_KEY)
      throw httpError('This Returns form cannot be edited.', 404);
    form.form_data = {
      _workflow: {
        policy: parseJson(form.workflow_policy),
        submitterRole: parseJson(form.submitter_role)
      }
    };
    if (!canEditForm(user.role, form))
      throw httpError('This Returns form can no longer be edited.', 409);
  }
  const groups = await loadInventoryProjection(pool);
  const group = groups.find(
    (item) => item.employee.recordId === employee.record_id
  );
  const reserved = await pendingReturnReferences(pool, excludedId);
  return (group?.currentAssets || []).map((asset) => ({
    formId: Number(asset.formId),
    rowIndex: asset.rowIndex,
    particulars: asset.particulars,
    quantity: asset.quantity,
    tagNumber: asset.tagNumber,
    dateIssued: asset.dateIssued,
    sourceControlNo: asset.controlNo,
    available: !reserved.has(sourceKey(asset.formId, asset.rowIndex))
  }));
}

async function prepareReturnAssets(
  connection,
  employeeRecordId,
  references,
  excludeFormId = null
) {
  if (
    !Array.isArray(references) ||
    !references.length ||
    references.length > 100
  )
    throw httpError('Select between 1 and 100 assets to return.', 400);
  const groups = await loadInventoryProjection(connection);
  const group = groups.find(
    (item) => item.employee.recordId === String(employeeRecordId)
  );
  const current = new Map(
    (group?.currentAssets || []).map((asset) => [
      sourceKey(asset.formId, asset.rowIndex),
      asset
    ])
  );
  const reserved = await pendingReturnReferences(connection, excludeFormId);
  const seen = new Set();
  return references.map((reference) => {
    const formId = Number(reference?.formId);
    const rowIndex = Number(reference?.rowIndex);
    const key = sourceKey(formId, rowIndex);
    const asset = current.get(key);
    if (
      !Number.isSafeInteger(formId) ||
      formId < 1 ||
      !Number.isSafeInteger(rowIndex) ||
      rowIndex < 0 ||
      seen.has(key) ||
      !asset ||
      reserved.has(key)
    )
      throw httpError(
        'One or more selected assets are no longer available to return. Reload the list and try again.',
        409
      );
    seen.add(key);
    return {
      sourceFormId: formId,
      sourceRowIndex: rowIndex,
      sourceControlNo: asset.controlNo,
      particulars: asset.particulars,
      quantity: asset.quantity,
      tagNumber: asset.tagNumber,
      dateIssued: asset.dateIssued,
      returnRemarks: reference.returnRemarks || ''
    };
  });
}

async function assertReturnAssetsAvailable(connection, formData, formId) {
  const rows = propertyRows({ form_data: formData });
  const references = rows.map((row) => ({
    formId: row?.sourceFormId,
    rowIndex: row?.sourceRowIndex
  }));
  await prepareReturnAssets(
    connection,
    formData?._assetEmployeeId,
    references,
    formId
  );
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

async function listEmployeeAssets(req, filters = {}) {
  await requireEmployeeAccess(req, 'emp.read');
  const groups = await loadInventoryProjection(pool);
  const search = String(filters.search || '')
    .trim()
    .slice(0, 191)
    .toLowerCase();
  const company = String(filters.company || '').trim();
  const department = String(filters.department || '').trim();
  if (company.length > 191 || department.length > 191)
    throw httpError('Choose a valid asset filter.', 400);
  return groups
    .filter(
      (group) =>
        (!search ||
          `${group.employee.name} ${group.employee.employeeId}`
            .toLowerCase()
            .includes(search)) &&
        (!company || group.employee.company === company) &&
        (!department || group.employee.department === department)
    )
    .map((group) => ({
      no: group.employee.no,
      recordId: group.employee.recordId,
      name: group.employee.name,
      employeeId: group.employee.employeeId,
      company: group.employee.company,
      department: group.employee.department,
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
  const group = (await loadInventoryProjection(pool)).find(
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
              COALESCE(NULLIF(applicant_employee.name, ''), NULLIF(applicant.full_name, ''), '') AS applicant_name,
              f.status, f.review_stage, f.head_reviewer_email, f.head_signature,
              f.head_signed_by, f.head_signed_at, f.hr_signature, f.submitted_at,
              f.reviewed_by, f.reviewed_at, f.review_notes,
              COALESCE(NULLIF(reviewer_employee.name, ''), NULLIF(reviewer.full_name, ''), '') AS reviewed_by_name,
              COALESCE(NULLIF(head_signer_employee.name, ''), NULLIF(head_signer.full_name, ''), '') AS head_signed_by_name,
              reviewer.role AS reviewed_by_role,
              COALESCE(JSON_UNQUOTE(JSON_EXTRACT(f.form_data, '$._workflow.submitterRole')), applicant.role) AS submitter_role
       FROM user_forms f LEFT JOIN user_roles applicant ON applicant.email = f.user_email
       LEFT JOIN employees applicant_employee ON applicant_employee.record_id = applicant.employee_record_id
       LEFT JOIN user_roles reviewer ON reviewer.email = f.reviewed_by
       LEFT JOIN employees reviewer_employee ON reviewer_employee.record_id = reviewer.employee_record_id
       LEFT JOIN user_roles head_signer ON head_signer.email = f.head_signed_by
       LEFT JOIN employees head_signer_employee ON head_signer_employee.record_id = head_signer.employee_record_id
       WHERE f.id IN (${placeholders}) AND f.template_key IN (?, ?) AND f.status = 'APPROVED'
       ORDER BY f.submitted_at, f.id`,
      [...batch, TEMPLATE_KEY, RETURNS_TEMPLATE_KEY]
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
  RETURNS_TEMPLATE_KEY,
  acquireAssetTagLock,
  assertAccountabilityTagsAvailable,
  assertReturnAssetsAvailable,
  prepareReturnAssets,
  checkAccountabilityTags,
  getMyReturnableAssets,
  listEmployeeAssets,
  getEmployeeAssets,
  projectAssets,
  getCurrentAssetCount,
  propertyRows
};
