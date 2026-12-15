(function () {
  const ui = window.IncidentCaseUI,
    el = ui.element;
  const byId = (id) => document.getElementById(id);
  let category = 'ALL',
    actor = '',
    request = 0,
    timer,
    polling = false;
  const visible = () => !byId('view-incident-review').hidden;
  const allowed = () => ['HEAD', 'HR', 'ADMIN'].includes(session?.role);
  const title = (key) =>
    ({
      ALL: 'All Cases',
      FOR_REVIEW: 'For Review',
      NTE_ISSUED: 'NTE Issued',
      IR_FILED: 'IR Filed',
      CLOSED: 'Closed'
    })[key] || key;
  async function fetchList() {
    if (!allowed()) throw new Error('You cannot access incident Review.');
    const ticket = ++request,
      owner = session.email;
    const data = await api('getIncidentReviewDashboard', {
      category,
      search: byId('ir-review-search').value,
      submittedDate: byId('ir-review-submitted-date').value
    });
    if (ticket !== request || owner !== session?.email) return;
    const tabs = byId('ir-review-categories'),
      list = byId('ir-review-list');
    tabs.replaceChildren();
    for (const key of data.categories) {
      const count = Number(data.summary[key] || 0),
        button = el('button', key === category ? '' : 'ghost'),
        label = el('span', '', title(key)),
        total = el(
          'strong',
          'incident-review-category-count',
          count.toLocaleString()
        );
      button.type = 'button';
      button.setAttribute('aria-pressed', String(key === category));
      button.setAttribute(
        'aria-label',
        `${title(key)}: ${count.toLocaleString()} cases`
      );
      button.append(label, total);
      button.onclick = () => {
        category = key;
        fetchList().catch((error) => ui.feedback(error.message, true));
      };
      tabs.appendChild(button);
    }
    const scrollTop = list.scrollTop;
    list.replaceChildren();
    for (const incident of data.cases) {
      const row = el('article', 'incident-review-case'),
        details = el('div', 'incident-review-case-details'),
        status = el(
          'span',
          'incident-review-status',
          incident.legacy
            ? 'Read-Only Legacy Record'
            : window.IncidentProgress.label(incident.status)
        );
      status.dataset.status = incident.legacy ? 'LEGACY' : incident.status;
      const header = el('div', 'incident-review-case-heading');
      header.append(el('strong', '', incident.caseNumber), status);
      details.append(header, el('h3', '', incident.subject));
      const metadata = el('dl', 'incident-review-case-meta');
      for (const [label, value] of [
        ['Reported Employee', incident.reportedEmployeeName],
        ['Reported By', incident.reporterName],
        ['Date Filed', DateUtils.formatDate(incident.dateFiled)],
        [
          'Assigned Reviewer',
          incident.taskOwner || incident.assignedHeadEmail || 'Unassigned'
        ]
      ]) {
        const field = el('div');
        field.append(el('dt', '', label), el('dd', '', value));
        metadata.appendChild(field);
      }
      details.appendChild(metadata);
      const view = el('button', 'ghost', 'Open in Track');
      view.type = 'button';
      view.setAttribute('aria-label', `Open ${incident.caseNumber} in Track`);
      view.onclick = () =>
        window.openIncidentRoute(incident.id, 'incident-track');
      const actions = el('div', 'actions');
      if (incident.canTakeTask)
        actions.appendChild(
          TaskUI.render(
            {
              type: 'INCIDENT',
              resourceId: incident.id,
              canTake: true
            },
            fetchList,
            true
          )
        );
      actions.appendChild(view);
      row.append(details, actions);
      list.appendChild(row);
    }
    list.scrollTop = scrollTop;
    byId('ir-review-empty').hidden = data.total > 0;
  }
  async function load(id = null) {
    if (actor !== session.email) {
      actor = session.email;
      category = 'ALL';
      byId('ir-review-search').value = '';
      byId('ir-review-submitted-date').value = '';
    }
    await fetchList();
    if (id) window.openIncidentRoute(id, 'incident-track');
  }
  byId('ir-review-search').oninput = () => {
    clearTimeout(timer);
    timer = setTimeout(
      () => fetchList().catch((error) => ui.feedback(error.message, true)),
      300
    );
  };
  byId('ir-review-submitted-date').onchange = () => {
    fetchList().catch((error) => ui.feedback(error.message, true));
  };
  setInterval(async () => {
    if (!visible() || document.hidden || !allowed() || polling) return;
    polling = true;
    try {
      await fetchList();
    } catch (error) {
      ui.feedback(error.message, true);
    } finally {
      polling = false;
    }
  }, 45000);
  window.addEventListener('review-tasks-changed', () => {
    if (visible())
      fetchList().catch((error) => ui.feedback(error.message, true));
  });
  window.IncidentReview = { load };
})();
