'use strict';

const crypto = require('crypto');
const dns = require('dns');
const net = require('net');
const rapidfyJs = require('..');
const { isPublic } = require('../src/webhooks/addresses');
const { start, stopAll } = require('./helpers');

afterEach(async () => {
    await stopAll();
    jest.restoreAllMocks();
});

const SECRET = 'a secret that has at least 32 bytes';
const now = () => Math.floor(Date.now() / 1000);
const hmac = (key, text, encoding) => crypto.createHmac('sha256', key).update(text).digest(encoding);

/** An application that receives webhooks and answers with what it understood. */
async function startReceiver(options, { json } = {}) {
    const app = rapidfyJs({ logErrors: false });
    if (json) app.use(rapidfyJs.json(json === true ? undefined : json));
    app.post('/hook', rapidfyJs.receiveWebhook(options), (req, res) => res.json({ webhook: req.webhook, body: req.body }));
    const server = await start(app);
    const post = async (body, headers) => {
        const answer = await fetch(`${server.base}/hook`, { method: 'POST', body, headers: { 'Content-Type': 'application/json', ...headers } });
        return { status: answer.status, body: await answer.json() };
    };
    return { ...server, app, post };
}

describe('receiveWebhook()', () => {
    // The published example of Standard Webhooks, not a real secret. In two parts, so that secret scanners do not report it.
    const secret = `whsec_${'MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw'}`;
    const standard = (body, { id = 'msg_1', time = now(), key = secret } = {}) => ({
        'webhook-id': id, 'webhook-timestamp': String(time), 'webhook-signature': `v1,${hmac(Buffer.from(key.slice(6), 'base64'), `${id}.${time}.${body}`, 'base64')}`,
    });

    test('accepts the example of Standard Webhooks', async () => {
        jest.spyOn(Date, 'now').mockReturnValue(1614265330_000);
        const { post } = await startReceiver({ secret });
        const answer = await post('{"test": 2432232314}', {
            'webhook-id': 'msg_p5jXN8AQM9LWM0D4loKWxJek', 'webhook-timestamp': '1614265330', 'webhook-signature': 'v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=',
        });
        expect(answer).toEqual({ status: 200, body: { webhook: { id: 'msg_p5jXN8AQM9LWM0D4loKWxJek', timestamp: '2021-02-25T15:02:10.000Z' }, body: { test: 2432232314 } } });
    });

    test('accepts the example of GitHub', async () => {
        const { post } = await startReceiver({ provider: 'github', secret: "It's a Secret to Everybody" });
        const headers = { 'Content-Type': 'text/plain', 'X-GitHub-Delivery': '72d3162e', 'X-Hub-Signature-256': 'sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17' };
        expect(await post('Hello, World!', headers)).toEqual({ status: 200, body: { webhook: { id: '72d3162e', timestamp: null }, body: 'Hello, World!' } });
        expect((await post('Hello, World?', headers)).status).toBe(401);
    });

    test('accepts Stripe and Omise, whose ids are in the body', async () => {
        const body = '{"id":"evt_1","amount":900}';
        const stripe = await startReceiver({ provider: 'stripe', secret });
        const time = now();
        const signature = hmac(secret, `${time}.${body}`, 'hex');
        expect((await stripe.post(body, { 'Stripe-Signature': `t=${time},v1=${'0'.repeat(64)},v1=${signature},v0=abc` })).body.webhook.id).toBe('evt_1');
        expect((await stripe.post(body, { 'Stripe-Signature': `t=${time},v0=${signature}` })).status).toBe(401);
        expect((await stripe.post(body, { 'Stripe-Signature': `t=${time + 1},v1=${signature}` })).status).toBe(401);

        const key = crypto.randomBytes(32);
        const omise = await startReceiver({ provider: 'omise', secret: key.toString('base64') });
        const headers = { 'Omise-Signature-Timestamp': String(time), 'Omise-Signature': `${'0'.repeat(64)}, ${hmac(key, `${time}.${body}`, 'hex')}` };
        expect((await omise.post(body, headers)).body).toEqual({ webhook: { id: 'evt_1', timestamp: new Date(time * 1000).toISOString() }, body: { id: 'evt_1', amount: 900 } });
        expect((await omise.post(`${body} `, headers)).status).toBe(401);
    });

    test('refuses what was changed, is not signed, or is too old', async () => {
        const { post } = await startReceiver({ secret });
        const body = '{"type":"payment.paid","data":{"order":7}}';
        const headers = standard(body);
        expect((await post(body, headers)).status).toBe(200);
        expect((await post(body.replace('7', '8'), headers)).status).toBe(401);
        expect((await post(body, { ...headers, 'webhook-id': 'msg_2' })).status).toBe(401);
        expect((await post(body, {})).status).toBe(401);
        expect((await post(body, { ...headers, 'webhook-signature': '' })).status).toBe(401);
        expect((await post(body, { ...headers, 'webhook-signature': 'v1,' })).status).toBe(401);
        expect((await post(body, standard(body, { key: `whsec_${Buffer.alloc(24, 1).toString('base64')}` }))).status).toBe(401);
        expect(await post(body, standard(body, { time: now() - 301 }))).toMatchObject({ status: 401, body: { message: 'This webhook is too old, or a clock is wrong' } });
        expect((await post(body, standard(body, { time: now() + 400 }))).status).toBe(401);
        expect((await post(body, standard(body, { time: 'NaN' }))).status).toBe(401);
        expect((await post(body, standard(body, { id: 'a.b' }))).status).toBe(401);
        expect((await post('{"a":', standard('{"a":'))).body.message).toBe('Invalid JSON format');
    });

    test('works after json() if that keeps the body, and otherwise says what to change', async () => {
        const body = '{ "text": "สวัสดี" }'; // Not as JSON.stringify() would write it.
        const kept = await startReceiver({ secret }, { json: { rawBody: true } });
        expect((await kept.post(body, standard(body))).body.body).toEqual({ text: 'สวัสดี' });

        jest.spyOn(console, 'error').mockImplementation(() => {});
        const lost = await startReceiver({ secret }, { json: true });
        expect(await lost.post(body, standard(body))).toMatchObject({ status: 500, body: { message: expect.stringContaining('rawBody: true') } });
    });

    test('takes several secrets, or finds the one of a shop', async () => {
        const other = `whsec_${Buffer.alloc(24, 1).toString('base64')}`;
        const both = await startReceiver({ secret: [other, secret] });
        expect((await both.post('{}', standard('{}'))).status).toBe(200);
        const shops = await startReceiver({ secret: async (req) => ({ a: secret }[req.get('shop')]) });
        expect((await shops.post('{}', { ...standard('{}'), shop: 'a' })).status).toBe(200);
        expect((await shops.post('{}', { ...standard('{}'), shop: 'b' })).status).toBe(401);
    });

    test('takes a service of your own, and has a limit for the body', async () => {
        const provider = { encoding: 'hex', hasNoTimestamp: true, read: (req) => ({ id: req.get('x-id'), signatures: [req.get('x-signature') || ''] }) };
        const { post } = await startReceiver({ provider, secret: 'abc', limit: 10 });
        expect((await post('{"a":1}', { 'x-id': '1', 'x-signature': hmac('abc', '{"a":1}', 'hex') })).body.webhook).toEqual({ id: '1', timestamp: null });
        expect((await post('{"a":1000000}', {})).status).toBe(413);
    });

    test('a missing secret stops the application at the start', () => {
        for (const options of [{}, { secret: undefined }, { secret: '' }, { secret: [] }, { secret: 'short' }, { secret, provider: 'strip' }, { secret, provider: 'toString' }, { secret, max: 1 }]) {
            expect(() => rapidfyJs.receiveWebhook(options)).toThrow(TypeError);
        }
    });
});

