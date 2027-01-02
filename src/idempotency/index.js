'use strict';

const crypto = require('crypto');
const fs = require('fs');
const { pipeline } = require('stream/promises');
const HttpError = require('../core/HttpError');
const { outliveClient, isCancelled } = require('../core/cancellation');
const parseDuration = require('../utils/duration');
const MemoryIdempotency = require('./memory-store');
const { recordAnswer, sendAnswer } = require('./answer');

const OPTIONS = ['store', 'expiresIn', 'required', 'user', 'keepAnswer'];
const STORE_METHODS = ['start', 'renew', 'save', 'release'];
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS', 'TRACE']);
const MAX_KEY = 255;
/** How long a key stays taken if the server that works on the request crashes. */
const LOCK = 60000;
const RENEW_INTERVAL = LOCK / 3;
const MAX_SAVES = 10;

const hash = (...parts) => {
    const sum = crypto.createHash('sha256');
    // The length in front keeps ('ab', 'c') and ('a', 'bc') apart.
    for (const part of parts) sum.update(`${Buffer.byteLength(part)}:`).update(part);
    return sum.digest('base64url');
};

async function hashFile({ buffer, tempFilePath }) {
    const sum = crypto.createHash('sha256');
    if (buffer) sum.update(buffer);
    else if (tempFilePath) await pipeline(fs.createReadStream(tempFilePath), sum);
    return sum.digest('base64url');
}

/** Identifies the content of a request, so that a key cannot be used for a different one. */
async function createFingerprint(req) {
    const { body, rawBody } = req;
    const content = rawBody || (body instanceof Uint8Array ? body : JSON.stringify(body === undefined ? null : body));
    // The stored name of an upload is different every time.
    const files = await Promise.all(Object.values(req.files || {}).flat().map(async (file) => [file.fieldName, file.filename, await hashFile(file)]));
    return hash(req.method, req.url, content, JSON.stringify(files));
}

/** Two users may choose the same key, and must not get each other's answers. */
function createScope(findUser) {
    return async (req) => {
        const user = findUser ? await findUser(req) : req.user && (req.user.sub ?? req.user.id);
        if (user !== undefined && user !== null) return ['user', String(user)];
        if (req.user && !findUser) throw new Error("idempotency() finds no 'sub' or 'id' in req.user. Pass the option `user: (req) => ...`");
        if (req.apiKey && !findUser) {
            const { id } = req.apiKey;
            if (id === undefined || id === null) throw new Error("idempotency() finds no 'id' in req.apiKey. Pass the option `user: (req) => ...`");
            return ['key', String(id)];
        }
        // Without a login in front, the credentials are the best there is.
        return ['credentials', req.headers.authorization || ''];
    };
}

/**
 * Runs a request only once, however often the client sends it. Requests with the same Idempotency-Key header
 * get the answer of the first one.
 * @param {object} [options]
 * @param {object} [options.store] - Default is the memory of this process; see redisIdempotency().
 * @param {number|string} [options.expiresIn='24h'] - How long answers are kept.
 * @param {boolean} [options.required=true] - Refuse requests without a key.
 * @param {(req) => string} [options.user] - Whose key it is. Default is `req.user.sub`, `req.user.id` or `req.apiKey.id`, or else
 *   the Authorization header.
 * @param {(status: number, req) => boolean} [options.keepAnswer] - Which answers are final. After the others the
 *   request can run again. Default is all except 4xx: a refusal has changed nothing, but after a 5xx nobody knows.
 */
