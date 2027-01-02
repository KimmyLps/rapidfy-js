'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { after, before, test } = require('node:test');
const { diskFiles, sql } = require('rapidfy-js');
const { ownerColumns } = require('../src/owner');
const files = require('../src/modules/files/files.store');
const organizations = require('../src/modules/organizations/organizations.store');
const { startApp } = require('./helpers');

const adminEmail = `${randomUUID()}@example.com`;
let app;
before(async () => { app = await startApp({ ADMIN_EMAILS: adminEmail }); });
after(() => app.stop());

const status = async (...args) => (await app.call(...args)).status;
const data = async (...args) => (await app.call(...args)).body.data;

function upload(content) {
    const form = new FormData();
    form.append('file', new Blob([content], { type: 'text/plain' }), 'a.txt');
    return form;
}

/** Creates an organization. Returns the path of its routes. */
async function create({ token }) {
    return `/api/organizations/${(await data('POST', '/api/organizations', { token, body: { name: 'Mugs' } })).id}`;
}

/** Invites a person and accepts. */
async function join(path, inviter, person, role) {
    const invitation = await app.call('POST', `${path}/invitations`, { token: inviter.token, body: { email: person.email.toUpperCase(), role } });
    assert.equal(invitation.status, 201);
    assert.equal(await status('POST', `/api/invitations/${invitation.body.data.id}/accept`, { token: person.token }), 200);
}

async function team() {
    const [owner, admin, member] = await Promise.all([1, 2, 3].map(() => app.registerConfirmed()));
    const path = await create(owner);
    await join(path, owner, admin, 'admin');
    await join(path, admin, member, 'member');
    return { owner, admin, member, path, id: path.split('/').at(-1) };
}

const createKey = async (path, { token }, scopes) => data('POST', `${path}/api-keys`, { token, body: { name: 'Stock system', scopes } });

test('an invitation goes to an address, and only its confirmed owner can accept it', async () => {
    const owner = await app.registerConfirmed();
    const person = await app.register();
    const other = await app.registerConfirmed();
    const path = await create(owner);
    const invite = () => app.call('POST', `${path}/invitations`, { token: owner.token, body: { email: person.email, role: 'member' } });
    const first = (await invite()).body.data;
    assert.match((await app.mail(person.email, 'invites you')).text, /^Test invites you to Mugs/);

    assert.deepEqual(await data('GET', '/api/invitations', { token: person.token }), []); // The address is not confirmed.
    assert.equal(await status('POST', `/api/invitations/${first.id}/accept`, { token: person.token }), 404);
    assert.equal(await status('POST', `/api/invitations/${first.id}/accept`, { token: other.token }), 404);
    await app.call('POST', '/api/auth/verify-email', { body: { token: (await app.mail(person.email, '/verify-email.html')).token } });

    const second = (await invite()).body.data; // Replaces the first.
    assert.deepEqual((await data('GET', '/api/invitations', { token: person.token })).map(({ id, organizationName, role }) => [id, organizationName, role]), [[second.id, 'Mugs', 'member']]);
    await sql`UPDATE organization_invitations SET expires_at = now() WHERE id = ${second.id}`;
    assert.equal(await status('POST', `/api/invitations/${second.id}/accept`, { token: person.token }), 404);
    const third = (await invite()).body.data;
    const accepted = await data('POST', `/api/invitations/${third.id}/accept`, { token: person.token });
    assert.deepEqual([accepted.name, accepted.role], ['Mugs', 'member']);
    assert.equal((await invite()).status, 409);

    const withdrawn = await data('POST', `${path}/invitations`, { token: owner.token, body: { email: other.email, role: 'admin' } });
    assert.equal(await status('DELETE', `${path}/invitations/${withdrawn.id}`, { token: owner.token }), 204);
    assert.deepEqual(await data('GET', '/api/invitations', { token: other.token }), []);
    const unconfirmed = await app.register();
    assert.equal(await status('POST', `${await create(unconfirmed)}/invitations`, { token: unconfirmed.token, body: { email: other.email, role: 'admin' } }), 403);
});

