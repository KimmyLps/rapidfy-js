'use strict';

const { HttpError, sql, table, transaction } = require('rapidfy-js');
const { limitsOf } = require('../../limits');
const { ROLES, covers } = require('../../permissions');
const audit = require('../audit-log/audit-log.store');

const INVITATION_DAYS = 7;
const REMOVE_AFTER_DAYS = 7;

const organizations = table('organizations', { camelCase: true, columns: ['id', 'name', 'createdAt'] });

/** For the audit log: whose log, and who did it. */
const by = (organizationId, userId) => ({ owner: { type: 'organization', id: organizationId }, actor: { type: 'user', id: userId } });

// ----------------------------------------------------
// Organizations
// ----------------------------------------------------

const find = (id) => organizations.first({ id, deletedAt: null });

/** What a role allows. `own` are the permissions of a role that the organization has made itself. */
const permissionsOf = (role, own) => (Object.hasOwn(ROLES, role) ? ROLES[role] : own || []);

const withPermissions = ({ own, ...organization }) => ({ ...organization, permissions: permissionsOf(organization.role, own) });

const selectOfMember = (userId) => sql`
    SELECT organizations.id, organizations.name, role, organization_roles.permissions AS own, organizations.created_at AS "createdAt"
    FROM organizations JOIN organization_members AS member ON member.organization_id = organizations.id
        LEFT JOIN organization_roles ON organization_roles.organization_id = organizations.id AND organization_roles.name = role
    WHERE user_id = ${userId} AND deleted_at IS NULL`;

/** With the role and the permissions of the user, or nothing if the user is no member. */
async function findOfMember(id, userId) {
    const [found] = await sql`${selectOfMember(userId)} AND organizations.id = ${id}`;
    return found && withPermissions(found);
}

const listOfMember = async (userId) => (await sql`${selectOfMember(userId)} ORDER BY organizations.name, organizations.id`).map(withPermissions);

/** Whoever creates an organization is its first owner. */
async function create(userId, { name }) {
    const limits = await limitsOf({ type: 'user', id: userId });
    const created = await transaction(async (client, tx) => {
        await tx.sql`SELECT 1 FROM users WHERE id = ${userId} FOR UPDATE`; // Counts for one request after the other.
        const [{ count }] = await tx.sql`
            SELECT count(*)::int AS count FROM organization_members JOIN organizations ON organizations.id = organization_id
            WHERE user_id = ${userId} AND role = 'owner' AND deleted_at IS NULL`;
        if (count >= limits.organizations) throw new HttpError(409, `You can own ${limits.organizations} organizations`);
        const { id } = await tx.table(organizations).insert({ name });
        await tx.sql`INSERT INTO organization_members (organization_id, user_id, role) VALUES (${id}, ${userId}, 'owner')`;
        await audit.add(tx, by(id, userId), 'organization.created', { details: { name } });
        return id;
    });
    return findOfMember(created, userId);
}

const rename = (id, userId, name) => audit.record(by(id, userId), 'organization.renamed',
    (tx) => tx.table(organizations).updateOne({ id, deletedAt: null }, { name }), () => ({ details: { name } }));

/** Keys and webhooks stop at once. Members, files and everything else go after some days, so that a mistake can be undone. */
const remove = (id, userId) => transaction(async (client, tx) => {
    allow(await lock(tx, id, userId), ['organization:delete']);
    await tx.sql`UPDATE organizations SET deleted_at = now() WHERE id = ${id}`;
    await tx.sql`DELETE FROM api_keys WHERE owner_type = 'organization' AND owner_id = ${id}`;
    await tx.sql`DELETE FROM webhooks WHERE owner_type = 'organization' AND owner_id = ${id}`;
    await tx.sql`DELETE FROM organization_invitations WHERE organization_id = ${id}`;
    await audit.add(tx, by(id, userId), 'organization.deleted');
});

/** The ids of deleted organizations whose time has come. */
const findToErase = async () => (await sql`
    SELECT id FROM organizations WHERE deleted_at < now() - ${REMOVE_AFTER_DAYS}::int * interval '1 day'`).map(({ id }) => id);

/** With its files, and the rows of every table that has organization_id with ON DELETE CASCADE. */
const erase = (id) => sql`DELETE FROM organizations WHERE id = ${id} AND deleted_at IS NOT NULL`;

