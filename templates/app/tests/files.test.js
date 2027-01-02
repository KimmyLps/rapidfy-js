'use strict';

const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');
const { startApp } = require('./helpers');

let app;
before(async () => { app = await startApp(); });
after(() => app.stop());

function form(content, name, type, fields = {}) {
    const body = new FormData();
    body.append('file', new Blob([content], { type }), name);
    for (const [field, value] of Object.entries(fields)) body.append(field, value);
    return body;
}
const open = (id, token, headers) => fetch(`${app.url}/api/files/${id}/content`, { headers: { Authorization: `Bearer ${token}`, ...headers } });

test('uploads, lists, opens and deletes a file', async () => {
    const { token, user } = await app.register();
    const { status, body } = await app.call('POST', '/api/files', { token, body: form('สวัสดี', 'บันทึก.txt', 'text/plain') });
    assert.equal(status, 201);
    const { id, createdAt, ...rest } = body.data;
    assert.ok(createdAt);
    assert.deepEqual(rest, { name: 'บันทึก.txt', type: 'text/plain', size: 18, isPublic: false, publicUrl: null, createdBy: user.id });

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

test('everyone can open a public file, and only the owner can change it', async () => {
    const owner = await app.register();
    const other = await app.register();
    const { body } = await app.call('POST', '/api/files', { token: owner.token, body: form('A picture', 'a.png', 'image/png', { isPublic: 'true' }) });
    assert.equal(body.data.isPublic, true);
    const path = `/api/files/${body.data.id}`;

    const publicUrl = app.url + body.data.publicUrl;
    const answer = await fetch(publicUrl); // As an <img> does it, without a token.
    assert.deepEqual([answer.status, await answer.text()], [200, 'A picture']);
    assert.equal(answer.headers.get('cache-control'), 'public, max-age=3600');
    assert.equal((await open(body.data.id, other.token)).status, 404); // Only the other address is for everyone.

    assert.equal((await app.call('GET', path)).status, 401);
    assert.equal((await app.call('PATCH', path, { body: { isPublic: false } })).status, 401);
    assert.equal((await app.call('PATCH', path, { token: other.token, body: { isPublic: false } })).status, 404);
    assert.equal((await app.call('DELETE', path, { token: other.token })).status, 404);

    assert.equal((await app.call('PATCH', path, { token: owner.token, body: { isPublic: false } })).body.data.isPublic, false);
    assert.equal((await fetch(publicUrl)).status, 404);
    const own = await open(body.data.id, owner.token);
    assert.deepEqual([own.status, own.headers.get('cache-control')], [200, 'private, no-cache']);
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

test('takes only uploads, and nothing in JSON that looks like one', async () => {
    const { token } = await app.register();
    const file = { mimetype: 'text/plain', size: 1, filename: 'a.txt', tempFilePath: __filename };
    assert.equal((await app.call('POST', '/api/files', { token, body: { file } })).status, 400);
    assert.equal((await app.call('GET', '/api/files', { token })).body.total, 0);
});