test('each role does what it may, and outsiders see nothing', async () => {
    const { owner, admin, member, path } = await team();
    const outsider = await app.registerConfirmed();
    for (const [route, allowed] of [['', 'oam'], ['/members', 'oam'], ['/files', 'oam'], ['/api-keys', 'oa'], ['/webhooks', 'oa'], ['/invitations', 'oam'], ['/audit-log', 'oa']]) {
        for (const [who, { token }] of [['o', owner], ['a', admin], ['m', member]]) assert.equal(await status('GET', path + route, { token }), allowed.includes(who) ? 200 : 403, `${who} ${route}`);
        assert.equal(await status('GET', path + route, { token: outsider.token }), 404);
        assert.equal(await status('GET', path + route), 401);
        assert.equal(await status('GET', `/api/organizations/wrong${route}`, { token: owner.token }), 404);
    }
    assert.equal(await status('PATCH', path, { token: member.token, body: { name: 'Cups' } }), 403);
    assert.equal(await status('PATCH', path, { token: admin.token, body: { name: 'Cups' } }), 200);
    assert.equal(await status('DELETE', path, { token: admin.token }), 403);
    assert.equal(await status('POST', `${path}/invitations`, { token: member.token, body: { email: outsider.email, role: 'member' } }), 403);
    // Only owners touch owners.
    const change = (who, whom, role) => status('PATCH', `${path}/members/${whom.user.id}`, { token: who.token, body: { role } });
    assert.equal(await change(admin, admin, 'owner'), 403);
    assert.equal(await change(admin, owner, 'member'), 403);
    assert.equal(await status('DELETE', `${path}/members/${owner.user.id}`, { token: admin.token }), 403);
    assert.equal(await status('POST', `${path}/invitations`, { token: admin.token, body: { email: outsider.email, role: 'owner' } }), 403);
    assert.equal(await change(admin, member, 'nothing'), 404);
});

test('an organization always has an owner, and can go to another one', async () => {
    const { owner, admin, path } = await team();
    const leave = (who) => status('DELETE', `${path}/members/${who.user.id}`, { token: who.token });
    const change = (who, whom, role) => status('PATCH', `${path}/members/${whom.user.id}`, { token: who.token, body: { role } });
    assert.equal(await leave(owner), 409);
    assert.equal(await change(owner, owner, 'admin'), 409);
    assert.equal(await change(owner, admin, 'owner'), 204);
    // Both owners leave at the same moment, and one of them has to stay.
    assert.deepEqual((await Promise.all([leave(owner), leave(admin)])).sort(), [204, 409]);
    const left = await sql`SELECT role FROM organization_members WHERE organization_id = ${path.split('/').at(-1)} ORDER BY role`;
    assert.deepEqual(left.map(({ role }) => role), ['member', 'owner']);
});

test('whoever leaves is out at once, and what they have created stays', async () => {
    const { owner, admin, path } = await team();
    const { key } = await createKey(path, admin, ['files:read', 'files:write']);
    const file = await data('POST', `${path}/files`, { token: admin.token, body: upload('Shared') });
    const guest = await app.registerConfirmed();
    const { id: invitationId } = await data('POST', `${path}/invitations`, { token: admin.token, body: { email: guest.email, role: 'admin' } });
    assert.equal(await status('DELETE', `${path}/members/${admin.user.id}`, { token: owner.token }), 204);

    for (const route of ['', '/files', `/files/${file.id}/content`, '/api-keys']) assert.equal(await status('GET', path + route, { token: admin.token }), 404);
    assert.equal(await status('POST', `/api/invitations/${invitationId}/accept`, { token: guest.token }), 404); // Nor through a friend.
    assert.equal(await status('GET', `${path}/files/${file.id}`, { key }), 200);
    // The owner finds the keys that this person has seen.
    const [{ id, createdBy }] = await data('GET', `${path}/api-keys`, { token: owner.token });
    assert.equal(createdBy, admin.user.id);
    const next = await data('POST', `${path}/api-keys/${id}/replace`, { token: owner.token, body: { hours: 0 } });
    assert.deepEqual(await Promise.all([key, next.key].map((each) => status('GET', `${path}/files`, { key: each }))), [401, 200]);
});

