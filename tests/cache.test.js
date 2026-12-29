'use strict';

const http = require('http');
const zlib = require('zlib');
const rapidfyJs = require('..');
const { start, stopAll } = require('./helpers');

// The Redis store is tested with a real server in databases.live.js.
afterEach(async () => {
    jest.restoreAllMocks();
    await stopAll();
});

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** An application with one cached route that counts how often its handler runs. */
async function serve(routeOptions, handler = (req, res, runs) => res.json({ runs }), { cacheOptions, appOptions, before = [] } = {}) {
    const app = rapidfyJs({ logErrors: false, ...appOptions });
    const cache = rapidfyJs.cache(cacheOptions);
    const count = { runs: 0 };
    for (const middleware of before) app.use(middleware);
    app.all('/*', cache.route(routeOptions), (req, res, next) => handler(req, res, ++count.runs, next));
    const { fetch: request, port } = await start(app);
    /** [X-Cache, body] */
    const get = async (path, headers, method) => {
        const response = await request(path, { headers, method });
        return [response.headers.get('x-cache'), await response.text()];
    };
    return { cache, count, request, get, port };
}

test('the second request is answered from the cache with the same answer', async () => {
    const { request, count } = await serve({}, (req, res) => res.set('X-Own', 'ก'.length).type('text/plain').send('สวัสดี 🎉'));
    const [first, second] = [await request('/a'), await request('/a')];
    expect([first, second].map(({ headers }) => headers.get('x-cache'))).toEqual(['MISS', 'HIT']);
    expect(await first.text()).toBe('สวัสดี 🎉');
    expect(await second.text()).toBe('สวัสดี 🎉');
    for (const name of ['content-type', 'content-length', 'x-own']) expect(second.headers.get(name)).toBe(first.headers.get(name));
    expect(second.headers.get('age')).toBe('0');
    expect(count.runs).toBe(1);
});

test('streams and writeHead() are kept too', async () => {
    const { get } = await serve({}, (req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.write('a');
        setTimeout(() => res.end(Buffer.from('b')), 5);
    });
    expect(await get('/')).toEqual(['MISS', 'ab']);
    expect(await get('/')).toEqual(['HIT', 'ab']);
});

test('the address, its query and the host make the answer, the order of the query does not', async () => {
    const { get, port } = await serve({}, (req, res) => res.send(req.headers.host + req.url));
    await get('/a?x=1&y=2&y=3');
    expect((await get('/a?y=2&y=3&x=1'))[0]).toBe('HIT');
    for (const path of ['/a?y=3&y=2&x=1', '/a?x=1', '/a', '/b']) expect((await get(path))[0]).toBe('MISS');
    const other = await new Promise((resolve) => {
        http.get({ port, host: '127.0.0.1', path: '/a', headers: { host: 'evil.example' } }, (res) => { res.resume(); resolve(res.headers['x-cache']); });
    });
    expect(other).toBe('MISS');
});

test('answers expire', async () => {
    const { get } = await serve({ expiresIn: 1 });
    await get('/');
    expect(await get('/')).toEqual(['HIT', '{"runs":1}']);
    await sleep(1050);
    expect(await get('/')).toEqual(['MISS', '{"runs":2}']);
});

test('clear() clears the answers of a group and no others', async () => {
    const { get, cache } = await serve({ groups: (req) => ['all', `item:${req.pathname.slice(1)}`] });
    const states = async () => [(await get('/1'))[0], (await get('/2'))[0]];
    await states();
    expect(await states()).toEqual(['HIT', 'HIT']);
    await cache.clear('item:1');
    expect(await states()).toEqual(['MISS', 'HIT']);
    await cache.clear('item:1', ['item:2']);
    expect(await states()).toEqual(['MISS', 'MISS']);
    await cache.clear('all');
    expect(await states()).toEqual(['MISS', 'MISS']);
    await cache.clear('other');
    expect(await states()).toEqual(['HIT', 'HIT']);
    await cache.clearAll();
    expect(await states()).toEqual(['MISS', 'MISS']);
});

test('an answer that was started before clear() is not kept, and nobody waits for it', async () => {
    let release;
    let data = 'old';
    const { get, cache } = await serve({ groups: 'a' }, async (req, res, runs) => {
        const seen = data;
        if (runs === 1) await new Promise((resolve) => { release = resolve; });
        res.send(seen);
    });
    const slow = get('/');
    while (!release) await sleep(1);
    data = 'new';
    await cache.clear('a');
    expect(await get('/')).toEqual(['MISS', 'new']);
    release();
    expect(await slow).toEqual(['MISS', 'old']);
    expect((await get('/'))[1]).toBe('new');
    expect(await get('/')).toEqual(['HIT', 'new']);
});

