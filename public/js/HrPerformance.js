(function () {
  let data,
    version = 0,
    filtersDirty = false,
    taskFiltersDirty = false,
    assignmentFiltersDirty = false,
    appliedReportFilters = null,
    appliedTaskFilters = {
      templateKey: '',
      submittedDate: '',
      stage: '',
      state: 'ALL'
    },
    appliedAssignmentFilters = {
      submittedDate: '',
      stage: '',
      ownership: 'ALL'
    };
  const charts = new Map();
  const byId = (id) => document.getElementById(`performance-${id}`);
  function readReportFilters() {
    return {
      from: byId('from').value,
      to: byId('to').value,
      email: byId('reviewer').value,
      type: byId('type').value,
      interval: byId('interval').value
    };
  }
  function addStageOptions(select, stages, incidentOnly = false) {
    const existing = new Set([...select.options].map((option) => option.value));
    [...new Set(stages)]
      .filter((stage) => stage && !existing.has(stage.value || stage))
      .map((stage) =>
        typeof stage === 'string' ? { value: stage, type: 'INCIDENT' } : stage
      )
      .filter((stage) => !incidentOnly || stage.type === 'INCIDENT')
      .sort((left, right) => {
        const label = (stage) =>
          stage.type === 'INCIDENT'
            ? window.IncidentProgress?.label(stage.value) || stage.value
            : FormStatus.titleCase(stage.value);
        return label(left).localeCompare(label(right));
      })
      .forEach((stage) => {
        const label =
          stage.type === 'INCIDENT'
            ? window.IncidentProgress?.label(stage.value) || stage.value
            : FormStatus.titleCase(stage.value);
        select.add(new Option(label, stage.value));
      });
  }
  function initTaskTypeOptions() {
    const select = byId('task-type');
    select.replaceChildren(new Option('All Form Types', ''));
    FORM_TEMPLATES.forEach((template) =>
      select.add(new Option(template.title, template.key))
    );
  }
  function syncTaskTypeDisabled() {
    byId('task-type').disabled = byId('type').value === 'INCIDENT';
  }
  function readTaskFilters() {
    return {
      templateKey: byId('task-type').value,
      submittedDate: byId('task-date').value,
      stage: byId('task-stage').value,
      state: byId('state').value
    };
  }
  function readAssignmentFilters() {
    return {
      submittedDate: byId('assignment-date').value,
      stage: byId('assignment-stage').value,
      ownership: byId('assignment-status').value
    };
  }
  function validDate(id) {
    return byId(id).reportValidity();
  }
  function anyFiltersBeingEdited() {
    const active = document.activeElement;
    return (
      filtersDirty ||
      taskFiltersDirty ||
      assignmentFiltersDirty ||
      byId('filters').contains(active) ||
      byId('task-filters').contains(active) ||
      byId('assignment-filters').contains(active)
    );
  }
  initTaskTypeOptions();
  syncTaskTypeDisabled();
  const time = (value) =>
    value == null ? 'Not Available' : WorkTime.format(value);
  function cell(row, value) {
    const td = AppUI.tableCell(value);
    row.appendChild(td);
    return td;
  }
  function chart(id, labels, datasets, type = 'bar') {
    charts.get(id)?.destroy();
    const summary = byId(id + '-chart-data');
    summary.replaceChildren();
    if (labels.length) {
      labels.forEach((label, index) =>
        datasets.forEach((dataset) =>
          summary.appendChild(
            el(
              'li',
              label + ': ' + dataset.label + ' ' + (dataset.data[index] ?? 0)
            )
          )
        )
      );
    } else {
      summary.appendChild(el('li', 'No chart data for current filters.'));
    }
    if (!window.Chart) return;
    const canvas = byId(`${id}-chart`);
    const isMobile =
      typeof window !== 'undefined' && window.innerWidth < 640;
    const horizontal =
      type === 'bar' &&
      (id === 'completions' ? isMobile || labels.length > 6 : false);
    const wrap = canvas?.parentElement;
    if (wrap) {
      wrap.style.height = horizontal
        ? `${Math.max(220, labels.length * 44)}px`
        : '';
    }
    const styledDatasets = datasets.map((dataset) => {
      if (type === 'bar') {
        return {
          ...dataset,
          borderRadius: 6,
          maxBarThickness: 28,
          minBarLength: 4
        };
      }
      if (type === 'line') {
        return {
          ...dataset,
          tension: 0.35,
          borderWidth: 2.5,
          pointRadius: labels.length <= 1 ? 5 : 3,
          pointHoverRadius: 5,
          fill: true,
          backgroundColor: (ctx) => {
            const chartObj = ctx.chart;
            const { chartArea, ctx: c } = chartObj;
            if (!chartArea) return 'rgba(37, 99, 235, 0.14)';
            const grad = c.createLinearGradient(0, chartArea.top, 0, chartArea.bottom);
            const isTeal = String(dataset.borderColor).toLowerCase() === '#14b8a6';
            grad.addColorStop(
              0,
              isTeal ? 'rgba(20, 184, 166, 0.2)' : 'rgba(37, 99, 235, 0.2)'
            );
            grad.addColorStop(1, 'rgba(37, 99, 235, 0)');
            return grad;
          }
        };
      }
      return dataset;
    });
    const truncateTick = (val) => {
      const text = String(val ?? '');
      return text.length > 16 ? `${text.slice(0, 15)}…` : text;
    };
    charts.set(
      id,
      new Chart(canvas, {
        type,
        data: { labels, datasets: styledDatasets },
        options: {
          indexAxis: horizontal ? 'y' : 'x',
          animation: false,
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: {
              position: 'top',
              align: 'start',
              labels: {
                usePointStyle: true,
                color: '#475569',
                font: { size: 13 }
              }
            },
            tooltip: {
              backgroundColor: '#0f172a',
              cornerRadius: 8,
              padding: 10,
              titleFont: { size: 13 },
              bodyFont: { size: 13 }
            }
          },
          scales: {
            x: {
              grid: {
                display: horizontal,
                color: '#e2e8f0',
                tickLength: 0
              },
              border: { display: false },
              ticks: {
                color: '#475569',
                font: { size: 12 },
                autoSkip: type === 'line'
              }
            },
            y: {
              beginAtZero: true,
              grid: {
                display: !horizontal,
                color: '#e2e8f0',
                tickLength: 0
              },
              border: { display: false },
              ticks: {
                color: '#475569',
                font: { size: 12 },
                precision: type === 'line' ? 1 : 0,
                callback: horizontal
                  ? function (value) {
                      return truncateTick(this.getLabelForValue(value));
                    }
                  : undefined
              }
            }
          }
        }
      })
    );
  }
  function series(label, values, color) {
    return {
      label,
      data: values,
      backgroundColor: color,
      borderColor: color,
      tension: 0.2
    };
  }
  function renderCharts() {
    const rows = data.comparison,
      names = rows.map((row) => row.name);
    chart('completions', names, [
      series(
        'Forms',
        rows.map((row) => row.forms),
        '#2563eb'
      ),
      series(
        'Incidents Reviewed',
        rows.map((row) => row.incidentsReviewed),
        '#14b8a6'
      )
    ]);
    chart(
      'trend',
      data.trend.map((row) =>
        row.period.length === 7
          ? `${row.period.slice(5)}/${row.period.slice(0, 4)}`
          : DateUtils.formatDate(row.period)
      ),
      [
        series(
          'Forms',
          data.trend.map((row) => row.forms),
          '#2563eb'
        ),
        series(
          'Incidents Reviewed',
          data.trend.map((row) => row.incidents),
          '#14b8a6'
        )
      ],
      'line'
    );
    chart('workload', names, [
      series(
        'Tasks Assigned',
        rows.map((row) => row.assigned),
        '#2563eb'
      ),
      series(
        'Tasks Waiting for Employee Response',
        rows.map((row) => row.waiting),
        '#6366f1'
      )
    ]);
    const tasks = data.taskAnalytics.filter(
      (task) => task.state !== 'COMPLETED'
    );
    const stages = new Map();
    tasks.forEach((task) =>
      stages.set(task.stage, (stages.get(task.stage) || 0) + 1)
    );
    chart(
      'stages',
      [...stages.keys()].map((stage) => FormStatus.titleCase(stage)),
      [series('Tasks', [...stages.values()], '#14b8a6')]
    );
    const age = [0, 0, 0, 0];
    tasks
      .filter((task) => task.takenMs != null)
      .forEach(
        (task) =>
          age[
            task.duration <= 10.5 * 3600000
              ? 0
              : task.duration <= 31.5 * 3600000
                ? 1
                : task.duration <= 52.5 * 3600000
                  ? 2
                  : 3
          ]++
      );
    chart(
      'age',
      ['Up to 1 Workday', '1–3 Workdays', '3–5 Workdays', 'Over 5 Workdays'],
      [series('Tasks', age, '#6366f1')]
    );
    const daily = new Map();
    data.taskAnalytics
      .filter((task) => task.state === 'COMPLETED')
      .forEach((task) => {
        const date = DateUtils.manilaDate(new Date(task.completedMs));
        const values = daily.get(date) || [];
        values.push(task.duration / 3600000);
        daily.set(date, values);
      });
    const periods = [...daily.keys()].sort();
    chart(
      'turnaround',
      periods.map((date) => DateUtils.formatDate(date)),
      [
        series(
          'Average Working Hours',
          periods.map(
            (date) =>
              daily.get(date).reduce((a, b) => a + b, 0) /
              daily.get(date).length
          ),
          '#2563eb'
        )
      ],
      'line'
    );
  }
  function renderReviewers() {
    const body = byId('reviewer-rows');
    body.replaceChildren();
    data.comparison.forEach((reviewer) => {
      const row = el('tr');
      [
        reviewer.name,
        reviewer.role,
        reviewer.forms,
        reviewer.incidentsReviewed,
        reviewer.assigned,
        reviewer.waiting,
        time(reviewer.medianMs)
      ].forEach((value) => cell(row, value));
      body.appendChild(row);
    });
    if (!body.children.length) AppUI.emptyRow(body, 7, 'No reviewers found.');
  }
  async function openTask(task) {
    if (task.type === 'INCIDENT')
      return window.openIncidentRoute(task.resourceId, 'incident-track');
    await showFormContents(await api('getPerformanceForm', task.resourceId));
  }
  async function history(task) {
    const entries = await api('getReviewTaskHistory', task.id);
    const dialog = el('dialog', undefined, 'task-history-dialog'),
      heading = el('div', undefined, 'account-heading');
    const title = el(
      'h2',
      'Task History: ' + (task.reference || task.title || 'task')
    );
    title.id = 'task-history-heading';
    dialog.setAttribute('aria-labelledby', title.id);
    heading.appendChild(title);
    const close = el('button', '×', 'form-close-button');
    close.type = 'button';
    close.setAttribute('aria-label', 'Close task history');
    close.onclick = () => dialog.close();
    heading.appendChild(close);
    dialog.appendChild(heading);
    const list = el('ol', undefined, 'task-history');
    entries.forEach((entry) => {
      const item = el('li');
      item.append(
        el('strong', FormStatus.titleCase(entry.action)),
        el(
          'p',
          `${entry.actorName} · ${DateUtils.formatDateTime(new Date(Number(entry.event_ms)))}`
        )
      );
      if (entry.action === 'REASSIGNED')
        item.appendChild(
          el(
            'p',
            `${entry.previous_owner || 'Unassigned'} → ${entry.owner_email}`
          )
        );
      if (entry.remarks) item.appendChild(el('p', entry.remarks));
      if (Number(entry.active_ms))
        item.appendChild(
          el('p', `Working Time Recorded: ${time(entry.active_ms)}`)
        );
      list.appendChild(item);
    });
    if (!entries.length)
      dialog.appendChild(el('p', 'No ownership history recorded.'));
    dialog.appendChild(list);
    document.body.appendChild(dialog);
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    dialog.showModal();
  }
  function renderTasks() {
    const body = byId('task-rows');
    body.replaceChildren();
    data.tasks.forEach((task) => {
      const row = el('tr');
      const reviewer =
        task.type === 'INCIDENT' || task.state !== 'COMPLETED'
          ? task.ownerName || 'Unassigned'
          : task.completedByName || 'Unknown';
      [
        task.reference,
        task.title,
        task.employeeName,
        reviewer,
        task.type === 'INCIDENT'
          ? window.IncidentProgress.label(task.stage)
          : FormStatus.titleCase(task.stage),
        task.waitingReason ||
          (task.state === 'COMPLETED'
            ? 'Completed'
            : task.owner
              ? 'Awaiting HR'
              : 'Unassigned')
      ].forEach((value) => cell(row, value));
      const timing = cell(row, '');
      if (task.takenMs != null) timing.appendChild(TaskUI.clock(task));
      else timing.textContent = 'Not Started';
      cell(
        row,
        task.lastActionMs == null
          ? 'Not Available'
          : DateUtils.formatDateTime(new Date(task.lastActionMs))
      );
      const actionCell = cell(row, '');
      const actions = el('div', undefined, 'actions');
      actionCell.appendChild(actions);
      const view = el('button', 'View', 'ghost');
      view.setAttribute(
        'aria-label',
        `${task.type === 'INCIDENT' ? 'View case' : 'View form'} ${task.reference || task.title || 'task'}`
      );
      view.type = 'button';
      view.onclick = () =>
        openTask(task).catch((error) => AppErrors.show(error.message));
      const log = el('button', 'Logs', 'ghost');
      log.setAttribute(
        'aria-label',
        `View logs for ${task.reference || task.title || 'task'}`
      );
      log.type = 'button';
      log.onclick = () =>
        history(task).catch((error) => AppErrors.show(error.message));
      const ownership = TaskUI.render(
        {
          ...task,
          canTake: false,
          isMine: task.owner === session.email
        },
        load,
        true
      );
      if (task.canViewCase !== false) actions.appendChild(view);
      if (task.canViewCase !== false) actions.appendChild(log);
      actions.append(...ownership.querySelectorAll('button'));
      body.appendChild(row);
    });
    if (!body.children.length)
      AppUI.emptyRow(body, 9, 'No Review Tasks match the selected filters.');
  }
  function renderAssignments() {
    const body = byId('assignment-rows');
    body.replaceChildren();
    data.incidentAssignments.forEach((entry) => {
      const row = el('tr');
      [
        entry.caseNumber,
        entry.subject,
        entry.reviewerName,
        entry.takenMs == null || !Number.isFinite(Number(entry.takenMs))
          ? entry.ownershipStatus === 'UNASSIGNED'
            ? 'Not taken'
            : 'Not available'
          : DateUtils.formatDateTime(new Date(Number(entry.takenMs))),
        {
          UNASSIGNED: 'Unassigned',
          CURRENT_OWNER: 'Current Owner',
          TRANSFERRED: 'Transferred',
          COMPLETED: 'Completed'
        }[entry.ownershipStatus] || 'Transferred'
      ].forEach((value) => cell(row, value));
      const view = el('button', 'View', 'ghost');
      view.setAttribute('aria-label', `View case ${entry.caseNumber}`);
      view.type = 'button';
      view.onclick = () =>
        openTask(entry).catch((error) => AppErrors.show(error.message));
      const log = el('button', 'Logs', 'ghost');
      log.setAttribute(
        'aria-label',
        `View logs for ${entry.caseNumber || 'incident task'}`
      );
      log.type = 'button';
      log.onclick = () =>
        history({ ...entry, id: entry.taskId }).catch((error) =>
          AppErrors.show(error.message)
        );
      const action = cell(row, ''),
        actions = el('div', undefined, 'actions');
      action.appendChild(actions);
      if (entry.canViewCase !== false) actions.append(view, log);
      if (entry.isCurrentTask) {
        const ownership = TaskUI.render(
          {
            ...entry,
            canTake: false,
            takenMs: null,
            isMine: entry.owner === session.email
          },
          load,
          true
        );
        actions.append(...ownership.querySelectorAll('button'));
      }
      body.appendChild(row);
    });
    if (!body.children.length)
      AppUI.emptyRow(
        body,
        6,
        'No Incident Task Assignments match the selected filters.'
      );
  }
  function renderActiveUsers(result) {
    const panel = byId('active-users-panel');
    const body = byId('active-users-body');
    const count = byId('active-users-count');
    const note = byId('active-users-note');
    if (!panel || !body || !count) return;
    const users = Array.isArray(result?.users) ? result.users : [];
    panel.hidden = false;
    count.textContent = String(result?.count ?? users.length);
    if (note && result?.windowMinutes) {
      note.textContent = `Active within the last ${result.windowMinutes} minutes.`;
    }
    body.replaceChildren();
    if (!users.length) {
      const row = el('tr');
      const cell = el('td', 'No active users right now.', 'note');
      cell.colSpan = 4;
      row.appendChild(cell);
      body.appendChild(row);
      return;
    }
    users.forEach((user) => {
      const row = el('tr');
      const nameText =
        user.sessions > 1
          ? `${user.fullName} (${user.sessions} sessions)`
          : user.fullName;
      const roleCell = el('td');
      roleCell.appendChild(el('span', user.role || 'USER', 'badge'));
      const seen = user.lastSeenAt
        ? DateUtils.formatDateTime(user.lastSeenAt)
        : 'Just now';
      row.append(
        el('td', nameText),
        el('td', user.email || ''),
        roleCell,
        el('td', seen)
      );
      body.appendChild(row);
    });
  }
  async function loadActiveUsers() {
    if (session?.role !== 'ADMIN') return;
    try {
      const result = await apiBackground('getActiveUsers');
      if (result && Array.isArray(result.users)) renderActiveUsers(result);
    } catch {
      // Ignore if mock/offline environment does not provide getActiveUsers.
    }
  }
  async function load({ background = false, preserveReportFilters = false } = {}) {
    loadActiveUsers();
    if (session?.role !== 'ADMIN')
      throw new Error('Only ADMIN can view HR performance.');
    if (background && anyFiltersBeingEdited()) return;
    const reportFilters =
      background || preserveReportFilters
        ? appliedReportFilters || readReportFilters()
        : readReportFilters();
    const ticket = ++version,
      owner = session.email;
    const result = await api('getHrPerformance', {
      ...reportFilters,
      taskFilters: appliedTaskFilters,
      assignmentFilters: appliedAssignmentFilters
    });
    if (
      ticket !== version ||
      owner !== session?.email ||
      $('view-hr-performance').hidden
    )
      return;
    if (background && anyFiltersBeingEdited()) return;
    data = result;
    if (!preserveReportFilters && !background) {
      appliedReportFilters = { ...reportFilters, from: data.from, to: data.to };
      filtersDirty = false;
      byId('from').value = data.from;
      byId('to').value = data.to;
    } else if (!appliedReportFilters) {
      appliedReportFilters = { ...reportFilters, from: data.from, to: data.to };
    }
    addStageOptions(byId('task-stage'), data.taskStages);
    addStageOptions(byId('assignment-stage'), data.assignmentStages, true);
    syncTaskTypeDisabled();
    const selected = byId('reviewer').value;
    byId('reviewer').replaceChildren(new Option('All Reviewers', ''));
    data.accounts.forEach((account) =>
      byId('reviewer').add(
        new Option(`${account.name} (${account.role})`, account.email)
      )
    );
    byId('reviewer').value = selected;
    const kpis = byId('kpis');
    kpis.replaceChildren();
    for (const [label, value, title] of [
      [
        'Forms Reviewed',
        data.summary.forms,
        'Final approvals and rejections in the selected period.'
      ],
      [
        'Incidents Reviewed',
        data.summary.incidentsReviewed,
        'Distinct incident reports reviewed in the selected period.'
      ],
      [
        'Total Backlog',
        data.summary.totalBacklog,
        'All unfinished HR tasks, assigned or unassigned, including tasks awaiting employees. Uses Request Type; independent of Reviewer, date range, and Task List Status.'
      ],
      [
        'Tasks Waiting for Employee Response',
        data.summary.waiting,
        'Current tasks awaiting signatures, explanations, or requested information.'
      ],
      [
        'Unassigned Backlog',
        data.summary.unassignedBacklog,
        'Unfinished HR tasks without an owner; a subset of Total Backlog. Uses Request Type; independent of Reviewer, date range, and Task List Status.'
      ],
      [
        'Typical HR Time',
        time(data.summary.medianMs),
        'Median working time for tracked completions in this period. Older durations are unavailable.'
      ]
    ]) {
      const card = el('article'),
        description = el('span', title, 'visually-hidden');
      description.id = 'performance-kpi-description-' + kpis.children.length;
      card.title = title;
      card.setAttribute('aria-describedby', description.id);
      card.append(el('span', label), el('strong', value), description);
      kpis.appendChild(card);
    }
    renderReviewers();
    renderTasks();
    renderAssignments();
    renderCharts();
  }
  byId('filters').onsubmit = (event) => {
    event.preventDefault();
    load().catch((error) => AppErrors.show(error.message));
  };
  byId('filters').addEventListener('input', () => {
    filtersDirty = true;
  });
  byId('filters').addEventListener('change', () => {
    filtersDirty = true;
    syncTaskTypeDisabled();
  });
  for (const [id, markDirty] of [
    ['task-filters', () => (taskFiltersDirty = true)],
    ['assignment-filters', () => (assignmentFiltersDirty = true)]
  ]) {
    byId(id).addEventListener('input', markDirty);
    byId(id).addEventListener('change', markDirty);
  }
  byId('task-apply').onclick = () => {
    if (!validDate('task-date')) return;
    appliedTaskFilters = readTaskFilters();
    taskFiltersDirty = false;
    load({ preserveReportFilters: true }).catch((error) =>
      AppErrors.show(error.message)
    );
  };
  byId('task-clear').onclick = () => {
    byId('task-type').value = '';
    byId('task-date').value = '';
    byId('task-stage').value = '';
    byId('state').value = 'ALL';
    appliedTaskFilters = readTaskFilters();
    taskFiltersDirty = false;
    load({ preserveReportFilters: true }).catch((error) =>
      AppErrors.show(error.message)
    );
  };
  byId('assignment-apply').onclick = () => {
    if (!validDate('assignment-date')) return;
    appliedAssignmentFilters = readAssignmentFilters();
    assignmentFiltersDirty = false;
    load({ preserveReportFilters: true }).catch((error) =>
      AppErrors.show(error.message)
    );
  };
  byId('assignment-clear').onclick = () => {
    byId('assignment-date').value = '';
    byId('assignment-stage').value = '';
    byId('assignment-status').value = 'ALL';
    appliedAssignmentFilters = readAssignmentFilters();
    assignmentFiltersDirty = false;
    load({ preserveReportFilters: true }).catch((error) =>
      AppErrors.show(error.message)
    );
  };
  byId('refresh').onclick = () =>
    load().catch((error) => AppErrors.show(error.message));
  const activeRefresh = byId('active-users-refresh');
  if (activeRefresh) {
    activeRefresh.onclick = () => loadActiveUsers();
  }
  window.addEventListener('review-tasks-changed', () => {
    if (
      session?.role === 'ADMIN' &&
      !$('view-hr-performance').hidden &&
      !document.querySelector('dialog[open]')
    )
      load({ background: true }).catch((error) =>
        AppErrors.show(error.message)
      );
  });
  setInterval(() => {
    if (
      session?.role === 'ADMIN' &&
      !$('view-hr-performance').hidden &&
      !document.hidden &&
      !document.querySelector('dialog[open]') &&
      !anyFiltersBeingEdited()
    )
      load({ background: true }).catch((error) =>
        AppErrors.show(error.message)
      );
  }, 60000);
  VIEWS['hr-performance'] = guard(load);
})();
