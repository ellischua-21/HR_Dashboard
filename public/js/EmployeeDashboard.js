(function () {
  const profileSummary = $('employee-profile-summary');
  const jobDetails = $('employee-job-details');
  const expanded = $('employee-profile-expanded');
  const date = $('employee-attendance-date');
  const filter = $('employee-attendance-filters');
  const logButton = $('employee-time-logs-toggle');
  const logs = AttendanceUI.createTimeLogPopover($('employee-time-logs'));
  let profile = null;
  let profileRendered = false;
  let currentRecord = null;
  let profileRequest = 0;
  let attendanceRequest = 0;
  let leaveRequest = 0;
  let assetsRequest = 0;

  const currentRequest = (ticket, request, owner) =>
    ticket === request &&
    owner === session?.email &&
    !$('view-employee-dashboard').hidden;

  function renderFields(target, fields) {
    target.replaceChildren();
    for (const [label, value] of fields) {
      const row = el('div');
      row.append(
        el('dt', label),
        el('dd', value === '' || value == null ? '—' : String(value))
      );
      target.appendChild(row);
    }
  }

  function renderTimes(times = {}) {
    renderFields(
      $('employee-daily-times'),
      AttendanceUI.timeFields.map(([key, label]) => [
        label,
        DateUtils.formatTime(times[key]) || '—'
      ])
    );
    Array.from($('employee-daily-times').children).forEach((row, index) => {
      const [key] = AttendanceUI.timeFields[index];
      row.querySelector('dd').classList.toggle('is-empty', !times[key]);
    });
  }

  function renderAttendanceStatus(record) {
    const target = $('employee-attendance-status');
    target.replaceChildren();
    if (!record || !record.status) {
      target.textContent = '—';
      return;
    }
    const status = el('span', record.status, 'attendance-status-badge');
    status.classList.add(AttendanceUI.statusClass(record.status));
    target.appendChild(status);
    if (record.overtime) {
      const overtime = el(
        'span',
        'Overtime',
        'attendance-status-badge attendance-additional-status is-overtime'
      );
      target.appendChild(overtime);
    }
  }

  async function loadProfile() {
    const ticket = ++profileRequest;
    const owner = session.email;
    profile = null;
    profileRendered = false;
    expanded.open = false;
    $('employee-profile-details').replaceChildren();
    profileSummary.replaceChildren();
    jobDetails.replaceChildren();
    $('employee-greeting').textContent = '';
    $('employee-avatar').textContent = '';
    try {
      const result = await api('getMyEmployeeProfile');
      if (ticket !== profileRequest || owner !== session?.email) return;
      profile = result;
      const employee = result.employee;
      const firstName = AttendanceUI.formatEmployeeName(employee.first_name);
      $('employee-avatar').textContent = [
        employee.first_name,
        employee.last_name
      ]
        .map((name) =>
          String(name || '')
            .trim()
            .charAt(0)
            .toLocaleUpperCase()
        )
        .join('');
      $('employee-greeting').textContent = firstName
        ? `Hello, ${firstName}!`
        : 'Hello!';
      renderFields(profileSummary, [
        ['Name', employee.name],
        ['EmployeeID', AppUI.employeeId(employee.emp_no)],
        ['Primary Email', employee.personal_email],
        ['Mobile Number', employee.contact_no],
        ['Birthday', DateUtils.formatDate(employee.birthday)],
        ['Employment Status', employee.status]
      ]);
      renderFields(jobDetails, [
        ['Job Title', employee.position],
        ['Department', employee.department],
        ['Direct Manager', result.directManager],
        ['Work Location', employee.location],
        ['Start Date', DateUtils.formatDate(employee.date_employed)]
      ]);
      renderFullProfile();
    } catch (error) {
      if (
        ticket === profileRequest &&
        owner === session?.email &&
        !$('view-employee-dashboard').hidden
      )
        AppErrors.show(error.message);
    }
  }

  async function loadLeaveBalances() {
    const ticket = ++leaveRequest;
    const owner = session.email;
    const target = $('employee-leave-balances');
    target.textContent = 'Loading leave balances…';
    target.setAttribute('aria-busy', 'true');
    try {
      const result = await api('getMyLeaveBalances');
      if (!currentRequest(ticket, leaveRequest, owner)) return;
      const balances = el(
        'dl',
        undefined,
        'employee-dashboard-details'
      );
      const labels = {
        VL: 'Vacation Leave',
        SL: 'Sick Leave',
        SIL: 'Service Incentive Leave',
        EMERGENCY: 'Emergency Leave',
        MATERNITY_PATERNITY: 'Maternity/Paternity Leave',
        OFFSET: 'Offset'
      };
      renderFields(
        balances,
        Object.entries(result.balances || {})
          .filter(([type, item]) => item.eligible && (type !== 'OFFSET' || item.available > 0))
          .map(([type, item]) => [labels[type], `${item.available} days`])
      );
      target.replaceChildren(balances);
    } catch (error) {
      if (currentRequest(ticket, leaveRequest, owner))
        target.textContent =
          'Leave balances are unavailable. Refresh the dashboard to try again.';
    } finally {
      if (ticket === leaveRequest && owner === session?.email)
        target.setAttribute('aria-busy', 'false');
    }
  }

  async function loadAssetsOwned() {
    const ticket = ++assetsRequest;
    const owner = session.email;
    const state = $('employee-assets-state');
    const table = $('employee-assets-tablewrap');
    const body = $('employee-assets-body');
    state.textContent = 'Loading assets…';
    table.hidden = true;
    body.replaceChildren();
    try {
      const assets = await api('getMyReturnableAssets');
      if (!currentRequest(ticket, assetsRequest, owner)) return;
      if (!assets.length) {
        state.textContent = 'No assets are currently assigned to you.';
        return;
      }
      assets.forEach((asset) => {
        const row = el('tr');
        row.dataset.source = `${asset.formId}:${asset.rowIndex}`;
        [
          asset.particulars,
          asset.quantity,
          asset.tagNumber,
          DateUtils.formatDate(asset.dateIssued),
          asset.available ? 'Held' : 'Pending return'
        ].forEach((value) => row.appendChild(el('td', value || '—')));
        body.appendChild(row);
      });
      state.textContent = '';
      table.hidden = false;
    } catch (error) {
      if (currentRequest(ticket, assetsRequest, owner))
        state.textContent =
          'Assets are unavailable. Refresh the dashboard to try again.';
    }
  }

  function renderFullProfile() {
    expanded.querySelector('summary').textContent = expanded.open
      ? 'Hide Full Profile'
      : 'View Full Profile';
    if (!expanded.open || !profile || profileRendered) return;
    const fields = profile.fields;
    renderEmployeeDetails(
      $('employee-profile-details'),
      {
        columns: fields.map((field) => field.label),
        columnKeys: fields.map((field) => field.key),
        columnTypes: fields.map((field) => field.type)
      },
      fields.map((field) => profile.employee[field.key])
    );
    profileRendered = true;
  }
  expanded.addEventListener('toggle', renderFullProfile);

  function setPending(pending) {
    date.disabled = pending;
    $('employee-previous-day').disabled = pending;
    $('employee-next-day').disabled = pending;
    $('employee-attendance-refresh').disabled = pending;
    logButton.disabled = pending;
    $('employee-daily-times').setAttribute('aria-busy', String(pending));
  }

  async function loadAttendance(refresh = false) {
    if (!date.reportValidity()) return;
    const ticket = ++attendanceRequest;
    const owner = session.email;
    const selectedDate = date.value;
    logs.close();
    currentRecord = null;
    renderTimes();
    renderAttendanceStatus(null);
    $('employee-attendance-weekday').textContent =
      AttendanceUI.weekday(selectedDate);
    setPending(true);
    try {
      const record = await api('getMyDailyAttendance', {
        date: selectedDate,
        refresh
      });
      if (ticket !== attendanceRequest || owner !== session?.email) return;
      currentRecord = record;
      renderTimes(record.times);
      renderAttendanceStatus(record);
    } catch (error) {
      if (
        ticket === attendanceRequest &&
        owner === session?.email &&
        !$('view-employee-dashboard').hidden
      )
        AppErrors.show(error.message);
    } finally {
      if (ticket === attendanceRequest) setPending(false);
    }
  }

  logButton.onclick = () => logs.toggle(logButton, currentRecord || {});
  filter.onsubmit = (event) => {
    event.preventDefault();
    loadAttendance(true);
  };
  date.onchange = () => loadAttendance();
  const changeDay = (offset) => {
    if (date.disabled || !date.reportValidity()) return;
    date.value = AttendanceUI.shiftDate(date.value, offset);
    loadAttendance();
  };
  $('employee-previous-day').onclick = () => changeDay(-1);
  $('employee-next-day').onclick = () => changeDay(1);

  VIEWS['employee-dashboard'] = guard(async () => {
    if (!can('employee.self')) return;
    // A fresh page entry opens today's records; day controls stay within this page.
    date.value = DateUtils.manilaDate();
    await Promise.all([
      loadProfile(),
      loadAttendance(),
      loadLeaveBalances(),
      loadAssetsOwned()
    ]);
  });
})();