test('of many requests at the same time only one runs the handler', async () => {
    const { get, count } = await serve({}, async (req, res, runs) => { await sleep(30); res.json({ runs }); });
    const answers = await Promise.all(Array.from({ length: 10 }, () => get('/')));
    expect(count.runs).toBe(1);
    expect(new Set(answers.map(([, body]) => body)).size).toBe(1);
    expect(answers.filter(([state]) => state === 'HIT')).toHaveLength(9);
});

test('requests that wait go on when the first answer cannot be kept or its visitor leaves', async () => {
    const refused = await serve({}, async (req, res, runs) => {
        await sleep(20);
        res.status(500).json({ runs });
    });
    expect((await Promise.all([1, 2, 3].map(() => refused.get('/')))).map(([, body]) => body).sort()).toEqual(['{"runs":1}', '{"runs":2}', '{"runs":3}']);

    const left = await serve({}, async (req, res, runs) => {
        if (runs === 1) return;
        await sleep(20);
        res.json({ runs });
    });
    const controller = new AbortController();
    const first = left.request('/', { signal: controller.signal }).catch(() => 'left');
    while (left.count.runs === 0) await sleep(1);
    const waiting = [left.get('/'), left.get('/')];
    await sleep(20);
    controller.abort();
    expect(await first).toBe('left');
    expect((await Promise.all(waiting)).sort()).toEqual([['HIT', '{"runs":2}'], ['MISS', '{"runs":2}']]);
});

test('an endless answer holds nobody up', async () => {
    const { request } = await serve({}, (req, res) => res.sse().send('hi'));
    const responses = await Promise.all([request('/'), request('/')]);
    expect(responses.map(({ status }) => status)).toEqual([200, 200]);
    await Promise.all(responses.map(({ body }) => body.cancel()));
});

test.each([
    ['errors', (req, res) => res.status(404).json({})],
    ['cookies', (req, res) => res.cookie('a', 'b').json({})],
    ['no-store', (req, res) => res.set('Cache-Control', 'no-store').json({})],
    ['private', (req, res) => res.set('Cache-Control', 'private, max-age=5').json({})],
    ['a Vary header that the key does not cover', (req, res) => res.vary('Accept-Language').json({})],
    ['compressed bytes', (req, res) => res.set('Content-Encoding', 'gzip').send(zlib.gzipSync('a'))],
])('does not keep %s', async (name, handler) => {
    const { get } = await serve({}, handler);
    expect((await get('/'))[0]).toBe('BYPASS');
    expect((await get('/'))[0]).toBe('BYPASS');
});

test('does not keep answers over maxSize or that broke off', async () => {
    const large = await serve({}, (req, res) => res.send('x'.repeat(11)), { cacheOptions: { maxSize: 10 } });
    await large.get('/');
    expect((await large.get('/'))[0]).toBe('MISS');

    const broken = await serve({}, (req, res, runs) => {
        if (runs > 1) return res.send('whole');
        res.write('half');
        return setTimeout(() => res.destroy(), 10);
    });
    await expect(broken.get('/')).rejects.toThrow();
    expect(await broken.get('/')).toEqual(['MISS', 'whole']);
});

test('other methods and byte ranges pass, HEAD uses the answer of GET', async () => {
    const { request, get } = await serve({}, (req, res) => res.send('hello'));
    expect(await get('/', {}, 'HEAD')).toEqual(['MISS', '']);
    expect(await get('/')).toEqual(['MISS', 'hello']);
    expect((await get('/', {}, 'POST'))[0]).toBeNull();
    expect((await get('/', { range: 'bytes=0-1' }))[0]).toBe('BYPASS');
    const head = await request('/', { method: 'HEAD' });
    expect([head.headers.get('x-cache'), head.headers.get('content-length')]).toEqual(['HIT', '5']);
});

