'use strict';

const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const rapidfyJs = require('..');
const { start, stopAll, until } = require('./helpers');

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'rapidfy-'));
fs.mkdirSync(path.join(folder, 'public/sub'), { recursive: true });
fs.writeFileSync(path.join(folder, 'secret.txt'), 'secret');
fs.writeFileSync(path.join(folder, 'public/index.html'), '<h1>home</h1>');
fs.writeFileSync(path.join(folder, 'public/sub/index.html'), 'sub');
fs.writeFileSync(path.join(folder, 'public/.env'), 'KEY=1');
fs.writeFileSync(path.join(folder, 'public/data.txt'), '0123456789');
fs.writeFileSync(path.join(folder, 'public/big.txt'), 'ข้อความ '.repeat(20000));

afterEach(stopAll);
afterAll(() => fs.rmSync(folder, { recursive: true, force: true }));
const create = (options) => rapidfyJs({ logErrors: false, ...options });

describe('request', () => {
    test('query, cookies, authorization and address', async () => {
        const app = create({ trustProxy: 1 });
        app.get('/', (req, res) => res.json({
            query: req.query, cookies: req.cookies, basic: req.basicAuth(), bearer: req.bearerToken(), ip: req.ip, secure: req.secure,
        }));
        const { json } = await start(app);
        const { body } = await json('/?a=1&b=2&b=3&c[]=4&__proto__=x', {
            headers: {
                cookie: 'x=%E0%B8%81; y="q"', authorization: `Basic ${Buffer.from('kim:a:b').toString('base64')}`,
                'x-forwarded-for': '6.6.6.6, 9.9.9.9', 'x-forwarded-proto': 'https',
            },
        });
        expect(body).toEqual({
            query: { a: '1', b: ['2', '3'], c: ['4'] }, cookies: { x: 'ก', y: 'q' }, basic: { username: 'kim', password: 'a:b' }, bearer: null, ip: '9.9.9.9', secure: true,
        });
    });

    test('forwarded headers are ignored unless a proxy is trusted', async () => {
        const app = create();
        app.get('/', (req, res) => res.json(req.ip));
        const { json } = await start(app);
        expect((await json('/', { headers: { 'x-forwarded-for': '6.6.6.6' } })).body).toBe('127.0.0.1');
    });
});

describe('response', () => {
    test('send() picks the content type', async () => {
        const app = create();
        app.get('/html', (req, res) => res.send('ก'));
        app.get('/object', (req, res) => res.send({ a: 1 }));
        app.get('/buffer', (req, res) => res.send(Buffer.from([1, 2])));
        app.get('/stream', (req, res) => res.type('txt').send(fs.createReadStream(path.join(folder, 'public/data.txt'))));
        app.get('/bad-stream', (req, res) => res.send(fs.createReadStream('/does/not/exist')));
        app.get('/redirect', (req, res) => res.redirect('/ก?a=%20', 301));
        const { fetch: request } = await start(app);
        const type = async (url) => (await request(url)).headers.get('content-type');
        expect(await type('/html')).toBe('text/html; charset=utf-8');
        expect(await type('/object')).toBe('application/json; charset=utf-8');
        expect(await type('/buffer')).toBe('application/octet-stream');
        expect(await (await request('/stream')).text()).toBe('0123456789');
        expect((await request('/bad-stream')).status).toBe(500);
        const redirect = await request('/redirect');
        expect([redirect.status, redirect.headers.get('location')]).toEqual([301, '/%E0%B8%81?a=%20']);
    });

    test('signed cookies survive a round trip and reject changes', async () => {
        const app = create({ cookieSecret: 's3cret' });
        app.get('/set', (req, res) => res.cookie('id', 'a.b=ก', { signed: true, maxAge: 60 }).cookie('plain', '1').json(null));
        app.get('/read', (req, res) => res.json(req.signedCookies));
        const { fetch: request, json } = await start(app);
        const cookies = (await request('/set')).headers.getSetCookie();
        expect(cookies[0]).toMatch(/; Path=\/; Max-Age=60; HttpOnly; SameSite=Lax$/);
        expect(cookies).toHaveLength(2);
        const [cookie] = cookies[0].split(';');
        expect((await json('/read', { headers: { cookie } })).body).toEqual({ id: 'a.b=ก' });
        expect((await json('/read', { headers: { cookie: cookie.replace('a.b', 'a.c') } })).body).toEqual({});
        expect((await json('/read', { headers: { cookie: cookie.replace('id=', 'other=') } })).body).toEqual({});
    });

    test('etag answers 304 when nothing changed', async () => {
        const app = create({ etag: true });
        app.get('/', (req, res) => res.json({ a: 1 }));
        const { fetch: request } = await start(app);
        const etag = (await request('/')).headers.get('etag');
        expect((await request('/', { headers: { 'if-none-match': etag } })).status).toBe(304);
        expect((await request('/', { headers: { 'if-none-match': '"other"' } })).status).toBe(200);
    });

    test('server-sent events', async () => {
        const app = create();
        app.get('/', (req, res) => {
            const stream = res.sse();
            stream.send({ n: 1 }, { event: 'tick\ndata: fake', id: 1 });
            stream.send('two\nlines');
            stream.close();
        });
        const { fetch: request } = await start(app);
        expect(await (await request('/')).text()).toBe('event: tickdata: fake\nid: 1\ndata: {"n":1}\n\ndata: two\ndata: lines\n\n');
    });
});

