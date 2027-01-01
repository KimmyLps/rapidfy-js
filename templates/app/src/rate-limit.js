'use strict';

const rapidfyJs = require('rapidfy-js');

/**
 * Returns limit(name, max, options), which counts requests in Redis, or else in memory: per minute and
 * address, unless the options say something else.
 */
function createLimiter(redis) {
    return (name, max, options = {}) => rapidfyJs.rateLimit({
        windowMs: 60_000,
        ...options,
        max,
        ...(redis && { store: rapidfyJs.redisStore(redis, { prefix: `limit:${name}:` }) }),
    });
}

module.exports = { createLimiter };