describe('logged-in visitors', () => {
    const login = (req, res, next) => {
        if (req.headers.authorization) req.user = { sub: req.headers.authorization };
        return next();
    };
    const whoami = (req, res) => res.send(req.user ? req.user.sub : 'nobody');

    test('get no answer from the cache by default, and theirs is not kept', async () => {
        const { get } = await serve({}, whoami, { before: [login] });
        expect(await get('/', { authorization: 'ann' })).toEqual(['BYPASS', 'ann']);
        expect(await get('/')).toEqual(['MISS', 'nobody']);
        expect(await get('/', { authorization: 'ann' })).toEqual(['BYPASS', 'ann']);
        expect((await get('/', { cookie: 'session=1' }))[0]).toBe('BYPASS');
        expect(await get('/')).toEqual(['HIT', 'nobody']);
    });

    test('user: true keeps an answer for each of them', async () => {
        const { get } = await serve({ user: true }, (req, res) => { res.set('Cache-Control', 'private'); whoami(req, res); }, { before: [login] });
        for (const state of ['MISS', 'HIT']) {
            for (const name of ['ann', 'bob']) expect(await get('/', { authorization: name })).toEqual([state, name]);
        }
        expect((await get('/', { cookie: 'a=1' }))[0]).toBe('BYPASS'); // Perhaps a login that req.user does not show.
        expect(await get('/')).toEqual(['BYPASS', 'nobody']);
    });

    test('user: true needs to know who it is', async () => {
        const { request } = await serve({ user: true }, whoami, { before: [(req, res, next) => { req.user = { name: 'x' }; next(); }] });
        expect((await request('/')).status).toBe(500);
    });

    test('user can be a function, or false for the same answer for everyone', async () => {
        const own = await serve({ user: (req) => req.cookies.id }, (req, res) => res.send(req.cookies.id || 'nobody'));
        expect(await own.get('/', { cookie: 'id=7' })).toEqual(['MISS', '7']);
        expect(await own.get('/', { cookie: 'id=8' })).toEqual(['MISS', '8']);
        expect(await own.get('/', { cookie: 'id=7' })).toEqual(['HIT', '7']);
        expect(await own.get('/')).toEqual(['MISS', 'nobody']);

        const shared = await serve({ user: false }, (req, res) => res.send('same'));
        await shared.get('/', { cookie: 'id=7' });
        expect(await shared.get('/', { authorization: 'x' })).toEqual(['HIT', 'same']);
    });

    test('a login in front of the cache still refuses', async () => {
        const app = rapidfyJs({ logErrors: false });
        const auth = rapidfyJs.auth({ secret: 's'.repeat(32) });
        app.get('/', auth.requireLogin, rapidfyJs.cache().route({ user: false }), (req, res) => res.send('secret'));
        const { fetch: request } = await start(app);
        const headers = { authorization: `Bearer ${auth.sign({ sub: 1 })}` };
        await request('/', { headers });
        expect((await request('/', { headers })).headers.get('x-cache')).toBe('HIT');
        expect((await request('/')).status).toBe(401);
    });
});

test('key separates answers that depend on something else', async () => {
    const language = (req) => (req.get('accept-language') === 'th' ? 'th' : 'en');
    const { get } = await serve({ key: language }, (req, res) => res.vary('Accept-Language').send(language(req)));
    expect(await get('/', { 'accept-language': 'th' })).toEqual(['MISS', 'th']);
    expect(await get('/', { 'accept-language': 'de' })).toEqual(['MISS', 'en']);
    expect(await get('/', { 'accept-language': 'th' })).toEqual(['HIT', 'th']);
});

test('headers of the middleware in front belong to each request', async () => {
    const { request } = await serve({}, (req, res) => { res.removeHeader('X-Frame-Options'); res.json(1); }, {
        before: [rapidfyJs.requestId(), rapidfyJs.secureHeaders(), rapidfyJs.cors({ origin: ['https://a.com', 'https://b.com'] })],
    });
    const [a, b] = [await request('/', { headers: { origin: 'https://a.com' } }), await request('/', { headers: { origin: 'https://b.com' } })];
    expect(b.headers.get('x-cache')).toBe('HIT');
    expect(b.headers.get('access-control-allow-origin')).toBe('https://b.com');
    expect(b.headers.get('x-request-id')).not.toBe(a.headers.get('x-request-id'));
    expect([a, b].map(({ headers }) => headers.get('x-frame-options'))).toEqual([null, null]);
});

test('compress() in front compresses for each client, behind it nothing is kept', async () => {
    const text = 'a'.repeat(5000);
    const front = await serve({}, (req, res) => res.type('txt').send(text), { before: [rapidfyJs.compress()] });
    for (const encoding of ['br', 'gzip', 'identity']) {
        const response = await front.request('/', { headers: { 'accept-encoding': encoding } });
        expect(response.headers.get('content-encoding')).toBe(encoding === 'identity' ? null : encoding);
        expect(await response.text()).toBe(text);
    }
    expect(front.count.runs).toBe(1);

    const app = rapidfyJs();
    app.get('/', rapidfyJs.cache().route(), rapidfyJs.compress(), (req, res) => res.type('txt').send(text));
    const { fetch: request } = await start(app);
    await request('/', { headers: { 'accept-encoding': 'br' } });
    expect(await (await request('/', { headers: { 'accept-encoding': 'identity' } })).text()).toBe(text);
});