test('an error keeps the connection open, unless a body is still arriving', async () => {
    const app = create();
    app.all('/', () => { throw new rapidfyJs.HttpError(403); });
    const { fetch: request, raw } = await start(app);
    expect((await request('/')).headers.get('connection')).toBe('keep-alive');
    expect((await request('/none')).headers.get('connection')).toBe('keep-alive');
    expect(await raw('POST / HTTP/1.1\r\nHost: a\r\nContent-Length: 9\r\n\r\nhalf')).toMatch(/^HTTP\/1.1 403[^]*\r\nConnection: close\r\n/);
});

describe('files', () => {
    async function files() {
        const app = create();
        app.use('/assets', rapidfyJs.static(path.join(folder, 'public')));
        app.get('/file/:name', (req, res) => res.sendFile(req.params.name, { root: path.join(folder, 'public') }));
        app.get('/download', (req, res) => res.download(path.join(folder, 'public/data.txt'), 'รายงาน "1".txt'));
        app.get('/missing', (req, res) => res.sendFile(path.join(folder, 'nope')));
        return start(app);
    }

    test('static serves files, indexes and redirects folders', async () => {
        const { fetch: request } = await files();
        expect(await (await request('/assets/')).text()).toBe('<h1>home</h1>');
        expect((await request('/assets/data.txt')).headers.get('content-type')).toBe('text/plain; charset=utf-8');
        const redirect = await request('/assets/sub?x=1');
        expect([redirect.status, redirect.headers.get('location')]).toEqual([301, '/assets/sub/?x=1']);
        expect((await request('/assets/nope.txt')).status).toBe(404);
        expect((await request('/assets/.env')).status).toBe(404);
    });

    test('small files, large files and parts of both arrive complete', async () => {
        const root = path.join(folder, 'sizes');
        fs.mkdirSync(root, { recursive: true });
        const app = create();
        app.get('/zip/:name', rapidfyJs.compress(), (req, res) => res.sendFile(req.params.name, { root }));
        app.use(rapidfyJs.static(root));
        const { fetch: request } = await start(app);
        for (const size of [0, 1, 65535, 65536, 65537, 200000]) {
            const bytes = Buffer.alloc(size, 'abcdefg');
            fs.writeFileSync(path.join(root, `${size}.txt`), bytes);
            const read = async (url, options) => {
                const response = await request(url, options);
                return [response.status, response.headers.get('content-length'), Buffer.from(await response.arrayBuffer())];
            };
            expect(await read(`/${size}.txt`)).toEqual([200, String(size), bytes]);
            expect(await read(`/${size}.txt`, { method: 'HEAD' })).toEqual([200, String(size), Buffer.alloc(0)]);
            expect((await read(`/zip/${size}.txt`))[2]).toEqual(bytes);
            if (size > 10) {
                const range = `bytes=3-${size - 3}`;
                expect(await read(`/${size}.txt`, { headers: { range } })).toEqual([206, String(size - 5), bytes.subarray(3, size - 2)]);
            }
        }
    });

    test('a folder with a dot in its name still has an index and a redirect', async () => {
        const root = path.join(folder, 'versions');
        fs.mkdirSync(path.join(root, 'v1.2'), { recursive: true });
        fs.writeFileSync(path.join(root, 'v1.2', 'index.html'), 'docs');
        const app = create();
        app.use(rapidfyJs.static(root));
        const { fetch: request } = await start(app);
        expect((await request('/v1.2')).headers.get('location')).toBe('/v1.2/');
        expect(await (await request('/v1.2/')).text()).toBe('docs');
        expect((await request('/v1.3')).status).toBe(404);

        const denied = Object.assign(new Error('denied'), { code: 'EACCES' });
        jest.spyOn(fs.promises, 'open').mockRejectedValueOnce(denied);
        expect((await request('/v1.2')).status).toBe(301);
        jest.restoreAllMocks();
    });

    test('a file has one address on every system', async () => {
        const root = path.join(folder, 'spelling');
        fs.mkdirSync(path.join(root, 'Pictures'), { recursive: true });
        fs.writeFileSync(path.join(root, 'Pictures/Café.txt'), 'found');
        fs.writeFileSync(path.join(root, 'Pictures/index.html'), 'index');
        const linked = path.join(folder, 'spelling-link');
        fs.symlinkSync(root, linked, 'junction');
        fs.symlinkSync(path.join(root, 'Pictures'), path.join(root, 'Linked'), 'junction');
        for (const base of [root, linked]) {
            const app = create();
            app.get('/file/:name', (req, res) => res.sendFile(`Pictures/${req.params.name}`, { root: base }));
            app.use(rapidfyJs.static(base));
            const { fetch: request } = await start(app);
            const status = async (url) => (await request(url)).status;
            for (const url of ['/Pictures/Café.txt', '/Linked/Café.txt', '/Pictures/', '/Linked/', '/file/Café.txt']) expect([url, await status(url)]).toEqual([url, 200]);
            for (const url of ['/Pictures/café.txt', '/pictures/Café.txt', '/linked/Café.txt', '/pictures', '/pictures/', '/file/café.txt',
                '/Pictures/Café.txt.', '/Pictures/Café.txt%20', '/Pictures/Café.txt::$DATA', '/Pictures./Café.txt']) {
                expect([url, await status(url)]).toEqual([url, 404]);
            }
        }
    });

    test('a file that shrinks while it is read gives an error, not half an answer', async () => {
        const { json } = await files();
        const { open } = fs.promises;
        let isClosed = false;
        jest.spyOn(fs.promises, 'open').mockImplementationOnce(async (...args) => {
            const handle = await open(...args);
            handle.on('close', () => { isClosed = true; });
            handle.read = async () => ({ bytesRead: 0 });
            return handle;
        });
        expect((await json('/assets/data.txt')).body.code).toBe(500);
        expect(isClosed).toBe(true);
        jest.restoreAllMocks();
    });

    test('a request that waits behind another one ends with the connection', async () => {
        const root = path.join(folder, 'waiting');
        fs.mkdirSync(root, { recursive: true });
        fs.writeFileSync(path.join(root, 'large.bin'), Buffer.alloc(300000));
        const app = create();
        const { open } = fs.promises;
        const handles = [];
        jest.spyOn(fs.promises, 'open').mockImplementation(async (...args) => {
            const handle = await open(...args);
            handles.push(handle);
            return handle;
        });
        app.get('/slow', () => {});
        app.use(rapidfyJs.static(root));
        const { port } = await start(app);
        const socket = net.connect(port, '127.0.0.1');
        socket.write('GET /slow HTTP/1.1\r\nHost: a\r\n\r\nGET /large.bin HTTP/1.1\r\nHost: a\r\n\r\n');
        await until(() => handles.length === 1);
        expect(handles[0].fd).toBeGreaterThan(0);
        socket.destroy();
        await until(() => handles[0].fd === -1);
        jest.restoreAllMocks();
    });

    test('nothing outside the folder can be read', async () => {
        const { raw } = await files();
        for (const target of ['/assets/../secret.txt', '/assets/..%2fsecret.txt', '/assets/%2e%2e/secret.txt', '/assets/..%5csecret.txt', '/file/..%2fsecret.txt', '/file/%2e%2e%2fsecret.txt', '/file/x%00.txt']) {
            const answer = await raw(`GET ${target} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`);
            expect([target, /^HTTP\/1.1 40[034]/.test(answer), answer.includes('\r\n\r\nsecret')]).toEqual([target, true, false]);
        }
    });

    test('ranges and conditional requests', async () => {
        const { fetch: request } = await files();
        const part = async (range) => {
            const response = await request('/assets/data.txt', { headers: { range } });
            return [response.status, response.headers.get('content-range'), response.status === 206 ? await response.text() : ''];
        };
        expect(await part('bytes=2-4')).toEqual([206, 'bytes 2-4/10', '234']);
        expect(await part('bytes=-3')).toEqual([206, 'bytes 7-9/10', '789']);
        expect(await part('bytes=8-99')).toEqual([206, 'bytes 8-9/10', '89']);
        expect(await part('bytes=50-')).toEqual([416, 'bytes */10', '']);
        const etag = (await request('/assets/data.txt')).headers.get('etag');
        expect((await request('/assets/data.txt', { headers: { 'if-none-match': etag } })).status).toBe(304);
    });

    test('downloads keep non-ASCII names; missing files are 404', async () => {
        const { fetch: request, json } = await files();
        const header = (await request('/download')).headers.get('content-disposition');
        expect(header).toBe(`attachment; filename="______ _1_.txt"; filename*=UTF-8''${encodeURIComponent('รายงาน "1".txt')}`);
        expect((await json('/missing')).body.code).toBe(404);
    });
});

