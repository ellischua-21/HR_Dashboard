const accountCell = window.AppUI.tableCell;

const pendingHeadAssignments = new Map();
let pendingHrHeadEmail;
let hrHeadChanged = false;
let accountSaveBusy = false;
let lookupSaveBusy = false;
let accountTab = 'staff';

function selectAccountTab(key) {
  accountTab = key;
  document.querySelectorAll('[data-account-tab]').forEach((button) => {
    const selected = button.dataset.accountTab === key;
    button.setAttribute('aria-selected', String(selected));
    button.tabIndex = selected ? 0 : -1;
    button.classList.toggle('ghost', !selected);
  });
  document.querySelectorAll('[data-account-panel]').forEach((panel) => {
    panel.hidden = panel.dataset.accountPanel !== key;
  });
  $(
    key === 'settings' ? 'am_incident_save_slot' : 'am_account_save_slot'
  ).appendChild($('am_save_changes'));
}
const accountTabs = Array.from(document.querySelectorAll('[data-account-tab]'));
accountTabs.forEach((button, index) => {
  button.onclick = () => selectAccountTab(button.dataset.accountTab);
  button.onkeydown = (event) => {
    const next =
      event.key === 'ArrowRight'
        ? (index + 1) % accountTabs.length
        : event.key === 'ArrowLeft'
          ? (index + accountTabs.length - 1) % accountTabs.length
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? accountTabs.length - 1
              : -1;
    if (next < 0) return;
    event.preventDefault();
    accountTabs[next].click();
    accountTabs[next].focus();
  };
});

function hasAccountChanges() {
  return (
    pendingHeadAssignments.size > 0 ||
    hrHeadChanged ||
    Boolean(window.IncidentAssignments?.dirty())
  );
}

function updateAccountSaveButton() {
  const button = $('am_save_changes');
  button.disabled = accountSaveBusy || lookupSaveBusy || !hasAccountChanges();
  button.textContent = 'Save';
  document.querySelectorAll('.hr-head-toggle').forEach((toggle) => {
    toggle.disabled = accountSaveBusy || toggle.dataset.inactive === 'true';
  });
  document
    .querySelectorAll(
      '.account-head-assignment, #incident-department-assignments select, #incident-management-approver'
    )
    .forEach((select) => {
      select.disabled = accountSaveBusy;
    });
  document
    .querySelectorAll('[data-lookup-list], #am_panel_settings input')
    .forEach((control) => {
      control.disabled = accountSaveBusy || lookupSaveBusy;
    });
}

function stagedHrHeadEmail(accounts) {
  return hrHeadChanged
    ? pendingHrHeadEmail
    : accounts.find((account) => account.is_hr_head)?.email || '';
}

async function saveAccountChanges() {
  if (accountSaveBusy || lookupSaveBusy || !hasAccountChanges()) return;
  const assignedApplicantEmails = Array.from(pendingHeadAssignments.keys());
  accountSaveBusy = true;
  const button = $('am_save_changes');
  button.textContent = 'Save';
  button.disabled = true;
  updateAccountSaveButton();
  showErr('');
  try {
    await api('saveAccountChanges', {
      headAssignments: Array.from(
        pendingHeadAssignments,
        ([email, assignment]) => ({ email, ...assignment })
      ),
      hrHeadChanged,
      hrHeadEmail: pendingHrHeadEmail || null,
      incidentConfiguration: window.IncidentAssignments?.dirty()
        ? window.IncidentAssignments.value()
        : undefined
    });
    pendingHeadAssignments.clear();
    pendingHrHeadEmail = undefined;
    hrHeadChanged = false;
    await loadAccountManagement();
    await window.IncidentAssignments?.load();
    let count = 0;
    let correctionListUnavailable = false;
    if (assignedApplicantEmails.length) {
      try {
        const correctionRows = await api(
          'listHrFormReviewerCorrections',
          assignedApplicantEmails
        );
        count = correctionRows.filter(
          (item) =>
            !item.hasValidSignature &&
            assignedApplicantEmails.some(
              (email) =>
                email.toLowerCase() === item.applicantEmail.toLowerCase()
            )
        ).length;
      } catch {
        correctionListUnavailable = true;
      }
    }
    if (count || correctionListUnavailable) {
      AppFeedback.success(
        correctionListUnavailable
          ? 'Saved. Pending HR form corrections could not be counted.'
          : `Saved. ${count} unsigned pending HR form${count === 1 ? '' : 's'} need reviewer confirmation.`
      );
      if (
        await window.appConfirm(
          correctionListUnavailable
            ? 'The account assignment was saved, but the affected pending HR forms could not be counted. Open the correction list to inspect them.'
            : `${count} unsigned pending HR form${count === 1 ? '' : 's'} still use an older reviewer snapshot or review stage. Open the correction list to confirm the actual reviewer for each submitted form.`,
          {
            title: 'Review pending HR forms',
            confirmText: 'Review forms'
          }
        )
      )
        go(NAV.find((item) => item[0] === 'employee-archive'));
    } else AppFeedback.success('Saved successfully.');
  } catch (error) {
    showErr(error.message || String(error));
  } finally {
    accountSaveBusy = false;
    updateAccountSaveButton();
  }
}