describe('webhooks()', () => {
    const local = rapidfyJs.webhooks({ secret: SECRET, allowLocal: true, timeout: 300 });

    test('sends what receiveWebhook() accepts', async () => {
        const secret = local.secretOf('shop-7');
        const { base, app } = await startReceiver({ secret });
        const received = [];
        app.use((req, res, next) => { received.push(req.headers); next(); });
        const { status, duration } = await local.send({ url: `${base}/hook`, id: 'msg_1', secret, body: { type: 'order.paid', data: 'สวัสดี' } });
        expect([status, Number.isInteger(duration)]).toEqual([200, true]);
        expect(received[0]).toMatchObject({ 'content-type': 'application/json', 'webhook-id': 'msg_1' });
        await local.send({ url: `${base}/hook`, id: 'msg_1', secret: [local.secretOf('new'), secret], body: '{}' });
        await expect(local.send({ url: `${base}/hook`, id: 'msg_1', secret: local.secretOf('other'), body: '{}' })).rejects.toMatchObject({ answerStatus: 401 });
    });

    test('every receiver has a secret of its own, which stays the same', () => {
        const again = rapidfyJs.webhooks({ secret: SECRET });
        expect(again.secretOf('a')).toBe(local.secretOf('a'));
        expect(again.secretOf('a')).toMatch(/^whsec_[A-Za-z0-9+/]{43}=$/);
        expect(again.secretOf('a')).not.toBe(again.secretOf('b'));
        expect(() => rapidfyJs.webhooks().secretOf('a')).toThrow("needs the option 'secret'");
        for (const options of [{ secret: 'short' }, { secret: [SECRET, SECRET] }, { timeout: 0 }, { retries: 1 }]) expect(() => rapidfyJs.webhooks(options)).toThrow(TypeError);
    });

    test('says why it failed, and whether trying again can help', async () => {
        const app = rapidfyJs();
        app.post('/status/:status', (req, res) => res.redirect('/status/204', Number(req.params.status)));
        app.post('/slow', () => new Promise(() => {}));
        app.post('/endless', (req, res) => { const write = () => { while (!res.destroyed && res.write('x'.repeat(10_000))); }; res.on('drain', write); write(); });
        const { base } = await start(app);
        const send = (url) => local.send({ url, id: 'a', secret: local.secretOf('a'), body: {} }).then((result) => result, (err) => err);
        const moved = await send(`${base}/status/302`);
        expect([moved.message, moved.answerStatus, moved.retry]).toEqual(['The receiver answered with status 302', 302, undefined]);
        expect(await send(`${base}/status/500`)).toMatchObject({ answerStatus: 500 });
        expect(await send(`${base}/status/410`)).toMatchObject({ answerStatus: 410, retry: false });
        expect((await send(`${base}/slow`)).message).toBe('No answer within 300 ms');
        expect((await send(`${base}/endless`)).status).toBe(200);
        expect((await send('http://127.0.0.1:1/')).message).toContain('ECONNREFUSED');
        // An error of a service that is called is not an answer for the client of this application.
        expect(moved.status).toBeUndefined();
        for (const wrong of [{ id: 'a.b' }, { id: undefined }, { secret: undefined }, { secret: [] }, { body: undefined }]) {
            await expect(local.send({ url: base, id: 'a', secret: local.secretOf('a'), body: {}, ...wrong })).rejects.toThrow(TypeError);
        }
    });

    describe('only public addresses', () => {
        const strict = rapidfyJs.webhooks({ secret: SECRET });
        const send = (url) => strict.send({ url, id: 'a', secret: strict.secretOf('a'), body: {} });

        test.each([
            '127.0.0.1', '10.1.2.3', '172.31.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255',
            '::1', '::', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::127.0.0.1', '64:ff9b::7f00:1', '2002:7f00:1::', '2001:db8::1', 'ff02::1',
        ])('%s is not', (address) => expect(isPublic(address)).toBe(false));
        test.each(['1.1.1.1', '172.32.0.1', '100.128.0.1', '2606:4700:4700::1111'])('%s is', (address) => expect(isPublic(address)).toBe(true));

        test.each([
            'http://example.com', 'https://localhost/', 'https://a.localhost/', 'https://127.0.0.1/', 'https://2130706433/', 'https://0x7f.1/', 'https://[::1]/',
            'https://[::ffff:127.0.0.1]/', 'https://user:pass@example.com', 'file:///etc/passwd', 'example.com', '', undefined,
        ])('refuses %s without a request', async (url) => {
            expect(strict.checkUrl(url)).toEqual(expect.any(String));
            await expect(send(url)).rejects.toMatchObject({ name: 'WebhookError', retry: false });
        });

        test('refuses a name that leads to a private address, when it connects', async () => {
            const connections = jest.fn();
            const server = net.createServer(connections).listen(0, '127.0.0.1');
            await new Promise((resolve) => { server.once('listening', resolve); });
            jest.spyOn(dns, 'lookup').mockImplementation((name, options, callback) => callback(null, [{ address: '127.0.0.1', family: 4 }, { address: '::1', family: 6 }]));
            const url = `https://shop.example.com:${server.address().port}/`;
            expect(strict.checkUrl(url)).toBe(null);
            await expect(send(url)).rejects.toMatchObject({ message: 'shop.example.com is not a public address', retry: false });
            expect(connections).not.toHaveBeenCalled();
            server.close();
        });

        test('connects only to the public ones of several addresses', async () => {
            jest.spyOn(dns, 'lookup').mockImplementation((name, options, callback) => callback(null, [{ address: '10.0.0.1', family: 4 }, { address: '1.1.1.1', family: 4 }]));
            const { lookupPublic } = require('../src/webhooks/addresses');
            const look = (options) => new Promise((resolve) => { lookupPublic('a.com', options, (err, ...found) => resolve(found)); });
            expect(await look({ all: true })).toEqual([[{ address: '1.1.1.1', family: 4 }]]);
            expect(await look({})).toEqual(['1.1.1.1', 4]);
        });
    });
});
