'use strict';

const { execFile } = require('child_process');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const { promisify } = require('util');
const WebSocket = require('ws');
const rapidfyJs = require('..');
const { DatabaseManager } = require('../src/core/DatabaseManager');
const { describeSql } = require('../src/observability/database');
const readSettings = require('../src/observability/settings');
const { start, stopAll, until } = require('./helpers');

const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
const PARENT = '00f067aa0ba902b7';
const servers = [];

afterEach(async () => {
    await stopAll();
    for (const server of servers.splice(0)) {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
    }
    jest.restoreAllMocks();
});

async function serve(handler) {
    const server = http.createServer(handler);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    servers.push(server);
    return `http://127.0.0.1:${server.address().port}`;
}

/** A stand-in for an OpenTelemetry collector. */
async function collector(answer = () => 200) {
    const calls = [];
    const url = await serve((req, res) => {
        let body = '';
        req.on('data', (chunk) => { body += chunk; });
        req.on('end', () => {
            calls.push({ url: req.url, headers: req.headers, body: JSON.parse(body) });
            const status = answer(calls.length);
            if (status) res.writeHead(status, { 'Content-Type': 'application/json' }).end('{}');
        });
    });
    const read = (list) => Object.fromEntries(list.map(({ key, value }) => [key, Object.values(value)[0]]));
    return {
        url,
        calls,
        spans: () => calls.flatMap(({ body }) => body.resourceSpans[0].scopeSpans[0].spans)
            .map((span) => ({ ...span, attributes: read(span.attributes), events: span.events.map((event) => ({ ...event, attributes: read(event.attributes) })) })),
        resource: () => read(calls[0].body.resourceSpans[0].resource.attributes),
    };
}

function output() {
    const lines = [];
    return { write: (line) => lines.push(line), text: () => lines.join(''), json: () => lines.map((line) => JSON.parse(line)) };
}

/** Closes the application, which sends the traces and finishes the log. */
const finish = () => stopAll();