const appendEmptyRow = window.AppUI.emptyRow;
const formatAccountDate = window.AppUI.dateTime;

function renderAccountRequests(requestList) {
  setAccountRequestsCount(requestList.length);
  const requests = $('am_requests');
  requests.replaceChildren();

  if (!requestList.length) {
    appendEmptyRow(requests, 6, 'No pending account requests.');
  }
  requestList.forEach((request) => {
    const loginEmail = request.login_email || request.email;
    const accountLabel = request.full_name
      ? `${request.full_name} (${loginEmail})`
      : loginEmail;
    const row = document.createElement('tr');
    row.append(
      accountCell(request.full_name),
      accountCell(loginEmail),
      accountCell(request.assigned_role),
      accountCell(
        [
          request.assigned_head_name || request.assigned_head_email,
          request.secondary_head_name || request.secondary_head_email
        ]
          .filter(Boolean)
          .join(' / ') || 'None'
      ),
      accountCell(formatAccountDate(request.requested_at))
    );

    const actions = document.createElement('td');
    const actionGroup = document.createElement('div');
    actionGroup.className = 'account-request-actions';
    const approve = document.createElement('button');
    approve.type = 'button';
    approve.textContent = 'Approve';
    approve.setAttribute('aria-label', `Approve account for ${accountLabel}`);

    const reject = document.createElement('button');
    reject.type = 'button';
    reject.className = 'ghost';
    reject.textContent = 'Reject';
    reject.setAttribute(
      'aria-label',
      `Reject account request for ${accountLabel}`
    );
    let busy = false;
    async function decide(method, message, options) {
      if (busy) return;
      busy = true;
      approve.disabled = reject.disabled = true;
      actionGroup.setAttribute('aria-busy', 'true');
      try {
        if (!(await window.appConfirm(message, options))) return;
        await api(method, request.id);
        await loadAccountRequests();
        AppFeedback.success(
          method === 'approveAccountRequest'
            ? 'Account approved.'
            : 'Account request rejected.'
        );
      } catch (error) {
        showErr(error.message || String(error));
      } finally {
        busy = false;
        approve.disabled = reject.disabled = false;
        actionGroup.setAttribute('aria-busy', 'false');
      }
    }
    approve.onclick = () =>
      decide(
        'approveAccountRequest',
        `Approve ${accountLabel} as ${request.assigned_role}?`,
        { title: 'Approve account request', confirmText: 'Approve' }
      );
    reject.onclick = () =>
      decide(
        'rejectAccountRequest',
        `Reject and remove the account request from ${accountLabel}?`,
        {
          title: 'Reject account request',
          confirmText: 'Reject',
          danger: true
        }
      );
    actionGroup.append(approve, reject);
    actions.appendChild(actionGroup);
    row.appendChild(actions);
    requests.appendChild(row);
  });
}

async function loadAccountRequests() {
  const result = await api('getAccountManagement');
  renderAccountRequests(result.requests || []);
  await refreshInboxBadge();
}

async function loadAccountManagement() {
  const result = await api('getAccountManagement');
  renderAccountManagement(result);
}

