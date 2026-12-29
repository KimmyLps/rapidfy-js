'use strict';

function createOriginCheck(allowed) {
    if (allowed === true) return () => true; // Reflects any origin; only when asked for explicitly.
    if (typeof allowed === 'function') return allowed;
    const list = [].concat(allowed);
    return (origin) => list.some((item) => (item instanceof RegExp ? item.test(origin) : item === origin));
}

/**
 * Cross-Origin Resource Sharing.
 * @param {object} [options]
 * @param {string|RegExp|Array|true|Function} [options.origin='*'] - Allowed origins. `true` allows every origin
 *   by name, and a function (origin, req) => boolean | Promise<boolean> decides per request.
 * @param {string|string[]} [options.methods]
 * @param {string|string[]} [options.allowedHeaders]
 * @param {string|string[]} [options.exposedHeaders]
 * @param {boolean} [options.credentials=false] - Needs an explicit origin.
 * @param {number} [options.maxAge=86400] - Seconds a browser may cache the preflight answer.
 * @param {boolean} [options.preflightContinue=false] - Pass OPTIONS requests on to the next handlers.
 * @param {number} [options.optionsSuccessStatus=204]
 */
function cors(options = {}) {
    const config = {
        origin: '*',
        methods: 'GET,HEAD,PUT,PATCH,POST,DELETE',
        allowedHeaders: 'Content-Type,Authorization,User-Agent,Accept',
        exposedHeaders: '',
        credentials: false,
        maxAge: 86400,
        preflightContinue: false,
        optionsSuccessStatus: 204,
        ...options,
    };
    if (config.credentials && config.origin === '*') {
        throw new TypeError("cors: 'credentials' needs an explicit 'origin'. Allowing every website to send requests with your users' cookies is unsafe.");
    }
    const anyOrigin = config.origin === '*';
    const isAllowed = createOriginCheck(config.origin);
    const list = (value) => [].concat(value).join(',');

    return async (req, res, next) => {
        const { origin } = req.headers;
        const isPreflight = req.method === 'OPTIONS' && req.headers['access-control-request-method'] !== undefined;

        if (anyOrigin) {
            res.setHeader('Access-Control-Allow-Origin', '*');
        } else {
            res.vary('Origin'); // Caches must not hand one site's answer to another.
            if (origin && await isAllowed(origin, req)) res.setHeader('Access-Control-Allow-Origin', origin);
        }

        if (res.hasHeader('Access-Control-Allow-Origin')) {
            if (config.credentials) res.setHeader('Access-Control-Allow-Credentials', 'true');
            if (config.exposedHeaders.length > 0) res.setHeader('Access-Control-Expose-Headers', list(config.exposedHeaders));
            if (isPreflight) {
                res.setHeader('Access-Control-Allow-Methods', list(config.methods));
                res.setHeader('Access-Control-Allow-Headers', list(config.allowedHeaders));
                res.setHeader('Access-Control-Max-Age', String(config.maxAge));
            }
        }

        if (isPreflight && !config.preflightContinue) {
            res.statusCode = config.optionsSuccessStatus;
            res.end();
            return undefined;
        }
        return next();
    };
}

module.exports = cors;