describe('traces', () => {
    test('a request becomes a span with its route, and its steps are children of it', async () => {
        const target = await collector();
        const app = rapidfyJs().observe({ service: 'shop', logs: false, traces: { endpoint: target.url, headers: { 'api-key': 'k' } } });
        app.use(rapidfyJs.json());
        app.post('/users/:id', async (req, res) => {
            const price = await req.trace('price', { items: 2, rate: 0.5, vip: true }, async (span) => {
                span.set('currency', 'THB');
                return app.trace('discount', () => 7);
            });
            res.json({ price, traceId: req.traceId });
        });
        const { json } = await start(app);
        const { body } = await json('/users/7?token=secret', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"a":1}' });
        await finish();

        expect(body.price).toBe(7);
        expect(target.calls[0].url).toBe('/v1/traces');
        expect(target.calls[0].headers['api-key']).toBe('k');
        expect(target.resource()['service.name']).toBe('shop');
        const spans = Object.fromEntries(target.spans().map((span) => [span.name, span]));
        const root = spans['POST /users/:id'];
        expect(root).toMatchObject({ traceId: body.traceId, kind: 2, status: {} });
        expect(root.parentSpanId).toBeUndefined();
        expect(root.attributes).toMatchObject({ 'http.route': '/users/:id', 'url.path': '/users/7', 'http.response.status_code': '200', 'client.address': '127.0.0.1' });
        expect(JSON.stringify(target.calls)).not.toContain('secret');
        expect(spans.price).toMatchObject({ traceId: root.traceId, parentSpanId: root.spanId, kind: 1, attributes: { items: '2', rate: 0.5, vip: true, currency: 'THB' } });
        expect(spans.discount.parentSpanId).toBe(spans.price.spanId);
        expect(BigInt(spans.price.startTimeUnixNano)).toBeGreaterThanOrEqual(BigInt(root.startTimeUnixNano));
        expect(BigInt(root.endTimeUnixNano)).toBeGreaterThanOrEqual(BigInt(spans.price.endTimeUnixNano));
    });

    test('continues the trace of the caller and follows its decision to record', async () => {
        const target = await collector();
        const app = rapidfyJs().observe({ logs: false, traces: { endpoint: target.url } });
        app.get('/:name', (req, res) => res.send(req.traceId));
        const { fetch: get } = await start(app);
        const call = async (name, traceparent) => (await get(`/${name}`, { headers: { traceparent, tracestate: 'a=b' } })).text();
        expect(await call('on', `00-${TRACE}-${PARENT}-01`)).toBe(TRACE);
        expect(await call('off', `00-${TRACE}-${PARENT}-00`)).toBe(TRACE);
        for (const wrong of [`00-${'0'.repeat(32)}-${PARENT}-01`, `ff-${TRACE}-${PARENT}-01`, `00-${TRACE}-${PARENT}-01-x`, 'nonsense']) {
            expect(await call('wrong', wrong)).not.toBe(TRACE);
        }
        await finish();
        const spans = target.spans();
        expect(spans.map((span) => span.attributes['url.path'])).toEqual(['/on', '/wrong', '/wrong', '/wrong', '/wrong']);
        expect(spans[0]).toMatchObject({ parentSpanId: PARENT, traceState: 'a=b' });
    });

    test('trustHeader: false starts a trace of its own, sampleRate: 0 records none', async () => {
        const target = await collector();
        const app = rapidfyJs().observe({ logs: false, traces: { endpoint: target.url, trustHeader: false, sampleRate: 0 } });
        app.get('/', (req, res) => res.send(req.traceId));
        const { fetch: get } = await start(app);
        expect(await (await get('/', { headers: { traceparent: `00-${TRACE}-${PARENT}-01` } })).text()).not.toBe(TRACE);
        await finish();
        expect(target.calls).toHaveLength(0);
    });

    test('a failure is recorded with its reason, also when the application answers it', async () => {
        const target = await collector();
        const app = rapidfyJs({ logErrors: false }).observe({ logs: false, traces: { endpoint: target.url } });
        app.get('/broken', () => { throw new TypeError('no price'); });
        app.get('/missing', () => { throw new rapidfyJs.HttpError(404, 'gone'); });
        app.onError((err, req, res) => res.status(err.status || 500).json({}));
        const { fetch: get } = await start(app);
        await get('/broken');
        await get('/missing');
        await get('/unknown');
        await finish();
        const [broken, missing, unknown] = target.spans();
        expect(broken).toMatchObject({ status: { code: 2, message: 'no price' }, attributes: { 'error.type': 'TypeError', 'http.response.status_code': '500' } });
        expect(broken.events[0].attributes).toMatchObject({ 'exception.type': 'TypeError', 'exception.message': 'no price' });
        expect(missing).toMatchObject({ status: {}, events: [] }); // A mistake of the client, not of the server.
        expect(unknown.name).toBe('GET');
    });

    test('a failing step is marked and its error reaches the caller', async () => {
        const target = await collector();
        const app = rapidfyJs().observe({ logs: false, traces: { endpoint: target.url } });
        await start(app);
        await expect(app.trace('job', async () => { throw new Error('later'); })).rejects.toThrow('later');
        expect(() => app.trace('job', () => { throw new Error('now'); })).toThrow('now');
        expect(() => app.trace('job')).toThrow('needs a function');
        await finish();
        expect(target.spans().map((span) => span.status.message)).toEqual(['later', 'now']);
    });

    test('fetch() is a step and passes the trace on', async () => {
        const target = await collector();
        let received;
        const other = await serve((req, res) => { received = req.headers; res.writeHead(503).end('x'); });
        const app = rapidfyJs().observe({ logs: false, traces: { endpoint: target.url } });
        app.use(rapidfyJs.json());
        app.post('/', async (req, res) => {
            const answer = await fetch(`${other}/stock?key=secret`);
            res.send(await answer.text());
        });
        const { post } = await start(app);
        await post('/', { a: 1 });
        const metrics = await app.metrics.text();
        await finish();
        const spans = target.spans();
        const step = spans.find((span) => span.kind === 3);
        const root = spans.find((span) => span.kind === 2);
        expect(spans).toHaveLength(2); // The export itself is not traced.
        expect(received.traceparent).toBe(`00-${root.traceId}-${step.spanId}-01`);
        expect(step).toMatchObject({ name: 'GET', parentSpanId: root.spanId, attributes: { 'url.full': `${other}/stock`, 'http.response.status_code': '503' }, status: { code: 2 } });
        expect(metrics).toMatch(/http_client_request_duration_seconds_count\{.*http_response_status_code="503",server_address="127.0.0.1".*\} 1/);
    });

    test('a WebSocket connection is a request that ends when it opens', async () => {
        const target = await collector();
        const stream = output();
        const app = rapidfyJs().observe({ logs: { stream }, traces: { endpoint: target.url } });
        app.ws('/chat/:room', (socket, req) => {
            socket.onMessage(() => { req.log.info('got one'); throw new Error('bad message'); });
        });
        const { port } = await start(app);
        const client = new WebSocket(`ws://127.0.0.1:${port}/chat/1`);
        await new Promise((resolve) => client.once('open', resolve));
        client.send('a');
        await new Promise((resolve) => client.once('close', resolve));
        await finish();
        const [span] = target.spans();
        expect(span).toMatchObject({ name: 'GET /chat/:room', status: {}, attributes: { 'http.response.status_code': '101' } });
        const lines = stream.json();
        expect(lines.map((line) => line.message)).toEqual(['GET /chat/1 101', 'got one', 'WebSocket /chat/1 failed']);
        expect(new Set(lines.map((line) => line.trace_id))).toEqual(new Set([span.traceId]));
    });
});

