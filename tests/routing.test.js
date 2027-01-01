'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const rapidfyJs = require('..');
const { start, stopAll } = require('./helpers');

afterEach(stopAll);
const create = (options) => rapidfyJs({ logErrors: false, ...options });
const say = (text) => (req, res) => res.json({ text, params: req.params });
const get = (path, extra = '') => `GET ${path} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n${extra}\r\n`;

describe('matching', () => {
    test('static, parameter, wildcard and regular expression paths', async () => {
        const app = create();
        app.get('/', say('home'));
        app.get('/users/:id', say('user'));
        app.get('/users/:id/posts/:postId', say('post'));
        app.get('/files/*', say('file'));
        app.get('/year/:year(\\d{4})', say('year'));
        app.get('/list/:page?', say('list'));
        app.get('/:name.json', say('json'));
        app.get('/legacy/(a|b)', say('legacy'));
        app.get(/^\/re-(\w+)$/, say('regexp'));
        const { json } = await start(app);
        const expected = {
            '/': ['home', {}],
            '/users/7': ['user', { id: '7' }],
            '/users/7/': ['user', { id: '7' }],
            '/users/7/posts/9?x=1': ['post', { id: '7', postId: '9' }],
            '/files/a/b.txt': ['file', { '*': 'a/b.txt' }],
            '/year/2025': ['year', { year: '2025' }],
            '/list': ['list', {}],
            '/list/3': ['list', { page: '3' }],
            '/data.json': ['json', { name: 'data' }],
            '/legacy/b': ['legacy', {}],
            '/re-x1': ['regexp', { 0: 'x1' }],
        };
        for (const [path, [text, params]] of Object.entries(expected)) {
            expect([path, (await json(path)).body]).toEqual([path, { text, params }]);
        }
        expect((await json('/year/20')).status).toBe(404);
        expect((await json('/legacy/c')).status).toBe(404);
        expect((await json('/users//posts/1')).status).toBe(404);
    });

    test('parameters are decoded, and broken escapes are a client error', async () => {
        const app = create();
        app.get('/u/:name', say('u'));
        app.get('/สวัสดี', say('thai'));
        const { json } = await start(app);
        expect((await json('/u/a%20b%2Fc')).body.params).toEqual({ name: 'a b/c' });
        expect((await json(encodeURI('/สวัสดี'))).body.text).toBe('thai');
        expect((await json('/u/%E0%A4%A')).status).toBe(400);
    });

    test('the first registered route wins, and next() hands over to the following one', async () => {
        const app = create();
        app.get('/a/:id', (req, res, next) => (req.params.id === 'x' ? next() : res.json('param')));
        app.get('/a/x', say('exact'));
        app.get('/b', (req, res, next) => next('route'), say('skipped'));
        app.get('/b', say('second'));
        app.get('/end', (req, res, next) => next());
        const { json } = await start(app);
        expect((await json('/a/1')).body).toBe('param');
        expect((await json('/a/x')).body).toEqual({ text: 'exact', params: {} });
        expect((await json('/b')).body.text).toBe('second');
        expect((await json('/end')).status).toBe(404);
    });

    test('HEAD, OPTIONS and unsupported methods', async () => {
        const app = create();
        app.get('/x', say('x'));
        app.post('/x', say('x'));
        const { fetch: request } = await start(app);
        const head = await request('/x', { method: 'HEAD' });
        expect([head.status, await head.text()]).toEqual([200, '']);
        const wrong = await request('/x', { method: 'DELETE' });
        expect([wrong.status, wrong.headers.get('allow')]).toEqual([405, 'GET, POST, HEAD, OPTIONS']);
        expect((await request('/x', { method: 'OPTIONS' })).status).toBe(204);
    });

    test('odd request targets cannot crash the server', async () => {
        const app = create();
        app.get('/ok', say('ok'));
        const { raw } = await start(app);
        expect(await raw(get('//'))).toMatch(/^HTTP\/1.1 404/);
        expect(await raw(get('//evil.example/ok'))).toMatch(/^HTTP\/1.1 404/);
        expect(await raw(get('http://['))).toMatch(/^HTTP\/1.1 400/);
        expect(await raw(get('/ok').replace('Host: x', 'Host: a b:c'))).toMatch(/^HTTP\/1.1 200/);
        expect(await raw(get('/no/../ok'))).toMatch(/^HTTP\/1.1 200/);
        expect(await raw(get('http://x/ok'))).toMatch(/^HTTP\/1.1 200/);
        expect(await raw(get('*').replace('GET', 'OPTIONS'))).toMatch(/^HTTP\/1.1 404/);
    });
});

