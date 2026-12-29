'use strict';

const crypto = require('crypto');
const HttpError = require('../core/HttpError');
const parseDuration = require('../utils/duration');
const { signature, isEqual } = require('./jwt');
const MemorySessions = require('./memory-sessions');
const createSessionSockets = require('./session-sockets');
const unauthorized = require('./unauthorized');

const OPTIONS = ['store', 'expiresIn', 'reuseWindow', 'instantLogout'];
const STORE_METHODS = ['create', 'get', 'replace', 'delete', 'deleteUser'];

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function readOptions(options, lifetime) {
    if (!isObject(options)) throw new TypeError('The sessions option of auth() must be true or an object');
    for (const name of Object.keys(options)) {
        if (!OPTIONS.includes(name)) throw new TypeError(`Unknown sessions option '${name}'`);
    }
    const { expiresIn = '30d', reuseWindow = 10, instantLogout = true } = options;
    const store = 'store' in options ? options.store : new MemorySessions();
    if (!store || !STORE_METHODS.every((name) => typeof store[name] === 'function')) {
        throw new TypeError(`sessions.store needs the methods ${STORE_METHODS.join(', ')}, e.g. redisSessions(client)`);
    }
    if (!Number.isFinite(reuseWindow) || reuseWindow < 0) throw new TypeError('sessions.reuseWindow must be a number of seconds');
    const sessionLifetime = parseDuration(expiresIn, 'sessions.expiresIn');
    if (sessionLifetime <= lifetime) throw new TypeError('sessions.expiresIn must be longer than expiresIn, the lifetime of an access token');
    return { store, sessionLifetime, reuseWindow, instantLogout };
}

/** Calls the store. Whatever goes wrong there is no fault of the client, and its details are not for the client. */
async function ask(store, method, ...args) {
    try {
        return await store[method](...args);
    } catch (err) {
        throw new HttpError(503, undefined, { cause: err, expose: false });
    }
}

const disabled = async () => { throw new TypeError('Turn on the sessions option of auth() first, e.g. auth({ secret, sessions: true })'); };

/**
 * Logins that can be extended and ended.
 *
 * A refresh token is `<session id>.<count>.<signature>`. Every refresh raises the count of the session, so a
 * token with a lower count has been used before: somebody has a copy, and the session ends. As the signature
 * can be calculated again, the store holds nothing that lets a reader of the database log in.
 *
 * @param {boolean|object} options
 * @param {object} [options.store] - Default: memorySessions().
 * @param {string|number} [options.expiresIn='30d'] - How long a login lasts without a refresh.
 * @param {number} [options.reuseWindow=10] - Seconds in which the previous refresh token still works, for
 *   requests that are sent at the same time and answers that get lost.
 * @param {boolean} [options.instantLogout=true] - Look the session up on every request.
 */
function createSessions(options, { secrets, issuer, audience, lifetime, sign }) {
    if (!options) return { check: () => {}, login: disabled, refresh: disabled, logout: disabled, logoutAll: disabled };
    const { store, sessionLifetime, reuseWindow, instantLogout } = readOptions(options === true ? {} : options, lifetime);

    // The first word keeps these signatures apart from those of access tokens, which use the same secret.
    const scope = `refresh:${JSON.stringify([issuer, audience])}:`;
    const createToken = (id, count) => `${id}.${count}.${signature(`${scope}${id}.${count}`, secrets[0])}`;

    function readToken(token) {
        const match = typeof token === 'string' && /^([\w-]{22})\.(\d{1,15})\.([\w-]{43})$/.exec(token);
        if (!match) return null;
        const [, id, count, actual] = match;
        if (!secrets.some((secret) => isEqual(signature(`${scope}${id}.${count}`, secret), actual))) return null;
        return { id, count: Number(count) };
    }

    async function find(id) {
        const session = await ask(store, 'get', id);
        return session && session.expiresAt > Date.now() ? session : null;
    }

    const sockets = createSessionSockets(store, find);

    async function end(id) {
        await ask(store, 'delete', id);
        sockets.announce({ sid: id });
    }

    const createAnswer = (id, { claims, count, expiresAt }) => ({
        token: sign({ ...claims, sid: id }),
        refreshToken: createToken(id, count),
        expiresIn: lifetime,
        refreshExpiresIn: Math.max(Math.floor((expiresAt - Date.now()) / 1000), 0),
    });

    async function login(claims) {
        if (!isObject(claims) || !['string', 'number'].includes(typeof claims.sub) || claims.sub === '') {
            throw new TypeError('login() needs claims with the id of the user in `sub`');
        }
        const id = crypto.randomBytes(16).toString('base64url');
        const now = Date.now();
        const session = {
            user: String(claims.sub), claims: structuredClone(claims), count: 1, refreshedAt: now, expiresAt: now + sessionLifetime * 1000,
        };
        await ask(store, 'create', id, session);
        return createAnswer(id, session);
    }

    async function refresh(token, renewClaims) {
        const sent = readToken(token);
        if (!sent) throw unauthorized('Invalid refresh token', true);
        const { id, count } = sent;
        let session = await find(id);

        if (session && session.count === count) {
            let { claims } = session;
            if (renewClaims) {
                const renewed = await renewClaims(structuredClone(claims));
                if (!renewed) {
                    await end(id);
                    throw unauthorized('Invalid refresh token', true);
                }
                claims = { ...renewed, sub: claims.sub };
            }
            const now = Date.now();
            const next = { ...session, claims, count: count + 1, refreshedAt: now, expiresAt: now + sessionLifetime * 1000 };
            if (await ask(store, 'replace', id, count, next)) return createAnswer(id, next);
            session = await find(id); // Another request was faster, or the user has logged out.
        }

        if (!session) throw unauthorized('Invalid refresh token', true);
        if (session.count === count + 1 && Date.now() - session.refreshedAt < reuseWindow * 1000) return createAnswer(id, session);
        await end(id);
        throw unauthorized('Invalid refresh token', true);
    }

    async function logout(token) {
        const sent = readToken(token);
        if (sent) await end(sent.id);
    }

    async function logoutAll(user) {
        if (!['string', 'number'].includes(typeof user) || user === '') throw new TypeError('logoutAll() needs the id of a user');
        await ask(store, 'deleteUser', String(user));
        sockets.announce({ user: String(user) });
    }

    /** Refuses the access tokens of a session that has ended. Tokens from sign() belong to none. */
    async function check(req, claims) {
        const { sid } = claims;
        if (sid === undefined) return;
        if (req.isWebSocket) {
            try {
                await sockets.watch(req, claims);
            } catch (err) {
                throw new HttpError(503, undefined, { cause: err, expose: false });
            }
        }
        if (instantLogout && !await find(sid)) throw unauthorized('Session ended', true);
    }

    return { login, refresh, logout, logoutAll, check };
}

module.exports = createSessions;
