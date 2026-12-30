'use strict';

const HttpError = require('../core/HttpError');
const parseDuration = require('../utils/duration');
const { signToken, readToken } = require('./jwt');
const createSessions = require('./sessions');
const unauthorized = require('./unauthorized');

const OPTIONS = ['secret', 'expiresIn', 'issuer', 'audience', 'getToken', 'getRoles', 'loadUser', 'sessions'];

function toSecrets(secret) {
    const secrets = [].concat(secret === undefined || secret === null ? [] : secret);
    if (secrets.length === 0) throw new TypeError('auth() needs a secret, e.g. process.env.JWT_SECRET');
    for (const item of secrets) {
        if ((typeof item !== 'string' && !Buffer.isBuffer(item)) || Buffer.byteLength(item) < 32) {
            throw new TypeError('The secret for auth() must have at least 32 bytes, or its tokens can be forged');
        }
    }
    return secrets;
}

const MAX_TIMER = 2 ** 31 - 1; // About 24 days. Node.js runs a longer timer at once.

const defaultRoles = (user) => user.roles || user.role;

/**
 * Login with JSON Web Tokens, and access by role.
 * @param {object} options
 * @param {string|Buffer|Array} options.secret - At least 32 bytes. In a list the first one signs and all of
 *   them verify, so that a secret can be replaced without logging everyone out.
 * @param {string|number} [options.expiresIn='1h'] - Seconds, or a text such as '15m' or '7d'.
 * @param {string} [options.issuer] - Added to new tokens and required in received ones.
 * @param {string} [options.audience] - Added to new tokens and required in received ones.
 * @param {(req) => string} [options.getToken] - Default: the "Authorization: Bearer" header.
 * @param {(claims, req) => object} [options.loadUser] - Turns the claims into `req.user`. Without a
 *   result the request gets a 401 answer, e.g. for deleted users.
 * @param {(user) => string|string[]} [options.getRoles] - Default: `user.roles` or `user.role`.
 * @param {boolean|object} [options.sessions] - Turns on login(), refresh(), logout() and logoutAll(). See sessions.js.
 */
function auth(options = {}) {
    for (const name of Object.keys(options)) {
        if (!OPTIONS.includes(name)) throw new TypeError(`Unknown auth option '${name}'`);
    }
    const { issuer, audience, loadUser, getToken = (req) => req.bearerToken(), getRoles = defaultRoles } = options;
    const secrets = toSecrets(options.secret);
    const lifetime = parseDuration(options.expiresIn === undefined ? '1h' : options.expiresIn, 'expiresIn');
    // Requests this login has checked. req.user is no proof, because any middleware can set it.
    const checked = new WeakMap();
    // When the token of a request ends, in milliseconds; null for a visitor without one.
    const expiry = new WeakMap();

    function sign(claims, { expiresIn } = {}) {
        if (claims === null || typeof claims !== 'object' || Array.isArray(claims)) throw new TypeError('sign() needs an object with claims');
        const now = Math.floor(Date.now() / 1000);
        return signToken({
            ...claims,
            ...(issuer === undefined ? {} : { iss: issuer }),
            ...(audience === undefined ? {} : { aud: audience }),
            iat: now,
            exp: now + (expiresIn === undefined ? lifetime : parseDuration(expiresIn, 'expiresIn')),
        }, secrets[0]);
    }

    function verify(token) {
        const claims = readToken(token, secrets);
        const now = Date.now() / 1000;
        if (!claims || typeof claims.exp !== 'number'
            || (claims.nbf !== undefined && !(claims.nbf <= now))
            || (issuer !== undefined && claims.iss !== issuer)
            || (audience !== undefined && ![].concat(claims.aud).includes(audience))) {
            throw unauthorized('Invalid token', true);
        }
        if (claims.exp <= now) throw unauthorized('Token expired', true);
        return claims;
    }

    const sessions = createSessions(options.sessions, { secrets, issuer, audience, lifetime, sign });

    async function accept(req, token) {
        const claims = verify(token);
        await sessions.check(req, claims);
        const user = loadUser ? await loadUser(claims, req) : claims;
        if (!user) throw unauthorized('Invalid token', true);
        checked.set(req, user);
        expiry.set(req, claims.exp * 1000);
        req.user = user;
        return user;
    }

    async function requireUser(req) {
        if (checked.has(req)) return checked.get(req);
        const token = getToken(req);
        if (!token) throw unauthorized('Login required', false);
        return accept(req, token);
    }

    async function requireLogin(req, res, next) {
        await requireUser(req);
        return next();
    }

    async function optionalLogin(req, res, next) {
        const token = getToken(req);
        if (token) await accept(req, token);
        else {
            req.user = null;
            expiry.set(req, null);
        }
        return next();
    }

    /** Closes a WebSocket when the token it was opened with expires. */
    function closeOnExpiry(socket, code = 4001, reason = 'Token expired') {
        const expiresAt = expiry.get(socket.req);
        if (expiresAt === undefined) throw new TypeError('closeOnExpiry() needs a route with requireLogin, requireRole or optionalLogin of the same auth()');
        if (expiresAt === null) return;
        let timer;
        const wait = () => {
            const left = expiresAt - Date.now();
            if (left <= 0) socket.close(code, reason);
            else timer = setTimeout(wait, Math.min(left, MAX_TIMER));
        };
        wait();
        socket.onClose(() => clearTimeout(timer));
    }

    function requireRole(...names) {
        const allowed = names.flat();
        if (allowed.length === 0 || !allowed.every((name) => typeof name === 'string' && name)) {
            throw new TypeError('requireRole() needs at least one role name');
        }
        return describeLogin(async (req, res, next) => {
            const roles = [].concat(getRoles(await requireUser(req)));
            if (!roles.some((role) => allowed.includes(role))) {
                throw new HttpError(403, 'You do not have access to this', { headers: { 'WWW-Authenticate': 'Bearer error="insufficient_scope"' } });
            }
            return next();
        });
    }

    /** Lets app.docs() show a lock at the routes behind this login. */
    function describeLogin(middleware) {
        middleware.documentation = { login: options.getToken ? 'custom' : 'bearer' };
        return middleware;
    }

    const { login, refresh, logout, logoutAll } = sessions;
    return { sign, verify, requireLogin: describeLogin(requireLogin), optionalLogin, requireRole, closeOnExpiry, login, refresh, logout, logoutAll };
}

module.exports = auth;
