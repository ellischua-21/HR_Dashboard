let META = null,
  EQ = { sortKey: 'seq_no', sortDir: 'asc' },
  PENDING = null,
  CUR = null,
  IMP = null,
  HEAD_OPTIONS = [];
let importVersion = 0;
let validatedImport = null;
let registrationReviewerSearch = null;
let registrationSecondarySearch = null;
let restoreStatusResolve = null;
let responsibilityHandover = null;
let reviewerCorrection = null;
const archiveFilterValues = { company: new Set(), department: new Set() };
let archiveFilterValuesReady = false;
window.addEventListener('employee-options-changed', () => {
  META = null;
});
const TABLES = {
  siblings: {
    title: 'Siblings',
    count: 'No. Of Siblings',
    cols: [
      ['name', 'Name'],
      ['address', 'Address'],
      ['contact', 'Contact No.'],
      ['occupation', 'Occupation']
    ]
  },
  children: {
    title: 'Children',
    count: 'No. Of Children',
    cols: [
      ['name', 'Name'],
      ['address', 'Address'],
      ['age', 'Age'],
      ['contact', 'Contact No.']
    ]
  },
  orgs: {
    title: 'Organizations/Memberships',
    count: 'No. Of Memberships',
    cols: [
      ['org', 'Organization'],
      ['position', 'Position'],
      ['year', 'Year Joined']
    ]
  }
};
let _xl = null; // SheetJS (~900 KB) loads only when an import file is chosen, so the app opens faster
const loadXlsx = () =>
  _xl ||
  (_xl = new Promise((ok, no) => {
    if (window.XLSX) return ok();
    const s = document.createElement('script');
    s.src =
      'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';
    s.onload = ok;
    s.onerror = () => no(new Error('Could not load the Excel reader.'));
    document.head.appendChild(s);
  }));
function rowsTable(k, json) {
  const T = TABLES[k];
  let rows = [];
  try {
    rows = JSON.parse(json || '[]');
  } catch (e) {}
  const w = el('div');
  w.appendChild(el('h3', T.count + ': ' + rows.length));
  if (!rows.length) return w;
  const tb = el('table'),
    h = el('tr'),
    head = el('thead'),
    body = el('tbody');
  T.cols.forEach((c) => h.appendChild(el('th', c[1])));
  head.appendChild(h);
  tb.append(head, body);
  rows.forEach((r) => {
    const tr = el('tr');
    T.cols.forEach((c) => tr.appendChild(el('td', r[c[0]] || '')));
    body.appendChild(tr);
  });
  const tw = el('div', undefined, 'tablewrap');
  tw.appendChild(tb);
  w.appendChild(tw);
  return w;
}
function tableEditor(k, json) {
  const T = TABLES[k],
    wrap = el('div'),
    cnt = el('p', '', 'note'),
    tb = el('table'),
    head = el('tr'),
    body = el('tbody');
  wrap.id = 'ff_' + k;
  wrap.classList.add('registration-table-editor');
  T.cols.forEach((c) => head.appendChild(el('th', c[1])));
  head.appendChild(el('th', ''));
  const th = el('thead');
  th.appendChild(head);
  tb.appendChild(th);
  tb.appendChild(body);
  const upd = () => {
    cnt.textContent = T.count + ': ' + body.children.length;
  };
  const add = (r) => {
    const tr = el('tr');
    T.cols.forEach((c) => {
      const td = el('td'),
        i = el('input');
      i.dataset.c = c[0];
      i.value = (r && r[c[0]]) || '';
      i.setAttribute('aria-label', c[1]);
      td.appendChild(i);
      tr.appendChild(td);
    });
    const td = el('td'),
      x = el('button', 'Remove', 'ghost');
    x.setAttribute('aria-label', `Remove ${T.title} row`);
    x.type = 'button';
    x.onclick = () => {
      tr.remove();
      upd();
    };
    td.appendChild(x);
    tr.appendChild(td);
    body.appendChild(tr);
    upd();
  };
  let rows = [];
  try {
    rows = JSON.parse(json || '[]');
  } catch (e) {}
  rows.forEach(add);
  const ab = el('button', 'Add', 'ghost');
  ab.setAttribute('aria-label', `Add ${T.title} row`);
  ab.type = 'button';
  ab.onclick = () => add();
  upd();
  wrap.appendChild(el('h3', T.title));
  wrap.appendChild(cnt);
  const w = el('div', undefined, 'tablewrap');
  w.appendChild(tb);
  wrap.appendChild(w);
  wrap.appendChild(ab);
  return wrap;
}
const collect = (k) =>
  Array.from(document.querySelectorAll('#ff_' + k + ' tbody tr'))
    .map((tr) => {
      const o = {};
      tr.querySelectorAll('input').forEach((i) => {
        o[i.dataset.c] = i.value.trim();
      });
      return o;
    })
    .filter((o) => Object.values(o).some(Boolean));
const fld = (k) =>
  META.fields.find((f) => f.key === k) ||
  META.readOnlyFields?.find((f) => f.key === k);
const SEPARATION_LABELS = {
  Resigned: 'Date of Resignation',
  Terminated: 'Date of Termination',
  Retired: 'Date of Retirement'
};
function separationDateLabel(status) {
  return SEPARATION_LABELS[status] || 'Separation Date';
}
function separationDue(status, date) {
  return (
    Boolean(SEPARATION_LABELS[status]) &&
    DateUtils.isValidDate(date) &&
    date <= DateUtils.manilaDate()
  );
}
function employeeFormSections() {
  return Array.from($('r_form').querySelectorAll('[data-employee-fields]')).map(
    (group) => ({
      group,
      fieldset: group.closest('fieldset'),
      title: group.closest('fieldset').querySelector('legend').textContent,
      keys: group.dataset.employeeFields.trim().split(/\s+/)
    })
  );
}
async function ensureMeta() {
  if (!META) META = await api('getFormMeta');
}

function formatReportValue(value, type, key) {
  if (key === 'record_status' && value === 'Active') return 'Not Archived';
  if (key === 'emp_no') return AppUI.employeeId(value);
  if (type === 'json' && TABLES[key]) {
    try {
      const rows =
        typeof value === 'string' ? JSON.parse(value || '[]') : value;
      return Array.isArray(rows)
        ? rows
            .map((row) =>
              TABLES[key].cols
                .map(([column]) => row[column])
                .filter(Boolean)
                .join(' · ')
            )
            .join('\n')
        : '';
    } catch {
      return String(value || '');
    }
  }
  return DateUtils.formatField(value, type);
}

function formatEmployeeListValue(value, type, key) {
  const nameColumn = { siblings: 'name', orgs: 'org' }[key];
  if (type === 'json' && nameColumn) {
    try {
      const rows =
        typeof value === 'string' ? JSON.parse(value || '[]') : value;
      return Array.isArray(rows)
        ? rows
            .map((row) => row?.[nameColumn])
            .filter(Boolean)
            .join('\n')
        : '';
    } catch {
      return String(value || '');
    }
  }
  return formatReportValue(value, type, key);
}

function renderEmployeeDetails(details, report, row) {
  const values = Object.fromEntries(
    report.columnKeys.map((key, index) => [key, row[index]])
  );
  details.replaceChildren();
  const rendered = new Set();
  const renderSection = (title, keys) => {
    const section = el('section', undefined, 'report-detail-section');
    const grid = el('div', undefined, 'fgrid report-detail-grid');
    const tables = [];
    keys.forEach((key) => {
      const index = report.columnKeys.indexOf(key);
      if (index < 0 || rendered.has(key)) return;
      rendered.add(key);
      if (report.columnTypes[index] === 'json' && TABLES[key]) {
        const block = el('div', undefined, 'report-detail-rows');
        block.append(el('h4', TABLES[key].title), rowsTable(key, values[key]));
        tables.push(block);
        return;
      }
      const item = el(
        'label',
        key === 'separation_date'
          ? separationDateLabel(values.status)
          : report.columns[index]
      );
      const value =
        values[key] == null || values[key] === ''
          ? '—'
          : String(
              formatReportValue(values[key], report.columnTypes[index], key)
            );
      const field = el(
        value.length > 32 || value.includes('\n') ? 'textarea' : 'input'
      );
      field.readOnly = true;
      field.value = value;
      if (field.tagName === 'TEXTAREA')
        field.rows = Math.max(2, Math.ceil(value.length / 25));
      item.appendChild(field);
      grid.appendChild(item);
    });
    if (!grid.childElementCount && !tables.length) return;
    section.appendChild(el('h3', title));
    if (grid.childElementCount) section.appendChild(grid);
    section.append(...tables);
    details.appendChild(section);
  };
  employeeFormSections().forEach(({ title, keys }) =>
    renderSection(title, keys)
  );
  renderSection(
    'Record Information',
    report.columnKeys.filter((key) => !rendered.has(key))
  );
  return values;
}