// ----------------------------------------------------
// Changes to members, roles and invitations
// ----------------------------------------------------

/**
 * Locks the organization, so that these changes happen one after the other. Otherwise, the last two owners could remove each
 * other at the same moment. Returns the permissions that the user has now.
 */
async function lock(tx, organizationId, userId) {
    const locked = await tx.sql`SELECT 1 FROM organizations WHERE id = ${organizationId} AND deleted_at IS NULL FOR UPDATE`;
    if (locked.length === 0) throw new HttpError(404, 'Organization not found');
    const [member] = await tx.sql`SELECT role FROM organization_members WHERE organization_id = ${organizationId} AND user_id = ${userId}`;
    return member ? findRole(tx, organizationId, member.role) : [];
}

/** The permissions of a role, or nothing if there is no such role. */
async function findRole(tx, organizationId, name) {
    const [role] = await tx.sql`SELECT permissions FROM organization_roles WHERE organization_id = ${organizationId} AND name = ${name}`;
    return Object.hasOwn(ROLES, name) ? ROLES[name] : role?.permissions;
}

/** Nobody can give, take or change more than they may do themselves. So only owners can touch owners. */
function allow(permissions, ...needed) {
    if (!needed.every((list) => covers(permissions || [], list || []))) throw new HttpError(403, 'Your role in the organization does not allow this');
}

/**
 * Withdraws invitations that their sender could not send any more, after a change of roles. Otherwise, somebody could have left
 * a way in for another account of theirs.
 */
async function withdrawExcessive(tx, organizationId) {
    const invitations = await tx.sql`
        SELECT invitation.id, invitation.role, member.role AS "senderRole"
        FROM organization_invitations AS invitation
            LEFT JOIN organization_members AS member ON member.organization_id = invitation.organization_id AND member.user_id = invited_by
        WHERE invitation.organization_id = ${organizationId} AND invited_by IS NOT NULL`;
    for (const { id, role, senderRole } of invitations) {
        const own = (senderRole && await findRole(tx, organizationId, senderRole)) || [];
        const given = await findRole(tx, organizationId, role) || [];
        if (!covers(own, ['members:write', ...given])) await tx.sql`DELETE FROM organization_invitations WHERE id = ${id}`;
    }
}

const listMembers = (organizationId) => sql`
    SELECT users.id, users.name, users.email, role, organization_members.created_at AS "joinedAt"
    FROM organization_members JOIN users ON users.id = user_id
    WHERE organization_id = ${organizationId} ORDER BY users.name, users.id`;

/** Gives a member another role, or removes them without one. Everybody can leave. There is always an owner. */
const changeMember = (organizationId, actorId, userId, role = null) => transaction(async (client, tx) => {
    const own = await lock(tx, organizationId, actorId);
    const [member] = await tx.sql`
        SELECT role, name FROM organization_members JOIN users ON users.id = user_id
        WHERE organization_id = ${organizationId} AND user_id = ${userId}`;
    const isLeaving = role === null && actorId === userId;
    if (!isLeaving) allow(own, ['members:write']);
    if (!member) throw new HttpError(404, 'Member not found');
    const next = role === null ? [] : await findRole(tx, organizationId, role);
    if (!next) throw new HttpError(404, 'Role not found');
    if (!isLeaving) allow(own, next, await findRole(tx, organizationId, member.role));
    if (role === member.role) return;
    if (member.role === 'owner') {
        const others = await tx.sql`SELECT 1 FROM organization_members WHERE organization_id = ${organizationId} AND role = 'owner' AND user_id <> ${userId} LIMIT 1`;
        if (others.length === 0) throw new HttpError(409, 'An organization needs an owner. Make another member one first.');
    }
    if (role) await tx.sql`UPDATE organization_members SET role = ${role} WHERE organization_id = ${organizationId} AND user_id = ${userId}`;
    else await tx.sql`DELETE FROM organization_members WHERE organization_id = ${organizationId} AND user_id = ${userId}`;
    await withdrawExcessive(tx, organizationId);
    await audit.add(tx, by(organizationId, actorId), role ? 'member.role_changed' : isLeaving ? 'member.left' : 'member.removed', {
        targetId: userId, details: { name: member.name, from: member.role, ...(role && { to: role }) },
    });
});

