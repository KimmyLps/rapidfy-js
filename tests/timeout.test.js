'use strict';

const http = require('http');
const { setTimeout: sleep } = require('timers/promises');
const rapidfyJs = require('..');
const { start, stopAll } = require('./helpers');

let log;
beforeEach(() => { log = jest.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(async () => {
    await stopAll();
    jest.restoreAllMocks();
});

/** Sends a request and leaves once the handler is running. */
async function leave(port, path, running, method = 'GET') {
    const request = http.request({ port, path, method, host: '127.0.0.1' });
    request.on('error', () => {});
    request.end();
    await running;
    request.destroy();
}
function deferred() {
    let resolve;
    const promise = new Promise((done) => { resolve = done; });
    return { promise, resolve };
}

describe('time limit', () => {
    test('a route that takes too long gets 503, and its signal is aborted', async () => {
        const app = rapidfyJs();
        const stopped = deferred();
        app.get('/slow', { timeout: 40 }, async (req, res) => {
            await sleep(5000, null, { signal: req.signal }).catch((err) => { stopped.resolve(req.signal.reason); throw err; });
            res.json('late');
        });
        const { json } = await start(app);
        const { status, body } = await json('/slow');
        expect([status, body.message]).toEqual([503, 'The server took too long to answer']);
        expect((await stopped.promise).status).toBe(503);
        await sleep(10);
        expect(log).toHaveBeenCalledTimes(1); // The timeout itself; the cancelled work is no second error.
    });

    test('the limit of a route replaces that of the application, and 0 turns it off', async () => {
        const app = rapidfyJs({ timeout: 40, logErrors: false });
        const slow = async (req, res) => { await sleep(120); res.json(req.signal.aborted); };
        app.get('/default', slow);
        app.get('/longer', { timeout: 2000 }, slow);
        app.get('/off', { timeout: 0 }, slow);
        const { fetch: get } = await start(app);
        const statuses = await Promise.all(['/default', '/longer', '/off'].map(async (path) => (await get(path)).status));
        expect(statuses).toEqual([503, 200, 200]);
    });

    test('the limit of the route that finally runs counts', async () => {
        const app = rapidfyJs({ logErrors: false });
        app.get('/a/*', { timeout: 40 }, (req, res, next) => next());
        app.get('/a/b', async (req, res) => { await sleep(100); res.json(1); });
        app.get('/b/*', (req, res, next) => next());
        app.get('/b/b', { timeout: 40 }, async (req, res) => { await sleep(100); res.json(1); });
        const { fetch: get } = await start(app);
        expect([(await get('/a/b')).status, (await get('/b/b')).status]).toEqual([200, 503]);
    });

    test('middleware counts too, and the handler does not start after the answer', async () => {
        const app = rapidfyJs({ timeout: 40, logErrors: false });
        const handler = jest.fn((req, res) => res.json(1));
        app.use(async (req, res, next) => { await sleep(100); return next(); });
        app.get('/', handler);
        const { fetch: get } = await start(app);
        expect((await get('/')).status).toBe(503);
        await sleep(100);
        expect(handler).not.toHaveBeenCalled();
    });

    test('an answer that has started is not cut off', async () => {
        const app = rapidfyJs({ timeout: 40 });
        app.get('/', async (req, res) => {
            const stream = res.sse();
            await sleep(100);
            stream.send(String(req.signal.aborted));
            stream.close();
        });
        const { fetch: get } = await start(app);
        expect(await (await get('/')).text()).toBe('data: false\n\n');
    });

    test('error handlers decide what the answer looks like', async () => {
        const app = rapidfyJs({ timeout: 40 });
        const router = rapidfyJs.Router({ prefix: '/r' });
        router.get('/', () => sleep(100));
        router.use((err, req, res, next) => res.status(504).json(err.status)); // eslint-disable-line no-unused-vars
        app.use(router);
        app.get('/app', () => sleep(100));
        app.onError(async (err, req, res) => { await sleep(80); res.status(err.status).json('mine'); });
        const { json } = await start(app);
        expect(await json('/r')).toMatchObject({ status: 504, body: 503 });
        expect(await json('/app')).toMatchObject({ status: 503, body: 'mine' });
    });

    test('an answer or error after the time limit changes nothing, and real errors are logged', async () => {
        const app = rapidfyJs({ timeout: 40 });
        const onError = jest.fn((err, req, res) => res.status(err.status || 500).json(err.message));
        app.onError(onError);
        app.use(rapidfyJs.compress({ threshold: 0 }));
        app.get('/headers', async (req, res) => { await sleep(80); res.setHeader('X-Late', '1'); });
        app.get('/bug', async () => { await sleep(80); throw new Error('a bug'); });
        const { json } = await start(app);
        expect((await json('/headers')).status).toBe(503);
        expect((await json('/bug')).body).toBe('The server took too long to answer');
        await sleep(80);
        expect(onError).toHaveBeenCalledTimes(2);
        expect(log.mock.calls.map((args) => args.at(-1).message)).toEqual(['a bug']);
    });

    test('an error handler that hangs is replaced by the standard answer', async () => {
        const app = rapidfyJs({ timeout: 40 });
        app.onError(() => new Promise(() => {}));
        app.get('/', () => { throw new Error('a bug'); });
        const { json } = await start(app);
        expect((await json('/')).body.message).toBe('The server took too long to answer');
    });

    test('an address with format characters cannot garble the log', async () => {
        const app = rapidfyJs();
        app.get('/', () => { throw new Error('a bug'); });
        const { fetch: get } = await start(app);
        await get('/?a=%s%d%o');
        const line = require('util').format(...log.mock.calls[0]);
        expect(line).toContain('GET /?a=%s%d%o failed: Error: a bug\n    at ');
    });

    test('mistakes are reported at start-up', () => {
        for (const timeout of [-1, 1.5, '5s', 2 ** 31, null]) {
            expect(() => rapidfyJs({ timeout })).toThrow(/timeout/);
            expect(() => rapidfyJs().get('/', { timeout }, () => {})).toThrow(/GET \/.*timeout/);
        }
    });
});

describe('req.signal', () => {
    test('is aborted when the client leaves, without an error in the log', async () => {
        const app = rapidfyJs();
        const running = deferred();
        const ended = deferred();
        const onError = jest.fn();
        app.onError(onError);
        app.get('/', async (req) => {
            running.resolve();
            try {
                await sleep(5000, null, { signal: req.signal });
            } finally {
                ended.resolve(req.signal.reason);
            }
        });
        const { port } = await start(app);
        await leave(port, '/', running.promise);
        expect((await ended.promise).name).toBe('AbortError');
        await sleep(10);
        expect(onError).not.toHaveBeenCalled();
        expect(log).not.toHaveBeenCalled();
    });

    test('is already aborted when it is first read after the client left', async () => {
        const app = rapidfyJs();
        const running = deferred();
        const result = deferred();
        app.get('/', async (req, res) => {
            running.resolve();
            await new Promise((resolve) => { res.once('close', resolve); });
            result.resolve(req.signal.aborted);
        });
        const { port } = await start(app);
        await leave(port, '/', running.promise);
        expect(await result.promise).toBe(true);
    });

    test('other errors after the client left are still reported', async () => {
        const app = rapidfyJs();
        const running = deferred();
        app.get('/', async (req, res) => {
            running.resolve();
            await new Promise((resolve) => { res.once('close', resolve); });
            throw new Error('a bug');
        });
        const { port } = await start(app);
        await leave(port, '/', running.promise);
        await sleep(30);
        expect(log.mock.calls.map((args) => args.at(-1).message)).toEqual(['a bug']);
    });

    test('stays quiet after a complete answer', async () => {
        const app = rapidfyJs();
        let signal;
        app.get('/', (req, res) => { signal = req.signal; res.json(1); });
        const { fetch: get } = await start(app);
        await (await get('/')).text();
        await sleep(20);
        expect(signal.aborted).toBe(false);
    });
});