function renderAccountManagement(result) {
  setAccountRequestsCount((result.requests || []).length);
  if (result.lookupLists) {
    for (const [key, list] of [
      ['company', 'Company_List'],
      ['location', 'Location_List'],
      ['department', 'Department_List']
    ])
      $('am_' + key + '_values').textContent = (
        result.lookupLists[list] || []
      ).join(', ');
  }
  [
    ['users', 'am_users', true],
    ['supervisors', 'am_supervisors', true],
    ['heads', 'am_heads', true],
    ['hr', 'am_hr', 'hr'],
    ['admins', 'am_admins', true]
  ].forEach(([group, id, canAssignHead]) => {
    const body = $(id);
    body.replaceChildren();
    const accounts = result.accounts[group] || [];
    if (!accounts.length) {
      appendEmptyRow(
        body,
        canAssignHead === 'hr' ? 7 : 6,
        'No accounts in this list.'
      );
      return;
    }
    accounts.forEach((account) => {
      const row = document.createElement('tr');
      row.append(
        accountCell(account.full_name || ''),
        accountCell(account.login_email || account.email)
      );
      if (canAssignHead === 'hr') {
        const toggleCell = document.createElement('td');
        const toggle = document.createElement('button');
        toggle.type = 'button';
        const selectedHr = stagedHrHeadEmail(result.accounts.hr);
        const selected = selectedHr === account.email;
        toggle.className =
          'ghost hr-head-toggle' + (selected ? ' selected' : '');
        toggle.textContent = selected ? 'On' : 'Off';
        toggle.setAttribute('aria-pressed', String(selected));
        toggle.setAttribute(
          'aria-label',
          `${selected ? 'Remove' : 'Designate'} ${account.full_name || account.email} as Head HR; Save to apply`
        );
        toggle.dataset.inactive = String(!account.active);
        toggle.disabled = accountSaveBusy || !account.active;
        toggle.onclick = () => {
          if (accountSaveBusy) return;
          pendingHrHeadEmail =
            selectedHr === account.email ? '' : account.email;
          hrHeadChanged =
            pendingHrHeadEmail !==
            (result.accounts.hr.find((item) => item.is_hr_head)?.email || '');
          if (!hrHeadChanged) pendingHrHeadEmail = undefined;
          renderAccountManagement(result);
          updateAccountSaveButton();
        };
        toggleCell.appendChild(toggle);
        row.appendChild(toggleCell);
      }
      if (canAssignHead === true || canAssignHead === 'hr') {
        row.appendChild(
          accountCell(
            [
              account.assigned_head_name || account.assigned_head_email,
              account.secondary_head_name || account.secondary_head_email
            ]
              .filter(Boolean)
              .join(' / ') || 'Unassigned'
          )
        );
        const assignmentCell = document.createElement('td');
        assignmentCell.className = 'account-assignment-cell';
        const fields = document.createElement('div');
        fields.className = 'fgrid account-assignment-fields';
        const reviewerRole = ['USER', 'OFFICER'].includes(account.role)
          ? 'Officer/Head'
          : account.role === 'HR'
            ? 'Head'
            : FormStatus.reviewerLabel(account.role);
        const saved = {
          headEmail: account.assigned_head_email || '',
          secondaryHeadEmail: account.secondary_head_email || ''
        };
        const staged = pendingHeadAssignments.get(account.email) || saved;
        const selections = {};
        const reviewerOptions =
          account.role === 'HR'
            ? [
                ...(result.accounts.hr || []),
                ...(result.accounts.admins || [])
              ].filter((reviewer) => reviewer.active)
            : account.role === 'ADMIN'
              ? (result.accounts.admins || []).filter(
                  (reviewer) => reviewer.active
                )
              : ['USER', 'OFFICER'].includes(account.role)
                ? [
                    ...new Map(
                      [
                        ...(result.availableOfficers || []),
                        ...(result.availableHeads || [])
                      ].map((reviewer) => [reviewer.email, reviewer])
                    ).values()
                  ]
                : FormStatus.assignedReviewerRole(account.role) === 'OFFICER'
                  ? result.availableOfficers || []
                  : result.availableHeads || [];
        for (const [key, label] of [
          ['headEmail', reviewerRole],
          ['secondaryHeadEmail', `Second ${reviewerRole}`]
        ]) {
          const wrapper = document.createElement('div');
          wrapper.className = 'account-reviewer-field';
          const fieldLabel = document.createElement('label');
          fieldLabel.textContent = label;
          const select = document.createElement('input');
          select.type = 'hidden';
          const search = document.createElement('input');
          search.type = 'search';
          search.id = `account-${group}-${accounts.indexOf(account)}-${key}`;
          fieldLabel.htmlFor = search.id;
          search.className = 'account-head-assignment';
          search.placeholder = 'Search name or email';
          search.setAttribute(
            'aria-label',
            `${label} for ${account.full_name || account.email}`
          );
          const suggestions = document.createElement('div');
          suggestions.className = 'head-search-results';
          suggestions.id = `${search.id}-suggestions`;
          const options = reviewerOptions.filter(
            (reviewer) => reviewer.email !== account.email
          );
          search.value =
            options.find((reviewer) => reviewer.email === staged[key])
              ?.full_name ||
            staged[key] ||
            '';
          window.createEmployeeSearch({
            input: search,
            suggestions,
            minLength: 1,
            delay: 0,
            search: (query) =>
              options
                .filter((reviewer) =>
                  `${reviewer.full_name} ${reviewer.email}`
                    .toLowerCase()
                    .includes(query.toLowerCase())
                )
                .slice(0, 8)
                .map((reviewer) => ({
                  ...reviewer,
                  name: reviewer.full_name || reviewer.email
                })),
            details: (reviewer) => [reviewer.email],
            onClear: () => {
              select.value = '';
              select.onchange();
            },
            onSelect: (reviewer) => {
              select.value = reviewer.email;
              select.onchange();
            }
          });
          select.value = staged[key];
          selections[key] = select;
          select.onchange = () => {
            if (accountSaveBusy) return;
            const next = {
              headEmail: selections.headEmail.value,
              secondaryHeadEmail: selections.secondaryHeadEmail.value
            };
            if (
              next.headEmail === saved.headEmail &&
              next.secondaryHeadEmail === saved.secondaryHeadEmail
            )
              pendingHeadAssignments.delete(account.email);
            else pendingHeadAssignments.set(account.email, next);
            updateAccountSaveButton();
          };
          wrapper.append(fieldLabel, select, search, suggestions);
          fields.appendChild(wrapper);
        }
        assignmentCell.appendChild(fields);
        row.append(
          accountCell(account.active ? 'Active' : 'Inactive'),
          accountCell(formatAccountDate(account.created_at))
        );
        row.appendChild(assignmentCell);
      } else {
        row.append(
          accountCell(account.active ? 'Active' : 'Inactive'),
          accountCell(formatAccountDate(account.created_at))
        );
      }
      body.appendChild(row);
    });
  });
  updateAccountSaveButton();
}