// ----------------------------------------------------
// Roles that the organization has made itself
// ----------------------------------------------------

/** Those that every organization has come first. */
const listRoles = async (organizationId) => [
    ...Object.entries(ROLES).map(([name, permissions]) => ({ name, permissions, isBuiltIn: true })),
    ...(await sql`SELECT name, permissions FROM organization_roles WHERE organization_id = ${organizationId} ORDER BY name`)
        .map((role) => ({ ...role, isBuiltIn: false })),
];

/** Creates a role, or replaces its permissions. */
async function saveRole(organizationId, actorId, name, permissions) {
    const limits = await limitsOf({ type: 'organization', id: organizationId });
    return transaction(async (client, tx) => {
        const own = await lock(tx, organizationId, actorId);
        if (Object.hasOwn(ROLES, name)) throw new HttpError(409, 'Every organization has this role, and it cannot change');
        const before = await findRole(tx, organizationId, name);
        allow(own, ['members:write'], permissions, before);
        const [{ count }] = await tx.sql`SELECT count(*)::int AS count FROM organization_roles WHERE organization_id = ${organizationId}`;
        if (!before && count >= limits.roles) throw new HttpError(409, `There can be ${limits.roles} roles`);
        await tx.sql`
            INSERT INTO organization_roles (organization_id, name, permissions) VALUES (${organizationId}, ${name}, ${permissions})
            ON CONFLICT (organization_id, name) DO UPDATE SET permissions = EXCLUDED.permissions`;
        await withdrawExcessive(tx, organizationId);
        await audit.add(tx, by(organizationId, actorId), before ? 'role.changed' : 'role.created', { details: { name, permissions, ...(before && { before }) } });
        return { name, permissions, isBuiltIn: false };
    });
}

const removeRole = (organizationId, actorId, name) => transaction(async (client, tx) => {
    const own = await lock(tx, organizationId, actorId);
    const before = !Object.hasOwn(ROLES, name) && await findRole(tx, organizationId, name);
    if (!before) throw new HttpError(404, 'Role not found');
    allow(own, ['members:write'], before);
    const used = await tx.sql`
        SELECT 1 FROM organization_members WHERE organization_id = ${organizationId} AND role = ${name}
        UNION ALL SELECT 1 FROM organization_invitations WHERE organization_id = ${organizationId} AND role = ${name} AND expires_at > now() LIMIT 1`;
    if (used.length > 0) throw new HttpError(409, 'A member or an invitation has this role. Give them another one first.');
    await tx.sql`DELETE FROM organization_roles WHERE organization_id = ${organizationId} AND name = ${name}`;
    await audit.add(tx, by(organizationId, actorId), 'role.deleted', { details: { name } });
});

// ----------------------------------------------------
// Invitations: to an address, whether it has an account or not
// ----------------------------------------------------

const listInvitations = (organizationId) => sql`
    SELECT id, email, role, invited_by AS "invitedBy", expires_at AS "expiresAt", created_at AS "createdAt"
    FROM organization_invitations WHERE organization_id = ${organizationId} AND expires_at > now() ORDER BY created_at DESC`;

/** Inviting the same address again replaces the first invitation. */
async function invite(organizationId, actorId, { email, role }) {
    const address = email.toLowerCase();
    const limits = await limitsOf({ type: 'organization', id: organizationId });
    return transaction(async (client, tx) => {
        const own = await lock(tx, organizationId, actorId);
        const permissions = await findRole(tx, organizationId, role);
        if (!permissions) throw new HttpError(404, 'Role not found');
        allow(own, ['members:write'], permissions);
        const [{ isMember, count }] = await tx.sql`
            SELECT (SELECT count(*) FROM organization_members WHERE organization_id = ${organizationId})::int
                + (SELECT count(*) FROM organization_invitations WHERE organization_id = ${organizationId} AND expires_at > now() AND email <> ${address})::int AS count,
                EXISTS (SELECT 1 FROM organization_members JOIN users ON users.id = user_id WHERE organization_id = ${organizationId} AND email = ${address}) AS "isMember"`;
        if (isMember) throw new HttpError(409, 'This person is a member already');
        if (count >= limits.members) throw new HttpError(409, `There can be ${limits.members} members`);
        const [invitation] = await tx.sql`
            INSERT INTO organization_invitations (organization_id, email, role, invited_by, expires_at)
            VALUES (${organizationId}, ${address}, ${role}, ${actorId}, now() + ${INVITATION_DAYS}::int * interval '1 day')
            ON CONFLICT (organization_id, email) DO UPDATE
                SET id = gen_random_uuid(), role = EXCLUDED.role, invited_by = EXCLUDED.invited_by, expires_at = EXCLUDED.expires_at, created_at = now()
            RETURNING id, email, role, invited_by AS "invitedBy", expires_at AS "expiresAt", created_at AS "createdAt"`;
        await audit.add(tx, by(organizationId, actorId), 'invitation.created', { targetId: invitation.id, details: { email: address, role } });
        return invitation;
    });
}

