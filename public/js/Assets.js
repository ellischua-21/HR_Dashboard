(function () {
  let listVersion = 0;
  let detailVersion = 0;

  function setFilterOptions(select, values, label) {
    const current = select.value;
    select.replaceChildren(new Option(label, ''));
    [...new Set(values.filter(Boolean))]
      .sort()
      .forEach((value) => select.add(new Option(value, value)));
    select.value = values.includes(current) ? current : '';
  }

  function selectedFilters() {
    return {
      search: $('assets-search').value,
      company: $('assets-company').value,
      department: $('assets-department').value
    };
  }

  function addCell(row, value) {
    const cell = document.createElement('td');
    cell.textContent = value == null ? '' : String(value);
    row.appendChild(cell);
    return cell;
  }

  function emptyRow(body, message) {
    const row = document.createElement('tr');
    const cell = document.createElement('td');
    cell.colSpan = 7;
    cell.textContent = message;
    row.appendChild(cell);
    body.replaceChildren(row);
  }

  function setDetailStatus(message, busy = false) {
    const status = $('assets-detail-state');
    status.textContent = message;
    status.hidden = !message;
    $('assets-detail-dialog').setAttribute('aria-busy', String(busy));
  }

  function closeEmployeeAssets() {
    detailVersion++;
    setDetailStatus('');
    $('assets-detail-dialog').close();
  }

  async function loadAssets() {
    const version = ++listVersion;
    const body = $('assets-summary-body');
    const message = $('assets-load-message');
    const summary = $('assets-summary-scroll');
    body.replaceChildren();
    summary.setAttribute('aria-busy', 'true');
    message.textContent = 'Loading assigned assets…';
    message.hidden = false;
    try {
      const rows = await api('listEmployeeAssets', selectedFilters());
      if (version !== listVersion) return;
      if ($('view-assets').hidden) {
        summary.setAttribute('aria-busy', 'false');
        message.hidden = true;
        return;
      }
      summary.setAttribute('aria-busy', 'false');
      message.textContent = '';
      message.hidden = true;
      if (!$('assets-company').dataset.ready) {
        setFilterOptions(
          $('assets-company'),
          rows.map((row) => row.company),
          'All Companies'
        );
        setFilterOptions(
          $('assets-department'),
          rows.map((row) => row.department),
          'All Departments'
        );
        $('assets-company').dataset.ready = 'true';
        $('assets-department').dataset.ready = 'true';
      }
      if (!rows.length) {
        const row = document.createElement('tr');
        const cell = document.createElement('td');
        cell.colSpan = 4;
        cell.textContent = 'No assigned assets match the current filters.';
        row.appendChild(cell);
        body.replaceChildren(row);
        return;
      }
      body.replaceChildren(
        ...rows.map((employee) => {
          const row = document.createElement('tr');
          row.tabIndex = 0;
          row.setAttribute('role', 'button');
          row.setAttribute(
            'aria-label',
            `Open assets for ${employee.name}, EmployeeID ${employee.employeeId || 'not set'}`
          );
          row.setAttribute('aria-haspopup', 'dialog');
          addCell(row, employee.no);
          addCell(row, employee.name);
          addCell(row, employee.employeeId);
          addCell(row, employee.assetCount);
          row.addEventListener('click', () => openEmployeeAssets(employee));
          row.addEventListener('keydown', (event) => {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault();
            return openEmployeeAssets(employee);
          });
          return row;
        })
      );
    } catch (error) {
      if (version !== listVersion) return;
      summary.setAttribute('aria-busy', 'false');
      message.textContent = error.message || 'Could not load company assets.';
      message.hidden = false;
    }
  }

  function renderAssetRows(body, assets, formById, emptyMessage) {
    if (!assets.length) return emptyRow(body, emptyMessage);
    body.replaceChildren(
      ...assets.map((asset) => {
        const row = document.createElement('tr');
        addCell(row, asset.particulars);
        addCell(row, asset.quantity);
        addCell(row, asset.tagNumber);
        addCell(row, DateUtils.formatDate(asset.dateIssued));
        addCell(row, DateUtils.formatDate(asset.dateReturned));
        addCell(row, asset.remarks);
        const source = document.createElement('td');
        const addSource = (id, controlNo, description) => {
          const reference = document.createElement('span');
          reference.textContent = controlNo ? `${controlNo} ` : '';
          const view = document.createElement('button');
          view.type = 'button';
          view.className = 'ghost';
          view.textContent = 'View';
          view.setAttribute('aria-label', `View ${description} ${controlNo}`);
          view.addEventListener('click', async () => {
            const form = formById.get(String(id));
            if (!form) return;
            closeEmployeeAssets();
            await window.showSubmittedFormContents(form);
          });
          view.style.marginRight = '8px';
          source.append(reference, view);
        };
        addSource(asset.formId, asset.controlNo, 'accountability form');
        if (asset.returnFormId)
          addSource(asset.returnFormId, asset.returnControlNo, 'return form');
        row.appendChild(source);
        return row;
      })
    );
  }

  async function openEmployeeAssets(employee) {
    const version = ++detailVersion;
    const dialog = $('assets-detail-dialog');
    $('assets-detail-title').textContent = `Employee Assets: ${employee.name}`;
    $('assets-detail-identity').textContent =
      `No. ${employee.no} | EmployeeID: ${employee.employeeId || 'Not set'}`;
    $('assets-detail-count').textContent = '';
    $('assets-current-section').hidden = true;
    $('assets-returned-section').hidden = true;
    $('assets-current-body').replaceChildren();
    $('assets-returned-body').replaceChildren();
    setDetailStatus('Loading employee assets…', true);
    if (!dialog.open) dialog.showModal();
    try {
      const details = await api('getEmployeeAssets', employee.recordId);
      if (version !== detailVersion) return;
      if ($('view-assets').hidden) {
        closeEmployeeAssets();
        return;
      }
      const title = $('assets-detail-title');
      title.textContent = `Employee Assets: ${details.employee.name}`;
      $('assets-detail-identity').textContent =
        `No. ${details.employee.no} · EmployeeID: ${details.employee.employeeId || 'Not set'}${details.employee.archived ? ' · Archived' : ''}`;
      $('assets-detail-count').textContent =
        `Current quantity: ${details.currentCount}`;
      const forms = new Map(
        details.forms.map((form) => [String(form.id), form])
      );
      renderAssetRows(
        $('assets-current-body'),
        details.currentAssets,
        forms,
        'No current assets.'
      );
      renderAssetRows(
        $('assets-returned-body'),
        details.returnedAssets,
        forms,
        'No returned assets.'
      );
      $('assets-current-section').hidden = false;
      $('assets-returned-section').hidden = false;
      setDetailStatus('');
    } catch (error) {
      if (version === detailVersion) {
        setDetailStatus(
          'Employee assets could not be loaded. Close this dialog and select the employee to try again.'
        );
        AppErrors.show(error.message);
      }
    }
  }

  $('assets-detail-dialog').addEventListener('cancel', () => {
    detailVersion++;
    setDetailStatus('');
  });
  $('assets-detail-close').onclick = closeEmployeeAssets;
  $('assets-filters').addEventListener('submit', (event) => {
    event.preventDefault();
    loadAssets();
  });

  window.Assets = {
    deactivate() {
      listVersion++;
      $('assets-summary-scroll')?.setAttribute('aria-busy', 'false');
      $('assets-load-message').hidden = true;
      closeEmployeeAssets();
    }
  };
  VIEWS.assets = guard(loadAssets);
})();