async function showEmployeeDetails(
  report,
  row,
  { manage = false, archived = false } = {}
) {
  await ensureMeta();
  const values = renderEmployeeDetails(
    $('report-employee-details'),
    report,
    row
  );
  $('report-employee-title').textContent = values.name || 'Employee Details';
  $('p_edit').hidden = !manage || !can('emp.write');
  $('p_print').hidden = !manage;
  $('p_archive').hidden = !manage || archived || !can('emp.archive');
  $('p_restore').hidden = !archived || !can('emp.archive');
  const futureSeparation =
    SEPARATION_LABELS[CUR?.status] &&
    DateUtils.isValidDate(CUR?.separation_date) &&
    CUR.separation_date > DateUtils.manilaDate();
  $('p_handover').hidden =
    !can('emp.archive') || (!archived && !(manage && futureSeparation));
  $('report-employee-dialog').showModal();
}

function employeeDetailsRecord(employee) {
  const fields = [...META.reportFields];
  return {
    report: {
      columns: fields.map((field) => field.label),
      columnKeys: fields.map((field) => field.key),
      columnTypes: fields.map((field) => field.type)
    },
    row: fields.map((field) => employee[field.key])
  };
}
/* ---------- Employee list ---------- */
let employeeAccountStatusObserver;
function renderEmployeeAccountStatus(rows) {
  employeeAccountStatusObserver?.disconnect();
  const strip = $('e_account_status');
  const heading = el(
    'div',
    'Account\nStatus',
    'employee-account-status-heading'
  );
  heading.setAttribute('aria-hidden', 'true');
  strip.replaceChildren(heading);
  rows.forEach((row) => {
    const label = Number(row.account_active) ? 'Active' : 'Inactive';
    const cell = el('div', label, 'employee-account-status-row');
    cell.dataset.accountStatus = label.toLowerCase();
    cell.setAttribute('role', 'listitem');
    cell.setAttribute(
      'aria-label',
      `${row.name || row.emp_no || 'Employee'}: ${label} account`
    );
    strip.appendChild(cell);
  });
  const tableRows = [$('e_head').children[0], ...$('e_body').children];
  const cells = [...strip.children];
  const align = () => {
    const heights = tableRows.map((row) => row.getBoundingClientRect().height);
    cells.forEach((cell, index) => {
      cell.style.height = `${heights[index]}px`;
    });
  };
  employeeAccountStatusObserver = new ResizeObserver(align);
  tableRows.forEach((row) => employeeAccountStatusObserver.observe(row));
  align();
}
VIEWS.employees = guard(async () => {
  $('e_import').hidden = !can('emp.write');
  $('e_add').hidden = !can('emp.write');
  $('e_export').hidden = !can('emp.export');
  META = await api('getFormMeta');
  const list = loadEmployees();
  [
    ['company', 'Company_List', 'All Companies'],
    ['department', 'Department_List', 'All Departments'],
    ['status', 'Employment_Status_List', 'All Statuses']
  ].forEach(([k, l, all]) => {
    const s = $('e_' + k);
    const selected = s.value;
    s.replaceChildren();
    [all].concat(META.lists[l]).forEach((v, i) => {
      const o = el('option', v);
      o.value = i ? v : '';
      s.appendChild(o);
    });
    s.value = Array.from(s.options).some((option) => option.value === selected)
      ? selected
      : '';
  });
  await list;
});
VIEWS['employee-archive'] = guard(async () => {
  META = await api('getFormMeta');
  fillArchiveFilterOptions();
  await Promise.all([
    loadArchivedEmployees(),
    loadEmployeeResponsibilityQueue(),
    loadHrFormCorrections()
  ]);
});
const empFilters = () => {
  const f = {};
  ['company', 'department', 'status'].forEach((k) => {
    if ($('e_' + k).value) f[k] = $('e_' + k).value;
  });
  return f;
};
async function loadEmployees() {
  await ensureMeta();
  const columns = META.reportFields;
  const r = await api(
    'listEmployees',
    Object.assign(
      {
        search: $('e_search').value,
        allRows: true,
        sortKey: EQ.sortKey,
        sortDir: EQ.sortDir
      },
      empFilters()
    )
  );
  const h = $('e_head');
  h.innerHTML = '';
  const tr = el('tr');
  columns.forEach((c) => {
    const th = el('th');
    th.scope = 'col';
    th.dataset.fieldKey = c.key;
    if (c.type !== 'json' && !['age', 'tenure_years'].includes(c.key)) {
      const isSorted = EQ.sortKey === c.key;
      if (isSorted)
        th.setAttribute(
          'aria-sort',
          EQ.sortDir === 'asc' ? 'ascending' : 'descending'
        );
      const sort = el('button', undefined, 'employee-sort-button');
      sort.type = 'button';
      sort.appendChild(el('span', c.label));
      if (isSorted) {
        const indicator = el(
          'span',
          EQ.sortDir === 'asc' ? '▲' : '▼',
          'employee-sort-indicator'
        );
        indicator.setAttribute('aria-hidden', 'true');
        sort.appendChild(indicator);
      }
      sort.onclick = guard(async () => {
        EQ.sortDir =
          EQ.sortKey === c.key && EQ.sortDir === 'asc' ? 'desc' : 'asc';
        EQ.sortKey = c.key;
        await loadEmployees();
      });
      th.appendChild(sort);
    } else th.textContent = c.label;
    tr.appendChild(th);
  });
  h.appendChild(tr);
  const b = $('e_body');
  b.innerHTML = '';
  if (!r.rows.length) {
    const t = el('tr'),
      d = el('td', 'No employees match the current search and filters.');
    d.colSpan = columns.length;
    t.appendChild(d);
    b.appendChild(t);
  }
  r.rows.forEach((e) => {
    const t = el('tr');
    columns.forEach((c) => {
      const d = el('td');
      d.dataset.fieldKey = c.key;
      if (c.key === 'status')
        d.appendChild(
          el(
            'span',
            e.status,
            'badge employee-status-' + String(e.status || '').toLowerCase()
          )
        );
      else
        d.textContent = formatEmployeeListValue(e[c.key], c.type, c.key) ?? '';
      t.appendChild(d);
    });
    t.tabIndex = 0;
    t.onclick = guard(() => showProfile(e.record_id));
    t.onkeydown = (ev) => {
      if (ev.key === 'Enter') return t.onclick();
      if (ev.key === ' ') {
        ev.preventDefault();
        return t.onclick();
      }
    };
    b.appendChild(t);
  });
  renderEmployeeAccountStatus(r.rows);
  $('e_info').textContent = r.total + ' employee(s)';
}
async function loadArchivedEmployees() {
  const table = $('ea_table');
  const body = $('ea_body');
  const search = $('ea_search');
  const searchButton = $('ea_go');
  const company = $('ea_company');
  const department = $('ea_department');
  const info = $('ea_info');
  const filteredParams = () => {
    const params = {
      archive: true,
      search: search.value,
      allRows: true,
      sortKey: EQ.sortKey,
      sortDir: EQ.sortDir
    };
    if (company.value) params.company = company.value;
    if (department.value) params.department = department.value;
    return params;
  };
  const hasFilters = () =>
    Boolean(search.value.trim() || company.value || department.value);
  const setMessageRow = (message) => {
    const row = el('tr');
    const cell = el('td', message);
    cell.colSpan = 5;
    row.appendChild(cell);
    body.replaceChildren(row);
  };

  table.setAttribute('aria-busy', 'true');
  [search, searchButton, company, department].forEach(
    (control) => (control.disabled = true)
  );
  body.replaceChildren();
  info.textContent = 'Loading archived employees…';
  try {
    let discovered;
    if (!archiveFilterValuesReady) {
      discovered = await api('listEmployees', {
        archive: true,
        allRows: true,
        sortKey: EQ.sortKey,
        sortDir: EQ.sortDir
      });
      rememberArchiveFilterValues(discovered.rows);
      fillArchiveFilterOptions();
      archiveFilterValuesReady = true;
    }
    const result =
      discovered && !hasFilters()
        ? discovered
        : await api('listEmployees', filteredParams());
    if (!result.rows.length) {
      setMessageRow(
        hasFilters()
          ? 'No archived employees match the current search and filters.'
          : 'No archived employees found.'
      );
    }
    result.rows.forEach((employee) => {
      const row = el('tr');
      [
        AppUI.employeeId(employee.emp_no),
        employee.name,
        employee.company,
        employee.department
      ].forEach((value) => row.appendChild(el('td', value || '')));
      const actions = el('td');
      const actionGroup = el('div', undefined, 'employee-archive-actions');
      const employeeId = employee.emp_no
        ? AppUI.employeeId(employee.emp_no)
        : '';
      const target = employee.name
        ? `${employee.name}${employeeId ? ` (${employeeId})` : ''}`
        : employeeId || 'employee record';
      const view = el('button', 'View', 'ghost');
      view.type = 'button';
      view.setAttribute('aria-label', `View ${target}`);
      view.onclick = guard(async () => showArchivedProfile(employee.record_id));
      actionGroup.appendChild(view);
      if (can('emp.archive')) {
        const restore = el('button', 'Restore');
        restore.type = 'button';
        restore.setAttribute('aria-label', `Restore ${target}`);
        restore.onclick = guard(async () => restoreArchivedEmployee(employee));
        actionGroup.appendChild(restore);
      }
      actions.appendChild(actionGroup);
      row.appendChild(actions);
      body.appendChild(row);
    });
    info.textContent = `${result.total} archived employee${result.total === 1 ? '' : 's'}`;
  } catch (error) {
    setMessageRow('Could not load archived employees.');
    info.textContent = 'Search again to retry.';
    throw error;
  } finally {
    table.setAttribute('aria-busy', 'false');
    [search, searchButton, company, department].forEach(
      (control) => (control.disabled = false)
    );
  }
}
function rememberArchiveFilterValues(rows) {
  rows.forEach((employee) => {
    if (employee.company) archiveFilterValues.company.add(employee.company);
    if (employee.department)
      archiveFilterValues.department.add(employee.department);
  });
}
function fillArchiveFilterOptions() {
  for (const [key, listName, label] of [
    ['company', 'Company_List', 'All Companies'],
    ['department', 'Department_List', 'All Departments']
  ]) {
    const select = $('ea_' + key);
    const selected = select.value;
    const metadataValues = META?.lists?.[listName] || [];
    const archivedValues = [...archiveFilterValues[key]].sort((a, b) =>
      a.localeCompare(b)
    );
    const values = [...new Set([...metadataValues, ...archivedValues])];
    select.replaceChildren(new Option(label, ''));
    values.forEach((value) => select.add(new Option(value, value)));
    select.value = values.includes(selected) ? selected : '';
  }
}
async function loadEmployeeResponsibilityQueue() {
  const table = $('er-queue-table');
  const body = $('er-queue-body');
  const info = $('er-queue-info');
  table.setAttribute('aria-busy', 'true');
  body.replaceChildren();
  info.textContent = 'Loading unresolved responsibilities…';
  try {
    const rows = await api('listOpenEmployeeResponsibilities');
    if (!rows.length) {
      const tr = el('tr');
      const td = el('td', 'No unresolved employee responsibilities.');
      td.colSpan = 4;
      tr.appendChild(td);
      body.appendChild(tr);
    }
    rows.forEach((item) => {
      const tr = el('tr');
      [
        item.employeeName || item.sourceEmail,
        item.kind,
        item.detail,
        item.createdAt ? DateUtils.formatDateTime(item.createdAt) : ''
      ].forEach((value) => tr.appendChild(el('td', value || '')));
      body.appendChild(tr);
    });
    info.textContent = `${rows.length} unresolved responsibility item${rows.length === 1 ? '' : 's'}`;
  } catch (error) {
    const tr = el('tr');
    const td = el(
      'td',
      'Could not load unresolved responsibilities. Search again to retry.'
    );
    td.colSpan = 4;
    tr.appendChild(td);
    body.appendChild(tr);
    info.textContent = 'Unresolved responsibility list unavailable.';
    throw error;
  } finally {
    table.setAttribute('aria-busy', 'false');
  }
}
async function loadHrFormCorrections() {
  const table = $('hr-correction-table');
  const body = $('hr-correction-body');
  const info = $('hr-correction-info');
  table.setAttribute('aria-busy', 'true');
  body.replaceChildren();
  info.textContent = 'Loading pending HR form corrections…';
  try {
    const rows = await api('listHrFormReviewerCorrections');
    if (!rows.length) {
      const tr = el('tr');
      const td = el('td', 'No pending HR forms need correction.');
      td.colSpan = 5;
      tr.appendChild(td);
      body.appendChild(tr);
    }
    rows.forEach((item) => {
      const tr = el('tr');
      tr.appendChild(el('td', item.controlNo || `Form ${item.id}`));
      tr.appendChild(el('td', item.applicant));
      tr.appendChild(
        el(
          'td',
          `${item.currentReviewers.join(', ') || 'None'} → ${item.proposedReviewers.join(', ') || 'None'}`
        )
      );
      tr.appendChild(el('td', item.reason));
      const action = el('td');
      const actionLabel = item.hasValidSignature
        ? item.stage === 'HR'
          ? 'Restore HR workflow'
          : 'Restore signed stage'
        : 'Confirm reviewer';
      const button = el('button', actionLabel);
      button.type = 'button';
      button.setAttribute(
        'aria-label',
        `${actionLabel} for ${item.controlNo || `form ${item.id}`}`
      );
      button.disabled =
        item.held || (!item.hasValidSignature && !item.candidates.length);
      button.onclick = guard(async () => openReviewerCorrection(item));
      action.appendChild(button);
      tr.appendChild(action);
      body.appendChild(tr);
    });
    info.textContent = `${rows.length} pending HR form correction${rows.length === 1 ? '' : 's'}`;
  } catch (error) {
    const tr = el('tr');
    const td = el(
      'td',
      'Could not load pending HR form corrections. Search again to retry.'
    );
    td.colSpan = 5;
    tr.appendChild(td);
    body.appendChild(tr);
    info.textContent = 'Pending HR form correction list unavailable.';
    throw error;
  } finally {
    table.setAttribute('aria-busy', 'false');
  }
}
$('e_go').onclick = guard(async () => {
  await loadEmployees();
});
$('e_search').onkeydown = (e) => {
  if (e.key === 'Enter') $('e_go').onclick();
};
['company', 'department', 'status'].forEach(
  (k) => ($('e_' + k).onchange = $('e_go').onclick)
);
$('e_add').onclick = () => {
  PENDING = null;
  go(NAV.find((n) => n[0] === 'register'));
};
$('e_export').onclick = guard(async () => {
  const r = await api('exportReportCsv', 'master', empFilters());
  download(r.filename, r.csv);
});
$('ea_go').onclick = guard(async () => loadArchivedEmployees());
$('ea_search').onkeydown = (event) => {
  if (event.key === 'Enter') $('ea_go').onclick();
};
for (const id of ['ea_company', 'ea_department'])
  $(id).onchange = $('ea_go').onclick;

