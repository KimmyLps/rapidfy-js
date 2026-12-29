'use strict';

const rapidfyJs = require('..');
const { start, stopAll } = require('./helpers');

let now;
beforeEach(() => {
    now = Date.now();
    jest.spyOn(Date, 'now').mockImplementation(() => now);
});
afterEach(async () => {
    jest.restoreAllMocks();
    await stopAll();
});

const SECRET = 's'.repeat(32);
const create = (sessions = true, options) => rapidfyJs.auth({ secret: SECRET, expiresIn: '15m', sessions, ...options });
const bearer = (token) => ({ headers: { authorization: `Bearer ${token}` } });
const pass = (seconds) => { now += seconds * 1000; };
const refused = expect.objectContaining({ status: 401, message: 'Invalid refresh token' });

/** An application with one route for users; returns the status that a token gets there. */
async function guard(auth) {
    const app = rapidfyJs({ logErrors: false });
    app.get('/me', auth.requireLogin, (req, res) => res.json(req.user));
    const { json } = await start(app);
    return async (token) => (await json('/me', bearer(token))).status;
}

describe('refresh', () => {
    test('login gives an access token and a refresh token', async () => {
        const auth = create({ expiresIn: '30d' });
        const tokens = await auth.login({ sub: 7, roles: ['admin'] });
        expect(tokens).toEqual({ token: expect.any(String), refreshToken: expect.any(String), expiresIn: 900, refreshExpiresIn: 30 * 86400 });
        expect(auth.verify(tokens.token)).toMatchObject({ sub: 7, roles: ['admin'], exp: Math.floor(now / 1000) + 900 });
        expect(() => auth.verify(tokens.refreshToken)).toThrow('Invalid token');
        await expect(auth.refresh(tokens.token)).rejects.toEqual(refused);
    });

    test('gives new tokens for the same user', async () => {
        const auth = create();
        const status = await guard(auth);
        const first = await auth.login({ sub: 7, roles: ['admin'] });
        pass(1000);
        expect(await status(first.token)).toBe(401);
        const second = await auth.refresh(first.refreshToken);
        expect(second.refreshToken).not.toBe(first.refreshToken);
        expect(auth.verify(second.token)).toMatchObject({ sub: 7, roles: ['admin'] });
        expect(await status(second.token)).toBe(200);
    });

    test('a session ends when it is not refreshed for its lifetime', async () => {
        const auth = create({ expiresIn: '1d' });
        let tokens = await auth.login({ sub: 7 });
        for (let i = 0; i < 3; i++) {
            pass(86000);
            tokens = await auth.refresh(tokens.refreshToken);
        }
        pass(86401);
        await expect(auth.refresh(tokens.refreshToken)).rejects.toEqual(refused);
    });

    test('a refresh token that was used before ends the session, for the thief and the user', async () => {
        const auth = create();
        const status = await guard(auth);
        const stolen = await auth.login({ sub: 7 });
        const other = await auth.login({ sub: 7 });
        const current = await auth.refresh(stolen.refreshToken);
        pass(11);
        await expect(auth.refresh(stolen.refreshToken)).rejects.toEqual(refused);
        await expect(auth.refresh(current.refreshToken)).rejects.toEqual(refused);
        expect(await status(current.token)).toBe(401);
        expect(await status(other.token)).toBe(200);
    });

    test('several requests at once, or a lost answer, get the same refresh token', async () => {
        const auth = create();
        const { refreshToken } = await auth.login({ sub: 7 });
        const results = await Promise.all([1, 2, 3].map(() => auth.refresh(refreshToken)));
        pass(9);
        results.push(await auth.refresh(refreshToken));
        expect(new Set(results.map((tokens) => tokens.refreshToken)).size).toBe(1);
        expect((await auth.refresh(results[0].refreshToken)).refreshToken).not.toBe(results[0].refreshToken);
        // Two steps behind is never an accident.
        await expect(auth.refresh(refreshToken)).rejects.toEqual(refused);
    });

    test('reuseWindow: 0 allows no second use at all', async () => {
        const auth = create({ reuseWindow: 0 });
        const { refreshToken } = await auth.login({ sub: 7 });
        await auth.refresh(refreshToken);
        await expect(auth.refresh(refreshToken)).rejects.toEqual(refused);
    });

    test('new claims replace the old ones, and no claims end the session', async () => {
        const auth = create();
        const first = await auth.login({ sub: 7, roles: ['admin'] });
        const second = await auth.refresh(first.refreshToken, async (claims) => {
            expect(claims).toEqual({ sub: 7, roles: ['admin'] });
            return { roles: ['viewer'] };
        });
        expect(auth.verify(second.token)).toMatchObject({ sub: 7, roles: ['viewer'] });
        const third = await auth.refresh(second.refreshToken);
        expect(auth.verify(third.token).roles).toEqual(['viewer']);
        await expect(auth.refresh(third.refreshToken, () => null)).rejects.toEqual(refused);
        await expect(auth.refresh(third.refreshToken)).rejects.toEqual(refused);
    });

    test('an error while the claims are loaded leaves the refresh token usable', async () => {
        const auth = create();
        const { refreshToken } = await auth.login({ sub: 7 });
        await expect(auth.refresh(refreshToken, async () => { throw new Error('database is down'); })).rejects.toThrow('database is down');
        pass(60);
        await expect(auth.refresh(refreshToken)).resolves.toBeDefined();
    });

    test('refuses changed, foreign and missing tokens', async () => {
        const auth = create();
        const { refreshToken } = await auth.login({ sub: 7 });
        const [id, count, signature] = refreshToken.split('.');
        const foreign = await create(true, { secret: 'x'.repeat(32) }).login({ sub: 7 });
        for (const token of [`${id}.${Number(count) + 1}.${signature}`, `${id}.${count}.`, foreign.refreshToken, 'a.b.c', '', undefined, null, 7, [refreshToken]]) {
            await expect(auth.refresh(token)).rejects.toEqual(refused);
        }
        await expect(auth.refresh(refreshToken)).resolves.toBeDefined();
    });

    test('a refresh token does not work for another audience that shares the secret and the store', async () => {
        const sessions = { store: rapidfyJs.memorySessions() };
        const { refreshToken } = await create(sessions, { audience: 'web' }).login({ sub: 7 });
        await expect(create(sessions, { audience: 'admin' }).refresh(refreshToken)).rejects.toEqual(refused);
        await expect(create(sessions, { audience: 'web' }).refresh(refreshToken)).resolves.toBeDefined();
    });

    test('a secret can be replaced without logging everyone out', async () => {
        const sessions = { store: rapidfyJs.memorySessions() };
        const { refreshToken } = await create(sessions).login({ sub: 7 });
        const { refreshToken: renewed } = await create(sessions, { secret: ['n'.repeat(32), SECRET] }).refresh(refreshToken);
        await expect(create(sessions, { secret: 'n'.repeat(32) }).refresh(renewed)).resolves.toBeDefined();
    });
});

