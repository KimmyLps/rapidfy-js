'use strict';

const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');
const { sql } = require('rapidfy-js');
const { startApp } = require('./helpers');

let app;
before(async () => { app = await startApp(); });
after(() => app.stop());

async function createKey(token, body = {}) {
    const answer = await app.call('POST', '/api/api-keys', { token, body: { name: 'Stock system', scopes: ['notes:read', 'notes:write'], ...body } });
    assert.equal(answer.status, 201);
    return answer.body.data;
}

test('another system reaches the notes of the owner with a key, until the key is deleted', async () => {
    const { token } = await app.register();
    const { id, key, start } = await createKey(token);
    assert.ok(key.startsWith(start));

    const note = (await app.call('POST', '/api/notes', { key, body: { text: 'From outside' } })).body.data;
    assert.equal((await app.call('GET', `/api/notes/${note.id}`, { token })).body.data.text, 'From outside');

    const { data } = (await app.call('GET', '/api/api-keys', { token })).body;
    assert.deepEqual([data.length, data[0].id, data[0].key], [1, id, undefined]);
    assert.ok(data[0].lastUsedAt);

    assert.equal((await app.call('DELETE', `/api/api-keys/${id}`, { token })).status, 204);
    assert.equal((await app.call('GET', '/api/notes', { key })).status, 401);
});

test('a key can only do what its scopes say, and never what needs a login', async () => {
    const { token } = await app.register();
    const { key } = await createKey(token, { scopes: ['notes:read'] });
    assert.equal((await app.call('GET', '/api/notes', { key })).status, 200);
    assert.equal((await app.call('POST', '/api/notes', { key, body: { text: 'No' } })).status, 403);
    for (const path of ['/api/api-keys', '/api/webhooks', '/api/audit-log', '/api/auth/me', '/api/organizations']) assert.equal((await app.call('GET', path, { key })).status, 401, path);
    assert.equal((await app.call('GET', '/api/files', { key })).status, 403);
    assert.equal((await app.call('GET', '/api/admin/files', { key })).status, 403);
});

test('nobody reaches the keys or the notes of someone else', async () => {
    const owner = await app.register();
    const other = await app.register();
    const { id } = await createKey(owner.token);
    const { key } = await createKey(other.token);
    await app.call('POST', '/api/notes', { token: owner.token, body: { text: 'Secret' } });
    assert.equal((await app.call('GET', '/api/notes', { key })).body.total, 0);
    assert.equal((await app.call('DELETE', `/api/api-keys/${id}`, { token: other.token })).status, 404);
    assert.equal((await app.call('GET', '/api/api-keys', { token: owner.token })).body.data.length, 1);
});

test('a key ends at its time, and the database never has the key itself', async () => {
    const { token } = await app.register();
    const { id, key, expiresAt } = await createKey(token, { expiresInDays: 30 });
    assert.ok(Math.abs(new Date(expiresAt) - Date.now() - 30 * 86_400_000) < 60_000);
    assert.ok(!JSON.stringify(await sql`SELECT * FROM api_keys WHERE id = ${id}`).includes(key));
    await sql`UPDATE api_keys SET expires_at = now() WHERE id = ${id}`;
    assert.equal((await app.call('GET', '/api/notes', { key })).status, 401);
});

test('says which field is wrong, and limits the number of keys', async () => {
    const { token } = await app.register();
    const refused = await app.call('POST', '/api/api-keys', { token, body: { name: 'A', scopes: ['notes:delete'] } });
    assert.deepEqual([refused.status, Object.keys(refused.body.errors)], [400, ['scopes.0']]);
    assert.equal((await app.call('POST', '/api/api-keys', { token, body: { name: 'A', scopes: [] } })).status, 400);
    for (let i = 0; i < 20; i++) await createKey(token);
    assert.equal((await app.call('POST', '/api/api-keys', { token, body: { name: 'A', scopes: ['notes:read'] } })).status, 409);
});

test('a new key takes the place of an old one, which goes on working for some hours', async () => {
    const { token } = await app.register();
    const old = await createKey(token, { scopes: ['notes:read'], expiresInDays: 90 });
    const replace = (id, body) => app.call('POST', `/api/api-keys/${id}/replace`, { token, body });
    const { status, body: { data: next } } = await replace(old.id);
    assert.equal(status, 201);
    assert.deepEqual([next.name, next.scopes], [old.name, old.scopes]);
    assert.ok(Math.abs(new Date(next.expiresAt) - new Date(old.expiresAt)) < 60_000);
    for (const { key } of [old, next]) assert.equal((await app.call('GET', '/api/notes', { key })).status, 200);
    const { data } = (await app.call('GET', '/api/api-keys', { token })).body;
    const hours = (new Date(data.find(({ id }) => id === old.id).expiresAt) - Date.now()) / 3_600_000;
    assert.ok(hours > 23.9 && hours < 24.1, String(hours));
    assert.equal((await replace(old.id)).status, 404); // Only once.

    const last = (await replace(next.id, { hours: 0 })).body.data;
    assert.deepEqual(await Promise.all([next, last].map(async ({ key }) => (await app.call('GET', '/api/notes', { key })).status)), [401, 200]);
});

test('many requests at the same time do not get more keys than the limit', async () => {
    const { token } = await app.register();
    const create = () => app.call('POST', '/api/api-keys', { token, body: { name: 'Key', scopes: ['notes:read'] } });
    const answers = await Promise.all(Array.from({ length: 30 }, create));
    assert.equal(answers.filter(({ status }) => status === 201).length, 20);
    assert.equal(answers.filter(({ status }) => status === 409).length, 10);
});

test('keys and webhooks from before the address was confirmed end when its owner chooses a password', async () => {
    const start = async (account) => {
        const { key } = await createKey(account.token);
        const body = { url: 'https://example.com/hook', events: ['note.created'] };
        assert.equal((await app.call('POST', '/api/webhooks', { token: account.token, body })).status, 201);
        await app.call('POST', '/api/auth/forgot-password', { body: { email: account.email } });
        const { token } = await app.mail(account.email, '/reset-password.html');
        assert.equal((await app.call('POST', '/api/auth/reset-password', { body: { token, password: 'another horse' } })).status, 204);
        const login = await app.call('POST', '/api/auth/login', { body: { email: account.email, password: 'another horse' } });
        const webhooks = await app.call('GET', '/api/webhooks', { token: login.body.data.token });
        return [(await app.call('GET', '/api/notes', { key })).status, webhooks.body.data.length];
    };
    assert.deepEqual(await start(await app.register()), [401, 0]);
    assert.deepEqual(await start(await app.registerConfirmed()), [200, 1]); // Those of a confirmed account stay.
});
