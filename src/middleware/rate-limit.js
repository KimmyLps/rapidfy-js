'use strict';

const HttpError = require('../core/HttpError');

/** Counts in memory. Use a shared store when several processes serve the same application. */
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
 */
function rateLimit(options = {}) {
    const {
        windowMs = 60000, max = 100, key = (req) => req.ip, skip, message = 'Too many requests, please try again later.', store = new MemoryStore(),
    } = options;

    return async (req, res, next) => {
        if (skip && skip(req)) return next();
        const { count, resetAt } = await store.increment(String(key(req)), windowMs);
        const seconds = Math.max(Math.ceil((resetAt - Date.now()) / 1000), 0);
        res.setHeader('RateLimit-Limit', String(max));
        res.setHeader('RateLimit-Remaining', String(Math.max(max - count, 0)));
        res.setHeader('RateLimit-Reset', String(seconds));
        if (count > max) throw new HttpError(429, message, { headers: { 'Retry-After': String(seconds) } });
        return next();
    };
}

module.exports = rateLimit;