describe('export', () => {
    test('tries again when the collector is busy', async () => {
        const target = await collector((count) => (count === 1 ? 503 : 200));
        const app = rapidfyJs().observe({ logs: false, traces: { endpoint: target.url } });
        await start(app);
        app.trace('job', () => {});
        await app._observer.exporter.flush();
        expect(target.calls).toHaveLength(2);
        expect(target.calls[1].body).toEqual(target.calls[0].body);
    });

    test('a refusal is reported once and requests go on', async () => {
        const target = await collector(() => 401);
        const stream = output();
        const app = rapidfyJs().observe({ logs: { stream, requests: false }, traces: { endpoint: target.url } });
        app.get('/', (req, res) => res.send('ok'));
        const { fetch: get } = await start(app);
        for (let i = 0; i < 2; i++) {
            expect((await get('/')).status).toBe(200);
            await app._observer.exporter.flush();
        }
        expect(target.calls).toHaveLength(2);
        expect(stream.json()).toEqual([expect.objectContaining({ level: 'warn', message: expect.stringMatching(/do not reach .*status 401/) })]);
    });

    test('a collector that never answers does not hold up close()', async () => {
        const target = await collector(() => 0);
        const app = rapidfyJs().observe({ logs: { stream: output() }, traces: { endpoint: target.url } });
        await start(app);
        app.trace('job', () => {});
        const sending = app._observer.exporter.flush();
        const began = Date.now();
        await finish();
        await sending;
        expect(Date.now() - began).toBeLessThan(4500);
    }, 15000);
});

