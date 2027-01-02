'use strict';

const rapidfyJs = require('rapidfy-js');

/**
 * Returns limit(name, max, options), which counts requests in Redis, or else in memory: per minute and
 * address, unless the options say something else. Routes that use the same name count together.
 */
function createLimiter(redis) {
    const stores = new Map();
    const storeOf = (name) => {
        if (!stores.has(name)) stores.set(name, rapidfyJs.redisStore(redis, { prefix: `limit:${name}:` }));
        return stores.get(name);
    };
    return (name, max, options = {}) => rapidfyJs.rateLimit({
        windowMs: 60_000,
        ...options,
        max,
        ...(redis && { store: storeOf(name) }),
    });
}

module.exports = { createLimiter };
