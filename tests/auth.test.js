'use strict';

const crypto = require('crypto');
const rapidfyJs = require('..');
const { start, stopAll } = require('./helpers');

afterEach(async () => {
    jest.restoreAllMocks();
    await stopAll();
});

const SECRET = 'a'.repeat(32);
const create = (options) => rapidfyJs({ logErrors: false, ...options });
const bearer = (token) => ({ headers: { authorization: `Bearer ${token}` } });
const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
/** Builds a token by hand, as another library or an attacker would. */
function forge(header, claims, secret = SECRET, digest = 'sha256') {
    const input = `${encode(header)}.${encode(claims)}`;
    return `${input}.${crypto.createHmac(digest, secret).update(input).digest('base64url')}`;
}
const later = () => Math.floor(Date.now() / 1000) + 60;
const HS256 = { alg: 'HS256', typ: 'JWT' };

describe('tokens', () => {
    test('a signed token gives its claims back', () => {
        const auth = rapidfyJs.auth({ secret: SECRET, expiresIn: '15m' });
        const claims = auth.verify(auth.sign({ sub: 7, name: 'สมชาย' }));
        expect(claims).toEqual({ sub: 7, name: 'สมชาย', iat: expect.any(Number), exp: claims.iat + 900 });
    });

    test('matches the format of RFC 7519', () => {
        const auth = rapidfyJs.auth({ secret: SECRET });
        const claims = { sub: '1', exp: later() };
        expect(auth.verify(forge(HS256, claims))).toEqual(claims);
        const [header, payload, signature] = auth.sign({ sub: '1' }).split('.');
        expect(JSON.parse(Buffer.from(header, 'base64url'))).toEqual(HS256);
        expect(signature).toBe(crypto.createHmac('sha256', SECRET).update(`${header}.${payload}`).digest('base64url'));
    });

    test.each([
        ['another secret', () => forge(HS256, { exp: later() }, 'b'.repeat(32))],
        ['alg none', () => `${encode({ alg: 'none' })}.${encode({ exp: later() })}.`],
        ['another algorithm', () => forge({ alg: 'HS512' }, { exp: later() }, SECRET, 'sha512')],
        ['a header that lies about the algorithm', () => forge({ alg: 'none' }, { exp: later() })],
        ['critical extensions it does not know', () => forge({ ...HS256, crit: ['b64'] }, { exp: later() })],
        ['changed claims', () => {
            const [header, , signature] = forge(HS256, { sub: 1, exp: later() }).split('.');
            return `${header}.${encode({ sub: 2, exp: later() })}.${signature}`;
        }],
        ['no expiry', () => forge(HS256, { sub: 1 })],
        ['a start in the future', () => forge(HS256, { exp: later(), nbf: later() })],
        ['claims that are not an object', () => forge(HS256, null)],
        ['a missing part', () => 'a.b'],
        ['nonsense', () => '..'],
        ['no text', () => undefined],
    ])('refuses %s', (name, token) => {
        const auth = rapidfyJs.auth({ secret: SECRET });
        expect(() => auth.verify(token())).toThrow(expect.objectContaining({ status: 401, message: 'Invalid token' }));
    });

    test('refuses an expired token with its own message', () => {
        const auth = rapidfyJs.auth({ secret: SECRET });
        const token = auth.sign({ sub: 1 }, { expiresIn: 30 });
        jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 31000);
        expect(() => auth.verify(token)).toThrow(expect.objectContaining({ status: 401, message: 'Token expired' }));
    });

    test('checks issuer and audience', () => {
        const auth = rapidfyJs.auth({ secret: SECRET, issuer: 'shop', audience: 'web' });
        expect(auth.verify(auth.sign({}))).toMatchObject({ iss: 'shop', aud: 'web' });
        expect(auth.verify(forge(HS256, { iss: 'shop', aud: ['app', 'web'], exp: later() })).iss).toBe('shop');
        expect(() => auth.verify(forge(HS256, { iss: 'blog', aud: 'web', exp: later() }))).toThrow('Invalid token');
        expect(() => auth.verify(forge(HS256, { iss: 'shop', aud: 'app', exp: later() }))).toThrow('Invalid token');
        expect(() => auth.verify(forge(HS256, { iss: 'shop', exp: later() }))).toThrow('Invalid token');
    });

    test('an old secret still verifies after a change, but no longer signs', () => {
        const before = rapidfyJs.auth({ secret: SECRET });
        const after = rapidfyJs.auth({ secret: ['n'.repeat(32), SECRET] });
        expect(after.verify(before.sign({ sub: 1 })).sub).toBe(1);
        expect(() => before.verify(after.sign({ sub: 1 }))).toThrow('Invalid token');
    });

    test('mistakes in the set-up are reported at start-up', () => {
        expect(() => rapidfyJs.auth()).toThrow(/secret/);
        expect(() => rapidfyJs.auth({ secret: undefined })).toThrow(/secret/);
        expect(() => rapidfyJs.auth({ secret: [] })).toThrow(/secret/);
        expect(() => rapidfyJs.auth({ secret: 'short' })).toThrow(/32/);
        expect(() => rapidfyJs.auth({ secret: SECRET, expiresIn: 'soon' })).toThrow(/expiresIn/);
        expect(() => rapidfyJs.auth({ secret: SECRET, expiresIn: 0 })).toThrow(/expiresIn/);
        expect(() => rapidfyJs.auth({ secret: SECRET, expires: '1h' })).toThrow(/Unknown auth option 'expires'/);
        expect(() => rapidfyJs.auth({ secret: SECRET }).sign('kim')).toThrow(/object/);
        expect(() => rapidfyJs.auth({ secret: SECRET }).requireRole()).toThrow(/role/);
        expect(() => rapidfyJs.auth({ secret: SECRET }).requireRole(undefined)).toThrow(/role/);
    });
});