test('304 for visitors who know the answer, from the first request on', async () => {
    const { request, count } = await serve({}, (req, res) => res.json('x'), { appOptions: { etag: true } });
    const etag = (await request('/other')).headers.get('etag');
    const statuses = [];
    for (let i = 0; i < 2; i++) {
        const response = await request('/', { headers: { 'if-none-match': etag } });
        statuses.push([response.status, response.headers.get('x-cache'), await response.text()]);
    }
    expect(statuses).toEqual([[304, 'MISS', ''], [304, 'HIT', '']]);
    expect((await request('/', { headers: { 'if-none-match': '"old"' } })).status).toBe(200);
    expect(count.runs).toBe(2);
});

test('a conditional request without an ETag in the answer gets the whole answer', async () => {
    const { request } = await serve({});
    for (let i = 0; i < 2; i++) {
        const headers = { 'if-none-match': '"a"', 'if-modified-since': new Date().toUTCString() };
        expect((await request('/', { headers })).status).toBe(200);
    }
});

test('without its store the application answers, reports it once and clear() fails', async () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    const down = jest.fn(async () => { throw new Error('ECONNREFUSED'); });
    const { get, cache } = await serve({}, undefined, { cacheOptions: { store: { get: down, set: down, versions: down, clear: down } } });
    expect(await get('/')).toEqual(['BYPASS', '{"runs":1}']);
    const calls = down.mock.calls.length;
    expect(await get('/')).toEqual(['BYPASS', '{"runs":2}']);
    expect(down.mock.calls.length).toBe(calls); // Not every request waits for a store that is down.
    expect(log).toHaveBeenCalledTimes(1);
    await expect(cache.clear('a')).rejects.toThrow('ECONNREFUSED');
});

test('WebSocket connections pass', async () => {
    const { WebSocket } = require('ws');
    const app = rapidfyJs();
    app.use(rapidfyJs.cache().route());
    app.ws('/', (socket) => { socket.send('ready'); });
    const { port } = await start(app);
    const client = new WebSocket(`ws://127.0.0.1:${port}/`);
    expect(String(await new Promise((resolve, reject) => { client.on('message', resolve); client.on('error', reject); }))).toBe('ready');
    client.close();
});

test('memoryCache() makes room for new answers', async () => {
    const store = rapidfyJs.memoryCache({ maxSize: 25 });
    store.set('a', 'x'.repeat(8), 1000);
    store.set('b', 'x'.repeat(8), 1000);
    store.get('a');
    store.set('c', 'x'.repeat(8), 1000);
    expect(['a', 'b', 'c'].map((key) => Boolean(store.get(key)))).toEqual([true, false, true]);
    store.set('d', 'x'.repeat(30), 1000);
    expect(store.get('d')).toBeUndefined();
    expect(store.size).toBe(20);
});

test('mistakes are reported', async () => {
    const cache = rapidfyJs.cache();
    expect(() => rapidfyJs.cache({ ttl: 1 })).toThrow(/unknown option 'ttl'/);
    expect(() => rapidfyJs.cache({ store: {} })).toThrow(/store needs/);
    expect(() => rapidfyJs.cache({ expiresIn: 'soon' })).toThrow(/expiresIn/);
    expect(() => cache.route({ tags: 'a' })).toThrow(/unknown option 'tags'/);
    expect(() => cache.route({ expiresIn: 0 })).toThrow(/expiresIn/);
    expect(() => cache.route({ groups: [''] })).toThrow(/cache group/);
    expect(() => cache.route({ groups: [undefined] })).toThrow(/cache group/);
    expect(() => cache.route({ user: 'x' })).toThrow(/user/);
    expect(() => cache.route({ key: 'x' })).toThrow(/key/);
    expect(() => rapidfyJs.redisCache({})).toThrow(/client/);
    await expect(cache.clear()).rejects.toThrow(/clearAll/);
    await expect(cache.clear(undefined)).rejects.toThrow(/group/);

    const app = rapidfyJs({ logErrors: false });
    app.use(cache.route());
    app.get('/', cache.route(), (req, res) => res.json(1));
    expect((await (await start(app)).fetch('/')).status).toBe(500);
});

test('a visitor who reads slowly does not hold up the others', async () => {
    const { Readable } = require('stream');
    const { get, port, count } = await serve({}, (req, res) => {
        let left = 300;
        res.send(new Readable({ read() { this.push(left-- > 0 ? Buffer.alloc(65536, 97) : null); } }));
    }, { cacheOptions: { maxSize: '20mb' } });
    const slow = http.get({ port, host: '127.0.0.1', path: '/', headers: { host: `127.0.0.1:${port}` } });
    slow.on('error', () => {});
    await new Promise((resolve) => { slow.on('response', resolve); }); // Its body is never read.
    const [state, body] = await get('/');
    expect([state, body.length, count.runs]).toEqual(['HIT', 300 * 65536, 1]);
    slow.destroy();
});