function idempotency(options = {}) {
    for (const name of Object.keys(options)) {
        if (!OPTIONS.includes(name)) throw new TypeError(`idempotency(): unknown option '${name}', expected ${OPTIONS.join(', ')}`);
    }
    const {
        store = new MemoryIdempotency(), expiresIn = '24h', required = true, user, keepAnswer = (status) => status < 400 || status >= 500,
    } = options;
    if (STORE_METHODS.some((name) => typeof store[name] !== 'function')) {
        throw new TypeError(`idempotency(): the store needs the methods ${STORE_METHODS.join(', ')}`);
    }
    const keepMs = parseDuration(expiresIn, 'expiresIn') * 1000;
    const findScope = createScope(user);

    /** Runs the rest of the request while holding its key. */
    async function runOnce(req, res, next, id, entry) {
        const { token } = entry;
        const report = (what, err) => {
            if (req._observation && req._observation.logError(err, `${req.method} ${req.pathname}: could not ${what} its idempotency key`)) return;
            console.error('[RapidfyJS] %s %s: could not %s its idempotency key:', req.method, req.url, what, err);
        };
        const giveUpAt = Date.now() + keepMs;
        let isSettled = false;
        let retrySave = null;
        let saves = 0;

        const timer = setInterval(async () => {
            try {
                if (retrySave) await retrySave();
                else if (Date.now() > giveUpAt) clearInterval(timer);
                else await store.renew(id, token, LOCK);
            } catch {
                if (saves >= MAX_SAVES) clearInterval(timer);
            }
        }, RENEW_INTERVAL);
        timer.unref();

        async function save(answer) {
            retrySave = async () => {
                saves++;
                await store.save(id, { ...entry, answer }, keepMs);
                clearInterval(timer);
            };
            try {
                await retrySave();
            } catch (err) {
                report('save the answer for', err); // The client still gets it, and the timer tries again.
            }
        }

        async function release() {
            clearInterval(timer);
            try {
                await store.release(id, token);
            } catch (err) {
                report('release', err);
            }
        }

        // Waiting for the store may have taken until the time limit, or until the client left.
        if (isCancelled(req) || res.destroyed) return release();

        req.idempotencyKey = req.get('idempotency-key');
        outliveClient(req); // The client is going to ask again, so there has to be an answer.

        let markDone;
        const isDone = new Promise((resolve) => { markDone = resolve; });
        recordAnswer(req, res, async (answer) => {
            isSettled = true;
            let isFinal = true;
            try {
                isFinal = await keepAnswer(answer.status, req);
            } catch (err) {
                report('decide about', err);
            }
            if (isFinal) await save(answer);
            else isDone.then(release); // Not before the work has stopped, which can be after the time limit.
        });

        await next();
        markDone();
        // An answer that broke off cannot be repeated, but the work was done.
        const giveUpAnswer = () => { if (!isSettled) save({ body: null }); };
        if (res.destroyed) giveUpAnswer();
        else res.once('close', giveUpAnswer);
        return undefined;
    }

    async function checkIdempotency(req, res, next) {
        if (SAFE_METHODS.has(req.method) || req.idempotencyKey !== undefined) return next();
        const key = req.get('idempotency-key');
        if (!key) {
            if (!required) return next();
            throw new HttpError(400, 'This request needs an Idempotency-Key header with a new, random value for every operation');
        }
        if (key.length > MAX_KEY) throw new HttpError(400, `The Idempotency-Key header is longer than ${MAX_KEY} characters`);

        const id = hash(...await findScope(req), key);
        const entry = { token: crypto.randomUUID(), fingerprint: await createFingerprint(req) };
        let existing;
        try {
            existing = await store.start(id, entry, LOCK);
        } catch (err) {
            throw new HttpError(503, undefined, { cause: err, expose: false }); // Running it could do the work twice.
        }
        if (!existing) return runOnce(req, res, next, id, entry);

        if (existing.fingerprint !== entry.fingerprint) throw new HttpError(422, 'This Idempotency-Key was already used for a different request');
        if (!existing.answer) throw new HttpError(409, 'A request with this Idempotency-Key is still running', { headers: { 'Retry-After': '1' } });
        if (existing.answer.body === null) throw new HttpError(409, 'This request was already processed, but its answer cannot be repeated');
        req._isRepeated = true; // formData() deletes the files, because no handler gets them.
        return sendAnswer(res, existing.answer);
    }

    // Shown in the documentation of the routes that use it.
    checkIdempotency.documentation = {
        methods: ['POST', 'PUT', 'PATCH', 'DELETE'],
        parameters: [{
            name: 'Idempotency-Key',
            in: 'header',
            required,
            description: 'A random value per operation, such as a UUID. Repeat it when you send the same request again.',
            schema: { type: 'string', maxLength: MAX_KEY },
        }],
    };
    return checkIdempotency;
}

module.exports = idempotency;
