(function () {
  let configured = false;
  let pending = false;
  let linkTarget = null;
  let selectedEmployee = null;
  let linkSaving = false;
  const linkDialog = $('attendance-link-dialog');
  const statusMenu = $('attendance-status-menu');
  const statusSummary = $('attendance-status-summary');
  const statusOptions = Array.from(
    document.querySelectorAll('[data-attendance-status]')
  );
  statusMenu.addEventListener('toggle', () =>
    statusSummary.setAttribute('aria-expanded', String(statusMenu.open))
  );
  function updateStatusSummary() {
    const selected = statusOptions
      .filter((input) => input.checked)
      .map((input) => input.value);
    statusSummary.textContent =
      selected.length === 0
        ? 'Status: All'
        : selected.length === 1
          ? `Status: ${selected[0]}`
          : `Status: ${selected.length} selected`;
    statusSummary.setAttribute('aria-label', statusSummary.textContent);
  }
  statusOptions.forEach((input) =>
    input.addEventListener('change', updateStatusSummary)
  );
  $('attendance-status-clear').onclick = () => {
    statusOptions.forEach((input) => (input.checked = false));
    updateStatusSummary();
  };
  document.addEventListener('pointerdown', (event) => {
    if (statusMenu.open && !statusMenu.contains(event.target))
      statusMenu.open = false;
  });
  document.addEventListener('keydown', (event) => {
    if (
      event.key === 'Escape' &&
      statusMenu.open &&
      !document.querySelector('dialog[open]')
    ) {
      statusMenu.open = false;
      statusSummary.focus();
    }
  });
  const employeeCaption = (employee) =>
    [
      employee.seq_no != null ? `No. ${employee.seq_no}` : '',
      employee.emp_no,
      employee.department
    ].filter(Boolean);
  const employeeSearch = window.createEmployeeSearch({
    input: $('attendance-link-search'),
    suggestions: $('attendance-link-results'),
    getOwner: () => `${session?.email}|${JSON.stringify(linkTarget)}`,
    search: async (query) =>
      (await api('listEmployees', { search: query, pageSize: 20 })).rows,
    details: employeeCaption,
    onClear: () => {
      selectedEmployee = null;
      $('attendance-link-selected').textContent = '';
    },
    onSelect: (employee) => {
      selectedEmployee = employee;
      $('attendance-link-selected').textContent =
        employeeCaption(employee).join(' · ');
    }
  });

  async function openEmployeeLink(record) {
    if (pending || linkSaving) return;
    setPending(true);
    const owner = session.email;
    try {
      const target = {
        date: record.date,
        providerAccount: record.providerAccount,
        scannerNo: record.employeeNo
      };
      const context = await api('getAttendanceIdentity', target);
      if (owner !== session?.email || $('view-attendance').hidden) return;
      employeeSearch.reset();
      linkTarget = {
        ...target,
        previousEmployeeId: context.previousEmployeeId,
        scannerName: context.scannerName
      };
      $('attendance-link-scanner').textContent =
        `${context.scannerName} · ID ${record.employeeNo} · ${context.providerName}`;
      $('attendance-link-status').textContent = context.employee
        ? `${context.status} match: ${context.employee.name}`
        : 'Select the correct employee record. Duplicate names require HR confirmation.';
      if (context.employee) {
        selectedEmployee = context.employee;
        $('attendance-link-search').value = context.employee.name;
        $('attendance-link-selected').textContent = employeeCaption(
          context.employee
        ).join(' · ');
      }
      linkDialog.showModal();
      $('attendance-link-search').focus();
    } catch (error) {
      AppErrors.show(error.message);
    } finally {
      setPending(false);
    }
  }

  $('attendance-link-cancel').onclick = () => linkDialog.close();
  linkDialog.addEventListener('close', () => {
    employeeSearch.reset();
    linkTarget = null;
  });
  $('attendance-link-form').onsubmit = async (event) => {
    event.preventDefault();
    if (linkSaving) return;
    if (!selectedEmployee || !linkTarget) {
      AppErrors.show('Select an employee from the suggestions.');
      return;
    }
    const employee = selectedEmployee;
    const target = { ...linkTarget, employeeId: employee.record_id };
    linkSaving = true;
    try {
      if (
        !(await appConfirm(
          `Link ${$('attendance-link-scanner').textContent} to ${employee.name} (${employeeCaption(employee).join(' · ')})? This controls which employee can see these attendance records.`,
          { title: 'Confirm attendance link', confirmText: 'Confirm link' }
        ))
      )
        return;
      $('attendance-link-save').disabled = true;
      $('attendance-link-cancel').disabled = true;
      $('attendance-link-search').disabled = true;
      await api('confirmAttendanceIdentity', target);
      linkDialog.close();
      AppFeedback.success(
        'Attendance linked. The employee can refresh their Daily Attendance.'
      );
    } catch (error) {
      AppErrors.show(error.message);
    } finally {
      linkSaving = false;
      $('attendance-link-save').disabled = false;
      $('attendance-link-cancel').disabled = false;
      $('attendance-link-search').disabled = false;
    }
  };
  const timeLogs = AttendanceUI.createTimeLogPopover($('attendance-time-logs'));
  const columns = [
    ['firstName', 'First Name'],
    ['lastName', 'Last Name'],
    ['employeeNo', 'ID'],
    ['department', 'Department'],
    ...AttendanceUI.timeFields,
    ['workHours', 'Work Hours'],
    ['dataSource', 'Data Source'],
    ['device', 'Device Name'],
    ['status', 'Status'],
    ['timeLogs', 'Time Logs']
  ];
  const timeColumns = new Set(AttendanceUI.timeFields.map(([key]) => key));
  const formatEmployeeName = AttendanceUI.formatEmployeeName;

  function setPending(value) {
    pending = value;
    $('attendance-load').disabled = value || !configured;
    $('attendance-refresh').disabled = value || !configured;
    $('attendance-date').disabled = value || !configured;
    $('attendance-previous-day').disabled = value || !configured;
    $('attendance-next-day').disabled = value || !configured;
  }

  function updateOptions(select, values) {
    const selected = select.value;
    select.replaceChildren(new Option('All', ''));
    values.forEach((value) => select.add(new Option(value, value)));
    if (values.includes(selected)) select.value = selected;
  }

  function updateAttendanceWeekday() {
    const input = $('attendance-date');
    const weekday = $('attendance-weekday');
    if (!input.value) {
      weekday.textContent = '';
      return;
    }
    weekday.textContent = AttendanceUI.weekday(input.value);
  }

  function drawTable(rows, emptyMessage) {
    timeLogs.close();
    const header = document.createElement('tr');
    columns.forEach(([, label]) => {
      const cell = document.createElement('th');
      cell.scope = 'col';
      cell.textContent = label;
      header.appendChild(cell);
    });
    $('attendance-head').replaceChildren(header);
    const body = $('attendance-body');
    body.replaceChildren();
    if (!rows.length) {
      AppUI.emptyRow(
        body,
        columns.length,
        emptyMessage || 'No attendance records found.'
      );
      return;
    }
    rows.forEach((record) => {
      const row = document.createElement('tr');
      columns.forEach(([key]) => {
        if (
          key === 'employeeNo' &&
          can('emp.write') &&
          record.providerAccount &&
          record.employeeNo
        ) {
          const cell = AppUI.tableCell(record.employeeNo);
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'ghost attendance-link-button';
          button.textContent = 'Link employee';
          button.setAttribute(
            'aria-label',
            `Link ${record.firstName} ${record.lastName}, scanner ID ${record.employeeNo}, to an employee`
          );
          button.onclick = () => openEmployeeLink(record);
          cell.appendChild(button);
          row.appendChild(cell);
          return;
        }
        if (key === 'timeLogs') {
          const cell = AppUI.tableCell('');
          cell.className = 'attendance-time-logs-cell';
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'attendance-time-logs-toggle';
          button.textContent = '▾';
          button.setAttribute('aria-controls', 'attendance-time-logs');
          button.setAttribute('aria-expanded', 'false');
          const employee = [
            formatEmployeeName(record.firstName),
            formatEmployeeName(record.lastName),
            record.employeeNo
          ]
            .filter(Boolean)
            .join(' ');
          button.setAttribute(
            'aria-label',
            `Show time logs for ${employee || 'employee'}`
          );
          button.addEventListener('click', () =>
            timeLogs.toggle(button, record)
          );
          cell.appendChild(button);
          row.appendChild(cell);
          return;
        }
        if (key === 'device') {
          const cell = AppUI.tableCell('');
          cell.classList.add('attendance-wrap-cell');
          const names = record.deviceNames?.length
            ? record.deviceNames
            : record.device
              ? [record.device]
              : [];
          if (!names.length) cell.textContent = '—';
          names.forEach((name) => {
            const item = document.createElement('div');
            item.textContent = name;
            cell.appendChild(item);
          });
          row.appendChild(cell);
          return;
        }
        let value = record[key];
        if (key === 'firstName' || key === 'lastName')
          value = formatEmployeeName(value);
        if (timeColumns.has(key)) value = DateUtils.formatTime(value);
        const cell = AppUI.tableCell(value || '—');
        if (['firstName', 'lastName', 'department'].includes(key))
          cell.classList.add('attendance-wrap-cell');
        row.appendChild(cell);
      });
      const statusCell =
        row.children[columns.findIndex(([key]) => key === 'status')];
      const status = String(record.status || '—');
      const statusBadge = document.createElement('span');
      statusBadge.className = 'attendance-status-badge';
      statusBadge.classList.add(AttendanceUI.statusClass(status));
      statusBadge.textContent = status;
      statusBadge.title = status;
      statusCell.replaceChildren(statusBadge);
      if (record.overtime) {
        const overtimeBadge = document.createElement('span');
        overtimeBadge.className =
          'attendance-status-badge attendance-additional-status is-overtime';
        overtimeBadge.textContent = 'Overtime';
        statusCell.appendChild(overtimeBadge);
      }
      const breaks = record.breakStatuses || [];
      if (breaks.length) {
        const abnormal = breaks.some((entry) => entry.status === 'Abnormal');
        const badge = document.createElement('span');
        badge.className =
          'attendance-status-badge attendance-additional-status';
        badge.classList.add(abnormal ? 'is-abnormal-break' : 'is-normal-break');
        badge.textContent = abnormal ? 'Abnormal Break' : 'Normal Break';
        badge.title = breaks
          .map(
            (entry) => `${entry.period}: ${entry.status}. ${entry.reason || ''}`
          )
          .join('\n');
        badge.setAttribute(
          'aria-label',
          `${badge.textContent}. ${badge.title}`
        );
        statusCell.appendChild(badge);
      }
      timeColumns.forEach((key) => {
        const columnIndex = columns.findIndex(
          ([columnKey]) => columnKey === key
        );
        const cell = row.children[columnIndex];
        cell.classList.add('attendance-time-cell');
        if (!record[key]) {
          cell.classList.add('is-missing-scan');
          cell.title = 'No scan recorded';
          cell.setAttribute('aria-label', 'No scan recorded');
        }
      });
      body.appendChild(row);
    });
  }

  async function loadRecords(query, refresh = false) {
    if (pending || !configured) return;
    setPending(true);
    try {
      const result = await api('listAttendance', { ...query, refresh });
      updateOptions($('attendance-department'), result.departments || []);
      drawTable(result.rows);
      $('attendance-info').textContent =
        `${result.total} matching records | Retrieved ${AppUI.dateTime(result.fetchedAt)}`;
    } catch (error) {
      drawTable([], 'Attendance could not be loaded.');
      $('attendance-info').textContent = '';
      AppErrors.show(error.message || 'Could not load attendance.');
    } finally {
      setPending(false);
    }
  }

  function currentFilters() {
    return {
      dateFrom: $('attendance-date').value,
      dateTo: $('attendance-date').value,
      employee: $('attendance-employee').value.trim(),
      department: $('attendance-department').value,
      statuses: statusOptions
        .filter((input) => input.checked)
        .map((input) => input.value)
    };
  }

  $('attendance-filters').addEventListener('submit', (event) => {
    event.preventDefault();
    loadRecords(currentFilters());
  });
  $('attendance-refresh').onclick = () => {
    if ($('attendance-filters').reportValidity()) {
      loadRecords(currentFilters(), true);
    }
  };
  $('attendance-date').onchange = () => {
    updateAttendanceWeekday();
    if ($('attendance-date').reportValidity()) loadRecords(currentFilters());
  };
  function changeDay(offset) {
    if (pending || !configured) return;
    const picker = $('attendance-date');
    if (!picker.reportValidity()) return;
    picker.value = AttendanceUI.shiftDate(picker.value, offset);
    updateAttendanceWeekday();
    loadRecords(currentFilters());
  }
  $('attendance-previous-day').onclick = () => changeDay(-1);
  $('attendance-next-day').onclick = () => changeDay(1);

  VIEWS.attendance = async () => {
    if (!['HR', 'ADMIN'].includes(session.role)) return;
    const today = DateUtils.manilaDate();
    if (!$('attendance-date').value) $('attendance-date').value = today;
    updateAttendanceWeekday();
    try {
      const context = await api('getAttendanceContext');
      configured = context.configured;
      if (!configured) {
        AppErrors.show(
          `Add ${context.missing.join(', ')} to .env and restart the Node.js server.`
        );
        setPending(false);
        return;
      }
      await loadRecords(currentFilters());
    } catch (error) {
      configured = false;
      AppErrors.show(
        error.message || 'Could not load attendance configuration.'
      );
      setPending(false);
    }
  };
})();
