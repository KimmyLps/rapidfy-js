'use strict';

const rapidfyJs = require('rapidfy-js');
const { requirePermission } = require('../../access');
const { PERMISSIONS } = require('../../permissions');
const { requireVerifiedEmail } = require('../accounts/require-verified-email');
const { organizationJobs } = require('./organizations.jobs');
const store = require('./organizations.store');

const name = 'required|string|max:100';
const role = 'required|string|max:50'; // One of ROLES in src/permissions.js, or of the organization.
const notFound = { 404: 'You are in no such organization' };

/** Organizations, their members, and invitations. A user can be in several, with another role in each. */
function organizationRoutes({ access, limit, jobs, mailer, config }) {
    const router = rapidfyJs.Router({ tags: ['Organizations'] });
    const { sendInvitation } = organizationJobs({ jobs, mailer, config });
    // The store checks the rest: nobody can give, take or change a role that allows more than their own.
    const [user, member, members] = [access.user(), access.organization(), access.organization('members')];
    // Nobody can use this server to send emails to many people.
    const limitInvitations = limit('invitations', 30, { windowMs: 60 * 60_000, key: (req) => req.actor.id });

    router.get('/organizations', { summary: 'List my organizations, with my role in each' }, user, async (req, res) => {
        res.json({ data: await store.listOfMember(req.user.sub) });
    });

    router.post('/organizations', {
        summary: 'Create an organization',
        schema: { body: { name } },
        responses: { 201: 'The new organization, with you as its owner', 409: 'You own too many' },
    }, user, async (req, res) => {
        res.status(201).json({ data: await store.create(req.user.sub, req.valid.body) });
    });

    router.get('/organizations/:organizationId', { summary: 'Show an organization', responses: notFound }, member, async (req, res) => {
        res.json({ data: req.organization });
    });

    router.patch('/organizations/:organizationId', {
        summary: 'Rename an organization',
        schema: { body: { name } },
        responses: notFound,
    }, member, requirePermission('organization:write'), async (req, res) => {
        const renamed = await store.rename(req.organization.id, req.user.sub, req.valid.body.name);
        res.json({ data: { ...req.organization, ...renamed } });
    });

    router.delete('/organizations/:organizationId', {
        summary: 'Delete an organization with everything it has',
        description: 'Nobody gets in any more, and its keys stop at once.',
        responses: { 204: 'Deleted', ...notFound },
    }, member, requirePermission('organization:delete'), async (req, res) => {
        await store.remove(req.organization.id, req.user.sub);
        res.sendStatus(204);
    });

    // ----------------------------------------------------
    // Members
    // ----------------------------------------------------

    router.get('/organizations/:organizationId/members', { summary: 'List the members', responses: notFound }, members, async (req, res) => {
        res.json({ data: await store.listMembers(req.organization.id) });
    });

    router.patch('/organizations/:organizationId/members/:userId', {
        summary: 'Change the role of a member',
        description: 'To hand over an organization, make another member an owner and leave. Nobody can give or change a role that allows more than their own.',
        schema: { params: { userId: 'required|uuid' }, body: { role } },
        responses: { 204: 'Changed', ...notFound, 409: 'This is the only owner' },
    }, members, async (req, res) => {
        await store.changeMember(req.organization.id, req.user.sub, req.valid.params.userId, req.valid.body.role);
        res.sendStatus(204);
    });

    router.delete('/organizations/:organizationId/members/:userId', {
        summary: 'Remove a member, or leave',
        description: 'Everybody can leave. Keys that this person has seen go on working, so replace them.',
        schema: { params: { userId: 'required|uuid' } },
        responses: { 204: 'Removed', ...notFound, 409: 'This is the only owner' },
    }, member, async (req, res) => {
        await store.changeMember(req.organization.id, req.user.sub, req.valid.params.userId);
        res.sendStatus(204);
    });

    // ----------------------------------------------------
    // Roles
    // ----------------------------------------------------

    router.get('/organizations/:organizationId/roles', { summary: 'List the roles and what they allow', responses: notFound }, members, async (req, res) => {
        res.json({ data: await store.listRoles(req.organization.id) });
    });

    router.put('/organizations/:organizationId/roles/:role', {
        summary: 'Create a role, or change what it allows',
        description: 'It counts at once for everybody who has the role.',
        schema: {
            params: { role: ['required', 'regex:/^[a-z][a-z0-9-]{0,49}$/'] },
            body: { permissions: `required|array|max:${PERMISSIONS.length}`, 'permissions.*': ['required', `in:${PERMISSIONS.join(',')}`] },
        },
        responses: { 200: 'The role', ...notFound, 409: 'Every organization has this role, or there are too many' },
    }, members, async (req, res) => {
        res.json({ data: await store.saveRole(req.organization.id, req.user.sub, req.valid.params.role, [...new Set(req.valid.body.permissions)]) });
    });

    router.delete('/organizations/:organizationId/roles/:role', {
        summary: 'Delete a role',
        schema: { params: { role } },
        responses: { 204: 'Deleted', 404: 'There is no such role', 409: 'Somebody has it' },
    }, members, async (req, res) => {
        await store.removeRole(req.organization.id, req.user.sub, req.valid.params.role);
        res.sendStatus(204);
    });

    // ----------------------------------------------------
    // Invitations
    // ----------------------------------------------------

    router.get('/organizations/:organizationId/invitations', { summary: 'List the open invitations', responses: notFound }, members, async (req, res) => {
        res.json({ data: await store.listInvitations(req.organization.id) });
    });

    router.post('/organizations/:organizationId/invitations', {
        summary: 'Invite somebody by email',
        description: 'Needs a confirmed address. The answer does not say whether the address has an account. Inviting it again sends another email.',
        schema: { body: { email: 'required|email|max:255', role } },
        responses: { 201: 'The invitation, which works for 7 days', ...notFound, 409: 'This person is a member, or there are too many' },
    }, members, requireVerifiedEmail, limitInvitations, async (req, res) => {
        const data = await store.invite(req.organization.id, req.user.sub, req.valid.body);
        await sendInvitation.add({ id: data.id });
        res.status(201).json({ data });
    });

    router.delete('/organizations/:organizationId/invitations/:invitationId', {
        summary: 'Withdraw an invitation',
        schema: { params: { invitationId: 'required|uuid' } },
        responses: { 204: 'Withdrawn', 404: 'There is no such invitation' },
    }, members, async (req, res) => {
        found(await store.withdraw(req.organization.id, req.user.sub, req.valid.params.invitationId));
        res.sendStatus(204);
    });

    router.get('/invitations', {
        summary: 'List the invitations for me',
        description: 'Those to the address of my account, after I have confirmed it.',
    }, user, async (req, res) => {
        res.json({ data: await store.listForUser(req.user.sub) });
    });

    router.post('/invitations/:invitationId/accept', {
        summary: 'Accept an invitation',
        schema: { params: { invitationId: 'required|uuid' } },
        responses: { 200: 'The organization', 404: 'There is no such invitation for you' },
    }, user, async (req, res) => {
        res.json({ data: found(await store.accept(req.valid.params.invitationId, req.user.sub)) });
    });

    router.delete('/invitations/:invitationId', {
        summary: 'Decline an invitation',
        schema: { params: { invitationId: 'required|uuid' } },
        responses: { 204: 'Declined', 404: 'There is no such invitation for you' },
    }, user, async (req, res) => {
        found(await store.decline(req.valid.params.invitationId, req.user.sub));
        res.sendStatus(204);
    });

    return router;
}

function found(entry) {
    if (!entry) throw new rapidfyJs.HttpError(404, 'Invitation not found');
    return entry;
}

module.exports = { organizationRoutes };
