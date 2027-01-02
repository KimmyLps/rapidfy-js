'use strict';

const crypto = require('crypto');
const parseBytes = require('../utils/bytes');
const parseDuration = require('../utils/duration');
const MemoryCache = require('./memory-store');
const { recordAnswer, sendAnswer } = require('./recorder');

const OPTIONS = ['store', 'expiresIn', 'maxSize'];
const ROUTE_OPTIONS = ['expiresIn', 'groups', 'user', 'key'];
const STORE_METHODS = ['get', 'set', 'versions', 'clear'];
const USED = Symbol('cache');
/** Every answer belongs to it. Groups of the application start with "in:", so they cannot have the same name. */
const EVERYTHING = 'all';
/** Extra life of a group, for the time that a handler needs. */
const MARGIN = 60000;
/** How long to do without a store that failed, so that not every request waits for it. */
const PAUSE = 5000;

function assertOptions(where, options, known) {
    for (const name of Object.keys(options)) {
        if (!known.includes(name)) throw new TypeError(`${where}: unknown option '${name}', expected ${known.join(', ')}`);
    }
}

function toGroups(names) {
    return [...new Set([names === undefined || names === null ? [] : names].flat(Infinity).map((name) => {
        if ((typeof name !== 'string' && typeof name !== 'number') || name === '') throw new TypeError(`A cache group must be a text or a number, received ${name === '' ? 'an empty text' : name}`);
        return `in:${name}`;
    }))].sort();
}

/** The same parameters in another order ask for the same thing. Repeated ones keep their order. */
function sortQuery(url) {
    const mark = url.indexOf('?');
    if (mark === -1) return '';
    const nameOf = (part) => part.split('=', 1)[0];
    return url.slice(mark + 1).split('&').filter(Boolean)
        .map((part) => [nameOf(part), part])
        .sort(([a], [b]) => (a < b ? -1 : Number(a > b)))
        .map(([, part]) => part)
        .join('&');
}

/**
 * Whose answer it is. Without instructions, whoever might be logged in gets no answer from the cache,
 * and theirs are not kept for others.
 * @returns {(req) => Promise<string[]|null>} null means "do not use the cache".
 */
function createScope(user) {
    if (user === false) return async () => ['everyone'];
    if (typeof user === 'function') {
        return async (req) => {
            const id = await user(req);
            return id === undefined || id === null ? ['visitor'] : ['user', String(id)];
        };
    }
    return async (req) => {
        if (req.user && user) {
            const id = req.user.sub ?? req.user.id;
            if (id === undefined || id === null) throw new Error("cache.route() finds no 'sub' or 'id' in req.user. Pass the option `user: (req) => ...`");
            return ['user', String(id)];
        }
        return req.user || req.apiKey || req.headers['x-api-key'] || req.headers.authorization || req.headers.cookie ? null : ['visitor'];
    };
}

const varyNames = (value) => String(value || '').toLowerCase().split(',').map((name) => name.trim()).filter(Boolean);

/** Whether an answer may be given to other requests with the same key. */
function createKeepCheck(scope, hasKey) {
    return (status, headers, before) => {
        if (status !== 200) return false;
        const isChanged = (name) => String(headers.get(name)) !== String(before[name]);
        if (headers.has('set-cookie') && isChanged('set-cookie')) return false;
        if (headers.has('content-encoding')) return false; // Not every client can read it.
        if (/^text\/event-stream/i.test(headers.get('content-type'))) return false;
        const control = String(headers.get('cache-control') || '');
        if (/\bno-store\b/i.test(control) || (scope !== 'user' && /\bprivate\b/i.test(control))) return false;
        // The answer depends on a header that is not part of the key.
        const known = varyNames(before.vary);
        return varyNames(headers.get('vary')).every((name) => known.includes(name) || name === 'accept-encoding' || (hasKey && name !== 'origin'));
    };
}

/**
 * Keeps the answers of routes, so that their handlers run less often.
 * @example
 * const cache = rapidfyJs.cache({ store: rapidfyJs.redisCache(redis) });
 * app.get('/products', cache.route({ expiresIn: '5m', groups: 'products' }), listProducts);
 * await cache.clear('products');
 * @param {object} [options]
 * @param {object} [options.store] - Default is the memory of this process; see redisCache().
 * @param {number|string} [options.expiresIn='1m'] - Default for the routes.
 * @param {number|string} [options.maxSize='1mb'] - Larger answers are not kept.
 */
