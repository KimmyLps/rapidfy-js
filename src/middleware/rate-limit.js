'use strict';

const HttpError = require('../core/HttpError');

/** Counts in memory. Use redisStore() when several processes serve the same application. */
class MemoryStore {
    constructor() {
        this.entries = new Map();
        this.nextSweep = 0;
    }

    increment(key, windowMs) {
        const now = Date.now();
        if (now >= this.nextSweep) {
            for (const [name, entry] of this.entries) if (entry.resetAt <= now) this.entries.delete(name);
            this.nextSweep = now + windowMs;
        }
        let entry = this.entries.get(key);
        if (!entry || entry.resetAt <= now) {
            entry = { count: 0, resetAt: now + windowMs };
            this.entries.set(key, entry);
        }
        entry.count++;
        return entry;
    }
}

/**
 * Limits how many requests one client can make.
 * @param {object} [options]
 * @param {number} [options.windowMs=60000]
 * @param {number} [options.max=100] - Requests per window.
 * @param {(req) => string} [options.key] - Who to count; default is the IP address. Set the `trustProxy`
 *   application option behind a proxy, or every visitor shares one limit.
 * @param {(req) => boolean} [options.skip]
 * @param {string} [options.message]
 * @param {{ increment(key, windowMs): {count, resetAt} | Promise<{count, resetAt}> }} [options.store]
 * @param {boolean} [options.passOnStoreError=false] - Answer without a limit while the store fails, instead of with 503.
 */
function rateLimit(options = {}) {
    const {
        windowMs = 60000, max = 100, key = (req) => req.ip, skip, message = 'Too many requests, please try again later.', store = new MemoryStore(),
        passOnStoreError = false,
    } = options;
    let isStoreDown = false;

    return async (req, res, next) => {
        if (skip && skip(req)) return next();
        const name = String(key(req));
        let result;
        try {
            result = await store.increment(name, windowMs);
            isStoreDown = false;
        } catch (err) {
            if (!passOnStoreError) throw new HttpError(503, undefined, { cause: err, expose: false });
            // Once per outage; a line per request would flood the log.
            if (!isStoreDown) {
                const reason = 'The rate limit is off, because its store failed';
                if (!req._observation || !req._observation.logError(err, reason)) console.error(`[RapidfyJS] ${reason}:`, err);
            }
            isStoreDown = true;
            return next();
        }
        const { count, resetAt } = result;
        const seconds = Math.max(Math.ceil((resetAt - Date.now()) / 1000), 0);
        res.setHeader('RateLimit-Limit', String(max));
        res.setHeader('RateLimit-Remaining', String(Math.max(max - count, 0)));
        res.setHeader('RateLimit-Reset', String(seconds));
        if (count > max) throw new HttpError(429, message, { headers: { 'Retry-After': String(seconds) } });
        return next();
    };
}

module.exports = rateLimit;