/* ---------- Profile ---------- */
async function showProfile(id) {
  CUR = await api('getEmployee', id);
  await ensureMeta();
  const { report, row } = employeeDetailsRecord(CUR);
  await showEmployeeDetails(report, row, { manage: true });
}
async function showArchivedProfile(id) {
  CUR = await api('getEmployee', id);
  await ensureMeta();
  const { report, row } = employeeDetailsRecord(CUR);
  await showEmployeeDetails(report, row, { archived: true });
}
$('report-employee-close').onclick = () => $('report-employee-dialog').close();
$('p_print').onclick = () => window.print();
$('p_edit').onclick = () => {
  PENDING = CUR;
  $('report-employee-dialog').close();
  go(NAV.find((n) => n[0] === 'register'));
};
$('p_archive').onclick = guard(async () => {
  if (
    !(await window.appConfirm(
      'Archive ' +
        CUR.name +
        '? The record is kept but hidden from lists. Its linked account will lose site access.',
      { title: 'Archive employee', confirmText: 'Archive', danger: true }
    ))
  )
    return;
  await openResponsibilityHandover(CUR, { archive: true });
});
$('p_handover').onclick = guard(async () => {
  await openResponsibilityHandover(CUR, { archive: false });
});
$('p_restore').onclick = guard(async () => {
  if (await restoreArchivedEmployee(CUR)) $('report-employee-dialog').close();
});
async function restoreArchivedEmployee(employee) {
  let activeStatus;
  if (SEPARATION_LABELS[employee.status]) {
    const dialog = $('restore-employment-dialog');
    const select = $('restore-employment-status');
    select.value = '';
    $('restore-employment-message').textContent =
      `Choose an active employment status for ${employee.name}. An active linked account can sign in after restore. Responsibilities already transferred stay with their new owner; unresolved work remains in the responsibility queue.`;
    const confirmed = await new Promise((resolve) => {
      restoreStatusResolve = resolve;
      const finish = (answer) => {
        restoreStatusResolve = null;
        dialog.close();
        resolve(answer);
      };
      $('restore-employment-cancel').onclick = () => finish(false);
      $('restore-employment-confirm').onclick = () => {
        if (!select.value) {
          select.reportValidity();
          return;
        }
        activeStatus = select.value;
        finish(true);
      };
      dialog.showModal();
    });
    if (!confirmed) return false;
  } else if (
    !(await window.appConfirm(
      `Restore ${employee.name}? An active linked account will regain site access. Responsibilities already transferred stay with their new owner; unresolved work remains in the responsibility queue.`,
      { title: 'Restore employee', confirmText: 'Restore' }
    ))
  )
    return false;
  await api('restoreEmployee', employee.record_id, activeStatus);
  await loadArchivedEmployees();
  AppFeedback.success('Employee restored.');
  return true;
}

