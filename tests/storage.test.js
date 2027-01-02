'use strict';

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { describe: describeFile, readSource } = require('../src/storage/common');
const { createSigner, sha256 } = require('../src/storage/signature');
const rapidfyJs = require('..');
const { start, stopAll } = require('./helpers');

const credentials = { accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY' };
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

let folder;
const servers = [];
beforeEach(() => { folder = fs.mkdtempSync(path.join(os.tmpdir(), 'rapidfy-files-')); });
afterEach(async () => {
    await stopAll();
    await Promise.all(servers.splice(0).map((server) => { server.closeAllConnections(); return new Promise((resolve) => { server.close(resolve); }); }));
    fs.rmSync(folder, { recursive: true, force: true });
    jest.restoreAllMocks();
});

/**
 * A bucket in memory. It checks the hashes but not the signatures, which the examples of AWS below and
 * the real server in storage.live.js do. `answer(req, res)` can return true to answer in its place.
 */
async function startBucket(answer = () => false) {
    const objects = new Map();
    const requests = [];
    const server = http.createServer(async (req, res) => {
        const body = [];
        requests.push(req);
        req.body = body;
        if (await answer(req, res, requests.length)) return;
        for await (const chunk of req) body.push(chunk);
        const content = Buffer.concat(body);
        const fail = (status, code) => res.writeHead(status).end(req.method === 'HEAD' ? undefined : `<Error><Code>${code}</Code><Message>About ${code}</Message></Error>`);
        const object = objects.get(req.url);
        if (req.method === 'PUT') {
            if (sha256(content) !== req.headers['x-amz-content-sha256']) { fail(400, 'XAmzContentSHA256Mismatch'); return; }
            objects.set(req.url, { content, headers: req.headers, etag: `"${sha256(content).slice(0, 8)}"` });
            res.end();
        } else if (req.method === 'DELETE') {
            objects.delete(req.url);
            res.writeHead(204).end();
        } else if (!object) {
            fail(404, 'NoSuchKey');
        } else if (req.headers['if-match'] && req.headers['if-match'] !== object.etag) {
            fail(412, 'PreconditionFailed');
        } else if (req.headers['if-none-match'] === object.etag) {
            res.writeHead(304, { ETag: object.etag }).end();
        } else {
            const range = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range);
            const size = object.content.length;
            if (range && Number(range[1]) >= size) {
                res.setHeader('Content-Range', `bytes */${size}`);
                fail(416, 'InvalidRange');
                return;
            }
            const sent = range ? object.content.subarray(Number(range[1]), Number(range[2]) + 1) : object.content;
            res.writeHead(range ? 206 : 200, {
                ETag: object.etag, 'Content-Length': sent.length, 'Content-Type': object.headers['content-type'],
                ...(range && { 'Content-Range': `bytes ${range[1]}-${range[2]}/${size}` }),
            }).end(req.method === 'HEAD' ? undefined : sent);
        }
    });
    await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
    servers.push(server);
    const endpoint = `http://127.0.0.1:${server.address().port}`;
    return { objects, requests, endpoint, files: rapidfyJs.s3Files({ bucket: 'photos', endpoint, credentials }) };
}

const readAll = async (stream) => Buffer.concat(await stream.toArray()).toString();

