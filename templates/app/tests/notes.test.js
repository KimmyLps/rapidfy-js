'use strict';

const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');
const { startApp } = require('./helpers');

let app;
before(async () => { app = await startApp(); });
after(() => app.stop());

test('adds, changes, lists and deletes notes', async () => {
    const { token } = await app.register();
    const { status, body } = await app.call('POST', '/api/notes', { token, body: { text: 'Buy milk' } });
    assert.equal(status, 201);
    const path = `/api/notes/${body.data.id}`;

    assert.equal((await app.call('PATCH', path, { token, body: { text: 'Buy tea' } })).body.data.text, 'Buy tea');
    await app.call('POST', '/api/notes', { token, body: { text: 'Call Ann' } });
    const list = await app.call('GET', '/api/notes?limit=1', { token });
    assert.deepEqual([list.body.data.map((note) => note.text), list.body.total], [['Call Ann'], 2]);

    assert.equal((await app.call('DELETE', path, { token })).status, 204);
    assert.equal((await app.call('GET', path, { token })).status, 404);
});

test('nobody reaches the notes of someone else', async () => {
    const owner = await app.register();
    const other = await app.register();
    const { body } = await app.call('POST', '/api/notes', { token: owner.token, body: { text: 'Secret' } });
    const path = `/api/notes/${body.data.id}`;

    assert.equal((await app.call('GET', path)).status, 401);
    assert.equal((await app.call('GET', path, { token: other.token })).status, 404);
    assert.equal((await app.call('PATCH', path, { token: other.token, body: { text: 'Mine' } })).status, 404);
    assert.equal((await app.call('DELETE', path, { token: other.token })).status, 404);
    assert.equal((await app.call('GET', path, { token: owner.token })).body.data.text, 'Secret');
});

test('says which field is wrong', async () => {
    const { token } = await app.register();
    const { status, body } = await app.call('POST', '/api/notes', { token, body: {} });
    assert.equal(status, 400);
    assert.deepEqual(Object.keys(body.errors), ['text']);
});