describe('protected routes', () => {
    test('requireLogin sets req.user', async () => {
        const auth = rapidfyJs.auth({ secret: SECRET });
        const app = create();
        app.get('/me', auth.requireLogin, (req, res) => res.json(req.user.sub));
        const { fetch: request, json } = await start(app);

        expect(await json('/me', bearer(auth.sign({ sub: 'kim' })))).toMatchObject({ status: 200, body: 'kim' });
        const missing = await request('/me');
        expect([missing.status, missing.headers.get('www-authenticate')]).toEqual([401, 'Bearer']);
        expect((await missing.json()).message).toBe('Login required');
        const wrong = await request('/me', bearer('a.b.c'));
        expect([wrong.status, wrong.headers.get('www-authenticate')]).toEqual([401, 'Bearer error="invalid_token"']);
    });

    test('optionalLogin lets visitors in, but not with a bad token', async () => {
        const auth = rapidfyJs.auth({ secret: SECRET });
        const app = create();
        app.use(auth.optionalLogin);
        app.get('/', (req, res) => res.json(req.user ? req.user.sub : null));
        const { json } = await start(app);
        expect((await json('/')).body).toBe(null);
        expect((await json('/', bearer(auth.sign({ sub: 'kim' })))).body).toBe('kim');
        expect((await json('/', bearer('a.b.c'))).status).toBe(401);
    });

    test('requireRole accepts any of the roles, and checks the login itself', async () => {
        const auth = rapidfyJs.auth({ secret: SECRET });
        const app = create();
        app.get('/', auth.requireRole('admin', 'editor'), (req, res) => res.json('ok'));
        const { fetch: request } = await start(app);
        const status = async (claims) => (await request('/', claims && bearer(auth.sign(claims)))).status;
        expect(await status()).toBe(401);
        expect(await status({ roles: ['viewer', 'editor'] })).toBe(200);
        expect(await status({ role: 'admin' })).toBe(200);
        expect(await status({ roles: ['viewer'] })).toBe(403);
        expect(await status({ roles: 'administrator' })).toBe(403);
        expect(await status({ roles: { admin: true } })).toBe(403);
        expect(await status({})).toBe(403);
    });

    test('a role from somewhere else than this login does not count', async () => {
        const auth = rapidfyJs.auth({ secret: SECRET });
        const app = create();
        app.use((req, res, next) => { req.user = { roles: ['admin'] }; next(); });
        app.get('/', auth.requireRole('admin'), (req, res) => res.json('ok'));
        const { fetch: request } = await start(app);
        expect((await request('/')).status).toBe(401);
        expect((await request('/', bearer(auth.sign({ roles: [] })))).status).toBe(403);
    });

    test('guards a whole router', async () => {
        const auth = rapidfyJs.auth({ secret: SECRET });
        const app = create();
        app.group('/admin', auth.requireRole('admin'), (admin) => admin.get('/stats', (req, res) => res.json('ok')));
        const { fetch: request } = await start(app);
        expect((await request('/admin/stats')).status).toBe(401);
        expect((await request('/admin/stats', bearer(auth.sign({ roles: ['admin'] })))).status).toBe(200);
    });

    test('loadUser replaces the claims, runs once per request and can refuse', async () => {
        const users = new Map([['1', { id: 1, role: 'admin' }]]);
        const loadUser = jest.fn(async (claims) => users.get(claims.sub));
        const auth = rapidfyJs.auth({ secret: SECRET, loadUser });
        const app = create();
        app.use(auth.requireLogin);
        app.get('/', auth.requireRole('admin'), (req, res) => res.json(req.user));
        const { json } = await start(app);
        const options = bearer(auth.sign({ sub: '1' }));

        expect((await json('/', options)).body).toEqual({ id: 1, role: 'admin' });
        expect(loadUser).toHaveBeenCalledTimes(1);
        users.get('1').role = 'viewer';
        expect((await json('/', options)).status).toBe(403);
        users.delete('1');
        expect((await json('/', options)).status).toBe(401);
        loadUser.mockRejectedValueOnce(new Error('database is down'));
        expect((await json('/', options)).status).toBe(500);
    });

    test('getToken reads the token from a cookie', async () => {
        const auth = rapidfyJs.auth({ secret: SECRET, getToken: (req) => req.cookies.session });
        const app = create();
        app.get('/', auth.requireLogin, (req, res) => res.json(req.user.sub));
        const { json } = await start(app);
        expect((await json('/', { headers: { cookie: `session=${auth.sign({ sub: 'kim' })}` } })).body).toBe('kim');
        expect((await json('/', bearer(auth.sign({ sub: 'kim' })))).status).toBe(401);
    });
});