describe('metrics', () => {
    test('counts requests by route and status', async () => {
        const app = rapidfyJs().observe({ logs: false, metrics: true });
        app.get('/users/:id', (req, res) => res.send('ok'));
        const { fetch: get } = await start(app);
        for (const path of ['/users/1', '/users/2', '/nothing']) await get(path);
        const response = await get('/metrics');
        const text = await response.text();
        expect(response.headers.get('content-type')).toBe('text/plain; version=0.0.4; charset=utf-8');
        expect(text).toContain('http_server_request_duration_seconds_count{http_request_method="GET",http_response_status_code="200",http_route="/users/:id",url_scheme="http"} 2');
        expect(text).toContain('http_server_request_duration_seconds_count{http_request_method="GET",http_response_status_code="404",url_scheme="http"} 1');
        expect(text).toContain('http_server_active_requests{http_request_method="GET",url_scheme="http"} 1');
        expect(text).toMatch(/process_cpu_seconds_total \d/);
        expect(text).toMatch(/nodejs_eventloop_time_seconds_total\{state="idle"\} \d/);
        expect(text.endsWith('\n')).toBe(true);
    });

    test('errors, statuses and requests that wait behind another one are counted right', async () => {
        const app = rapidfyJs({ logErrors: false }).observe({ logs: false });
        app.get('/broken', () => { throw new TypeError('x'); });
        app.get('/items', (req, res) => res.status(Number(req.query.status)).end());
        app.get('/slow', () => {});
        app.get('/next', () => {});
        const { fetch: get, port } = await start(app);
        for (const path of ['/broken', '/broken', '/items?status=200', '/items?status=503', '/items?status=200']) await get(path);
        const socket = net.connect(port, '127.0.0.1');
        socket.write('GET /slow HTTP/1.1\r\nHost: a\r\n\r\nGET /next HTTP/1.1\r\nHost: a\r\n\r\n');
        await until(() => app._observer.running === 2);
        socket.destroy();
        await until(() => app._observer.running === 0);
        const text = await app.metrics.text();
        const count = (labels) => Number(text.split(`http_server_request_duration_seconds_count{${labels},url_scheme="http"} `)[1].split('\n')[0]);
        expect(count('error_type="TypeError",http_request_method="GET",http_response_status_code="500",http_route="/broken"')).toBe(2);
        expect(count('http_request_method="GET",http_response_status_code="200",http_route="/items"')).toBe(2);
        expect(count('error_type="503",http_request_method="GET",http_response_status_code="503",http_route="/items"')).toBe(1);
        expect(count('error_type="aborted",http_request_method="GET",http_route="/slow"')).toBe(1);
        expect(count('error_type="aborted",http_request_method="GET",http_route="/next"')).toBe(1);
        expect(text).toContain('http_server_active_requests{http_request_method="GET",url_scheme="http"} 0');
    });

    test('the address is protected by the guard, and closed unless asked for', async () => {
        const guarded = rapidfyJs().observe({ logs: false, metrics: { path: '/stats', guard: (req, res) => res.sendStatus(401) } });
        expect((await (await start(guarded)).fetch('/stats')).status).toBe(401);
        const app = rapidfyJs().observe({ logs: false });
        expect((await (await start(app)).fetch('/metrics')).status).toBe(404);
        expect(await app.metrics.text()).toContain('http_server_active_requests');
    });

    test('own metrics', async () => {
        const { metrics } = rapidfyJs().observe({ logs: false });
        const orders = metrics.counter('orders_total', { help: 'Paid\norders' });
        orders.add();
        orders.add(2, { method: 'a"b\\c\n', empty: undefined });
        metrics.gauge('jobs').set(-1.5);
        const sizes = metrics.histogram('size', { buckets: [1, 5] });
        [1, 3, 9].forEach((value) => sizes.record(value, { kind: 'x' }));
        const text = await metrics.text();
        expect(text).toContain('# HELP orders_total Paid\\norders\n# TYPE orders_total counter\norders_total 1\norders_total{method="a\\"b\\\\c\\n"} 2\n');
        expect(text).toContain('jobs -1.5\n');
        expect(text).toContain('size_bucket{kind="x",le="1"} 1\nsize_bucket{kind="x",le="5"} 2\nsize_bucket{kind="x",le="+Inf"} 3\nsize_sum{kind="x"} 13\nsize_count{kind="x"} 3\n');
        expect(metrics.counter('orders_total')).toBe(orders);
        expect(() => metrics.gauge('orders_total')).toThrow('already exists as a counter');
        expect(() => metrics.counter('a-b')).toThrow('cannot be the name');
        expect(() => orders.add(-1)).toThrow('cannot go down');
        expect(() => orders.add('1')).toThrow('needs a number');
        expect(() => orders.add(1, { 'a-b': 1 })).toThrow('name of a label');
        expect(() => metrics.histogram('bad', { buckets: [2, 1] })).toThrow('ascending');
    });

    test('labels with endless values do not fill the memory', async () => {
        const { metrics } = rapidfyJs().observe({ logs: false });
        const counter = metrics.counter('visits');
        for (let user = 0; user < 2500; user++) counter.add(1, { user });
        const text = await metrics.text();
        expect(text).toContain('visits{otel_metric_overflow="true"} 500');
        expect(text.match(/^visits\{/gm)).toHaveLength(2001);
    });
});

describe('logs', () => {
    test('every line names its request, also outside of the handler', async () => {
        const stream = output();
        const app = rapidfyJs().observe({ service: 'shop', logs: { stream } });
        const helper = async () => { await null; app.log.warn('low stock', { sku: 'A1', level: 'x' }); };
        app.use(rapidfyJs.requestId(), rapidfyJs.json());
        app.post('/orders', async (req, res) => {
            req.log.info('created', { id: 7n });
            await helper();
            res.json({ id: req.id, traceId: req.traceId });
        });
        const { post } = await start(app);
        const body = await (await post('/orders?token=secret', { a: 1 })).json();
        await finish();
        app.log.info('outside');
        app.log.debug('hidden');
        const [created, low, request, outside] = stream.json();
        const ids = { trace_id: body.traceId, request_id: body.id, service: 'shop' };
        expect(created).toMatchObject({ ...ids, level: 'info', message: 'created', id: '7' });
        expect(low).toMatchObject({ ...ids, level: 'warn', sku: 'A1' });
        expect(request).toMatchObject({ ...ids, message: 'POST /orders 200', route: '/orders', status: 200, duration_ms: expect.any(Number) });
        expect(outside.trace_id).toBeUndefined();
        expect(stream.json()).toHaveLength(4);
        expect(stream.text()).not.toContain('secret');
    });

    test('an error is logged with its stack instead of on the console', async () => {
        const print = jest.spyOn(console, 'error').mockImplementation(() => {});
        const stream = output();
        const app = rapidfyJs().observe({ logs: { stream } });
        app.get('/', () => { throw new Error('boom', { cause: new Error('disk') }); });
        const { fetch: get } = await start(app);
        await get('/');
        await finish();
        const [failed, request] = stream.json();
        expect(failed).toMatchObject({ level: 'error', message: 'GET / failed', err: { message: 'boom', stack: expect.stringContaining('observability.test.js'), cause: { message: 'disk' } } });
        expect(request).toMatchObject({ level: 'error', status: 500, trace_id: failed.trace_id });
        expect(request.err).toBeUndefined();
        expect(print).not.toHaveBeenCalled();
    });

    test('logs: false leaves errors on the console', async () => {
        const print = jest.spyOn(console, 'error').mockImplementation(() => {});
        const app = rapidfyJs().observe({ logs: false });
        app.get('/', () => { throw new Error('boom'); });
        await (await start(app)).fetch('/');
        expect(print).toHaveBeenCalledTimes(1);
    });

    test('a request over its time limit names the limit, and its late error is logged too', async () => {
        const print = jest.spyOn(console, 'error').mockImplementation(() => {});
        const stream = output();
        const target = await collector();
        const app = rapidfyJs({ timeout: 50 }).observe({ logs: { stream }, traces: { endpoint: target.url } });
        app.get('/slow', async (req) => {
            await new Promise((resolve) => setTimeout(resolve, 120));
            req.log.info('still running');
            throw new Error('late');
        });
        const { fetch: get } = await start(app);
        expect((await get('/slow')).status).toBe(503);
        await new Promise((resolve) => setTimeout(resolve, 150));
        await finish();
        const [limit, request, running, late] = stream.json();
        expect(limit.err.message).toBe('The server took too long to answer');
        expect(request).toMatchObject({ message: 'GET /slow 503', level: 'error' });
        expect(running.trace_id).toBe(request.trace_id);
        expect(late).toMatchObject({ trace_id: request.trace_id, err: { message: 'late' } });
        expect(target.spans()[0]).toMatchObject({ status: { code: 2, message: 'The server took too long to answer' } });
        expect(print).not.toHaveBeenCalled();
    });

    test('an answer that idempotency() keeps is measured, and its repetition too', async () => {
        const app = rapidfyJs().observe({ logs: { stream: output() } });
        const pay = jest.fn((req, res) => res.status(201).json({ ok: true }));
        app.post('/pay', rapidfyJs.idempotency(), pay);
        const { fetch: get } = await start(app);
        for (let i = 0; i < 2; i++) expect((await get('/pay', { method: 'POST', headers: { 'Idempotency-Key': 'key-123456' } })).status).toBe(201);
        await finish();
        expect(pay).toHaveBeenCalledTimes(1);
        expect(await app.metrics.text()).toContain('http_response_status_code="201",http_route="/pay",url_scheme="http"} 2');
    });

    test('text for people keeps one line per entry and shows control characters', () => {
        const stream = output();
        const { log } = rapidfyJs().observe({ logs: { stream, format: 'text', level: 'debug' } });
        const loop = { name: 'x' };
        loop.self = loop;
        log.debug('hi\n\x1b[31mforged', { user: 'a b', plain: 'ok', loop });
        log.error(new Error('bad'));
        const [first, second] = stream.text().split(/\n(?=\d)/);
        expect(first).toMatch(/^[\d:.]{12} DEBUG hi\\n\\u001b\[31mforged user="a b" plain=ok loop=\{"name":"x","self":"\[Circular\]"\}$/);
        expect(second).toMatch(/ERROR bad\n {4}Error: bad\n {8}at /);
    });

    test('skip leaves requests out, and a client that leaves is marked', async () => {
        const stream = output();
        const app = rapidfyJs().observe({ logs: { stream }, skip: (req) => req.url === '/health' });
        app.get('/health', (req, res) => res.send('ok'));
        app.get('/slow', () => {});
        const { fetch: get } = await start(app);
        await get('/health');
        await expect(get('/slow', { signal: AbortSignal.timeout(100) })).rejects.toThrow();
        await finish();
        const [line, ...rest] = stream.json();
        expect(rest).toEqual([]);
        expect(line).toMatchObject({ level: 'info', message: 'GET /slow aborted', aborted: true });
        expect(await app.metrics.text()).toContain('error_type="aborted",http_request_method="GET",http_route="/slow"');
    });

    test('a client that leaves before it reads a 404 is no error of the server', async () => {
        const stream = output();
        const app = rapidfyJs().observe({ logs: { stream } });
        app.get('/slow', () => {});
        const { port } = await start(app);
        const socket = net.connect(port, '127.0.0.1');
        socket.write('GET /slow HTTP/1.1\r\nHost: a\r\n\r\nGET /missing HTTP/1.1\r\nHost: a\r\n\r\n');
        await until(() => app._observer.running === 2);
        await new Promise((resolve) => { setTimeout(resolve, 50); });
        socket.destroy();
        await until(() => app._observer.running === 0);
        const line = stream.json().find(({ path }) => path === '/missing');
        expect(line).toMatchObject({ level: 'warn', status: 404, aborted: true });
        expect(line).not.toHaveProperty('err');
        expect(await app.metrics.text()).toContain('error_type="aborted",http_request_method="GET",http_response_status_code="404"');
    });

    test('a large file behind another request does not print a warning about memory', async () => {
        const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'rapidfy-queued-'));
        fs.writeFileSync(path.join(folder, 'large.js'), 'x'.repeat(200_000));
        // A process of its own, because Jest hides the warnings of Node.js.
        const script = `
            const rapidfyJs = require(${JSON.stringify(path.join(__dirname, '..'))});
            const app = rapidfyJs({ timeout: 5000 }).observe({ logs: false });
            app.use(rapidfyJs.compress());
            app.use(rapidfyJs.static(${JSON.stringify(folder)}));
            app.get('/slow', (req, res) => { setTimeout(() => res.send('ok'), 50); });
            const server = app.listen(0, '127.0.0.1', () => {
                const socket = require('net').connect(server.address().port, '127.0.0.1');
                socket.write('GET /slow HTTP/1.1\\r\\nHost: a\\r\\n\\r\\nGET /large.js HTTP/1.1\\r\\nHost: a\\r\\nAccept-Encoding: br\\r\\nConnection: close\\r\\n\\r\\n');
                socket.pipe(process.stdout);
                socket.on('close', () => app.close());
            });`;
        try {
            const { stdout, stderr } = await promisify(execFile)(process.execPath, ['-e', script], { encoding: 'latin1' });
            expect(stdout).toContain('Content-Encoding: br');
            expect(stderr).toBe('');
        } finally {
            fs.rmSync(folder, { recursive: true });
        }
    });

    test('middleware can bring a log of its own', async () => {
        const app = rapidfyJs().observe({ logs: { stream: output() } });
        app.use((req, res, next) => { req.log = { mine: true }; next(); });
        app.get('/', (req, res) => res.json(req.log));
        expect((await (await start(app)).json('/')).body).toEqual({ mine: true });
    });

    test('failures outside of requests, and of a rate limit, are in the log and not between its lines', async () => {
        const print = jest.spyOn(console, 'error').mockImplementation(() => {});
        const stream = output();
        const app = rapidfyJs().observe({ logs: { stream, requests: false } });
        app.sockets.use({ publish: async () => { throw new Error('no broker'); }, subscribe: () => () => {} });
        app.sockets.onCount(() => { throw new Error('no count'); });
        app.use(rapidfyJs.rateLimit({ passOnStoreError: true, store: { increment: async () => { throw new Error('no store'); } } }));
        app.get('/', (req, res) => res.send('ok'));
        const { fetch: get } = await start(app);
        expect((await get('/')).status).toBe(200);
        app.sockets.broadcast('room', 'hi');
        await app.sockets._reportCounts(['room']);
        await finish();
        expect(print).not.toHaveBeenCalled();
        expect(stream.json().map(({ level, err }) => [level, err.message]).sort()).toEqual([['error', 'no broker'], ['error', 'no count'], ['error', 'no store']]);
    });
});