describe('body parsers', () => {
    async function echo(...middleware) {
        const app = create();
        app.use(middleware);
        app.post('/', (req, res) => res.json({ body: req.body, files: req.files }));
        return start(app);
    }

    test('json, forms and xml', async () => {
        const { post } = await echo(rapidfyJs.json(), rapidfyJs.urlencoded(), rapidfyJs.xml());
        const body = async (...args) => (await (await post('/', ...args)).json()).body;
        expect(await body({ ก: 1 })).toEqual({ ก: 1 });
        expect(await body('{"a":1}', { 'content-type': 'application/vnd.api+json; charset=utf-8' })).toEqual({ a: 1 });
        expect(await body('a=1&b=2&b=3', { 'content-type': 'application/x-www-form-urlencoded' })).toEqual({ a: '1', b: ['2', '3'] });
        expect(await body('<o><n>A &amp; B</n><q>2</q></o>', { 'content-type': 'text/xml' })).toEqual({ o: { n: 'A & B', q: 2 } });
    });

    test('a character split across packets is not damaged', async () => {
        const app = create();
        app.use(rapidfyJs.json());
        app.post('/', (req, res) => res.json(req.body));
        const { port } = await start(app);
        const bytes = Buffer.from('{"a":"ก"}');
        const answer = await new Promise((resolve) => {
            const request = require('http').request({ port, method: 'POST', headers: { 'content-type': 'application/json', 'content-length': bytes.length } }, (response) => {
                response.setEncoding('utf8');
                response.on('data', resolve);
            });
            request.write(bytes.subarray(0, 7));
            setTimeout(() => request.end(bytes.subarray(7)), 30);
        });
        expect(answer).toBe('{"a":"ก"}');
    });

    test('broken, oversized and hostile bodies are rejected', async () => {
        const { post } = await echo(rapidfyJs.json({ limit: '1kb' }), rapidfyJs.xml());
        const json = { 'content-type': 'application/json' };
        const xml = { 'content-type': 'application/xml' };
        expect((await post('/', '{', json)).status).toBe(400);
        expect((await post('/', `"${'x'.repeat(2000)}"`, json)).status).toBe(413);
        const bomb = require('zlib').gzipSync(Buffer.from(`"${'x'.repeat(100000)}"`));
        expect((await post('/', bomb, { ...json, 'content-encoding': 'gzip' })).status).toBe(413);
        expect((await post('/', Buffer.from('nope'), { ...json, 'content-encoding': 'gzip' })).status).toBe(400);
        expect((await post('/', '{}', { ...json, 'content-encoding': 'zip' })).status).toBe(415);
        expect((await post('/', '<a>', xml)).status).toBe(400);
        expect((await post('/', '<!DOCTYPE x [<!ENTITY a "b">]><a>&a;</a>', xml)).status).toBe(400);
        const polluted = await (await post('/', '{"__proto__":{"admin":true},"\\u005f_proto__":1,"a":1}', json)).json();
        expect(polluted.body).toEqual({ a: 1 });
    });

    test('uploads get their own file and keep their details', async () => {
        const uploadDir = path.join(folder, 'uploads');
        const { post } = await echo(rapidfyJs.formData({ uploadDir, maxFiles: 3, maxFileSize: 10 }));
        const form = new FormData();
        form.append('title', 'รูป');
        form.append('pic', new Blob(['one'], { type: 'image/png' }), '../../รูป.png');
        form.append('pic', new Blob(['three'], { type: 'image/png' }), 'x.png');
        const { body, files } = await (await post('/', form, {})).json();
        expect(body).toEqual({ title: 'รูป' });
        expect(files.pic.map((file) => [file.filename, file.size, file.mimetype])).toEqual([['รูป.png', 3, 'image/png'], ['x.png', 5, 'image/png']]);
        expect(files.pic.map((file) => fs.readFileSync(file.tempFilePath, 'utf8'))).toEqual(['one', 'three']);
        expect(files.pic.every((file) => path.dirname(file.tempFilePath) === uploadDir)).toBe(true);
    });

    test('refused uploads leave nothing behind', async () => {
        const uploadDir = path.join(folder, 'refused');
        const { post } = await echo(rapidfyJs.formData({ uploadDir, maxFiles: 1, maxFileSize: 10, allowedTypes: ['image/*'] }));
        const send = async (...files) => {
            const form = new FormData();
            files.forEach(([text, type]) => form.append('f', new Blob([text], { type }), 'f'));
            return (await post('/', form, {})).status;
        };
        expect(await send(['x'.repeat(50), 'image/png'])).toBe(413);
        expect(await send(['x', 'image/png'], ['y', 'image/png'])).toBe(413);
        expect(await send(['x', 'text/html'])).toBe(415);
        expect((await post('/', 'junk', { 'content-type': 'multipart/form-data' })).status).toBe(400);
        expect((await post('/', '--b\r\nbroken', { 'content-type': 'multipart/form-data; boundary=b' })).status).toBe(400);
        expect(fs.readdirSync(uploadDir)).toEqual([]);
    });

    test('files are deleted when the request is refused after the upload', async () => {
        const uploadDir = path.join(folder, 'refused-later');
        const app = create();
        app.use(rapidfyJs.formData({ uploadDir }));
        app.post('/schema', { schema: { body: { f: 'required|file|mimes:image/png' } } }, (req, res) => res.json(null));
        app.post('/login', () => { throw new rapidfyJs.HttpError(401); });
        app.post('/ok', (req, res) => res.json(null));
        const { post } = await start(app);
        const send = async (url) => {
            const form = new FormData();
            form.append('f', new Blob(['x'], { type: 'text/plain' }), 'f.txt');
            return (await post(url, form, {})).status;
        };
        expect([await send('/ok'), await send('/schema'), await send('/login')]).toEqual([200, 400, 401]);
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(fs.readdirSync(uploadDir)).toHaveLength(1);
    });

    test('an upload that is cut off is cleaned up', async () => {
        const uploadDir = path.join(folder, 'aborted');
        const app = create();
        app.use(rapidfyJs.formData({ uploadDir }));
        const failed = new Promise((resolve) => app.onError((err) => resolve(err)));
        app.post('/', (req, res) => res.json(null));
        const { port } = await start(app);
        const socket = require('net').connect(port, '127.0.0.1');
        socket.write('POST / HTTP/1.1\r\nHost: x\r\nContent-Type: multipart/form-data; boundary=b\r\nContent-Length: 9999\r\n\r\n'
            + '--b\r\nContent-Disposition: form-data; name="f"; filename="f.png"\r\nContent-Type: image/png\r\n\r\npartial');
        while (!fs.existsSync(uploadDir) || fs.readdirSync(uploadDir).length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
        socket.destroy();
        expect((await failed).status).toBe(400);
        expect(fs.readdirSync(uploadDir)).toEqual([]);
    });

    test('memory storage and automatic clean-up', async () => {
        const app = create();
        const uploadDir = path.join(folder, 'auto');
        app.use('/memory', rapidfyJs.formData({ storage: 'memory' }));
        app.use('/auto', rapidfyJs.formData({ uploadDir, autoCleanup: true }));
        app.post('/memory', (req, res) => res.send(req.files.f.buffer));
        app.post('/auto', (req, res) => res.json(fs.existsSync(req.files.f.tempFilePath)));
        const { base } = await start(app);
        const send = (url) => {
            const form = new FormData();
            form.append('f', new Blob(['data']), 'f.bin');
            return fetch(base + url, { method: 'POST', body: form });
        };
        expect(await (await send('/memory')).text()).toBe('data');
        expect(await (await send('/auto')).json()).toBe(true);
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(fs.readdirSync(uploadDir)).toEqual([]);
    });
});

describe('middleware', () => {
    test('cors', async () => {
        const app = create();
        app.use(rapidfyJs.cors({ origin: ['https://a.example', /\.b\.example$/], credentials: true }));
        app.get('/', (req, res) => res.json(null));
        const { fetch: request } = await start(app);
        const allowed = async (origin) => (await request('/', { headers: { origin } })).headers.get('access-control-allow-origin');
        expect(await allowed('https://a.example')).toBe('https://a.example');
        expect(await allowed('https://x.b.example')).toBe('https://x.b.example');
        expect(await allowed('https://evil.example')).toBe(null);
        const preflight = await request('/', { method: 'OPTIONS', headers: { origin: 'https://a.example', 'access-control-request-method': 'PUT' } });
        expect([preflight.status, preflight.headers.get('access-control-allow-methods'), preflight.headers.get('vary')]).toEqual([204, 'GET,HEAD,PUT,PATCH,POST,DELETE', 'Origin']);
        expect(() => rapidfyJs.cors({ credentials: true })).toThrow('explicit');
    });

    test('rate limit', async () => {
        const app = create();
        app.use(rapidfyJs.rateLimit({ max: 2, windowMs: 80 }));
        app.get('/', (req, res) => res.json(null));
        const { fetch: request } = await start(app);
        const statuses = [];
        for (let i = 0; i < 3; i++) statuses.push((await request('/')).status);
        expect(statuses).toEqual([200, 200, 429]);
        expect((await request('/')).headers.get('retry-after')).toBe('1');
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect((await request('/')).status).toBe(200);
    });

    test('compress shrinks large text and leaves the rest alone', async () => {
        const app = create();
        app.use(rapidfyJs.compress());
        app.use(rapidfyJs.static(path.join(folder, 'public')));
        app.get('/json', (req, res) => res.json({ text: 'ก'.repeat(5000) }));
        app.get('/small', (req, res) => res.json(1));
        app.get('/head', (req, res) => { res.writeHead(201, { 'Content-Type': 'text/plain' }); res.write('a'.repeat(3000)); res.end('b'); });
        const { fetch: request } = await start(app);
        const send = async (url, encoding) => {
            const response = await request(url, { headers: { 'accept-encoding': encoding } });
            return [response.status, response.headers.get('content-encoding'), (await response.text()).length];
        };
        expect(await send('/json', 'gzip, br')).toEqual([200, 'br', 5011]);
        expect(await send('/json', 'gzip')).toEqual([200, 'gzip', 5011]);
        expect(await send('/json', 'gzip;q=0')).toEqual([200, null, 5011]);
        expect(await send('/small', 'br')).toEqual([200, null, 1]);
        expect(await send('/head', 'br')).toEqual([201, 'br', 3001]);
        expect(await send('/big.txt', 'gzip')).toEqual([200, 'gzip', 160000]);
        const head = await request('/big.txt', { method: 'HEAD', headers: { 'accept-encoding': 'gzip' } });
        expect(head.status).toBe(200);
    });

    test('security headers, request ids and logs', async () => {
        const lines = [];
        const app = create();
        app.use(rapidfyJs.requestId({ trustHeader: true }));
        app.use(rapidfyJs.logger({ format: 'json', stream: { write: (line) => lines.push(JSON.parse(line)) }, skip: (req) => req.pathname === '/quiet' }));
        app.use(rapidfyJs.secureHeaders({ 'x-frame-options': 'DENY', 'Content-Security-Policy': false }));
        app.get('/', (req, res) => res.json(1));
        const { fetch: request } = await start(app);
        const { headers } = await request('/', { headers: { 'x-request-id': 'abc' } });
        expect([headers.get('x-frame-options'), headers.get('content-security-policy'), headers.get('x-content-type-options'), headers.get('strict-transport-security')]).toEqual(['DENY', null, 'nosniff', null]);
        expect(headers.get('x-request-id')).toBe('abc');
        await request('/quiet');
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(lines).toHaveLength(1);
        expect(lines[0]).toMatchObject({ id: 'abc', status: 200, url: '/', contentLength: 1 });
    });
});

describe('files behind a login', () => {
    test('repeated slashes count as one, and hidden folders are not found', async () => {
        const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'rapidfy-private-'));
        fs.mkdirSync(path.join(folder, 'private'));
        fs.mkdirSync(path.join(folder, '.git'));
        fs.writeFileSync(path.join(folder, 'private', 'a.txt'), 'secret');
        const app = rapidfyJs({ logErrors: false });
        app.use('/private', () => { throw new rapidfyJs.HttpError(401, 'Login required'); });
        app.use(rapidfyJs.static(folder));
        const { raw } = await start(app);
        const status = async (address) => Number((await raw(`GET ${address} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`)).split(' ')[1]);
        for (const address of ['/private/a.txt', '//private/a.txt', '///private//a.txt', '/./private/a.txt']) expect([address, await status(address)]).toEqual([address, 401]);
        expect(await status('/.git')).toBe(404);
        fs.rmSync(folder, { recursive: true });
    });
});
