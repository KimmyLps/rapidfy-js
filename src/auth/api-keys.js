'use strict';

const crypto = require('crypto');
const HttpError = require('../core/HttpError');

const OPTIONS = ['find', 'prefix', 'header'];
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const LENGTH = 40; // Characters of almost 6 bits. With 238 random bits, a fast hash is enough.
const SHOWN = 6; // Characters of the secret part that help people to tell their keys apart.

const hash = (key) => crypto.createHash('sha256').update(key).digest('hex');
const refuse = (message) => new HttpError(401, message, { headers: { 'WWW-Authenticate': 'ApiKey' } });

/**
 * Lets other systems call the application with a key in a header.
 *
 * It stores nothing. The application stores the hash of a key, and `find` looks for it.
 *
 * @param {object} options
 * @param {(hash: string, req) => object|null} options.find - Returns what belongs to the key: whatever the routes need, in
 *   `req.apiKey`. `scopes`, a list, says what it may do, and `expiresAt` when it ends.
 * @param {string} [options.prefix='key'] - Begins every key, so that people and scanners for leaked secrets recognize it.
 * @param {string} [options.header='X-API-Key']
 */
function apiKeys(options = {}) {
    for (const name of Object.keys(options)) {
        if (!OPTIONS.includes(name)) throw new TypeError(`Unknown apiKeys option '${name}'`);
    }
    const { find, prefix = 'key', header = 'X-API-Key' } = options;
    if (typeof find !== 'function') throw new TypeError('apiKeys() needs find(hash), which looks for a key in your database');
    if (typeof prefix !== 'string' || !/^[a-z][a-z0-9_]{0,30}$/i.test(prefix)) throw new TypeError('The prefix of apiKeys() must be up to 31 letters, digits and _, and begin with a letter');
    if (typeof header !== 'string' || !/^[\w-]+$/.test(header)) throw new TypeError('The header of apiKeys() must be the name of a header, such as X-API-Key');
    const headerName = header.toLowerCase();
    const format = new RegExp(`^${prefix}_[A-Za-z0-9]{${LENGTH}}$`);
    // Requests whose key was checked here. req.apiKey is no proof, because any middleware can set it.
    const checked = new WeakMap();

    /** @returns {{ key: string, hash: string, start: string }} Show the key once, and store the other two. */
    function create() {
        const secret = Array.from({ length: LENGTH }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join('');
        const key = `${prefix}_${secret}`;
        return { key, hash: hash(key), start: key.slice(0, prefix.length + 1 + SHOWN) };
    }

    async function check(req) {
        if (checked.has(req)) return checked.get(req);
        const key = req.headers[headerName];
        if (!key) throw refuse(`Send an API key in the header ${header}`);
        const entry = format.test(key) ? await find(hash(key), req) : null; // Other texts are not worth a query.
        if (!entry) throw refuse('Invalid API key');
        if (entry.expiresAt && !(new Date(entry.expiresAt) > new Date())) throw refuse('This API key has expired');
        checked.set(req, entry);
        req.apiKey = entry;
        return entry;
    }

    /** Lets app.docs() show a lock, with both ways in if there are two. */
    function describe(middleware, or) {
        const others = or && or.documentation && or.documentation.login;
        middleware.documentation = { login: [{ header }, ...[].concat(others || [])] };
        return middleware;
    }

    async function requireKey(req, res, next) {
        await check(req);
        return next();
    }

    /**
     * Needs a key that may do this.
     * @param {string|Function} scope - Such as 'orders:read', or a function of the request that returns it.
     * @param {object} [settings]
     * @param {Function} [settings.or] - Middleware for requests without a key, such as auth.requireLogin.
     */
    function requireScope(scope, { or } = {}) {
        if (typeof scope !== 'function' && (typeof scope !== 'string' || !scope)) throw new TypeError("requireScope() needs the name of a scope, such as 'orders:read'");
        if (or !== undefined && typeof or !== 'function') throw new TypeError('The option `or` of requireScope() must be middleware, such as auth.requireLogin');
        return describe(async (req, res, next) => {
            // A wrong key is refused, also if there is a login next to it.
            if (or && !req.headers[headerName]) return or(req, res, next);
            const { scopes } = await check(req);
            if (!Array.isArray(scopes)) throw new TypeError('requireScope() needs a list of scopes in what find() returns');
            const needed = typeof scope === 'function' ? scope(req) : scope;
            if (!scopes.includes(needed)) throw new HttpError(403, `This API key needs the scope '${needed}'`);
            return next();
        }, or);
    }

    return { create, hash, requireKey: describe(requireKey), requireScope };
}

module.exports = apiKeys;