describe('databases', () => {
    test('queries are steps of the request, without their values', async () => {
        const target = await collector();
        const query = jest.fn(async (sql) => {
            if (sql.includes('broken')) throw Object.assign(new Error('syntax'), { code: '42601' });
            return { rows: [1] };
        });
        class Client { release() {} }
        Client.prototype.query = query;
        const client = new Client();
        const db = new DatabaseManager(() => ({ Pool: class { constructor() { this.query = query; } on() {} async connect() { return client; } async end() {} } }));
        await db.connect('default', 'postgres', {});
        const app = rapidfyJs().observe({ logs: false, traces: { endpoint: target.url } });
        app.get('/', async (req, res) => {
            await db.pgQuery("SELECT * FROM users WHERE name = 'Ann' AND id = $1", [1]);
            await db.transaction((tx) => tx.query('UPDATE accounts SET balance = 5'));
            await db.pgQuery('broken').catch(() => {});
            res.send('ok');
        });
        const { fetch: get } = await start(app);
        await db.pgQuery('SELECT 1'); // Outside of a request.
        await get('/');
        const metrics = await app.metrics.text();
        await finish();
        const spans = target.spans();
        const byId = Object.fromEntries(spans.map((span) => [span.spanId, span.name]));
        expect(spans.map((span) => [span.name, byId[span.parentSpanId]])).toEqual([
            ['SELECT users', 'GET /'],
            ['START', 'transaction'], ['UPDATE accounts', 'transaction'], ['COMMIT', 'transaction'], ['transaction', 'GET /'],
            ['postgresql', 'GET /'], ['GET /', undefined],
        ]);
        expect(spans[0].attributes).toMatchObject({ 'db.system.name': 'postgresql', 'db.query.text': 'SELECT * FROM users WHERE name = ? AND id = $1' });
        expect(spans[5]).toMatchObject({ status: { code: 2 }, attributes: { 'error.type': '42601' } });
        expect(metrics).toContain('db_client_operation_duration_seconds_count{db_operation_name="SELECT",db_system_name="postgresql"} 1');
        expect(Object.keys(client)).toEqual([]); // The pooled client is as it was.
    });

    test.each([
        ['postgresql', "SELECT E'it\\'s', 'a\\', 'secret', $$x$$, 1.5 -- secret\n FROM \"My Users\" WHERE a1 = $2", 'SELECT ?, ?, ?, ?, ? FROM "My Users" WHERE a1 = $2', 'My Users'],
        ['mysql', 'INSERT INTO `t` VALUES ("se\\"cret", \'x\'\'y\', 0x1F) # secret', 'INSERT INTO `t` VALUES (?, ?, ?)', 't'],
        ['mysql', "SELECT 'secret", 'SELECT ?', undefined],
        ['postgresql', 'INSERT INTO a (b) VALUES ($1) ON CONFLICT DO UPDATE SET b = 2', 'INSERT INTO a (b) VALUES ($1) ON CONFLICT DO UPDATE SET b = ?', 'a'],
        ['postgresql', 'SELECT 1 FROM a JOIN b ON true', 'SELECT ? FROM a JOIN b ON true', undefined],
    ])('%s: %s', (type, sql, text, table) => {
        expect(describeSql(type, sql)).toMatchObject({ text, table });
    });
});