describe('middleware', () => {
    test('path middleware runs below its path only, whatever the encoding', async () => {
        const app = create();
        app.get('/admin/panel', say('panel'));
        app.get('/administrator', say('open'));
        app.use('/admin', (req, res) => res.status(401).json('denied'));
        const { raw } = await start(app);
        for (const path of ['/admin/panel', '/admin', '/%61dmin/panel', '/x/../admin/panel', '/admin/./panel', '/admin/panel/', '/admin/unknown']) {
            expect([path, (await raw(get(path))).slice(9, 12)]).toEqual([path, '401']);
        }
        expect(await raw(get('/administrator'))).toMatch(/ 200 /);
    });

    test('router middleware guards every route of that router and nothing else', async () => {
        const app = create();
        const secret = rapidfyJs.Router({ prefix: '/api' });
        secret.get('/before', say('before'));
        secret.use((req, res, next) => (req.bearerToken() ? next() : res.status(401).json('denied')));
        secret.get('/after', say('after'));
        app.use(secret);
        app.get('/api/public', say('public'));
        const { json } = await start(app);
        expect((await json('/api/before')).status).toBe(401);
        expect((await json('/api/after')).status).toBe(401);
        expect((await json('/api/public')).status).toBe(200);
        expect((await json('/api/after', { headers: { authorization: 'Bearer t' } })).body.text).toBe('after');
    });

    test('guards in front of a mounted router, nesting, group() and route()', async () => {
        const app = create();
        const trail = (name) => (req, res, next) => { (req.trail ||= []).push(name); next(); };
        const show = (req, res) => res.json(req.trail);
        const inner = rapidfyJs.Router({ prefix: '/inner' });
        const outer = rapidfyJs.Router();
        app.use('/outer', trail('guard'), outer);
        outer.use('/v1', inner);
        outer.use(trail('outer'));
        inner.use('/deep', trail('deep'));
        inner.get('/deep/x', show); // Added after mounting on purpose.
        inner.get('/y', show);
        app.group('/g', trail('group'), (group) => group.route('/z').get(show).post(show));
        const { json, post } = await start(app);
        expect((await json('/outer/v1/inner/deep/x')).body).toEqual(['guard', 'outer', 'deep']);
        expect((await json('/outer/v1/inner/y')).body).toEqual(['guard', 'outer']);
        expect((await json('/g/z')).body).toEqual(['group']);
        expect((await post('/g/z', {})).status).toBe(200);
    });

    test('routes can be added while the server runs', async () => {
        const app = create();
        const { json } = await start(app);
        expect((await json('/late')).status).toBe(404);
        app.get('/late', say('late'));
        expect((await json('/late')).status).toBe(200);
    });

    test('mistakes are reported at registration', () => {
        const app = create();
        expect(() => app.get('/x')).toThrow('GET /x needs at least one handler');
        expect(() => app.get('/x', undefined)).toThrow('received undefined');
        expect(() => app.use()).toThrow();
        expect(() => app.post('/x', { schema: { body: { a: 'requird' } } }, say(''))).toThrow("POST /x: Unknown validation rule 'requird'");
        expect(() => rapidfyJs({ trustproxy: true })).toThrow("Unknown application option 'trustproxy'");
        const router = rapidfyJs.Router();
        router.use(router);
        app.use(router);
        expect(() => app.routes()).toThrow('mounted on itself');
    });
});

describe('errors', () => {
    test('thrown, rejected and passed errors end in the standard format', async () => {
        const app = create();
        app.get('/throw', () => { throw new rapidfyJs.HttpError(418, 'teapot', { details: { a: 1 } }); });
        app.get('/reject', async () => { throw new Error('boom'); });
        app.get('/next', (req, res, next) => next('text'));
        app.get('/empty', () => Promise.reject());
        app.get('/after-next', async (req, res, next) => { next(); throw new Error('late'); }, () => {});
        const { json } = await start(app);
        expect((await json('/throw')).body).toEqual({ status: 'error', code: 418, message: 'teapot', data: null, metadata: null, errors: { a: 1 } });
        expect((await json('/reject')).body).toMatchObject({ code: 500, message: 'boom' });
        expect((await json('/next')).body.message).toBe('text');
        expect((await json('/empty')).status).toBe(500);
        expect((await json('/after-next')).body.message).toBe('late');
    });

    test('production hides the message of server errors', async () => {
        const before = process.env.NODE_ENV;
        process.env.NODE_ENV = 'production';
        try {
            const app = create();
            app.get('/', () => { throw new Error('password=123'); });
            const { json } = await start(app);
            expect((await json('/')).body.message).toBe('Internal Server Error');
        } finally {
            process.env.NODE_ENV = before;
        }
    });

    test('error middleware, onError and onNotFound', async () => {
        const app = create();
        const router = rapidfyJs.Router({ prefix: '/r' });
        router.get('/a', () => { throw new Error('a'); });
        router.get('/b', () => { throw new Error('b'); });
        router.use((err, req, res, next) => (err.message === 'a' ? res.json('router') : next(err)));
        app.use(router);
        app.onError((err, req, res) => res.status(500).json(`app ${err.message}`));
        app.onNotFound((req, res) => res.status(404).json('nothing here'));
        const { json } = await start(app);
        expect((await json('/r/a')).body).toBe('router');
        expect((await json('/r/b')).body).toBe('app b');
        expect((await json('/zzz')).body).toBe('nothing here');
    });

    test('a failure after the headers closes the connection instead of hanging', async () => {
        const app = create();
        app.get('/', (req, res) => { res.write('part'); throw new Error('late'); });
        const { fetch: request } = await start(app);
        await expect(request('/').then((response) => response.text())).rejects.toThrow();
    });

    test('the development page shows the source and escapes everything', async () => {
        const app = create({ devErrors: true });
        app.get('/', () => { throw new Error('<img src=x>'); });
        const { fetch: request, json } = await start(app);
        const page = await (await request('/?q=<b>', { headers: { accept: 'text/html' } })).text();
        expect(page).toContain('routing.test.js');
        expect(page).not.toContain('<img');
        expect((await json('/')).body.code).toBe(500);
    });
});