describe('logout', () => {
    test('ends the session at once, and only that one', async () => {
        const auth = create();
        const status = await guard(auth);
        const phone = await auth.login({ sub: 7 });
        const laptop = await auth.login({ sub: 7 });
        await auth.logout(phone.refreshToken);
        expect(await status(phone.token)).toBe(401);
        await expect(auth.refresh(phone.refreshToken)).rejects.toEqual(refused);
        expect(await status(laptop.token)).toBe(200);
        await auth.logout(phone.refreshToken);
        await auth.logout('nonsense');
        await auth.logout(undefined);
    });

    test('logoutAll ends every session of one user', async () => {
        const auth = create();
        const status = await guard(auth);
        const mine = [await auth.login({ sub: 7 }), await auth.login({ sub: '7' })];
        const other = await auth.login({ sub: 8 });
        await auth.logoutAll(7);
        expect(await Promise.all([...mine, other].map(({ token }) => status(token)))).toEqual([401, 401, 200]);
        await expect(auth.logoutAll(undefined)).rejects.toThrow(TypeError);
    });

    test('a logout during a refresh wins', async () => {
        const auth = create();
        const { refreshToken } = await auth.login({ sub: 7 });
        await expect(auth.refresh(refreshToken, async (claims) => {
            await auth.logout(refreshToken);
            return claims;
        })).rejects.toEqual(refused);
        await expect(auth.refresh(refreshToken)).rejects.toEqual(refused);
    });

    test('instantLogout: false checks no session per request, so the access token lasts until it expires', async () => {
        const store = rapidfyJs.memorySessions();
        const get = jest.spyOn(store, 'get');
        const auth = create({ store, instantLogout: false });
        const status = await guard(auth);
        const { token, refreshToken } = await auth.login({ sub: 7 });
        await auth.logout(refreshToken);
        expect(await status(token)).toBe(200);
        expect(get).not.toHaveBeenCalled();
        pass(901);
        expect(await status(token)).toBe(401);
    });

    test('tokens from sign() belong to no session and still work', async () => {
        const auth = create();
        expect(await (await guard(auth))(auth.sign({ sub: 7 }))).toBe(200);
    });
});

test('a store that fails gives 503 and no details', async () => {
    const down = async () => { throw new Error('redis://secret-host is down'); };
    const store = { create: down, get: down, replace: down, delete: down, deleteUser: down };
    const auth = create({ store });
    const unavailable = expect.objectContaining({ status: 503, expose: false });
    await expect(auth.login({ sub: 7 })).rejects.toEqual(unavailable);
    await expect(auth.logoutAll(7)).rejects.toEqual(unavailable);
    const { token, refreshToken } = await create().login({ sub: 7 });
    await expect(auth.refresh(refreshToken)).rejects.toEqual(unavailable);
    await expect(auth.logout(refreshToken)).rejects.toEqual(unavailable);
    expect(await (await guard(auth))(token)).toBe(503);
});

test('the memory store forgets sessions that ended', async () => {
    const store = rapidfyJs.memorySessions();
    const auth = create({ store, expiresIn: '1h' });
    for (let i = 0; i < 5; i++) await auth.login({ sub: i });
    expect(store.size).toBe(5);
    pass(3700);
    await auth.login({ sub: 9 });
    expect(store.size).toBe(1);
});

test('mistakes in the set-up are reported', async () => {
    expect(() => create({ expires: '1d' })).toThrow(/Unknown sessions option 'expires'/);
    expect(() => create({ expiresIn: '15m' })).toThrow(/longer/);
    expect(() => create({ expiresIn: 'soon' })).toThrow(/sessions.expiresIn/);
    expect(() => create({ reuseWindow: -1 })).toThrow(/reuseWindow/);
    expect(() => create({ store: {} })).toThrow(/store/);
    expect(() => create({ store: undefined })).toThrow(/store/); // A missing variable must not mean "in memory".
    expect(() => create('30d')).toThrow(/sessions/);
    expect(() => rapidfyJs.redisSessions({})).toThrow(/redis/);
    const auth = create();
    for (const claims of [{}, { sub: '' }, { sub: {} }, null, 'kim']) await expect(auth.login(claims)).rejects.toThrow(TypeError);
    await expect(create(false).login({ sub: 7 })).rejects.toThrow(/sessions/);
    await expect(rapidfyJs.auth({ secret: SECRET }).refresh('x')).rejects.toThrow(/sessions/);
});
