'use strict';

/**
 * What an API key can be allowed to do. <module>:read is for GET, and <module>:write for everything else. Add those of your
 * modules that other systems may use.
 */
const SCOPES = [
    'notes:read', 'notes:write',
    'files:read', 'files:write', 'files:manage', // "write" adds files, and "manage" also changes those of others.
];

/** What a role in an organization can be allowed to do: the same, and what only people do. */
const PERMISSIONS = [
    ...SCOPES.filter((scope) => !scope.startsWith('notes:')), // Notes always belong to a user.
    'organization:write',
    'members:read', 'members:write', // Also for invitations and roles.
    'api-keys:read', 'api-keys:write',
    'webhooks:read', 'webhooks:write',
    'audit-log:read',
];

/** Roles that every organization has. They can add others with any of the PERMISSIONS. There is always an owner. */
const ROLES = {
    owner: [...PERMISSIONS, 'organization:delete'],
    admin: PERMISSIONS,
    member: ['files:read', 'files:write', 'members:read'],
};

/** Nobody can hand out more than they have themselves, neither to a role nor to a key. */
const covers = (permissions, others) => others.every((permission) => permissions.includes(permission));

module.exports = { SCOPES, PERMISSIONS, ROLES, covers };