async function openResponsibilityHandover(employee, { archive = false } = {}) {
  const preview = await api(
    'getEmployeeResponsibilityHandover',
    employee.record_id
  );
  responsibilityHandover = { employee, preview, archive };
  const dialog = $('employee-handover-dialog');
  const duties = $('employee-handover-duties');
  const flags = $('employee-personal-flags');
  const error = $('employee-handover-error');
  error.hidden = true;
  $('employee-handover-reason').value = '';
  duties.replaceChildren();
  flags.replaceChildren();
  $('employee-handover-message').textContent = archive
    ? `Archiving ${employee.name} removes linked account access. Transfers apply immediately; responsibilities without a replacement remain in the queue.`
    : preview.employee.archived
      ? `Repair responsibilities for ${employee.name}. Restore will not reclaim transferred or cleared responsibilities.`
      : `Transfers for ${employee.name} apply immediately before the saved separation date${preview.employee.separationDate ? ` (${DateUtils.formatDate(preview.employee.separationDate)})` : ''}. Account access continues until the normal archive date.`;
  if (!preview.duties.length)
    duties.appendChild(el('p', 'No transferable responsibilities were found.'));
  preview.duties.forEach((item) => {
    const fieldset = el('fieldset', undefined, 'employee-handover-duty');
    const legend = el('legend', item.detail);
    const label = el('label', 'Replacement reviewer or owner');
    const select = document.createElement('select');
    select.dataset.dutyKey = item.dutyKey;
    select.setAttribute('aria-label', `Replacement for ${item.detail}`);
    const empty = el('option', 'Leave unresolved in the queue');
    empty.value = '';
    select.appendChild(empty);
    item.candidates.forEach((candidate) => {
      const option = el('option', `${candidate.name} (${candidate.role})`);
      option.value = candidate.email;
      select.appendChild(option);
    });
    if (item.suggestedReplacement) select.value = item.suggestedReplacement;
    label.appendChild(select);
    fieldset.append(legend, label);
    duties.appendChild(fieldset);
  });
  (preview.personalFlags || []).forEach((item) => {
    const li = el('li', `${item.label}: ${item.count}`);
    flags.appendChild(li);
  });
  $('employee-handover-archive').hidden = !archive;
  $('employee-handover-apply').hidden =
    archive ||
    (!preview.employee.archived && !preview.employee.futureSeparation);
  $('employee-handover-dialog').showModal();
  $('employee-handover-close').focus();
}

function handoverSelections() {
  return Array.from(
    $('employee-handover-duties').querySelectorAll('select[data-duty-key]')
  )
    .filter((select) => select.value)
    .map((select) => ({
      dutyKey: select.dataset.dutyKey,
      replacementEmail: select.value
    }));
}

async function applyHandover(archive) {
  if (!responsibilityHandover) return;
  const state = responsibilityHandover;
  const buttons = [
    $('employee-handover-apply'),
    $('employee-handover-archive')
  ];
  buttons.forEach((button) => {
    button.disabled = true;
  });
  const error = $('employee-handover-error');
  error.hidden = true;
  try {
    const reason = $('employee-handover-reason').value.trim();
    if (!reason) {
      error.textContent = 'Enter a handover reason.';
      error.hidden = false;
      return;
    }
    const input = {
      revision: state.preview.revision,
      selections: handoverSelections(),
      reason
    };
    if (archive) {
      await api('archiveEmployee', state.employee.record_id, input);
      $('report-employee-dialog').close();
      await loadEmployees();
      AppFeedback.success(
        'Employee archived. Unresolved responsibilities remain in the queue.'
      );
    } else {
      const result = await api(
        'applyEmployeeResponsibilityHandover',
        state.employee.record_id,
        input
      );
      AppFeedback.success(
        `${result.processed} responsibility item(s) processed.`
      );
      if (state.preview.employee.archived) await loadArchivedEmployees();
    }
    $('employee-handover-dialog').close();
    await Promise.all([
      loadEmployeeResponsibilityQueue(),
      loadHrFormCorrections()
    ]);
  } catch (failure) {
    error.textContent =
      failure.message ||
      'Could not apply the responsibility handover. Reload the preview and try again.';
    error.hidden = false;
  } finally {
    buttons.forEach((button) => {
      button.disabled = false;
    });
  }
}

$('employee-handover-apply').onclick = guard(async () => applyHandover(false));
$('employee-handover-archive').onclick = guard(async () => applyHandover(true));
$('employee-handover-close').onclick = () =>
  $('employee-handover-dialog').close();
$('employee-handover-cancel').onclick = () =>
  $('employee-handover-dialog').close();

async function openReviewerCorrection(item) {
  reviewerCorrection = item;
  const saved = item.currentReviewers.join(', ') || 'none';
  const proposed = item.proposedReviewers.join(', ') || 'none';
  $('hr-correction-dialog-message').textContent =
    `${item.controlNo || `Form ${item.id}`} for ${item.applicant}. Saved reviewer(s): ${saved}. Current Reports To reviewer(s): ${proposed}. ${item.reason}${item.recoverLegacyForwarding ? ' The old ADMIN forwarding name and time will be retained as provenance; a new signature is still required.' : ''}`;
  const select = $('hr-correction-reviewer');
  const secondary = $('hr-correction-secondary');
  const fillReviewers = (control, placeholderText, suggested, allowBlank) => {
    control.replaceChildren();
    const placeholder = el('option', placeholderText);
    placeholder.value = '';
    control.appendChild(placeholder);
    item.candidates.forEach((candidate) => {
      const option = el('option', `${candidate.name} (${candidate.role})`);
      option.value = candidate.email;
      control.appendChild(option);
    });
    control.value = suggested || '';
    if (allowBlank) control.removeAttribute('required');
    else control.setAttribute('required', 'required');
  };
  fillReviewers(
    select,
    item.hasValidSignature ? 'Keep saved reviewers' : 'Choose a reviewer',
    item.suggestedPrimary,
    item.hasValidSignature
  );
  fillReviewers(
    secondary,
    'No secondary reviewer',
    item.suggestedSecondary,
    true
  );
  $('hr-correction-primary-field').hidden = item.hasValidSignature;
  $('hr-correction-secondary-field').hidden = item.hasValidSignature;
  $('hr-correction-save').textContent = item.hasValidSignature
    ? item.stage === 'HR'
      ? 'Restore HR workflow'
      : 'Restore signed stage'
    : 'Confirm correction';
  $('hr-correction-reason').value = '';
  $('hr-correction-error').hidden = true;
  $('hr-correction-dialog').showModal();
  (item.hasValidSignature ? $('hr-correction-reason') : select).focus();
}

