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
    for (const path of ['/api/api-keys', '/api/webhooks', '/api/files']) assert.equal((await app.call('GET', path, { key })).status, 401, path);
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