const withdraw = (organizationId, actorId, id) => audit.record(by(organizationId, actorId), 'invitation.withdrawn', async (tx) => {
    const [invitation] = await tx.sql`DELETE FROM organization_invitations WHERE id = ${id} AND organization_id = ${organizationId} RETURNING email`;
    return invitation;
}, ({ email }) => ({ targetId: id, details: { email } }));

/** What the email says, or nothing if the invitation is gone. */
async function findInvitation(id) {
    const [invitation] = await sql`
        SELECT invitation.email, organizations.name AS "organizationName", users.name AS "inviterName"
        FROM organization_invitations AS invitation JOIN organizations ON organizations.id = organization_id LEFT JOIN users ON users.id = invited_by
        WHERE invitation.id = ${id} AND expires_at > now()`;
    return invitation;
}

// For the person who was invited. Only a confirmed address counts, because everybody can register with the one of somebody else.

const listForUser = (userId) => sql`
    SELECT invitation.id, organizations.name AS "organizationName", role, expires_at AS "expiresAt"
    FROM organization_invitations AS invitation JOIN organizations ON organizations.id = organization_id JOIN users ON users.email = invitation.email
    WHERE users.id = ${userId} AND email_verified_at IS NOT NULL AND expires_at > now() AND deleted_at IS NULL
    ORDER BY invitation.created_at DESC`;

/** Returns the organization, or nothing if there is no such invitation for this user. */
async function accept(id, userId) {
    const organizationId = await transaction(async (client, tx) => {
        const [invitation] = await tx.sql`
            DELETE FROM organization_invitations AS invitation USING users, organizations
            WHERE invitation.id = ${id} AND users.id = ${userId} AND users.email = invitation.email AND email_verified_at IS NOT NULL
                AND expires_at > now() AND organizations.id = organization_id AND deleted_at IS NULL
            RETURNING organization_id AS "organizationId", role`;
        if (!invitation) return undefined;
        await tx.sql`
            INSERT INTO organization_members (organization_id, user_id, role) VALUES (${invitation.organizationId}, ${userId}, ${invitation.role})
            ON CONFLICT DO NOTHING`;
        await audit.add(tx, by(invitation.organizationId, userId), 'member.joined', { targetId: userId, details: { role: invitation.role } });
        return invitation.organizationId;
    });
    return organizationId && findOfMember(organizationId, userId);
}

const decline = async (id, userId) => (await sql`
    DELETE FROM organization_invitations AS invitation USING users
    WHERE invitation.id = ${id} AND users.id = ${userId} AND users.email = invitation.email AND email_verified_at IS NOT NULL
    RETURNING invitation.id`).length > 0;

/** The addresses of members whose role has this permission, for emails. Only those that were confirmed. */
async function findEmails(organizationId, permission) {
    const members = await sql`
        SELECT email, role, organization_roles.permissions AS own
        FROM organization_members AS member JOIN users ON users.id = user_id
            LEFT JOIN organization_roles ON organization_roles.organization_id = member.organization_id AND organization_roles.name = role
        WHERE member.organization_id = ${organizationId} AND email_verified_at IS NOT NULL`;
    return members.filter(({ role, own }) => permissionsOf(role, own).includes(permission)).map(({ email }) => email);
}

module.exports = {
    find, findOfMember, listOfMember, create, rename, remove, findToErase, erase, listMembers, changeMember, listRoles, saveRole, removeRole,
    listInvitations, invite, withdraw, findInvitation, listForUser, accept, decline, findEmails,
};
