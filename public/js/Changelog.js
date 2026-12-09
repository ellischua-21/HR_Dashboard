let changelogOwner = '';
let changelogCursor = null;
let changelogLoading = false;

function setChangelogCount(value) {
  const badge = document.getElementById('changelog-count');
  if (!badge) return;
  const count = Number(value) || 0;
  badge.textContent = count > 99 ? '99+' : String(count);
  badge.hidden = count === 0;
  const link = badge.parentElement;
  link.setAttribute(
    'aria-label',
    `Version Changelog, ${count} unread entr${count === 1 ? 'y' : 'ies'}`
  );
  link.title = `${count} unread changelog entr${count === 1 ? 'y' : 'ies'}`;
}

async function refreshChangelogBadge() {
  const owner = session?.email;
  if (!owner || !session.perms.includes('changelog.read')) return;
  const count = await api('getChangelogUnreadCount');
  if (owner === session?.email) setChangelogCount(count);
}
window.refreshChangelogBadge = refreshChangelogBadge;

function renderChangelogEntry(entry) {
  const card = document.createElement('article');
  card.className = 'announcement-card changelog-entry';
  const title = document.createElement('h3');
  title.textContent = 'Version Changelog';
  const message = document.createElement('p');
  message.className = 'announcement-message changelog-message';
  message.textContent = entry.message;
  const details = document.createElement('p');
  details.className = 'note';
  details.textContent = `Published ${DateUtils.formatDateTime(entry.created_at)}`;
  card.append(title, message, details);
  return card;
}

async function loadChangelogPage(reset = true) {
  if (changelogLoading) return;
  changelogLoading = true;
  const owner = session.email;
  const button = document.getElementById('changelog-load-older');
  if (button) button.disabled = true;
  try {
    if (reset) {
      changelogOwner = owner;
      changelogCursor = null;
    } else if (changelogOwner !== owner) {
      return;
    }
    const page = await api(
      'listChangelogEntries',
      reset ? null : changelogCursor
    );
    if (owner !== session?.email || $('view-changelog').hidden) return;
    const list = $('changelog-list');
    if (reset) list.replaceChildren();
    list.append(...page.entries.map(renderChangelogEntry));
    $('changelog-empty').hidden = list.childElementCount > 0;
    changelogCursor = page.nextCursor;
    button.hidden = !page.hasMore;
    if (page.entries.length && owner === session?.email)
      await api(
        'markChangelogEntriesRead',
        page.entries.map((entry) => entry.id)
      );
    if (owner === session?.email) await refreshChangelogBadge();
  } finally {
    changelogLoading = false;
    if (button) button.disabled = false;
  }
}

VIEWS.changelog = guard(() => loadChangelogPage(true));
document.getElementById('changelog-load-older').onclick = guard(() =>
  loadChangelogPage(false)
);

document.getElementById('changelog-publish-form').onsubmit = guard(
  async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const roles = Array.from(
      $('changelog-audience').querySelectorAll('input'),
      (input) => (input.checked ? input.value : null)
    ).filter(Boolean);
    if (!roles.length) throw new Error('Select at least one audience role.');
    const submit = form.querySelector('[type="submit"]');
    submit.disabled = true;
    try {
      await api('publishChangelogEntry', $('changelog-message').value, roles);
      form.reset();
      AppFeedback.success('Published successfully.');
    } finally {
      submit.disabled = false;
    }
  }
);
VIEWS['changelog-update'] = () => {};