test('a person has another role in each organization, and a key opens only its own', async () => {
    const [one, two] = [await app.registerConfirmed(), await app.registerConfirmed()];
    const [first, second] = [await create(one), await create(two)];
    await join(second, two, one, 'member');
    assert.deepEqual((await data('GET', '/api/organizations', { token: one.token })).map(({ id, role }) => [first.endsWith(id), role]).sort(), [[false, 'member'], [true, 'owner']]);
    const { key } = await createKey(first, one, ['files:read']);
    assert.equal(await status('GET', `${first}/files`, { key }), 200);
    assert.equal(await status('POST', `${first}/files`, { key, body: upload('No') }), 403);
    assert.equal(await status('GET', `${second}/files`, { key }), 404);
    assert.equal(await status('GET', '/api/files', { key }), 403);
    assert.equal(await status('GET', '/api/admin/files', { key }), 403);
    assert.equal(await status('GET', `${first}/members`, { key }), 401);
    const own = await data('POST', '/api/api-keys', { token: one.token, body: { name: 'Mine', scopes: ['files:read'] } });
    assert.equal(await status('GET', `${first}/files`, { key: own.key }), 404);
});

test('members change the files they have uploaded, and those of others with files:manage', async () => {
    const { owner, admin, member, path } = await team();
    const [ofAdmin, ofMember, second] = await Promise.all([admin, member, member].map(({ token }) => data('POST', `${path}/files`, { token, body: upload('A') })));
    assert.equal(await status('DELETE', `${path}/files/${ofAdmin.id}`, { token: member.token }), 403);
    assert.equal(await status('PATCH', `${path}/files/${ofAdmin.id}`, { token: member.token, body: { isPublic: true } }), 403);
    assert.equal(await status('DELETE', `${path}/files/${ofMember.id}`, { token: member.token }), 204);
    const [writer, manager] = [await createKey(path, owner, ['files:write']), await createKey(path, owner, ['files:write', 'files:manage'])];
    assert.equal(await status('DELETE', `${path}/files/${second.id}`, { key: writer.key }), 403);
    assert.equal(await status('DELETE', `${path}/files/${second.id}`, { key: manager.key }), 204);
    assert.equal(await status('DELETE', `${path}/files/${ofAdmin.id}`, { token: owner.token }), 204);
});

test('an organization makes its own roles, and nobody hands out more than they have', async () => {
    const { owner, member, path } = await team();
    const save = (who, name, permissions) => app.call('PUT', `${path}/roles/${name}`, { token: who.token, body: { permissions } });
    const give = (who, whom, role) => status('PATCH', `${path}/members/${whom.user.id}`, { token: who.token, body: { role } });
    assert.equal((await save(owner, 'developer', ['api-keys:read', 'api-keys:write', 'files:read'])).status, 200);
    assert.equal(await give(owner, member, 'developer'), 204);
    assert.deepEqual((await data('GET', '/api/organizations', { token: member.token }))[0].permissions, ['api-keys:read', 'api-keys:write', 'files:read']);

    assert.equal(await status('GET', `${path}/webhooks`, { token: member.token }), 403);
    assert.ok((await createKey(path, member, ['files:read'])).key);
    const stronger = await createKey(path, owner, ['files:read', 'files:write']);
    assert.equal(await status('POST', `${path}/api-keys`, { token: member.token, body: { name: 'A', scopes: ['files:write'] } }), 403);
    assert.equal(await status('POST', `${path}/api-keys/${stronger.id}/replace`, { token: member.token }), 403);
    assert.equal((await save(member, 'developer', ['files:read'])).status, 403);

    // A change counts at once. With members:write, they still cannot give themselves more.
    await save(owner, 'developer', ['members:read', 'members:write']);
    assert.equal(await status('GET', `${path}/api-keys`, { token: member.token }), 403);
    assert.equal((await save(member, 'developer', ['members:read', 'members:write', 'files:manage'])).status, 403);
    assert.equal((await save(member, 'helper', ['members:read'])).status, 200);
    assert.equal(await give(member, member, 'admin'), 403);

    assert.equal((await save(owner, 'admin', ['files:read'])).status, 409);
    assert.equal((await save(owner, 'root', ['organization:delete'])).status, 400);
    assert.equal(await status('DELETE', `${path}/roles/developer`, { token: owner.token }), 409);
    assert.equal(await give(owner, member, 'member'), 204);
    assert.equal(await status('DELETE', `${path}/roles/developer`, { token: owner.token }), 204);
    assert.deepEqual((await data('GET', `${path}/roles`, { token: member.token })).map(({ name }) => name), ['owner', 'admin', 'member', 'helper']);
});

