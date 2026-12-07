(function () {
  const types = [
    ['VL', 'Vacation'],
    ['SL', 'Sick'],
    ['SIL', 'Service Incentive'],
    ['EMERGENCY', 'Emergency'],
    ['MATERNITY_PATERNITY', 'Maternity/Paternity']
  ];
  let request = 0;
  let currentYear = new Date().getFullYear();
  let discardConfirmed = false;

  function selectOptions(select, values, firstLabel) {
    const selected = select.value;
    select.replaceChildren(new Option(firstLabel, ''));
    values.forEach((value) => select.add(new Option(value, value)));
    select.value = values.includes(selected) ? selected : '';
  }

  function render(data) {
    const archived = $('la-status').value === 'ARCHIVED';
    const readOnly = archived || Number($('la-year').value) !== currentYear;
    const body = $('la-body');
    if (!data.employees.length) {
      const row = document.createElement('tr');
      const cell = document.createElement('td');
      cell.colSpan = 9;
      cell.textContent = 'No employees found.';
      row.appendChild(cell);
      body.replaceChildren(row);
      $('la-save').disabled = true;
      return;
    }
    body.replaceChildren(
      ...data.employees.map((employee, index) => {
        const row = document.createElement('tr');
        const cell = (value) => {
          const item = document.createElement('td');
          item.textContent = value == null ? '' : String(value);
          row.appendChild(item);
        };
        cell(index + 1);
        cell(employee.name);
        cell(AppUI.employeeId(employee.emp_no));
        for (const [type] of types) {
          const td = document.createElement('td');
          const wrap = document.createElement('div');
          wrap.className = 'leave-allowance-cell';
          const check = document.createElement('input');
          check.type = 'checkbox';
          check.checked = Boolean(employee.eligibility[type]);
          check.setAttribute(
            'aria-label',
            `${type} eligible for ${employee.name}`
          );
          check.dataset.originalEligible = String(check.checked);
          check.disabled = readOnly;
          const quantity = document.createElement('input');
          quantity.type = 'number';
          quantity.min = '0';
          quantity.max = '9999.5';
          quantity.step = '0.5';
          quantity.value = employee.balances[type] || 0;
          quantity.setAttribute(
            'aria-label',
            `${type} balance for ${employee.name}`
          );
          quantity.dataset.originalBalance = quantity.value;
          quantity.disabled = readOnly;
          check.addEventListener('change', () => {
            updateSaveState();
          });
          quantity.addEventListener('input', updateSaveState);
          wrap.append(check, quantity);
          td.appendChild(wrap);
          row.appendChild(td);
        }
        const offset = document.createElement('td');
        offset.textContent = `${employee.offset || 0} days`;
        row.appendChild(offset);
        row.dataset.employeeId = employee.record_id;
        return row;
      })
    );
    $('la-save').disabled = readOnly;
    updateSaveState();
  }

  function updateSaveState() {
    const readOnly =
      $('la-status').value === 'ARCHIVED' ||
      Number($('la-year').value) !== currentYear;
    const dirty = hasChanges();
    $('la-save').disabled = readOnly || !dirty;
  }

  function hasChanges() {
    return [...$('la-body').rows].some(
      (row) =>
        row.querySelectorAll('.leave-allowance-cell').length &&
        [...row.querySelectorAll('.leave-allowance-cell')].some((cell) => {
          const [check, quantity] = cell.querySelectorAll('input');
          return (
            check.checked !== (check.dataset.originalEligible === 'true') ||
            Number(quantity.value) !== Number(quantity.dataset.originalBalance)
          );
        })
    );
  }

  function filterValues() {
    return {
      search: $('la-search').value,
      company: $('la-company').value,
      department: $('la-department').value,
      rank: $('la-rank').value,
      year: Number($('la-year').value),
      status: $('la-status').value
    };
  }

  async function load() {
    const ticket = ++request;
    const message = $('la-message');
    message.hidden = true;
    try {
      const result = await api('listLeaveAllowance', filterValues());
      if (ticket !== request || $('view-leave-allowance').hidden) return;
      discardConfirmed = false;
      currentYear = Number(result.currentYear);
      selectOptions($('la-company'), result.filters.companies, 'All Companies');
      selectOptions(
        $('la-department'),
        result.filters.departments,
        'All Departments'
      );
      selectOptions($('la-rank'), result.filters.ranks, 'All Ranks');
      const year = $('la-year');
      const selectedYear = Number(year.value) || currentYear;
      year.replaceChildren(
        ...result.filters.years.map(
          (value) => new Option(String(value), String(value))
        )
      );
      year.value = String(
        result.filters.years.includes(selectedYear) ? selectedYear : result.year
      );
      render(result);
    } catch (error) {
      if (ticket === request) {
        message.textContent =
          error.message || 'Could not load leave allowances.';
        message.hidden = false;
      }
    }
  }

  async function save() {
    const rows = [];
    for (const row of $('la-body').rows) {
      if (!row.dataset.employeeId) continue;
      [...row.querySelectorAll('.leave-allowance-cell')].forEach(
        (cell, index) => {
          const [check, quantity] = cell.querySelectorAll('input');
          const type = types[index][0];
          const eligible = check.checked;
          const balance = Number(quantity.value);
          if (
            eligible !== (check.dataset.originalEligible === 'true') ||
            balance !== Number(quantity.dataset.originalBalance)
          ) {
            rows.push({
              employeeId: row.dataset.employeeId,
              type,
              eligible,
              balance,
              expectedEligible: check.dataset.originalEligible === 'true',
              expectedBalance: Number(quantity.dataset.originalBalance)
            });
          }
        }
      );
    }
    if (!rows.length) return;
    $('la-save').disabled = true;
    try {
      await api('saveLeaveAllowances', {
        year: Number($('la-year').value),
        rows
      });
      AppFeedback.success('Saved successfully.');
      await load();
    } catch (error) {
      AppErrors.show(error.message || 'Could not save leave allowances.');
      updateSaveState();
    }
  }

  $('leave-allowance-filters').addEventListener('submit', (event) => {
    event.preventDefault();
    if (hasChanges()) {
      window
        .appConfirm('Discard unsaved leave allowance changes?', {
          title: 'Unsaved changes',
          confirmText: 'Discard',
          danger: true
        })
        .then((ok) => {
          if (ok) load();
        });
    } else load();
  });
  $('la-save').addEventListener('click', save);
  window.LeaveAllowance = {
    hasUnsavedChanges: () => hasChanges() && !discardConfirmed,
    async confirmDiscard() {
      const ok = await window.appConfirm(
        'Discard unsaved leave allowance changes?',
        {
          title: 'Unsaved changes',
          confirmText: 'Discard',
          danger: true
        }
      );
      if (ok) discardConfirmed = true;
      return ok;
    }
  };
  window.addEventListener('beforeunload', (event) => {
    if (!hasChanges()) return;
    event.preventDefault();
    event.returnValue = '';
  });
  VIEWS['leave-allowance'] = guard(load);
})();
