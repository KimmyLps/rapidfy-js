'use strict';

const rapidfyJs = require('..');
const { start, stopAll } = require('./helpers');

// How the store counts is tested with a real server in databases.live.js.
afterEach(async () => {
    jest.restoreAllMocks();
    await stopAll();
});

async function serve(options) {
    const app = rapidfyJs({ logErrors: false });
    app.use(rapidfyJs.rateLimit(options));
    app.get('/', (req, res) => res.json(null));
    return (await start(app)).fetch;
}
const failing = () => ({ increment: async () => { throw new Error('ECONNREFUSED'); } });

test('a store that fails gives 503', async () => {
    const request = await serve({ store: failing() });
    const response = await request('/');
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain('ECONNREFUSED');
});

test('passOnStoreError answers without a limit and reports each outage once', async () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    let down = true;
    const store = { increment: async () => { if (down) throw new Error('ECONNREFUSED'); return { count: 1, resetAt: Date.now() + 1000 }; } };
    const request = await serve({ store, passOnStoreError: true });
    const statuses = async () => [(await request('/')).status, (await request('/')).status];
    expect(await statuses()).toEqual([200, 200]);
    expect(log).toHaveBeenCalledTimes(1);
    down = false;
    expect((await request('/')).headers.get('ratelimit-limit')).toBe('100');
    down = true;
    await request('/');
    expect(log).toHaveBeenCalledTimes(2);
});

test('redisStore gives up on a server that does not answer', async () => {
    const store = rapidfyJs.redisStore({ eval: () => new Promise(() => {}) }, { prefix: 'slow:', timeout: 20 });
    await expect(store.increment('a', 1000)).rejects.toThrow(/20 ms/);
});

test('redisStore reports mistakes at start-up', () => {
    const client = { eval: async () => [1, 1000] };
    expect(() => rapidfyJs.redisStore()).toThrow(/client/);
    expect(() => rapidfyJs.redisStore({})).toThrow(/client/);
    rapidfyJs.redisStore(client);
    rapidfyJs.redisStore(client, { prefix: 'login:' });
    // Two limits with one prefix would add up their requests.
    expect(() => rapidfyJs.redisStore(client, { prefix: 'login:' })).toThrow(/prefix/);
});

test('addresses of one IPv6 network count together', async () => {
    const app = rapidfyJs({ logErrors: false, trustProxy: 1 });
    app.use(rapidfyJs.rateLimit());
    app.get('/', (req, res) => res.json(req.ip));
    const { fetch: request } = await start(app);
    const remaining = async (ip) => (await request('/', { headers: { 'x-forwarded-for': ip } })).headers.get('ratelimit-remaining');
    expect(await remaining('2001:db8:1:2::1')).toBe('99');
    expect(await remaining('2001:0DB8:1:2:ffff::9')).toBe('98');
    expect(await remaining('2001:db8:1:2:3:4:5.6.7.8')).toBe('97');
    expect(await remaining('2001:db8:1:3::1')).toBe('99');
    expect(await remaining('2001:db8::1')).toBe('99');
    expect(await remaining('192.0.2.1')).toBe('99');
    expect(await remaining('192.0.2.2')).toBe('99');
    expect(await remaining('::ffff:192.0.2.2')).toBe('98');
});

test('an IPv4 address inside of an IPv6 one is read in every spelling', async () => {
    const app = rapidfyJs({ logErrors: false, trustProxy: 1 });
    app.get('/', (req, res) => res.json(req.ip));
    const { fetch: request } = await start(app);
    const read = async (ip) => (await request('/', { headers: { 'x-forwarded-for': ip } })).json();
    for (const ip of ['::ffff:192.0.2.10', '::FFFF:192.0.2.10', '::ffff:c000:20a', '0:0:0:0:0:ffff:192.0.2.10', '0:0::ffff:C000:020A']) {
        expect([ip, await read(ip)]).toEqual([ip, '192.0.2.10']);
    }
    for (const ip of ['::1', '2001:db8::ffff:c000:20a', '::ffff:0:c000:20a']) expect(await read(ip)).toBe(ip);
});