async function saveReviewerCorrection() {
  if (!reviewerCorrection) return;
  const select = $('hr-correction-reviewer');
  const secondary = $('hr-correction-secondary');
  const reason = $('hr-correction-reason').value.trim();
  if ((!reviewerCorrection.hasValidSignature && !select.value) || !reason) {
    $('hr-correction-error').textContent = reviewerCorrection.hasValidSignature
      ? 'Enter a correction reason.'
      : 'Choose a reviewer and enter a reason.';
    $('hr-correction-error').hidden = false;
    return;
  }
  const button = $('hr-correction-save');
  button.disabled = true;
  try {
    const previousStage = reviewerCorrection.stage;
    const result = await api(
      'correctHrFormReviewer',
      reviewerCorrection.id,
      select.value,
      secondary.value,
      reason,
      reviewerCorrection.revision,
      reviewerCorrection.policy,
      reviewerCorrection.stage
    );
    $('hr-correction-dialog').close();
    reviewerCorrection = null;
    try {
      await loadHrFormCorrections();
    } catch {}
    AppFeedback.success(
      result.reviewStage === 'HR'
        ? previousStage === 'HR'
          ? 'HR review workflow restored; the saved signature was preserved.'
          : 'Saved signature stage restored to HR review.'
        : 'Reviewer confirmed; the form is waiting for its signature.'
    );
  } catch (error) {
    $('hr-correction-error').textContent =
      error.message || 'Could not correct the reviewer assignment.';
    $('hr-correction-error').hidden = false;
  } finally {
    button.disabled = false;
  }
}
$('hr-correction-save').onclick = guard(saveReviewerCorrection);
$('hr-correction-close').onclick = () => $('hr-correction-dialog').close();
$('hr-correction-cancel').onclick = () => $('hr-correction-dialog').close();
$('restore-employment-dialog').addEventListener('cancel', (event) => {
  event.preventDefault();
  $('restore-employment-dialog').close();
  restoreStatusResolve?.(false);
  restoreStatusResolve = null;
});

/* ---------- Registration / update form ---------- */
function registrationAccountIdentityEmail() {
  return String(
    CUR?.accountAccess?.email ||
      $('ff_corp_email')?.value ||
      $('ff_personal_email')?.value ||
      ''
  )
    .trim()
    .toLowerCase();
}

function hasSavedAccountAccess(accountAccess = CUR?.accountAccess) {
  return Boolean(accountAccess?.hasAccount ?? accountAccess?.existingRole);
}

function registrationAccountRequest() {
  const hasLoginEmail = Boolean(
    $('ff_corp_email')?.value.trim() || $('ff_personal_email')?.value.trim()
  );
  if (
    !hasLoginEmail ||
    separationDue($('ff_status')?.value, $('ff_separation_date')?.value)
  )
    return null;

  const role = $('r_account_role').value;
  const account = {
    role,
    password: $('r_account_password').value,
    assignedHeadEmail: FormStatus.assignedReviewerRoles(role).length
      ? $('ff_assigned_head_email')?.value || ''
      : '',
    secondaryHeadEmail: FormStatus.assignedReviewerRoles(role).length
      ? $('r_secondary_head').value
      : ''
  };
  const previous = CUR?.accountAccess;
  const requestNew =
    !CUR?.record_id ||
    account.password ||
    account.assignedHeadEmail ||
    account.secondaryHeadEmail ||
    account.role !== 'USER';
  return (!previous && requestNew) ||
    (previous &&
      (account.password ||
        account.role !== previous.role ||
        account.assignedHeadEmail !== (previous.assignedHeadEmail || '') ||
        account.secondaryHeadEmail !== (previous.secondaryHeadEmail || '')))
    ? account
    : null;
}

