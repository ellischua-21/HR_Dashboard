(function () {
  let listVersion = 0;
  let detailVersion = 0;

  function setFilterOptions(select, values, label) {
    const current = select.value;
    select.replaceChildren(new Option(label, ''));
    [...new Set(values.filter(Boolean))].sort().forEach((value) =>
      select.add(new Option(value, value))
    );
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

  async function loadAssets() {
    const version = ++listVersion;
    const body = $('assets-summary-body');
    const message = $('assets-load-message');
    body.replaceChildren();
    message.hidden = true;
    try {
      const rows = await api('listEmployeeAssets', selectedFilters());
      if (version !== listVersion || $('view-assets').hidden) return;
      if (!$('assets-company').dataset.ready) {
        setFilterOptions($('assets-company'), rows.map((row) => row.company), 'All Companies');
        setFilterOptions($('assets-department'), rows.map((row) => row.department), 'All Departments');
        $('assets-company').dataset.ready = 'true';
        $('assets-department').dataset.ready = 'true';
      }
      if (!rows.length) {
        const row = document.createElement('tr');
        const cell = document.createElement('td');
        cell.colSpan = 4;
        cell.textContent = 'No approved company property forms yet.';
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
            $('assets-detail-dialog').close();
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
    try {
      const details = await api('getEmployeeAssets', employee.recordId);
      if (version !== detailVersion || $('view-assets').hidden) return;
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
      $('assets-detail-dialog').showModal();
    } catch (error) {
      if (version === detailVersion) AppErrors.show(error.message);
    }
  }

  $('assets-detail-close').onclick = () => {
    detailVersion++;
    $('assets-detail-dialog').close();
  };
  $('assets-filters').addEventListener('submit', (event) => {
    event.preventDefault();
    loadAssets();
  });

  window.Assets = {
    deactivate() {
      listVersion++;
      detailVersion++;
      $('assets-detail-dialog')?.close();
    }
  };
  VIEWS.assets = guard(loadAssets);
})();
