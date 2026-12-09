// Role grants and account-request role normalization.
const ROLE_PERMS = {
  ADMIN: [
    'exec.view',
    'employee.self',
    'emp.read',
    'emp.write',
    'emp.export',
    'emp.archive',
    'admin.manage',
    'audit.read',
    'report.run',
    'forms.self',
    'forms.view',
    'announcements.manage',
    'announcements.read',
    'changelog.read',
    'changelog.manage',
    'inbox.read',
    'account.password'
  ],
  HR: [
    'incidents.coc.manage',
    'dash.view',
    'employee.self',
    'emp.read',
    'emp.write',
    'emp.export',
    'emp.archive',
    'report.run',
    'forms.self',
    'forms.review',
    'announcements.manage',
    'announcements.read',
    'changelog.read',
    'inbox.read',
    'account.password'
  ],
  HEAD: [
    'employee.self',
    'forms.self',
    'forms.review',
    'announcements.read',
    'changelog.read',
    'inbox.read',
    'account.password'
  ],
  USER: [
    'employee.self',
    'forms.self',
    'announcements.read',
    'changelog.read',
    'inbox.read',
    'account.password'
  ]
};

const ACCOUNT_ROLE_MAP = {
  USER: 'USER',
  OFFICER: 'OFFICER',
  HEAD: 'HEAD',
  HR: 'HR',
  ADMIN: 'ADMIN'
};

ROLE_PERMS.OFFICER = [...ROLE_PERMS.HEAD];

// These capabilities follow the documented role grants, never residual extras.
const ROLE_ONLY_PERMISSIONS = new Set([
  'admin.manage',
  'audit.read',
  'exec.view',
  'dash.view',
  'employee.self',
  'emp.read',
  'emp.write',
  'emp.export',
  'emp.archive',
  'report.run',
  'announcements.manage',
  'changelog.read',
  'changelog.manage',
  'forms.review',
  'forms.view',
  'incidents.coc.manage'
]);

function isRolePermissionAllowed(role, permission) {
  return (
    !ROLE_ONLY_PERMISSIONS.has(permission) ||
    (Object.prototype.hasOwnProperty.call(ROLE_PERMS, role) &&
      ROLE_PERMS[role].includes(permission))
  );
}

module.exports = { ROLE_PERMS, ACCOUNT_ROLE_MAP, isRolePermissionAllowed };