test('the development page shows the source of ES modules', async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'rapidfy my app '));
    const file = path.join(folder, 'index.mjs');
    fs.writeFileSync(file, '// first\nthrow here;\n');
    const app = create({ devErrors: true });
    app.get('/', () => { throw Object.assign(new Error('boom'), { stack: `Error: boom\n    at run (${pathToFileURL(file)}:2:1)` }); });
    const { fetch: request } = await start(app);
    const page = await (await request('/', { headers: { accept: 'text/html' } })).text();
    fs.rmSync(folder, { recursive: true });
    expect(page).toContain('throw here;');
});

test('close() waits for running requests and then runs the hooks in reverse', async () => {
    const app = create();
    const order = [];
    app.onClose(() => order.push('first'));
    app.onClose(() => order.push('second'));
    app.get('/', (req, res) => setTimeout(() => { order.push('request'); res.json('done'); }, 60));
    const { json } = await start(app);
    const pending = json('/');
    await new Promise((resolve) => setTimeout(resolve, 20));
    await app.close();
    expect((await pending).body).toBe('done');
    expect(order).toEqual(['request', 'second', 'first']);
});

test('handleRequest works in a server created elsewhere', async () => {
    const app = create();
    app.get('/', (req, res) => res.json({ q: req.query.a }));
    const server = require('http').createServer(app.handleRequest).listen(0);
    const response = await fetch(`http://127.0.0.1:${server.address().port}/?a=1`);
    expect(await response.json()).toEqual({ q: '1' });
    server.closeAllConnections();
    server.close();
});

describe('unusual addresses', () => {
    const refuse = () => { throw new rapidfyJs.HttpError(401, 'Login required'); };

    test('the middleware of a path treats repeated slashes and line breaks like other addresses', async () => {
        const app = create();
        app.use('/files/private', refuse);
        app.use('/api/*/admin', refuse);
        app.use('/a/:rest(.*)/b', refuse);
        app.get('/files/*', say('file'));
        app.get('/api/:shop/admin', say('admin'));
        app.get('/a/:id/b', say('b'));
        const { raw } = await start(app);
        const paths = ['/files/private/x', '/files//private/x', '/files///private//x', '/api/1/admin', '/api/%0A/admin', '/api/%E2%80%A8/admin', '/a/%0A/b'];
        for (const path of paths) expect([path, (await raw(get(path))).split(' ')[1]]).toEqual([path, '401']);
        expect(await raw(get('/files/public/x'))).toContain('200 OK');
    });

    test('several parameters in one segment are read in a short time', () => {
        const { compilePath, readParams, splitPath } = require('../src/core/path-pattern');
        const read = (path, address) => {
            const pattern = compilePath(path);
            return pattern.regex.test(address) ? { ...readParams(pattern, splitPath(address)) } : null;
        };
        expect(read('/:y-:m-:d', '/2025-01-31')).toEqual({ y: '2025', m: '01', d: '31' });
        expect(read('/:a-:b', '/x-y-z')).toEqual({ a: 'x-y', b: 'z' });
        expect(read('/:a-:b', '/x--')).toEqual({ a: 'x', b: '-' });
        expect(read('/:a-:b', '/x-y-')).toEqual({ a: 'x', b: 'y-' });
        expect(read('/:id(\\d+)-:slug', '/7-big-sale')).toEqual({ id: '7', slug: 'big-sale' });
        expect(read('/*/x/*', '/a/x/b/x/c')).toEqual({ '*': 'c' });

        const started = performance.now();
        for (const path of ['/:a-:b-:c', '/:a-:b-:c-:d', '/:a:b:c', '/*-*-*-x']) expect(read(path, `/${'-'.repeat(15000)}/!`)).toBeNull();
        expect(performance.now() - started).toBeLessThan(1000);
    });
});