function cache(options = {}) {
    assertOptions('cache()', options, OPTIONS);
    const { store = new MemoryCache() } = options;
    if (STORE_METHODS.some((name) => typeof store[name] !== 'function')) {
        throw new TypeError(`cache(): the store needs the methods ${STORE_METHODS.join(', ')}`);
    }
    const maxSize = parseBytes(options.maxSize === undefined ? '1mb' : options.maxSize);
    const defaultExpiresIn = options.expiresIn === undefined ? '1m' : options.expiresIn;
    parseDuration(defaultExpiresIn, 'expiresIn');

    /** Handlers that are running: other requests for the same thing wait for their answer. */
    const running = new Map();
    let pausedUntil = 0;
    let isStoreDown = false;

    /** Without its store the application still works, only slower. */
    async function tryStore(req, action) {
        if (Date.now() < pausedUntil) return undefined;
        try {
            const result = await action();
            isStoreDown = false;
            return result;
        } catch (err) {
            pausedUntil = Date.now() + PAUSE;
            if (isStoreDown) return undefined;
            isStoreDown = true;
            const message = 'Requests are answered without the cache, because its store failed';
            if (!req._observation || !req._observation.logError(err, message)) console.error(`[RapidfyJS] ${message}:`, err);
            return undefined;
        }
    }

    /**
     * Middleware that answers GET and HEAD requests from the cache.
     * @param {object} [routeOptions]
     * @param {number|string} [routeOptions.expiresIn]
     * @param {string|string[]|((req) => string|string[])} [routeOptions.groups] - Names for clear().
     * @param {boolean|((req) => string)} [routeOptions.user] - `false`: the answer is the same for everyone. `true`:
     *   every user has their own, by `req.user.sub` or `req.user.id`. By default, requests with a login or cookies
     *   do not use the cache.
     * @param {(req) => *} [routeOptions.key] - What else the answer depends on, besides the address.
     */
    function route(routeOptions = {}) {
        assertOptions('cache.route()', routeOptions, ROUTE_OPTIONS);
        const { expiresIn = defaultExpiresIn, groups, user, key } = routeOptions;
        const keepMs = parseDuration(expiresIn, 'expiresIn') * 1000;
        if (user !== undefined && !['boolean', 'function'].includes(typeof user)) throw new TypeError("cache.route(): 'user' must be true, false or a function");
        if (key !== undefined && typeof key !== 'function') throw new TypeError("cache.route(): 'key' must be a function");
        const findScope = createScope(user);
        const fixedGroups = typeof groups === 'function' ? null : toGroups(groups);

        return async function answerFromCache(req, res, next) {
            if ((req.method !== 'GET' && req.method !== 'HEAD') || req.isWebSocket) return next();
            if (req[USED]) throw new Error('cache.route() runs twice for this request. Use it once, on the route or in front of it');
            req[USED] = true;

            const scope = req.headers.range ? null : await findScope(req);
            if (!scope) {
                res.setHeader('X-Cache', 'BYPASS');
                return next();
            }
            const names = fixedGroups || toGroups(await groups(req));
            const id = crypto.createHash('sha256').update(JSON.stringify([
                // The host too, because a handler may use it for links.
                req.protocol, req.headers.host || '', req.pathname, sortQuery(req.url), scope, key ? await key(req) : null, names,
            ])).digest('base64url');

            for (;;) {
                const found = await tryStore(req, async () => {
                    const [entry, versions] = await Promise.all([store.get(id), store.versions([EVERYTHING, ...names], keepMs + MARGIN)]);
                    return { entry, version: versions.join() };
                });
                if (res.writableEnded || res.destroyed) return undefined;
                if (!found) {
                    res.setHeader('X-Cache', 'BYPASS');
                    return next();
                }
                // clear() gives a group a new version, which makes the answers from before invalid.
                const { entry, version } = found;
                if (entry && entry.version === version) return sendAnswer(req, res, entry.answer);

                res.setHeader('X-Cache', 'MISS');
                if (req.method === 'HEAD') return next(); // Has no body to keep.

                // With the version, so that nobody waits for an answer from before a clear().
                const work = `${id} ${version}`;
                if (!running.has(work)) return run(req, res, next, { id, version, work, keepMs, canKeep: createKeepCheck(scope[0], Boolean(key)) });

                const result = await running.get(work);
                if (res.writableEnded || res.destroyed) return undefined;
                if (result.answer) return sendAnswer(req, res, result.answer);
                if (result.isRefused) return next(); // One after the other would take too long.
                // The visitor left before the answer was complete: somebody else has to start again.
            }
        };
    }

    /** Runs the handlers and keeps what they answer. */
    function run(req, res, next, { id, version, work, keepMs, canKeep }) {
        let settle;
        running.set(work, new Promise((resolve) => { settle = resolve; }));
        const finish = (result) => {
            if (!settle) return;
            running.delete(work);
            settle(result);
            settle = null;
        };
        res.once('close', () => finish({}));
        recordAnswer(req, res, {
            maxSize,
            canKeep,
            onRefuse: () => finish({ isRefused: true }),
            onAnswer(recorded) {
                const answer = { ...recorded, savedAt: Date.now() };
                finish({ answer });
                tryStore(req, () => store.set(id, { version, answer }, keepMs)); // The visitor does not wait for it.
            },
        });
        return next();
    }

    return {
        route,
        /** Clears the answers of one or more groups. Fails if the store does. */
        async clear(...groups) {
            const names = toGroups(groups);
            if (names.length === 0) throw new TypeError('clear() needs the name of a group. clearAll() clears everything');
            await store.clear(names);
        },
        async clearAll() {
            await store.clear([EVERYTHING]);
        },
    };
}

module.exports = cache;