describe('passwords', () => {
    test('only the right password matches', async () => {
        const hash = await rapidfyJs.hashPassword('รหัสผ่าน 1');
        expect(hash).toMatch(/^\$scrypt\$ln=15,r=8,p=3\$[\w+/]{22}\$[\w+/]{43}$/);
        expect(await rapidfyJs.verifyPassword('รหัสผ่าน 1', hash)).toBe(true);
        expect(await rapidfyJs.verifyPassword('รหัสผ่าน 2', hash)).toBe(false);
        expect(await rapidfyJs.hashPassword('รหัสผ่าน 1')).not.toBe(hash);
    });

    test('a different way to type the same characters matches', async () => {
        const hash = await rapidfyJs.hashPassword('caf\u00e9');
        expect(await rapidfyJs.verifyPassword('cafe\u0301', hash)).toBe(true);
    });

    test('an unknown user takes as long as a wrong password', async () => {
        const scrypt = jest.spyOn(crypto, 'scrypt');
        expect(await rapidfyJs.verifyPassword('x', undefined)).toBe(false);
        expect(await rapidfyJs.verifyPassword('x', null)).toBe(false);
        expect(scrypt).toHaveBeenCalledTimes(2);
    });

    test('wrong types and unknown hashes', async () => {
        const hash = await rapidfyJs.hashPassword('x');
        expect(await rapidfyJs.verifyPassword(undefined, hash)).toBe(false);
        expect(await rapidfyJs.verifyPassword(['x'], hash)).toBe(false);
        await expect(rapidfyJs.hashPassword('')).rejects.toThrow(TypeError);
        await expect(rapidfyJs.hashPassword(undefined)).rejects.toThrow(TypeError);
        await expect(rapidfyJs.verifyPassword('x', '$2b$10$abc')).rejects.toThrow(/hashPassword/);
    });
});
