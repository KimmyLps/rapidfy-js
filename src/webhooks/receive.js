'use strict';

const crypto = require('crypto');
const { isEqual } = require('../auth/jwt');
const HttpError = require('../core/HttpError');
const { parseJson, readBody } = require('../middleware/body-parsers');
const parseBytes = require('../utils/bytes');
const parseDuration = require('../utils/duration');
const { schemes } = require('./schemes');

const OPTIONS = ['provider', 'secret', 'tolerance', 'limit'];

const isJson = (req) => /^application\/(.+\+)?json\b/i.test(req.headers['content-type'] || '');

function readScheme(provider) {
    if (typeof provider === 'string' && Object.hasOwn(schemes, provider)) return schemes[provider];
    if (provider && typeof provider.read === 'function' && ['hex', 'base64'].includes(provider.encoding)) return { toKey: (secret) => secret, ...provider };
    throw new TypeError(`The provider of receiveWebhook() must be ${Object.keys(schemes).join(', ')}, or an object with encoding and read()`);
}

/** The keys for a secret, or a list of them while a service changes from one to the next. */
function toKeys(scheme, secret) {
    const secrets = [].concat(secret === undefined || secret === null ? [] : secret);
    for (const item of secrets) {
        if (typeof item !== 'string' || item === '') throw new TypeError('The secret of receiveWebhook() must be a text that is not empty');
    }
    return secrets.map((item) => scheme.toKey(item));
}

async function readRawBody(req, limit) {
    if (req.rawBody) return req.rawBody;
    if (req.bodyParsed) {
        throw new Error('receiveWebhook() needs the body as it was sent. Use json({ rawBody: true }), or put the route before json()');
    }
    const raw = await readBody(req, limit);
    req.bodyParsed = true;
    req.rawBody = raw;
    if (!isJson(req)) req.body = raw.toString('utf-8');
    return raw;
}

/** After the check of the signature, because nobody else should learn what is wrong with the body. */
function parseBody(req, raw) {
    if (!isJson(req)) return;
    try {
        req.body = parseJson(raw);
    } catch (err) {
        throw new HttpError(400, 'Invalid JSON format', { cause: err });
    }
}

/**
 * Middleware for a route that another service calls. It lets only requests through that this service has signed,
 * and sets `req.webhook` to { id, timestamp } and `req.body` to the content.
 *
 * A service sends the same webhook again if it got no answer, so keep the ids and do the work once.
 *
 * @param {object} options
 * @param {string|string[]|Function} options.secret - What the service shows for this address, or a function of the request.
 *   Without a result of the function, the request is refused.
 * @param {'standard'|'stripe'|'omise'|'github'|object} [options.provider='standard'] - Or { encoding, read(req), toKey(secret) }.
 * @param {string|number} [options.tolerance='5m'] - How old a webhook can be. Otherwise somebody could send a copy of it later.
 * @param {number|string} [options.limit='1mb']
 */
function receiveWebhook(options = {}) {
    for (const name of Object.keys(options)) {
        if (!OPTIONS.includes(name)) throw new TypeError(`Unknown receiveWebhook option '${name}'`);
    }
    const { provider = 'standard', secret, tolerance = '5m' } = options;
    const scheme = readScheme(provider);
    const limit = parseBytes(options.limit === undefined ? '1mb' : options.limit);
    const maxAge = parseDuration(tolerance, 'tolerance');
    const fixedKeys = typeof secret === 'function' ? null : toKeys(scheme, secret);
    if (fixedKeys && fixedKeys.length === 0) throw new TypeError('receiveWebhook() needs the secret that the service shows for this webhook');

    return async (req, res, next) => {
        const raw = await readRawBody(req, limit);
        const message = scheme.read(req);
        const keys = fixedKeys || toKeys(scheme, await secret(req));
        const isSigned = message && keys.some((key) => {
            const expected = crypto.createHmac('sha256', key).update(message.prefix || '').update(raw).digest(scheme.encoding);
            return message.signatures.some((signature) => isEqual(signature, expected));
        });
        if (!isSigned) throw new HttpError(401, 'Invalid webhook signature');

        const seconds = Number(message.timestamp);
        if (!scheme.hasNoTimestamp && !(Math.abs(Date.now() / 1000 - seconds) <= maxAge)) {
            throw new HttpError(401, 'This webhook is too old, or a clock is wrong');
        }
        parseBody(req, raw);
        const id = scheme.hasIdInBody ? req.body && req.body.id : message.id;
        req.webhook = { id: id === undefined || id === null ? null : String(id), timestamp: scheme.hasNoTimestamp ? null : new Date(seconds * 1000) };
        return next();
    };
}

module.exports = receiveWebhook;