test('the log says who did what', async () => {
    const { owner, admin, member, path, id } = await team();
    const { key, id: keyId } = await createKey(path, admin, ['files:write', 'files:manage']);
    const file = await data('POST', `${path}/files`, { token: member.token, body: upload('A') });
    await app.call('DELETE', `${path}/files/${file.id}`, { key });
    await app.call('DELETE', `${path}/members/${member.user.id}`, { token: member.token });
    const log = await data('GET', `${path}/audit-log`, { token: owner.token });
    assert.deepEqual(log.map(({ action, actorType, actorId }) => [action, actorType, actorId]), [
        ['member.left', 'user', member.user.id],
        ['file.deleted', 'api_key', keyId],
        ['api_key.created', 'user', admin.user.id],
        ['member.joined', 'user', member.user.id],
        ['invitation.created', 'user', admin.user.id],
        ['member.joined', 'user', admin.user.id],
        ['invitation.created', 'user', owner.user.id],
        ['organization.created', 'user', owner.user.id],
    ]);
    assert.deepEqual([log[1].actorName, log[1].details], ['Stock system', { name: 'a.txt' }]);
    assert.ok(!JSON.stringify(log).includes(key));
    assert.deepEqual(await data('GET', '/api/audit-log', { token: member.token }), []); // Their own log.
    assert.equal(log.at(-1).details.name, 'Mugs', id);
});

test('deleting an organization stops its keys at once, and removes its files after some days', async () => {
    const { owner, member, path, id } = await team();
    const { key } = await createKey(path, owner, ['files:read']);
    const form = upload('A');
    form.append('isPublic', 'true');
    const { publicUrl } = await data('POST', `${path}/files`, { token: member.token, body: form });
    assert.equal((await fetch(app.url + publicUrl)).status, 200);
    const stored = await sql`SELECT storage_key AS "storageKey" FROM files WHERE owner_id = ${id}`;
    assert.equal(await status('DELETE', path, { token: owner.token }), 204);
    assert.equal(await status('GET', path, { token: owner.token }), 404);
    assert.equal(await status('GET', `${path}/files`, { key }), 401);
    assert.equal((await fetch(app.url + publicUrl)).status, 404);
    assert.deepEqual(await data('GET', '/api/organizations', { token: member.token }), []);
    assert.ok(!(await organizations.findToErase()).includes(id));

    await sql`UPDATE organizations SET deleted_at = now() - interval '8 days' WHERE id = ${id}`;
    assert.deepEqual(await organizations.findToErase(), [id]);
    await organizations.erase(id);
    const [{ storageKey }] = stored;
    assert.ok((await files.findContentToRemove()).includes(storageKey));
    await files.removeContent(storageKey, diskFiles(app.filesFolder));
    assert.ok(!app.storedFiles().includes(storageKey));
    assert.ok(!(await files.findContentToRemove()).includes(storageKey));
    const [{ entries }] = await sql`SELECT count(*)::int AS entries FROM audit_log WHERE owner_id = ${id}`;
    assert.ok(entries > 0);
});

test('a deleted owner leaves no key behind', async () => {
    const { token, user } = await app.register();
    const { key } = await createKey('/api', { token }, ['notes:read']);
    assert.equal(await status('GET', '/api/notes', { key }), 200);
    await sql`DELETE FROM users WHERE id = ${user.id}`;
    assert.equal(await status('GET', '/api/notes', { key }), 401);
});