describe.each(['diskFiles', 's3Files'])('%s', (kind) => {
    const create = async () => (kind === 'diskFiles' ? rapidfyJs.diskFiles(path.join(folder, 'files')) : (await startBucket()).files);

    test('keeps uploaded files and gives them back', async () => {
        const files = await create();
        const app = rapidfyJs();
        app.use('/files', rapidfyJs.formData({ uploadDir: path.join(folder, 'uploads'), autoCleanup: true }));
        app.post('/files', { schema: { body: { file: 'required|file' } } }, async (req, res) => {
            res.status(201).json(await files.save(req.valid.body.file));
        });
        app.get('/files/:key', (req, res) => files.send(res, req.params.key, { filename: 'รูป "1".png', inline: true }));
        const server = await start(app);

        const form = new FormData();
        form.append('file', new Blob([png], { type: 'image/png' }), 'Photo.PNG');
        const saved = await (await server.post('/files', form, {})).json();
        expect(saved).toEqual({ key: expect.stringMatching(/^[\da-f-]{36}\.png$/), size: png.length, type: 'image/png' });

        const answer = await server.fetch(`/files/${saved.key}`);
        expect(answer.status).toBe(200);
        expect(Buffer.from(await answer.arrayBuffer())).toEqual(png);
        expect(Object.fromEntries(answer.headers)).toMatchObject({
            'content-type': 'image/png', 'content-length': String(png.length), 'cache-control': 'private, no-cache', 'x-content-type-options': 'nosniff',
            'content-disposition': `inline; filename="___ _1_.png"; filename*=UTF-8''${encodeURIComponent('รูป "1".png')}`,
        });

        const etag = answer.headers.get('etag');
        expect((await server.fetch(`/files/${saved.key}`, { headers: { 'If-None-Match': etag } })).status).toBe(304);
        const part = await server.fetch(`/files/${saved.key}`, { headers: { Range: 'bytes=1-3' } });
        expect([part.status, await part.text(), part.headers.get('content-range')]).toEqual([206, 'PNG', `bytes 1-3/${png.length}`]);
        const beyond = await server.fetch(`/files/${saved.key}`, { headers: { Range: 'bytes=900-901' } });
        expect([beyond.status, beyond.headers.get('content-range')]).toEqual([416, `bytes */${png.length}`]);
        const head = await server.fetch(`/files/${saved.key}`, { method: 'HEAD' });
        expect([head.status, head.headers.get('content-length')]).toEqual([200, String(png.length)]);
    });

    test('takes bytes, keys of your own and empty files, and deletes', async () => {
        const files = await create();
        const key = 'reports/2027/รายงาน (1).txt';
        expect(await files.save(Buffer.from('first'), { key })).toEqual({ key, size: 5, type: 'text/plain; charset=utf-8' });
        await files.save(Buffer.from('second'), { key });
        expect(await readAll(await files.read(key))).toBe('second');
        await files.save(Buffer.alloc(0), { key: 'empty' });
        expect(await readAll(await files.read('empty'))).toBe('');

        await files.remove(key);
        await files.remove(key);
        await expect(files.read(key)).rejects.toMatchObject({ status: 404 });
    });

    test('a file that is not there gives 404, without headers of a file', async () => {
        const files = await create();
        const app = rapidfyJs();
        app.get('/file', (req, res) => files.send(res, 'missing.png'));
        const answer = await (await start(app)).fetch('/file');
        expect([answer.status, answer.headers.get('content-type'), answer.headers.get('content-disposition')]).toEqual([404, 'application/json; charset=utf-8', null]);
    });

    test('never shows a page or a script from a user', async () => {
        const files = await create();
        const app = rapidfyJs();
        app.get('/file', (req, res) => files.send(res, 'file', { type: req.query.type, filename: 'a.html', inline: true }));
        const server = await start(app);
        await files.save(Buffer.from('<script>alert(1)</script>'), { key: 'file' });
        for (const type of ['text/html', 'image/svg+xml', 'application/xhtml+xml', 'text/javascript', 'Text/HTML;charset=x', 'text/xml']) {
            const answer = await server.fetch(`/file?type=${encodeURIComponent(type)}`);
            expect([type, answer.headers.get('content-disposition')]).toEqual([type, expect.stringMatching(/^attachment;/)]);
        }
        expect((await server.fetch('/file?type=text/plain')).headers.get('content-disposition')).toMatch(/^inline;/);
    });

    test('refuses keys that could leave the folder, and other mistakes', async () => {
        const files = await create();
        for (const key of ['../a', 'a/../../b', '/a', 'a//b', 'a/', '', '.env', 'a/.b', 'a\\b', 'C:a', 'a\0', 'a.', 'x'.repeat(1025), undefined, ['a'], '\ud800']) {
            await expect(files.read(key)).rejects.toMatchObject({ status: 400 });
            await expect(files.remove(key)).rejects.toMatchObject({ status: 400 });
            await expect(files.link(key)).rejects.toMatchObject({ status: 400 });
        }
        await expect(files.save(Buffer.from('a'), { key: '../a' })).rejects.toMatchObject({ status: 400 });
        for (const file of [undefined, 'text', {}, [{ tempFilePath: 'a' }]]) await expect(files.save(file)).rejects.toThrow('save() needs a file');
    });
});

test.each(['image/png;,text/html', 'image/png, text/html', 'text/html\r\nA: b', 'image', ''])('a type that is not one type is a download of bytes: %j', (type) => {
    const shown = describeFile('file', { type, inline: true });
    expect(shown).toEqual({ type: 'application/octet-stream', disposition: 'attachment' });
    expect(readSource(Buffer.from('a'), { type: type || 'x' }).type).toBe('application/octet-stream');
});

