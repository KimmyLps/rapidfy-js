'use strict';

/**
 * Runs s3Files() against a real server with the API of S3, which checks every signature: npm run test:storage
 * .github/workflows/ci-package.yml shows how to start one. Set the S3_ variables to try your own bucket: the test
 * deletes what it creates.
 */
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { after, before, test } = require('node:test');
const rapidfyJs = require('..');
const { start, stopAll } = require('./helpers');

const { S3_ENDPOINT, S3_REGION, S3_BUCKET, S3_ACCESS_KEY_ID = 'rapidfy', S3_SECRET_ACCESS_KEY = 'rapidfy-secret' } = process.env;
const options = {
    bucket: S3_BUCKET || 'rapidfy',
    endpoint: S3_ENDPOINT || (S3_REGION ? undefined : 'http://127.0.0.1:7070'),
    region: S3_REGION,
    credentials: { accessKeyId: S3_ACCESS_KEY_ID, secretAccessKey: S3_SECRET_ACCESS_KEY },
};
const files = rapidfyJs.s3Files(options);
const prefix = `test-${randomUUID()}/`;
const key = `${prefix}รายงาน (1) & 'a' + b=c, 100%!.txt`;
const filename = 'สรุป "ปี".txt';
const content = '0123456789'.repeat(100_000);

let server;
before(async () => {
    const app = rapidfyJs();
    app.use(rapidfyJs.compress());
    app.get('/file', (req, res) => files.send(res, key, { filename, inline: true }));
    server = await start(app);
    assert.deepEqual(await files.save(Buffer.from(content), { key, filename }), { key, size: content.length, type: 'text/plain; charset=utf-8' });
});
after(async () => {
    await files.remove(key);
    await stopAll();
});

test('sends files, parts of them, and nothing if they have not changed', async () => {
    const plain = { 'Accept-Encoding': 'identity' };
    const answer = await server.fetch('/file', { headers: plain });
    assert.equal(await answer.text(), content);
    assert.match(answer.headers.get('content-disposition'), /^inline; /);
    const etag = answer.headers.get('etag');

    const part = async (headers) => {
        const { status, headers: received, body } = await server.fetch('/file', { headers: { ...plain, Range: 'bytes=11-13', ...headers } });
        let size = 0;
        for await (const chunk of body) size += chunk.length;
        return [status, size, received.get('content-range')];
    };
    const range = `bytes 11-13/${content.length}`;
    assert.deepEqual(await part(), [206, 3, range]);
    assert.deepEqual(await part({ 'If-Range': etag }), [206, 3, range]);
    assert.deepEqual(await part({ 'If-Range': '"old"' }), [200, content.length, null]);
    assert.equal((await part({ Range: 'bytes=99999999-' }))[0], 416);

    assert.equal((await server.fetch('/file', { headers: { 'If-None-Match': etag } })).status, 304);
    const compressed = await server.fetch('/file', { headers: { 'Accept-Encoding': 'br' } });
    assert.equal(compressed.headers.get('content-encoding'), 'br');
    assert.equal(await compressed.text(), content);
    assert.equal((await server.fetch('/file', { headers: { 'If-None-Match': compressed.headers.get('etag') } })).status, 304);
    assert.equal((await server.fetch('/file', { method: 'HEAD', headers: plain })).headers.get('content-length'), String(content.length));
});

test('links work without a login, and only as they are', async () => {
    const link = await files.link(key, { filename, inline: true });
    const answer = await fetch(link);
    assert.equal(answer.status, 200);
    assert.equal(answer.headers.get('content-type'), 'text/plain; charset=utf-8');
    assert.match(answer.headers.get('content-disposition'), /^inline; .*%E0%B8%AA/);
    assert.equal((await answer.text()).length, content.length);
    assert.equal((await fetch(link.replace('inline', 'attachment'))).status, 403);

    const short = await files.link(key, { expiresIn: 1 });
    await new Promise((resolve) => { setTimeout(resolve, 2500); });
    assert.ok([400, 403].includes((await fetch(short)).status));
});

test('a file that was deleted is gone, and empty ones work', async () => {
    const empty = `${prefix}empty`;
    await files.save(Buffer.alloc(0), { key: empty });
    assert.equal((await (await files.read(empty)).toArray()).length, 0);
    await files.remove(empty);
    await files.remove(empty);
    await assert.rejects(files.read(empty), { status: 404 });
});

test('says why the settings are wrong', async () => {
    const withWrong = (changes) => rapidfyJs.s3Files({ ...options, ...changes }).read(key);
    await assert.rejects(withWrong({ credentials: { ...options.credentials, secretAccessKey: 'wrong' } }), /403 (SignatureDoesNotMatch|AccessDenied)/);
    await assert.rejects(withWrong({ bucket: `missing-${randomUUID()}` }), /NoSuchBucket|AccessDenied/);
});
