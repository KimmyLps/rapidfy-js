'use strict';

const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');
const { startApp } = require('./helpers');

let app;
before(async () => { app = await startApp(); });
after(() => app.stop());

function form(content, name, type) {
    const body = new FormData();
    body.append('file', new Blob([content], { type }), name);
    return body;
}
const open = (id, token, headers) => fetch(`${app.url}/api/files/${id}/content`, { headers: { Authorization: `Bearer ${token}`, ...headers } });

test('uploads, lists, opens and deletes a file', async () => {
    const { token } = await app.register();
    const { status, body } = await app.call('POST', '/api/files', { token, body: form('สวัสดี', 'บันทึก.txt', 'text/plain') });
    assert.equal(status, 201);
    const { id, createdAt, ...rest } = body.data;
    assert.ok(createdAt);
    assert.deepEqual(rest, { name: 'บันทึก.txt', type: 'text/plain', size: 18 });

    assert.deepEqual((await app.call('GET', '/api/files', { token })).body, { data: [body.data], page: 1, limit: 20, total: 1 });
    assert.deepEqual((await app.call('GET', `/api/files/${id}`, { token })).body.data, body.data);

    const answer = await open(id, token);
    assert.equal(await answer.text(), 'สวัสดี');
    assert.equal(answer.headers.get('content-type'), 'text/plain; charset=utf-8');
    assert.match(answer.headers.get('content-disposition'), /^inline;.*%E0%B8%9A/);
    assert.equal((await open(id, token, { Range: 'bytes=0-2' })).status, 206);

    assert.equal((await app.call('DELETE', `/api/files/${id}`, { token })).status, 204);
    assert.equal((await open(id, token)).status, 404);
});

test('nobody reaches the files of someone else', async () => {
    const owner = await app.register();
    const other = await app.register();
    const { body } = await app.call('POST', '/api/files', { token: owner.token, body: form('Secret', 'a.txt', 'text/plain') });
    const path = `/api/files/${body.data.id}`;

    assert.equal((await app.call('GET', path)).status, 401);
    assert.equal((await app.call('GET', path, { token: other.token })).status, 404);
    assert.equal((await open(body.data.id, other.token)).status, 404);
    assert.equal((await app.call('DELETE', path, { token: other.token })).status, 404);
    assert.equal(await (await open(body.data.id, owner.token)).text(), 'Secret');
});

test('a page from a user is a download, and never opens as a page of this site', async () => {
    const { token } = await app.register();
    const { body } = await app.call('POST', '/api/files', { token, body: form('<script>alert(1)</script>', 'a.html', 'text/html') });
    assert.match((await open(body.data.id, token)).headers.get('content-disposition'), /^attachment;/);
});

test('refuses a request without a file, and a file that is too large', async () => {
    const { token } = await app.register();
    assert.equal((await app.call('POST', '/api/files', { token, body: new FormData() })).status, 400);
    const large = form(Buffer.alloc(10 * 1024 ** 2 + 1), 'large.bin', 'application/octet-stream');
    assert.equal((await app.call('POST', '/api/files', { token, body: large })).status, 413);
    assert.equal((await app.call('GET', '/api/files', { token })).body.total, 0);
});
