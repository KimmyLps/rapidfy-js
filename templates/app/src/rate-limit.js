'use strict';

const rapidfyJs = require('rapidfy-js');

/** Returns limit(name, max, options), which counts requests per minute and address: in Redis, or else in memory. */
function createLimiter(redis) {
    return (name, max, options = {}) => rapidfyJs.rateLimit({
        ...options,
        max,
        windowMs: 60_000,
        ...(redis && { store: rapidfyJs.redisStore(redis, { prefix: `limit:${name}:` }) }),
    });
}

module.exports = { createLimiter };