describe('settings', () => {
    test('mistakes are reported at start-up', () => {
        const observe = (options) => () => rapidfyJs().observe(options);
        expect(observe({ trace: {} })).toThrow("unknown option 'trace'");
        expect(observe({ logs: { lvl: 'info' } })).toThrow("unknown option 'logs.lvl'");
        expect(observe({ logs: { level: 'loud' } })).toThrow('unknown log level');
        expect(observe({ traces: { sampleRate: 2 } })).toThrow('from 0 to 1');
        expect(observe({ traces: { endpoint: 'localhost' } })).toThrow('is not a URL');
        expect(() => rapidfyJs().observe().observe()).toThrow('only be called once');
    });

    test('reads the variables of OpenTelemetry, and options win', () => {
        const env = {
            OTEL_SERVICE_NAME: 'a', OTEL_RESOURCE_ATTRIBUTES: 'deployment.environment.name=prod,service.name=b', OTEL_EXPORTER_OTLP_ENDPOINT: 'http://c:4318/x/', OTEL_EXPORTER_OTLP_HEADERS: 'api-key=k%20y, b=c==',
        };
        const settings = readSettings({}, env);
        expect(settings).toMatchObject({ service: 'a', resource: { 'deployment.environment.name': 'prod', 'service.name': 'a' }, traces: { url: 'http://c:4318/x/v1/traces', headers: { 'api-key': 'k y', b: 'c==' } } });
        expect(readSettings({ service: 'z', traces: { endpoint: 'https://d/v1/traces' } }, env)).toMatchObject({ service: 'z', traces: { url: 'https://d/v1/traces' } });
        expect(readSettings({}, { ...env, OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: 'http://e/in' }).traces.url).toBe('http://e/in');
        expect(readSettings({ traces: false }, env).traces.url).toBeNull();
    });
});
