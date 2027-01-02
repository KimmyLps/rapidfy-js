'use strict';

const rapidfyJs = require('..');
const { start, stopAll } = require('./helpers');

afterEach(stopAll);

const auth = rapidfyJs.auth({ secret: 'a secret that has at least 32 bytes' });
const token = auth.sign({ sub: 'kim' });

/** An application with the keys in memory. add(entry) returns a new key. */
async function startShop(options = {}) {
    const stored = new Map();
    const find = jest.fn(async (hash) => stored.get(hash) || null);
    const keys = rapidfyJs.apiKeys({ prefix: 'shop', find, ...options });
    const add = (entry) => {
        const { key, hash } = keys.create();
        stored.set(hash, entry);
        return key;
    };
    const app = rapidfyJs({ logErrors: false });
    app.use(rapidfyJs.json());
    app.get('/any', keys.requireKey, (req, res) => res.json(req.apiKey));
    app.get('/orders', keys.requireScope('orders:read'), (req, res) => res.json({ key: req.apiKey.id }));
    app.get('/both', keys.requireScope('orders:read', { or: auth.requireLogin }), (req, res) => res.json({ key: req.apiKey?.id, user: req.user?.sub }));
    app.get('/login-only', keys.requireScope('orders:read'), auth.requireLogin, (req, res) => res.json({}));
    app.docs();
    return { ...(await start(app)), app, keys, find, add, stored };
}

test('a key is long and random, and only its hash is needed to find it', () => {
    const keys = rapidfyJs.apiKeys({ prefix: 'shop', find: () => null });
    const { key, hash, start: begin } = keys.create();
    expect(key).toMatch(/^shop_[A-Za-z0-9]{40}$/);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(keys.hash(key)).toBe(hash);
    expect(begin).toBe(key.slice(0, 11));
    expect(keys.create().key).not.toBe(key);
});

test('lets a key in, and refuses others with a reason', async () => {
    const { json, add, find } = await startShop();
    const get = (key) => json('/any', { headers: key ? { 'X-API-Key': key } : {} });
    expect(await get(add({ id: 1, shop: 7 }))).toMatchObject({ status: 200, body: { id: 1, shop: 7 } });

    const missing = await get();
    expect(missing).toMatchObject({ status: 401, body: { message: 'Send an API key in the header X-API-Key' } });
    expect(missing.headers.get('www-authenticate')).toBe('ApiKey');
    expect(await get(`shop_${'a'.repeat(40)}`)).toMatchObject({ status: 401, body: { message: 'Invalid API key' } });

    find.mockClear();
    for (const wrong of ['a', `other_${'a'.repeat(40)}`, `shop_${'a'.repeat(41)}`, `${'x'.repeat(5000)}`]) expect((await get(wrong)).status).toBe(401);
    expect(find).not.toHaveBeenCalled(); // No query for what cannot be a key.
});

test('a key ends at its time', async () => {
    const { json, add } = await startShop();
    const get = async (expiresAt) => (await json('/any', { headers: { 'X-API-Key': add({ id: 1, expiresAt }) } })).status;
    expect(await get(new Date(Date.now() + 60_000))).toBe(200);
    expect(await get(new Date(Date.now() + 60_000).toISOString())).toBe(200);
    expect(await get(null)).toBe(200);
    expect(await get(new Date(Date.now() - 1))).toBe(401);
    expect(await get('not a date')).toBe(401);
});

test('a key can only do what its scopes say', async () => {
    const { json, add } = await startShop();
    const get = (entry) => json('/orders', { headers: { 'X-API-Key': add(entry) } });
    expect((await get({ id: 1, scopes: ['orders:read'] })).status).toBe(200);
    expect(await get({ id: 1, scopes: ['orders:write'] })).toMatchObject({ status: 403, body: { message: "This API key needs the scope 'orders:read'" } });
    expect((await get({ id: 1, scopes: [] })).status).toBe(403);
    expect((await get({ id: 1, scopes: 'orders:read' })).status).toBe(500); // A text would also contain parts of a scope.
});

test('a route can take a key or a login', async () => {
    const { json, add } = await startShop();
    const key = add({ id: 1, scopes: ['orders:read'] });
    const login = { Authorization: `Bearer ${token}` };
    expect((await json('/both', { headers: { 'X-API-Key': key } })).body).toEqual({ key: 1 });
    expect((await json('/both', { headers: login })).body).toEqual({ user: 'kim' });
    expect((await json('/both')).body.message).toBe('Login required');
    // Otherwise a key that was deleted would still seem to work in a browser with a login.
    expect((await json('/both', { headers: { ...login, 'X-API-Key': `shop_${'a'.repeat(40)}` } })).status).toBe(401);
    expect((await json('/login-only', { headers: { 'X-API-Key': key } })).status).toBe(401); // A key is no login.
});

test('the documentation shows every way in', async () => {
    const { json } = await startShop();
    const { body } = await json('/openapi.json');
    expect(body.components.securitySchemes).toEqual({
        apiKeyAuth: { type: 'apiKey', in: 'header', name: 'X-API-Key' },
        bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
    });
    expect(body.paths['/any'].get.security).toEqual([{ apiKeyAuth: [] }]);
    expect(body.paths['/both'].get.security).toEqual([{ apiKeyAuth: [] }, { bearerAuth: [] }]);
});

test('another system never gets the kept answer of someone else', async () => {
    const { add, app, keys, base } = await startShop();
    const cache = rapidfyJs.cache();
    const answer = (req, res) => res.json({ key: req.apiKey.id });
    app.get('/cached', keys.requireKey, cache.route(), answer);
    app.get('/cached-early', cache.route(), keys.requireKey, answer);
    app.post('/once', keys.requireKey, rapidfyJs.idempotency(), answer);
    const [one, two] = [add({ id: 1 }), add({ id: 2 })];
    const call = async (method, path, key) => (await fetch(base + path, { method, headers: { 'X-API-Key': key, 'Idempotency-Key': 'same' } })).json();
    for (const [method, path] of [['GET', '/cached'], ['GET', '/cached-early'], ['POST', '/once']]) {
        expect([await call(method, path, one), await call(method, path, two)]).toEqual([{ key: 1 }, { key: 2 }]);
    }
});

test('the prefix and the header can be changed, and wrong settings are refused', async () => {
    const { json, add } = await startShop({ prefix: 'my_app', header: 'X-Shop-Key' });
    const key = add({ id: 1 });
    expect(key).toMatch(/^my_app_/);
    expect((await json('/any', { headers: { 'X-Shop-Key': key } })).status).toBe(200);

    const find = () => null;
    for (const options of [{}, { find, prefix: 'a b' }, { find, prefix: '' }, { find, header: 'a b' }, { find, scopes: [] }]) {
        expect(() => rapidfyJs.apiKeys(options)).toThrow(TypeError);
    }
    const keys = rapidfyJs.apiKeys({ find });
    expect(() => keys.requireScope()).toThrow('scope');
    expect(() => keys.requireScope('a', { or: true })).toThrow('middleware');
});
