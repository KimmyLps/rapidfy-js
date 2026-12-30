'use strict';

const fs = require('fs');
const http = require('http');
const path = require('path');
const { Readable } = require('stream');
const { setTimeout: sleep } = require('timers/promises');
const rapidfyJs = require('..');
const { start, stopAll } = require('./helpers');

let log;
beforeEach(() => { log = jest.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(async () => {
    await stopAll();
    jest.restoreAllMocks();
});

/** An application with one payment route that counts how often it ran. */
async function shop(handler, options, setUp = () => {}) {
    const app = rapidfyJs({ logErrors: false });
    app.use(rapidfyJs.json(), rapidfyJs.urlencoded());
    setUp(app);
    const pay = jest.fn(handler || ((req, res) => { res.status(201).set('X-Receipt', 'r1').json({ payment: pay.mock.calls.length }); }));
    const once = rapidfyJs.idempotency(options);
    app.post('/pay', once, pay);
    app.post('/other', once, pay);
    const server = await start(app);
    const send = (key, body = { amount: 10 }, headers = {}, path = '/pay') => server.fetch(path, {
        method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...(key ? { 'idempotency-key': key } : {}), ...headers },
    });
    return { app, server, pay, send };
}

describe('idempotency()', () => {
    test('a repeated request gets the first answer, and the handler runs once', async () => {
        const { pay, send } = await shop();
        const first = await send('k1');
        const second = await send('k1');
        for (const response of [first, second]) {
            expect([response.status, response.headers.get('x-receipt'), response.headers.get('content-type')]).toEqual([201, 'r1', 'application/json; charset=utf-8']);
            expect(await response.json()).toEqual({ payment: 1 });
        }
        expect([first, second].map((response) => response.headers.get('idempotency-replayed'))).toEqual([null, 'true']);
        expect(await (await send('k2')).json()).toEqual({ payment: 2 });
        expect(pay).toHaveBeenCalledTimes(2);
    });

    test('a double click while the first request is running gets 409', async () => {
        const { pay, send } = await shop(async (req, res) => { await sleep(60); res.json(req.idempotencyKey); });
        const [a, b] = await Promise.all([send('k'), send('k')]);
        expect([a.status, b.status].sort()).toEqual([200, 409]);
        const refused = a.status === 409 ? a : b;
        expect(refused.headers.get('retry-after')).toBe('1');
        expect(await (await send('k')).json()).toBe('k');
        expect(pay).toHaveBeenCalledTimes(1);
    });

    test('the same key with other data is refused', async () => {
        const { pay, send } = await shop();
        await send('k');
        expect((await send('k', { amount: 99 })).status).toBe(422);
        expect((await send('k', { amount: 10 }, {}, '/other')).status).toBe(422);
        expect((await send('k', { amount: 10 }, {}, '/pay?currency=THB')).status).toBe(422);
        expect(pay).toHaveBeenCalledTimes(1);
    });

    test('a missing or unusable key gets 400 unless keys are optional', async () => {
        const strict = await shop();
        expect((await strict.send()).status).toBe(400);
        expect((await strict.send('x'.repeat(256))).status).toBe(400);
        const relaxed = await shop(undefined, { required: false });
        await relaxed.send();
        await relaxed.send();
        expect(relaxed.pay).toHaveBeenCalledTimes(2);
    });

    test('users never see each other\'s answers', async () => {
        const auth = rapidfyJs.auth({ secret: 'x'.repeat(32) });
        const app = rapidfyJs({ logErrors: false });
        app.use(rapidfyJs.json());
        app.post('/login', auth.requireLogin, rapidfyJs.idempotency(), (req, res) => res.json(req.user.sub));
        app.post('/api-key', rapidfyJs.idempotency(), (req, res) => res.json(req.get('authorization')));
        app.post('/own', (req, res, next) => { req.user = { name: req.get('x-name') }; return next(); }, rapidfyJs.idempotency({ user: (req) => req.user.name }), (req, res) => res.json(req.user.name));
        app.post('/unclear', (req, res, next) => { req.user = { name: 'a' }; return next(); }, rapidfyJs.idempotency(), (req, res) => res.json(1));
        const server = await start(app);
        const send = async (path, headers) => {
            const response = await server.fetch(path, { method: 'POST', headers: { 'idempotency-key': '1', ...headers } });
            return [await response.json(), response.headers.get('idempotency-replayed')];
        };
        const bearer = (sub, expiresIn) => ({ authorization: `Bearer ${auth.sign({ sub }, { expiresIn })}` });
        expect(await send('/login', bearer(1))).toEqual([1, null]);
        expect(await send('/login', bearer(2))).toEqual([2, null]);
        expect(await send('/login', bearer(1, '2h'))).toEqual([1, 'true']); // A new token of the same user.
        expect(await send('/api-key', { authorization: 'Key a' })).toEqual(['Key a', null]);
        expect(await send('/api-key', { authorization: 'Key b' })).toEqual(['Key b', null]);
        expect(await send('/own', { 'x-name': 'a' })).toEqual(['a', null]);
        expect(await send('/own', { 'x-name': 'b' })).toEqual(['b', null]);
        expect((await send('/unclear'))[0].code).toBe(500);
    });

    test('reading requests and routes behind a second copy of the middleware are left alone', async () => {
        const app = rapidfyJs();
        app.use(rapidfyJs.idempotency());
        app.get('/', (req, res) => res.json('read'));
        app.post('/', rapidfyJs.idempotency(), (req, res) => res.json('written'));
        const { json } = await start(app);
        expect((await json('/')).body).toBe('read');
        expect((await json('/', { method: 'POST', headers: { 'idempotency-key': 'a' } })).body).toBe('written');
    });

    test('a refusal can be tried again, but an error after which the state is unknown cannot', async () => {
        for (const [status, times] of [[402, 2], [500, 1], [302, 1]]) {
            const { pay, send } = await shop((req, res) => { if (status === 302) return res.redirect('/done'); throw new rapidfyJs.HttpError(status, 'no'); });
            expect([(await send('k')).status, (await send('k')).status]).toEqual([status, status]);
            expect([status, pay.mock.calls.length]).toEqual([status, times]);
        }
    });

    test('keepAnswer chooses which answers are repeated', async () => {
        const { pay, send } = await shop((req, res) => res.sendStatus(500), { keepAnswer: (status) => status < 400 });
        await send('k');
        await send('k');
        expect(pay).toHaveBeenCalledTimes(2);
    });

    test('the work goes on when the client leaves, and the next try gets its answer', async () => {
        let running;
        const isRunning = new Promise((resolve) => { running = resolve; });
        const { server, pay, send } = await shop(async (req, res) => {
            running();
            await sleep(60, null, { signal: req.signal });
            res.json('paid');
        });
        const request = http.request({ port: server.port, host: '127.0.0.1', path: '/pay', method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': 'k' } });
        request.on('error', () => {});
        request.end(JSON.stringify({ amount: 10 }));
        await isRunning;
        request.destroy();
        await sleep(20);
        expect((await send('k')).status).toBe(409);
        await sleep(60);
        expect(await (await send('k')).json()).toBe('paid');
        expect(pay).toHaveBeenCalledTimes(1);
    });

    test('a request whose answer got lost is not run again', async () => {
        const { pay, send } = await shop((req, res) => { res.destroy(); });
        await expect(send('k')).rejects.toThrow();
        const response = await send('k');
        expect(response.status).toBe(409);
        expect((await response.json()).message).toMatch(/already/);
        expect(pay).toHaveBeenCalledTimes(1);
    });

    test('after a time limit the request is not run again', async () => {
        const app = rapidfyJs({ logErrors: false });
        const pay = jest.fn(async (req, res) => { await sleep(80); res.json(1); });
        app.post('/pay', { timeout: 30 }, rapidfyJs.idempotency(), pay);
        const free = jest.fn(async (req, res) => { await sleep(80); res.json(1); });
        app.post('/free', { timeout: 30 }, rapidfyJs.idempotency({ keepAnswer: () => false }), free);
        const server = await start(app);
        const send = async (path) => (await server.fetch(path, { method: 'POST', headers: { 'idempotency-key': 'k' } })).status;
        expect([await send('/pay'), await send('/pay')]).toEqual([503, 503]);
        expect(pay).toHaveBeenCalledTimes(1);
        // Without keeping the answer, the key is free again once the first run is really over.
        expect([await send('/free'), await send('/free')]).toEqual([503, 409]);
        await sleep(90);
        expect(await send('/free')).toBe(503);
        expect(free).toHaveBeenCalledTimes(2);
    });

    test('streams, buffers, writeHead and compression are repeated as they were', async () => {
        const kinds = {
            stream: (res) => res.type('txt').send(Readable.from([Buffer.from('ก'), Buffer.from('ข')])),
            binary: (res) => res.send(Buffer.from([0, 255, 128])),
            raw: (res) => { res.writeHead(202, { 'X-A': '1' }); res.write('a'); res.end('b'); },
            list: (res) => { res.writeHead(202, ['X-A', '1', 'X-B', '2']); res.end('b'); },
            empty: (res) => res.sendStatus(204),
            big: (res) => res.json('x'.repeat(5000)),
            cookies: (res) => res.cookie('a', '1').cookie('b', '2').json(1),
        };
        const { send } = await shop((req, res) => { kinds[req.body.kind](res); }, undefined, (app) => app.use(rapidfyJs.compress()));
        for (const kind of Object.keys(kinds)) {
            const answers = [];
            for (let i = 0; i < 2; i++) {
                const response = await send(kind, { kind });
                // A stream is compressed before its size is known, so these may differ while the content does not.
                const { date, 'idempotency-replayed': replayed, 'content-length': length, 'transfer-encoding': coding, 'content-encoding': encoding, ...headers } = Object.fromEntries(response.headers);
                answers.push({ status: response.status, headers, body: Buffer.from(await response.arrayBuffer()).toString('hex') });
                expect([kind, i, replayed]).toEqual([kind, i, i ? 'true' : undefined]);
            }
            expect(answers[1]).toEqual(answers[0]);
        }
    });

    test('headers of the middleware in front belong to each request', async () => {
        const { send } = await shop(undefined, undefined, (app) => app.use(rapidfyJs.requestId()));
        const ids = [await send('k'), await send('k')].map((response) => response.headers.get('x-request-id'));
        expect(ids[0]).not.toBe(ids[1]);
    });

    test('an answer that is too large to keep still prevents a second run', async () => {
        const { pay, send } = await shop((req, res) => res.send('x'.repeat(2 ** 20 + 1)));
        expect((await (await send('k')).text()).length).toBe(2 ** 20 + 1);
        expect((await send('k')).status).toBe(409);
        expect(pay).toHaveBeenCalledTimes(1);
    });

    test('code after the answer sees a finished response', async () => {
        const seen = [];
        const store = rapidfyJs.memoryIdempotency();
        const slow = { ...['start', 'renew', 'release'].reduce((all, name) => ({ ...all, [name]: store[name].bind(store) }), {}), save: async (...args) => { await sleep(20); return store.save(...args); } };
        const { send } = await shop((req, res) => {
            res.json('first');
            seen.push(res.headersSent, res.writableEnded);
            res.status(500).json('second');
            res.end('third');
        }, { store: slow });
        const response = await send('k');
        expect([response.status, await response.json()]).toEqual([200, 'first']);
        expect(await (await send('k')).json()).toBe('first');
        expect(seen).toEqual([true, true]);
    });

    test('uploads are compared by their files', async () => {
        const app = rapidfyJs({ logErrors: false });
        app.use(rapidfyJs.formData({ storage: 'memory' }));
        app.post('/', rapidfyJs.idempotency(), (req, res) => res.json(1));
        const server = await start(app);
        const send = async (name) => {
            const form = new FormData();
            form.append('photo', new Blob(['abc'], { type: 'image/png' }), name);
            return (await server.fetch('/', { method: 'POST', body: form, headers: { 'idempotency-key': 'k' } })).status;
        };
        expect([await send('a.png'), await send('a.png'), await send('b.png')]).toEqual([200, 200, 422]);
    });

    test('keys are forgotten after expiresIn', async () => {
        const now = jest.spyOn(Date, 'now');
        const { pay, send } = await shop(undefined, { expiresIn: '1h' });
        await send('k');
        now.mockReturnValue(Date.now() + 3599e3);
        await send('k');
        expect(pay).toHaveBeenCalledTimes(1);
        now.mockReturnValue(Date.now() + 2e3);
        await send('k');
        expect(pay).toHaveBeenCalledTimes(2);
    });

    test('a store that fails refuses requests before the handler, and never hides an answer after it', async () => {
        const memory = rapidfyJs.memoryIdempotency();
        const store = { start: (...args) => memory.start(...args), renew() {}, release() {}, save: jest.fn(async () => { throw new Error('ECONNREFUSED'); }) };
        const { pay, send } = await shop(undefined, { store });
        expect((await send('k')).status).toBe(201);
        expect(log).toHaveBeenCalledTimes(1);
        expect((await send('k')).status).toBe(409);
        store.start = async () => { throw new Error('ECONNREFUSED'); };
        expect((await send('z')).status).toBe(503);
        expect(pay).toHaveBeenCalledTimes(1);
    });

    test('while the work runs it keeps its key, and saving is tried again', async () => {
        jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask', 'Date', 'performance'] });
        try {
            const calls = [];
            let answer;
            const store = {
                start: () => null,
                renew: () => { calls.push('renew'); },
                release: () => {},
                save: () => { calls.push('save'); if (calls.filter((call) => call === 'save').length === 1) throw new Error('ECONNREFUSED'); },
            };
            const { send } = await shop((req, res) => new Promise((resolve) => { answer = () => { res.json(1); resolve(); }; }), { store });
            const response = send('k');
            while (!answer) await new Promise(setImmediate);
            await jest.advanceTimersByTimeAsync(40000);
            answer();
            expect((await response).status).toBe(200);
            await jest.advanceTimersByTimeAsync(60000);
            expect(calls).toEqual(['renew', 'renew', 'save', 'save']);
        } finally {
            jest.useRealTimers();
        }
    });

    test('the documentation shows the header', async () => {
        const { app, server } = await shop();
        app.docs();
        const spec = (await server.json('/openapi.json')).body;
        expect(spec.paths['/pay'].post.parameters).toEqual([expect.objectContaining({ name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string', maxLength: 255 } })]);
    });

    test('for every route that it covers, but not for reading requests', async () => {
        const app = rapidfyJs({ logErrors: false });
        app.use('/pay', rapidfyJs.idempotency());
        for (const path of ['/pay', '/other']) app.get(path, (req, res) => res.json(1)).post(path, (req, res) => res.json(1));
        app.docs();
        const { paths } = (await (await start(app)).json('/openapi.json')).body;
        expect(paths['/pay'].post.parameters).toHaveLength(1);
        expect([paths['/pay'].get.parameters, paths['/other'].post.parameters]).toEqual([undefined, undefined]);
    });

    test('mistakes are reported at start-up', () => {
        expect(() => rapidfyJs.idempotency({ expiresIn: 'soon' })).toThrow(/expiresIn/);
        expect(() => rapidfyJs.idempotency({ store: {} })).toThrow(/store/);
        expect(() => rapidfyJs.idempotency({ expire: 1 })).toThrow(/expire/);
        expect(() => rapidfyJs.redisIdempotency({})).toThrow(/client/);
    });
});

describe('idempotency() after formData()', () => {
    const uploadDir = path.join(__dirname, 'uploads-idempotency');
    afterEach(() => fs.promises.rm(uploadDir, { recursive: true, force: true }));

    async function upload(handler, options) {
        const app = rapidfyJs({ logErrors: false });
        app.post('/photos', rapidfyJs.formData({ uploadDir, ...options }), rapidfyJs.idempotency(), handler);
        const server = await start(app);
        return (key, content, init) => {
            const body = new FormData();
            body.set('photo', new Blob([content], { type: 'image/png' }), 'photo.png');
            return server.fetch('/photos', { method: 'POST', body, headers: { 'idempotency-key': key }, ...init });
        };
    }

    test.each(['disk', 'memory'])('another file with the same name and size is refused (%s)', async (storage) => {
        const send = await upload((req, res) => res.json(req.files.photo.size), { storage });
        expect((await send('k', 'first')).status).toBe(200);
        expect((await send('k', 'other')).status).toBe(422);
        expect((await send('k', 'first')).headers.get('idempotency-replayed')).toBe('true');
    });

    test('the file of a repeated request does not stay on the disk', async () => {
        const send = await upload((req, res) => res.json(path.basename(req.files.photo.tempFilePath)));
        const name = await (await send('k', 'first')).json();
        expect(await (await send('k', 'first')).json()).toBe(name);
        await sleep(50);
        expect(await fs.promises.readdir(uploadDir)).toEqual([name]);
    });

    test('autoCleanup waits for work that goes on after the client left', async () => {
        const send = await upload(async (req, res) => {
            await sleep(150);
            res.json(await fs.promises.readFile(req.files.photo.tempFilePath, 'utf8'));
        }, { autoCleanup: true });
        await expect(send('k', 'first', { signal: AbortSignal.timeout(60) })).rejects.toThrow();
        await sleep(200);
        const again = await send('k', 'first');
        expect([again.status, await again.json()]).toEqual([200, 'first']);
        await sleep(50);
        expect(await fs.promises.readdir(uploadDir)).toEqual([]);
    });
});
