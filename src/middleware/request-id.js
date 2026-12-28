'use strict';

const crypto = require('crypto');

/**
 * Gives every request an id in `req.id` and in the response, to find it again in logs.
 * @param {object} [options]
 * @param {string} [options.header='X-Request-Id']
 * @param {boolean} [options.trustHeader=false] - Keep an id that a proxy in front already set.
 */
function requestId(options = {}) {
    const { header = 'X-Request-Id', trustHeader = false } = options;
    return (req, res, next) => {
        const incoming = trustHeader ? req.get(header) : undefined;
        req.id = incoming && /^[\w.:-]{1,128}$/.test(incoming) ? incoming : crypto.randomUUID();
        res.setHeader(header, req.id);
        return next();
    };
}

module.exports = requestId;