test('the application has files, keys and webhooks of its own, for its admins', async () => {
    const { body } = await app.call('POST', '/api/auth/register', { body: { name: 'Admin', email: adminEmail, password: 'correct horse' } });
    const { token } = body.data;
    assert.equal(await status('GET', '/api/admin/files', { token }), 403); // Not before the address is confirmed.
    await app.call('POST', '/api/auth/verify-email', { body: { token: (await app.mail(adminEmail, '/verify-email.html')).token } });
    const other = await app.registerConfirmed();
    for (const route of ['files', 'api-keys', 'webhooks', 'audit-log']) {
        assert.equal(await status('GET', `/api/admin/${route}`, { token }), 200, route);
        assert.equal(await status('GET', `/api/admin/${route}`, { token: other.token }), 403, route);
    }
    const { key } = await createKey('/api/admin', { token }, ['files:read', 'files:write', 'notes:read']);
    assert.equal(await status('POST', '/api/admin/files', { key, body: upload('Terms') }), 201);
    assert.equal(await status('GET', '/api/notes', { key }), 403);
    assert.equal(await status('GET', '/api/files', { key }), 403);

    // Its webhooks hear about the events of everybody.
    const webhook = await data('POST', '/api/admin/webhooks', { token, body: { url: 'http://127.0.0.1:9/hook', events: ['note.created'] } });
    await app.call('POST', '/api/notes', { token: other.token, body: { text: 'A' } });
    const [{ id }] = await data('GET', `/api/admin/webhooks/${webhook.id}/deliveries`, { token });
    const sent = JSON.parse((await data('GET', `/api/admin/webhooks/${webhook.id}/deliveries/${id}`, { token })).body);
    assert.deepEqual(sent.owner, { type: 'user', id: other.user.id });
    await app.call('DELETE', `/api/admin/webhooks/${webhook.id}`, { token });
});

test('a query without an owner is an error', () => {
    for (const owner of [undefined, {}, { type: 'user' }, { type: 'user', id: null }, { type: 'user', id: '' }, { type: 'planet', id: '1' }, { id: '1' }]) assert.throws(() => ownerColumns(owner), TypeError);
});

test('the id in an address can have capital letters, and means the same organization', async () => {
    const { owner, path, id } = await team();
    const other = `/api/organizations/${id.toUpperCase()}`;
    const file = await data('POST', `${other}/files`, { token: owner.token, body: upload('a') });
    const { key } = await createKey(other, owner, ['files:read']);
    assert.deepEqual((await data('GET', `${path}/files`, { token: owner.token })).map((entry) => entry.id), [file.id]);
    assert.equal((await data('GET', `${path}/api-keys`, { token: owner.token })).length, 1);
    for (const address of [path, other]) assert.equal(await status('GET', `${address}/files`, { key }), 200);
});

test('invitations end when their sender could not send them any more', async () => {
    const { owner, admin, path } = await team();
    await app.call('PATCH', `${path}/members/${admin.user.id}`, { token: owner.token, body: { role: 'owner' } });
    const invite = (role) => data('POST', `${path}/invitations`, { token: admin.token, body: { email: `${randomUUID()}@example.com`, role } });
    const [, member] = [await invite('owner'), await invite('member')];
    const open = async () => (await data('GET', `${path}/invitations`, { token: owner.token })).map((entry) => entry.id);

    assert.equal(await status('PATCH', `${path}/members/${admin.user.id}`, { token: owner.token, body: { role: 'admin' } }), 204);
    assert.deepEqual(await open(), [member.id]);

    const allow = (permissions) => app.call('PUT', `${path}/roles/helper`, { token: owner.token, body: { permissions } });
    await allow(['members:read', 'members:write', 'files:read', 'files:write']);
    await app.call('PATCH', `${path}/members/${admin.user.id}`, { token: owner.token, body: { role: 'helper' } });
    assert.deepEqual(await open(), [member.id]);
    await allow(['members:read', 'members:write']);
    assert.deepEqual(await open(), []);
});