VIEWS.register = guard(async () => {
  registrationReviewerSearch = null;
  if (!registrationSecondarySearch) {
    registrationSecondarySearch = window.createEmployeeSearch({
      input: $('r_secondary_head_search'),
      suggestions: $('r_secondary_head_results'),
      minLength: 1,
      delay: 0,
      search: (query) =>
        HEAD_OPTIONS.filter(
          (head) =>
            FormStatus.assignedReviewerRoles(
              $('r_account_role').value
            ).includes(head.role) &&
            head.email.toLowerCase() !== registrationAccountIdentityEmail() &&
            `${head.full_name} ${head.email}`
              .toLowerCase()
              .includes(query.toLowerCase())
        )
          .slice(0, 8)
          .map((head) => ({ ...head, name: head.full_name || head.email })),
      details: (head) => [head.login_email || head.email],
      onClear: () => {
        $('r_secondary_head').value = '';
        updateRegistrationAccountAccess();
      },
      onSelect: (head) => {
        $('r_secondary_head').value = head.email;
        updateRegistrationAccountAccess();
      }
    });
  }
  registrationSecondarySearch.reset();
  META = await api('getFormMeta');
  let rec = PENDING;
  if (rec) rec = await api('getEmployee', rec.record_id);
  PENDING = null;
  CUR = rec;
  const accountAccessNote = $('r_account_access_note');
  const hasSavedAccount = hasSavedAccountAccess(rec?.accountAccess);
  if (rec?.accountAccess?.pendingRegistration) {
    accountAccessNote.textContent =
      'This first account request is pending ADMIN approval. HR changes here remain pending until an ADMIN approves it.';
    accountAccessNote.hidden = false;
  } else if (rec?.accountAccess?.pending && hasSavedAccount) {
    accountAccessNote.textContent =
      'A previous account update is pending. Saving changed account access applies the current choices immediately and replaces that request; a profile-only save leaves it pending.';
    accountAccessNote.hidden = false;
  } else {
    accountAccessNote.textContent = '';
    accountAccessNote.hidden = true;
  }
  HEAD_OPTIONS = await api('listAssignableHeads');
  $('r_mode').textContent = rec
    ? 'Editing ' +
      rec.name +
      (rec.emp_no ? ' (' + AppUI.employeeId(rec.emp_no) + ')' : '')
    : '';
  $('r_mode').hidden = !rec;
  $('r_account_access').hidden = false;
  $('r_account_role').disabled = false;
  $('r_secondary_head').disabled = false;
  $('r_account_password').disabled = false;
  $('r_account_password_confirm').disabled = false;
  $('r_account_password').value = '';
  $('r_account_password_confirm').value = '';
  $('r_primary_head_slot').replaceChildren();
  $('r_account_role')
    .querySelectorAll('[data-existing-admin]')
    .forEach((option) => option.remove());
  if (session?.role === 'ADMIN' || rec?.accountAccess?.role === 'ADMIN') {
    const adminOption = el('option', 'ADMIN');
    adminOption.value = 'ADMIN';
    adminOption.disabled = session?.role !== 'ADMIN';
    adminOption.setAttribute('data-existing-admin', 'true');
    $('r_account_role').appendChild(adminOption);
  }
  $('r_preview').disabled = false;
  const sections = employeeFormSections();
  sections.forEach(({ group, fieldset }) => {
    group.replaceChildren();
    fieldset.querySelector('[data-employee-tables]').replaceChildren();
    fieldset.hidden = true;
  });
  sections.forEach(({ group, fieldset: fs, keys }) => {
    const tables = fs.querySelector('[data-employee-tables]');
    const tabs = [];
    keys.forEach((k) => {
      if (k === 'separation_date') return;
      if (['age', 'tenure_years'].includes(k)) {
        const l = el('label', k === 'age' ? 'Age' : 'Tenure'),
          i = el('input');
        i.id = 'ff_' + k;
        i.readOnly = true;
        i.type = 'text';
        i.setAttribute('aria-readonly', 'true');
        l.appendChild(i);
        group.appendChild(l);
        return;
      }
      const f = fld(k);
      if (!f) return;
      if (f.type === 'json') {
        tabs.push(f);
        return;
      }
      const lab = el('label', f.label);
      if (['corp_email', 'personal_email', 'secondary_email'].includes(k))
        lab.classList.add('employee-contact-email');
      if (['contact_no', 'company_contact_no'].includes(k))
        lab.classList.add('employee-contact-number');
      let inp;
      if (f.readOnly) {
        inp = el('input');
        inp.type = 'text';
        inp.readOnly = true;
        inp.setAttribute('aria-readonly', 'true');
        inp.placeholder = 'Assigned when saved';
      } else if (['address', 'permanent_address'].includes(k)) {
        lab.classList.add('employee-address');
        inp = el('textarea');
        inp.rows = 2;
        inp.maxLength = 500;
      } else if (f.type === 'list') {
        inp = el('select');
        [''].concat(META.lists[f.list]).forEach((v) => {
          const o = el('option', v || 'Select…');
          o.value = v;
          inp.appendChild(o);
        });
      } else {
        inp = el('input');
        inp.type =
          f.type === 'date'
            ? 'date'
            : f.type === 'email'
              ? 'email'
              : f.type === 'number'
                ? 'number'
                : 'text';
        if (f.type === 'number') inp.step = '0.01';
      }
      inp.id = 'ff_' + k;
      inp.required = Boolean(
        f.required ||
        (k === 'emp_no' && (!rec?.record_id || String(rec.emp_no || '').trim()))
      );
      if (k === 'salary_structure') {
        inp.addEventListener('change', () => {
          inp.dataset.explicitlyChanged = 'true';
        });
        if (
          rec?.salary_structure &&
          !META.lists[f.list].includes(rec.salary_structure)
        )
          inp.dataset.preserveSavedValue = 'true';
      }
      if (k === 'emp_no') inp.maxLength = 191;
      if (k === 'personal_email') {
        inp.addEventListener('input', updateRegistrationAccountAccess);
      }
      if (k === 'corp_email')
        inp.addEventListener('input', updateRegistrationAccountAccess);
      if (k === 'birthday') inp.max = DateUtils.manilaDate();
      if (rec && rec[k] !== undefined)
        inp.value =
          k === 'emp_no'
            ? AppUI.employeeId(rec[k])
            : k === 'salary_structure' && !META.lists[f.list].includes(rec[k])
              ? ''
              : f.readOnly
                ? DateUtils.formatField(rec[k], f.type)
                : rec[k];
      if (k === 'record_status' && !rec) inp.value = 'Active';
      if (k === 'reports_to') {
        lab.textContent = 'Primary Officer/Head';
        lab.classList.add('registration-primary-head-field');
        inp.type = 'search';
        inp.placeholder = 'Search name or email';
        inp.autocomplete = 'off';
        inp.setAttribute('role', 'combobox');
        inp.setAttribute('aria-autocomplete', 'list');
        const selectedHead = el('input');
        selectedHead.type = 'hidden';
        selectedHead.id = 'ff_assigned_head_email';
        const results = el('div', undefined, 'head-search-results');
        results.id = 'r_assigned_head_results';
        results.hidden = true;
        registrationReviewerSearch = window.createEmployeeSearch({
          input: inp,
          suggestions: results,
          minLength: 1,
          delay: 0,
          getOwner: () => session?.email,
          search: (query) =>
            HEAD_OPTIONS.filter(
              (head) =>
                FormStatus.assignedReviewerRoles(
                  $('r_account_role').value
                ).includes(head.role) &&
                head.email.toLowerCase() !==
                  registrationAccountIdentityEmail() &&
                `${head.full_name} ${head.email}`
                  .toLowerCase()
                  .includes(query.toLowerCase())
            )
              .slice(0, 8)
              .map((head) => ({ ...head, name: head.full_name || head.email })),
          details: (head) => [
            head.login_email || head.email,
            head.assignment_status === 'PENDING' ? 'Pending approval' : ''
          ],
          onClear: () => {
            selectedHead.value = '';
            updateRegistrationAccountAccess();
          },
          onSelect: (head) => {
            selectedHead.value = head.email;
            updateRegistrationAccountAccess();
          }
        });
        lab.append(inp, selectedHead, results);
        $('r_primary_head_slot').replaceChildren(lab);
        inp.addEventListener('input', updateRegistrationAccountAccess);
        return;
      } else if (k === 'status') {
        lab.appendChild(inp);
        const dateField = el('label');
        dateField.id = 'ff_separation_date_field';
        const dateTitle = el('span', separationDateLabel(inp.value));
        const dateInput = el('input');
        dateInput.type = 'date';
        dateInput.id = 'ff_separation_date';
        dateInput.value = rec?.separation_date || '';
        dateTitle.id = 'ff_separation_date_label';
        dateField.htmlFor = dateInput.id;
        dateField.append(dateTitle, dateInput);
        group.append(lab, dateField);
        inp.addEventListener('change', updateRegistrationSeparation);
        dateInput.addEventListener('input', updateRegistrationAccountAccess);
        dateInput.addEventListener('change', updateRegistrationAccountAccess);
        return;
      } else {
        lab.appendChild(inp);
      }
      group.appendChild(lab);
    });
    tabs.forEach((f) =>
      tables.appendChild(tableEditor(f.key, rec && rec[f.key]))
    );
    fs.hidden = !group.childElementCount && !tables.childElementCount;
  });
  $('r_account_role').value = rec?.accountAccess?.role || 'USER';
  $('r_account_role').onchange = updateRegistrationRoleHelp;
  $('r_account_password').oninput = updateRegistrationAccountAccess;
  $('r_account_password_confirm').oninput = updateRegistrationAccountAccess;
  if ($('ff_assigned_head_email')) $('ff_assigned_head_email').value = '';
  updateRegistrationRoleHelp();
  if (rec?.accountAccess) {
    const account = rec.accountAccess;
    const first = HEAD_OPTIONS.find(
      (head) => head.email === account.assignedHeadEmail
    );
    $('ff_assigned_head_email').value = account.assignedHeadEmail || '';
    $('ff_reports_to').value =
      first?.full_name || account.assignedHeadEmail || rec.reports_to || '';
    $('r_secondary_head').value = account.secondaryHeadEmail || '';
    const second = HEAD_OPTIONS.find(
      (head) => head.email === account.secondaryHeadEmail
    );
    $('r_secondary_head_search').value =
      second?.full_name || account.secondaryHeadEmail || '';
  } else if (rec) $('ff_reports_to').value = rec.reports_to || '';
  updateRegistrationSeparation();
  const churchChoice = $('ff_church_has');
  const churchPosition = $('ff_church_position');
  if (churchChoice && churchPosition) {
    const updateChurchPositionIndicator = () => {
      churchPosition.dataset.requiredIndicator = String(
        churchChoice.value === 'Yes'
      );
    };
    churchChoice.addEventListener('change', updateChurchPositionIndicator);
    updateChurchPositionIndicator();
  }
  const calc = () => {
    const b = $('ff_birthday') && $('ff_birthday').value;
    if ($('ff_age')) $('ff_age').value = DateUtils.ageOnDate(b);
    if ($('ff_tenure_years'))
      $('ff_tenure_years').value = DateUtils.tenureYearsOnDate(
        $('ff_date_employed').value
      );
    if ($('ff_name')) {
      const [last, first, middle] = [
        'last_name',
        'first_name',
        'middle_name'
      ].map((key) => $('ff_' + key).value.trim());
      $('ff_name').value =
        last || first || middle
          ? last + ', ' + first + (middle ? ' ' + middle : '')
          : '';
    }
  };
  if ($('ff_birthday')) {
    $('ff_birthday').onchange = calc;
    $('ff_birthday').oninput = calc;
    calc();
  }
  for (const key of [
    'date_employed',
    'last_name',
    'first_name',
    'middle_name'
  ]) {
    if ($('ff_' + key)) {
      $('ff_' + key).onchange = calc;
      $('ff_' + key).oninput = calc;
    }
  }
});
function updateRegistrationAccountAccess() {
  const separationRequired = Boolean(SEPARATION_LABELS[$('ff_status')?.value]);
  const due = separationDue(
    $('ff_status')?.value,
    $('ff_separation_date')?.value
  );
  const hasEmail = Boolean(
    $('ff_corp_email')?.value.trim() || $('ff_personal_email')?.value.trim()
  );
  const role = $('r_account_role').value;
  const accountRequest = registrationAccountRequest();
  const supportsReviewers = FormStatus.assignedReviewerRoles(role).length > 0;
  const secondarySelected = Boolean(
    !due && supportsReviewers && $('r_secondary_head').value
  );
  const primaryRequired =
    !due &&
    ((Boolean(accountRequest) &&
      Boolean(FormStatus.assignedReviewerRole(role))) ||
      secondarySelected);
  const initialPasswordRequired = Boolean(
    accountRequest && !CUR?.accountAccess
  );

  $('r_account_access').hidden = due;
  $('r_account_role').required = Boolean(accountRequest);
  $('r_account_role').disabled = due;
  $('r_account_password').required = initialPasswordRequired;
  $('r_account_password_confirm').required = Boolean(
    initialPasswordRequired || (accountRequest && $('r_account_password').value)
  );
  $('r_account_password').disabled = due;
  $('r_account_password_confirm').disabled = due;
  $('r_secondary_head').disabled = due || !supportsReviewers;
  $('r_secondary_head_search').disabled = due || !supportsReviewers;
  const primarySearch = $('ff_reports_to');
  if (primarySearch) {
    const primaryDisabled = due || (hasEmail && !supportsReviewers);
    primarySearch.disabled = primaryDisabled;
    primarySearch.dataset.requiredIndicator = String(
      primaryRequired && !primaryDisabled
    );
  }
  if ($('ff_separation_date')) {
    $('ff_separation_date').required = separationRequired;
    $('ff_separation_date').dataset.requiredIndicator =
      String(separationRequired);
  }
}
function updateRegistrationSeparation() {
  const status = $('ff_status')?.value || '';
  const dateInput = $('ff_separation_date');
  const dateField = $('ff_separation_date_field');
  const dateTitle = $('ff_separation_date_label');
  const separated = Boolean(SEPARATION_LABELS[status]);
  if (dateField) dateField.hidden = !separated;
  if (dateTitle) dateTitle.textContent = separationDateLabel(status);
  if (dateInput) {
    dateInput.required = separated;
    dateInput.dataset.requiredIndicator = String(separated);
    if (!separated) dateInput.value = '';
  }
  updateRegistrationAccountAccess();
}
function updateRegistrationRoleHelp() {
  updateRegistrationAccountAccess();
}
const formData = () => {
  const d = {};
  META.fields.forEach((f) => {
    if (f.type === 'json') d[f.key] = collect(f.key);
    else {
      const i = $('ff_' + f.key);
      if (
        i &&
        !(
          f.key === 'salary_structure' &&
          i.dataset.preserveSavedValue === 'true' &&
          i.dataset.explicitlyChanged !== 'true'
        )
      )
        d[f.key] = i.value.trim();
    }
  });
  if (CUR && CUR.record_id) d.record_id = CUR.record_id;
  const due = separationDue(d.status, d.separation_date);
  if ((d.corp_email || d.personal_email) && !due) {
    const account = registrationAccountRequest();
    if (account) d.accountAccess = account;
  }
  const secondaryHeadEmail = $('r_secondary_head').value;
  if (secondaryHeadEmail && (due || !$('r_secondary_head').disabled)) {
    const second = HEAD_OPTIONS.find(
      (head) => head.email === secondaryHeadEmail
    );
    d.reports_to = [d.reports_to, second?.full_name || second?.email]
      .filter(Boolean)
      .join(' / ');
  }
  return d;
};
$('r_preview').onclick = () => {
  const d = formData(),
    miss = META.fields
      .filter((f) => f.required && !d[f.key])
      .map((f) => f.label);
  const separationIsDue = separationDue(d.status, d.separation_date);
  const previewAccount =
    d.accountAccess || (!separationIsDue && CUR?.accountAccess);
  const hasSavedAccount = hasSavedAccountAccess();
  if ((!CUR?.record_id || String(CUR.emp_no || '').trim()) && !d.emp_no)
    miss.push('EmployeeID');
  if (SEPARATION_LABELS[d.status] && !d.separation_date)
    miss.push(separationDateLabel(d.status));
  if (CUR?.accountAccess && !d.corp_email && !d.personal_email)
    miss.push('Corporate Email or Primary Email for the linked account');
  if (
    !separationIsDue &&
    $('r_secondary_head').value &&
    !$('ff_assigned_head_email').value
  )
    miss.push('Primary Officer/Head before Secondary Officer/Head');
  if (d.accountAccess) {
    if (
      d.accountAccess.secondaryHeadEmail &&
      !d.accountAccess.assignedHeadEmail
    )
      miss.push('Primary Officer/Head before Secondary Officer/Head');
    if (
      d.accountAccess.secondaryHeadEmail &&
      d.accountAccess.secondaryHeadEmail === d.accountAccess.assignedHeadEmail
    )
      miss.push('Two different reviewers');
    if (
      FormStatus.assignedReviewerRole(d.accountAccess.role) &&
      !d.accountAccess.assignedHeadEmail
    )
      miss.push('Primary Officer/Head for this account role');
    if (
      (d.accountAccess.password || !CUR?.accountAccess) &&
      (d.accountAccess.password.length < 12 ||
        d.accountAccess.password.length > 128)
    )
      miss.push('Password (12–128 characters)');
    if (d.accountAccess.password !== $('r_account_password_confirm').value)
      miss.push('Matching password confirmation');
  }
  if (miss.length) {
    showErr('Please complete: ' + miss.join(', '));
    return;
  }
  showErr('');
  const dl = el('dl');
  META.fields.forEach((f) => {
    if (f.key === 'reports_to' && previewAccount) return;
    const v = d[f.key];
    if (Array.isArray(v) ? v.length : v) {
      dl.appendChild(
        el(
          'dt',
          f.key === 'separation_date'
            ? separationDateLabel(d.status)
            : f.key === 'reports_to'
              ? 'Primary Officer/Head'
              : f.label
        )
      );
      dl.appendChild(
        el(
          'dd',
          Array.isArray(v)
            ? v.length +
                ' row(s): ' +
                v
                  .map((r) => Object.values(r).filter(Boolean).join(' / '))
                  .join('; ')
            : f.type === 'date'
              ? DateUtils.formatField(v, f.type)
              : v
        )
      );
    }
  });
  if (SEPARATION_LABELS[d.status]) {
    dl.appendChild(el('dt', 'Site access'));
    dl.appendChild(
      el(
        'dd',
        separationDue(d.status, d.separation_date)
          ? 'Archived when saved; no account will be created.'
          : `This employee can access the site until ${DateUtils.formatDate(d.separation_date)}.`
      )
    );
  }
  if (previewAccount) {
    dl.appendChild(el('dt', 'Account role'));
    dl.appendChild(el('dd', previewAccount.role));
    dl.appendChild(el('dt', 'Primary Officer/Head'));
    dl.appendChild(
      el(
        'dd',
        HEAD_OPTIONS.find(
          (head) => head.email === previewAccount.assignedHeadEmail
        )?.full_name ||
          previewAccount.assignedHeadEmail ||
          'None'
      )
    );
    dl.appendChild(el('dt', 'Secondary Officer/Head (optional)'));
    dl.appendChild(
      el(
        'dd',
        HEAD_OPTIONS.find(
          (head) => head.email === previewAccount.secondaryHeadEmail
        )?.full_name ||
          previewAccount.secondaryHeadEmail ||
          'None'
      )
    );
    if (d.accountAccess) {
      dl.appendChild(
        el(
          'dt',
          hasSavedAccount ? 'Account access update' : 'First account access'
        )
      );
      dl.appendChild(
        el(
          'dd',
          hasSavedAccount || session.role === 'ADMIN'
            ? 'Applied immediately on save'
            : 'Pending ADMIN approval'
        )
      );
      if (hasSavedAccount && CUR?.accountAccess?.pending) {
        dl.appendChild(el('dt', 'Previous account request'));
        dl.appendChild(
          el(
            'dd',
            'This save replaces the pending update with the account access choices shown above.'
          )
        );
      }
    }
  }
  $('pv_body').innerHTML = '';
  $('pv_body').appendChild(dl);
  $('preview').showModal();
};
$('pv_back').onclick = () => $('preview').close();
$('pv_save').onclick = guard(async () => {
  const r = await api('saveEmployee', formData());
  if (!r.ok) {
    AppErrors.show(
      r.errors
        .map((message) =>
          message.replaceAll('Reports To', 'Primary Officer/Head')
        )
        .join('\n')
    );
    return;
  }
  $('preview').close();
  showErr('');
  AppFeedback.success(
    r.archived
      ? 'Employee saved in the Archive; site access is blocked.'
      : r.accountAccessApplied
        ? 'Saved. Account changes applied immediately.'
        : r.accountRequestSubmitted
          ? CUR?.accountAccess?.pendingRegistration
            ? 'Saved. First account request updated; ADMIN approval is still required.'
            : 'Saved. First account request sent for ADMIN approval.'
          : 'Saved successfully.'
  );
  if (CUR?.record_id) go(NAV.find((n) => n[0] === 'employees'));
  else await VIEWS.register();
  window
    .refreshAccountRequestsBadge?.()
    .catch((error) => showErr(error.message || String(error)));
});