test('types with parameters stay as they are', () => {
    for (const type of ['image/svg+xml', 'text/plain; charset=utf-8', 'video/mp4; codecs="avc1.42E01E"', 'application/vnd.ms-excel']) {
        expect(readSource(Buffer.from('a'), { type }).type).toBe(type);
    }
});

describe('diskFiles', () => {
    test('has no links, and leaves no half files behind', async () => {
        const files = rapidfyJs.diskFiles(folder);
        expect(await files.link('a.txt')).toBeNull();
        await expect(files.save({ tempFilePath: path.join(folder, 'missing'), filename: 'a.txt' })).rejects.toThrow('ENOENT');
        expect(fs.readdirSync(folder)).toEqual([]);
        expect(() => rapidfyJs.diskFiles()).toThrow('needs a folder');
    });
});

describe('s3Files', () => {
    const quiet = { bucket: 'photos', credentials };

    test('signs like the examples of AWS', () => {
        // https://docs.aws.amazon.com/AmazonS3/latest/API/sig-v4-header-based-auth.html and sigv4-query-string-auth.html
        const signer = createSigner({ region: 'us-east-1' });
        const common = { host: 'examplebucket.s3.amazonaws.com', credentials, date: new Date('2013-05-24T00:00:00Z') };
        const signature = (request) => signer.signHeaders({ ...common, ...request }).authorization.split('Signature=')[1];
        expect(signature({ method: 'GET', path: '/test.txt', headers: { range: 'bytes=0-9' }, payloadHash: sha256('') }))
            .toBe('f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41');
        expect(signature({
            method: 'PUT', path: '/test%24file.text', payloadHash: sha256('Welcome to Amazon S3.'),
            headers: { date: 'Fri, 24 May 2013 00:00:00 GMT', 'x-amz-storage-class': 'REDUCED_REDUNDANCY' },
        })).toBe('98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd');
        expect(signer.signQuery({ ...common, method: 'GET', path: '/test.txt', expiresIn: 86400 }))
            .toMatch(/X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404$/);
    });

    test('finds the address of the bucket', async () => {
        const address = async (options) => (await rapidfyJs.s3Files({ ...quiet, ...options }).link('a b.txt')).split('?')[0];
        expect(await address({ region: 'eu-central-1' })).toBe('https://photos.s3.eu-central-1.amazonaws.com/a%20b.txt');
        expect(await address({ region: 'eu-central-1', bucket: 'my.photos' })).toBe('https://s3.eu-central-1.amazonaws.com/my.photos/a%20b.txt');
        for (const endpoint of ['https://1.r2.cloudflarestorage.com', 'https://1.r2.cloudflarestorage.com/photos', 'https://1.r2.cloudflarestorage.com/']) {
            expect(await address({ endpoint })).toBe('https://1.r2.cloudflarestorage.com/photos/a%20b.txt');
        }
        expect(await address({ endpoint: 'https://a.com:9000/storage/s3' })).toBe('https://a.com:9000/storage/s3/photos/a%20b.txt');
        expect(await address({ endpoint: 'https://a.com', pathStyle: false })).toBe('https://photos.a.com/a%20b.txt');
    });

    test('links say how long they work, and what the file is', async () => {
        const files = rapidfyJs.s3Files({ ...quiet, endpoint: 'https://1.r2.cloudflarestorage.com', credentials: async () => ({ ...credentials, sessionToken: 'a/b' }) });
        const { searchParams } = new URL(await files.link('a.png', { expiresIn: '1h', filename: 'b.png', inline: true }));
        expect(Object.fromEntries(searchParams)).toMatchObject({
            'X-Amz-Expires': '3600', 'X-Amz-Credential': expect.stringMatching(/\/auto\/s3\/aws4_request$/), 'X-Amz-Security-Token': 'a/b',
            'response-content-type': 'image/png', 'response-content-disposition': expect.stringMatching(/^inline; filename="b.png"/),
        });
        expect(new URL(await files.link('a.html', { inline: true })).searchParams.get('response-content-disposition')).toBe('attachment');
        await expect(files.link('a', { expiresIn: '8d' })).rejects.toThrow('7 days');
    });

    test('tries again when the service is busy or the connection breaks', async () => {
        const bucket = await startBucket((req, res, count) => {
            if (count === 1) res.writeHead(503).end('<Error><Code>SlowDown</Code></Error>');
            if (count === 2) req.socket.destroy();
            return count <= 2;
        });
        const source = path.join(folder, 'a');
        fs.writeFileSync(source, 'x'.repeat(5_000_000));
        const opened = jest.spyOn(fs, 'createReadStream');
        await bucket.files.save({ tempFilePath: source, filename: 'a.txt', mimetype: 'text/plain' }, { key: 'a.txt' });
        // Windows cannot delete the folder of a file that is still open.
        expect(opened.mock.results.map(({ value }) => value.closed)).toEqual([true, true, true, true]);
        expect(bucket.requests).toHaveLength(3);
        expect(bucket.objects.get('/photos/a.txt').content).toHaveLength(5_000_000);
        expect(bucket.objects.get('/photos/a.txt').headers).toMatchObject({ 'content-type': 'text/plain', 'content-disposition': expect.stringMatching(/^attachment; filename="a.txt"/) });
    });

    test('gives 503 when the service stays away, and does not wait forever', async () => {
        const { endpoint, requests } = await startBucket(() => true); // Never answers.
        const files = rapidfyJs.s3Files({ ...quiet, endpoint, timeout: 50 });
        await expect(files.read('a')).rejects.toMatchObject({ status: 503, expose: false, cause: { message: expect.stringContaining('within 50 ms') } });
        expect(requests).toHaveLength(3);
    });

    test('wrong settings are an error for the log, and not for the client', async () => {
        const log = jest.spyOn(console, 'error').mockImplementation(() => {});
        const { files } = await startBucket((req, res) => {
            const code = req.url.includes('denied') ? 'AccessDenied' : 'NoSuchBucket';
            res.writeHead(code === 'AccessDenied' ? 403 : 404).end(`<Error><Code>${code}</Code><Message>Details</Message></Error>`);
            return true;
        });
        const app = rapidfyJs();
        app.get('/:key', (req, res) => files.send(res, req.params.key));
        const server = await start(app);
        expect((await server.fetch('/denied')).status).toBe(500);
        expect((await server.fetch('/other')).status).toBe(500); // Not 404: the bucket is missing, and not the file.
        expect(log.mock.calls.map((call) => call[3].message)).toEqual([
            'The file storage answered 403 AccessDenied: Details', 'The file storage answered 404 NoSuchBucket: Details',
        ]);
        // An early refusal of a large file does not hide the reason.
        await expect(files.save(Buffer.alloc(5_000_000), { key: 'denied' })).rejects.toThrow('AccessDenied');
    });

    test('If-Range gives the part, or the whole file if it has changed', async () => {
        const { files } = await startBucket();
        await files.save(Buffer.from('0123456789'), { key: 'a' });
        const app = rapidfyJs();
        app.get('/a', (req, res) => files.send(res, 'a'));
        const server = await start(app);
        const etag = (await server.fetch('/a')).headers.get('etag');
        const get = async (ifRange) => {
            const answer = await server.fetch('/a', { headers: { Range: 'bytes=2-3', 'If-Range': ifRange } });
            return [answer.status, await answer.text()];
        };
        expect(await get(etag)).toEqual([206, '23']);
        expect(await get('"old"')).toEqual([200, '0123456789']);
        expect((await server.fetch('/a', { headers: { 'If-None-Match': `W/${etag}` } })).status).toBe(304);
    });

    test('a download that breaks off is not taken for a complete one', async () => {
        const { files } = await startBucket((req, res) => {
            res.writeHead(200, { 'Content-Length': 100 }).write('half');
            setTimeout(() => res.destroy(), 20);
            return true;
        });
        const app = rapidfyJs();
        app.get('/a', (req, res) => files.send(res, 'a'));
        const answer = await (await start(app)).fetch('/a');
        await expect(answer.text()).rejects.toThrow();
    });

    test('says what is missing', () => {
        expect(() => rapidfyJs.s3Files()).toThrow("'bucket'");
        expect(() => rapidfyJs.s3Files({ bucket: 'a', credentials })).toThrow("'region'");
        expect(() => rapidfyJs.s3Files({ bucket: 'a', region: 'a' })).toThrow("'credentials'");
        expect(() => rapidfyJs.s3Files({ ...quiet, endpoint: 'a.com' })).toThrow("'endpoint'");
        expect(() => rapidfyJs.s3Files({ ...quiet, region: 'a', timeout: '1s' })).toThrow("'timeout'");
    });
});