VIEWS.accounts = guard(async () => {
  // Each visit starts from saved assignments, rather than a previous draft.
  pendingHeadAssignments.clear();
  pendingHrHeadEmail = undefined;
  hrHeadChanged = false;
  selectAccountTab(accountTab);
  updateAccountSaveButton();
  await loadAccountManagement();
  await window.IncidentAssignments?.load();
});
VIEWS['account-requests'] = guard(loadAccountRequests);
$('am_refresh').onclick = async () => {
  await guard(loadAccountRequests)();
};
$('am_save_changes').onclick = saveAccountChanges;
document.querySelectorAll('[data-lookup-list]').forEach((button) => {
  button.onclick = guard(async () => {
    if (accountSaveBusy || lookupSaveBusy) return;
    const input = $(button.dataset.lookupInput);
    const value = input.value.trim();
    if (!value) {
      showErr('Enter a name before selecting Add.');
      input.focus();
      return;
    }
    lookupSaveBusy = true;
    updateAccountSaveButton();
    try {
      const result = await api(
        'addEmployeeLookupValue',
        button.dataset.lookupList,
        value
      );
      input.value = '';
      window.dispatchEvent(new Event('employee-options-changed'));
      await loadAccountManagement();
      await window.IncidentAssignments?.load(true);
      AppFeedback.success(result.value + ' is available in dropdowns.');
    } finally {
      lookupSaveBusy = false;
      updateAccountSaveButton();
    }
  });
});