/* ---------- Import with column mapping ---------- */
$('e_import').onclick = () => {
  $('importPanel').hidden = !$('importPanel').hidden;
};
const norm = (s) =>
  String(s)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
$('i_tpl').onclick = guard(async () => {
  META = await api('getFormMeta');
  download(
    'employee_import_template.csv',
    META.reportFields.map((f) => '"' + f.label + '"').join(',') + '\n'
  );
});
function resetImportSelection() {
  importVersion++;
  IMP = null;
  validatedImport = null;
  $('i_map').replaceChildren();
  $('i_map').hidden = true;
  $('i_act').hidden = true;
  $('i_commit').disabled = true;
  $('i_result').replaceChildren();
  return importVersion;
}
$('i_map').addEventListener('change', () => {
  importVersion++;
  validatedImport = null;
  $('i_commit').disabled = true;
  $('i_result').replaceChildren();
});
$('i_file').onchange = guard(async (e) => {
  const version = resetImportSelection();
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    META = await api('getFormMeta');
    await loadXlsx();
    const fileData = await file.arrayBuffer();
    if (version !== importVersion) return;
    const wb = XLSX.read(fileData, {
      type: 'array',
      raw: true,
      cellDates: true
    });
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], {
      header: 1,
      raw: true,
      defval: '',
      blankrows: false
    });
    if (version !== importVersion) return;
    if (rows.length < 2) throw new Error('The file has no data rows.');
    IMP = {
      head: rows[0].map(String),
      data: rows.slice(1),
      sheet: wb.Sheets[wb.SheetNames[0]]
    };
  } catch (error) {
    if (version !== importVersion) return;
    throw error;
  }
  const m = $('i_map');
  m.innerHTML = '';
  const t = el('table'),
    th = el('tr');
  ['File column', 'Example', 'Import into'].forEach((x) =>
    th.appendChild(el('th', x))
  );
  const thead = el('thead'),
    tbody = el('tbody');
  thead.appendChild(th);
  t.append(thead, tbody);
  IMP.head.forEach((h, i) => {
    const tr = el('tr');
    tr.appendChild(el('td', h));
    tr.appendChild(
      el(
        'td',
        String(IMP.data[0][i] === undefined ? '' : IMP.data[0][i]).slice(0, 30)
      )
    );
    const s = el('select');
    s.dataset.col = i;
    const sk = el('option', 'Skip this column');
    sk.value = '';
    s.appendChild(sk);
    META.reportFields.forEach((f) => {
      const writable =
        META.fields.some((field) => field.key === f.key) && f.type !== 'json';
      const suffix = writable
        ? ''
        : f.type === 'json'
          ? ' (edit in employee form)'
          : ' (automatic)';
      const o = el('option', f.label + suffix);
      o.value = f.key;
      o.disabled = !writable;
      if (
        norm(f.label) === norm(h) ||
        norm(f.key) === norm(h) ||
        (f.key === 'emp_no' && norm(h) === 'employeenumber')
      ) {
        o.selected = true;
        s.disabled = !writable;
      }
      s.appendChild(o);
    });
    const td = el('td');
    td.appendChild(s);
    tr.appendChild(td);
    tbody.appendChild(tr);
  });
  m.appendChild(t);
  m.hidden = false;
  $('i_act').hidden = false;
  $('i_commit').disabled = true;
  $('i_result').innerHTML = '';
});
const isoDate = (v) => {
  if (v instanceof Date) {
    const date =
      v.getFullYear() +
      '-' +
      String(v.getMonth() + 1).padStart(2, '0') +
      '-' +
      String(v.getDate()).padStart(2, '0');
    return DateUtils.isValidDate(date) ? date : 'Invalid date';
  }
  const s = String(v ?? '').trim();
  if (!s) return '';
  return DateUtils.parseInput(s, 'date') || s;
};
function buildRecords() {
  const map = {};
  document.querySelectorAll('#i_map select').forEach((s) => {
    if (
      !s.disabled &&
      META.fields.some((f) => f.key === s.value && f.type !== 'json')
    )
      map[s.dataset.col] = s.value;
  });
  return IMP.data.map((r, n) => {
    const o = { _line: n + 2 };
    Object.keys(map).forEach((c) => {
      const f = fld(map[c]);
      let v = r[c];
      if (f.key === 'emp_no' && typeof v === 'number') {
        const cell =
          IMP.sheet?.[XLSX.utils.encode_cell({ r: n + 1, c: Number(c) })];
        if (
          Number.isSafeInteger(cell?.v) &&
          /^0+(?:[- ]0+)*$/.test(cell.z || '') &&
          cell.w
        )
          v = cell.w;
      }
      if (f.type === 'date') v = isoDate(v);
      o[map[c]] = v === undefined || v === null ? '' : String(v);
    });
    return o;
  });
}
async function runImport(commit) {
  const version = importVersion;
  if (!IMP) throw new Error('Choose and load an employee file first.');
  if (commit && validatedImport?.version !== version)
    throw new Error('The file or column mapping changed. Validate it again.');
  if (!commit) {
    validatedImport = null;
    $('i_commit').disabled = true;
  }
  const recs = commit ? validatedImport.records : buildRecords();
  const res = { total: 0, valid: 0, imported: 0, errors: [] };
  for (let i = 0; i < recs.length; i += 300) {
    const r = await api('importEmployees', recs.slice(i, i + 300), commit);
    if (!commit && version !== importVersion) return;
    res.total += r.total;
    res.valid += r.valid;
    res.imported += r.imported;
    res.errors = res.errors.concat(r.errors);
  }
  if (!commit && version !== importVersion) return;
  const box = $('i_result');
  box.innerHTML = '';
  const summary =
    (commit
      ? res.imported + ' employee(s) imported. '
      : res.valid + ' of ' + res.total + ' row(s) are valid. ') +
    (res.errors.length ? res.errors.length + ' row(s) have errors.' : '');
  // Keep import totals available for reviewing the result after the popup clears.
  box.appendChild(el('div', summary, 'note'));
  if (res.errors.length) {
    AppErrors.show(
      summary +
        '\n' +
        res.errors
          .slice(0, 50)
          .map((x) => 'Row ' + x.row + ': ' + x.errors.join('; '))
          .concat(
            res.errors.length > 50
              ? ['…and ' + (res.errors.length - 50) + ' more.']
              : []
          )
          .join('\n')
    );
  } else AppFeedback.success(summary);
  if (!commit && res.valid > 0) validatedImport = { version, records: recs };
  if (commit) validatedImport = null;
  $('i_commit').disabled = commit || res.valid === 0;
  if (commit) loadEmployees();
}
$('i_validate').onclick = guard(() => runImport(false));
$('i_commit').onclick = guard(async () => {
  const version = importVersion;
  if (validatedImport?.version !== version) {
    $('i_commit').disabled = true;
    return;
  }
  if (
    await window.appConfirm(
      'Import all valid rows now? Rows with errors will be skipped.',
      {
        title: 'Import employees',
        confirmText: 'Import'
      }
    )
  ) {
    if (version !== importVersion || validatedImport?.version !== version) {
      $('i_commit').disabled = true;
      throw new Error('The file or column mapping changed. Validate it again.');
    }
    await runImport(true);
  }
});
