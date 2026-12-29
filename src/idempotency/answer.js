'use strict';

const handleError = require('../core/ErrorHandler');
const givenHeaders = require('../utils/given-headers');

const MAX_BODY = 2 ** 20;
// Belong to one connection or are written anew for every answer.
const NOT_KEPT = new Set(['connection', 'content-length', 'date', 'keep-alive', 'transfer-encoding']);

/**
 * Records what is sent through a response. The end of the answer waits for `onEnd`, so that a client that has
 * the answer can rely on it being kept.
 * @param {(answer: { status: number, headers: Array, body: string|null }) => Promise<void>} onEnd - `body` is
 *   base64, or null if it is too large. Must not fail.
 */
function recordAnswer(req, res, onEnd) {
    const original = { writeHead: res.writeHead, write: res.write, end: res.end };
    const before = res.getHeaders(); // Set by the middleware in front, which also runs for a repeated request.
    const chunks = [];
    let size = 0;
    let head = null;
    let ended = false;

    /** Must run before the headers go out, because other middleware such as compress() changes them then. */
    function readHead(status = res.statusCode, given = new Map()) {
        if (head) return;
        const headers = new Map(Object.entries(res.getHeaders()).filter(([name, value]) => String(before[name]) !== String(value)));
        head = { status, headers: [...new Map([...headers, ...given])].filter(([name]) => !NOT_KEPT.has(name)) };
    }

    function keep(chunk, encoding) {
        if (chunk === undefined || chunk === null || typeof chunk === 'function') return;
        const bytes = Buffer.from(chunk, typeof encoding === 'string' ? encoding : undefined);
        size += bytes.length;
        if (size <= MAX_BODY) chunks.push(bytes);
        else chunks.length = 0;
    }

    res.writeHead = function writeHead(status, ...args) {
        readHead(status, givenHeaders(args));
        return original.writeHead.call(res, status, ...args);
    };

    res.write = function write(chunk, ...args) {
        if (ended) return false;
        readHead();
        keep(chunk, args[0]);
        return original.write.call(res, chunk, ...args);
    };

    res.end = function end(chunk, ...args) {
        if (ended) return res;
        readHead();
        keep(chunk, args[0]);
        ended = true;
        // While the answer is being kept, the rest of the application must already see it as sent.
        for (const name of ['headersSent', 'writableEnded']) Object.defineProperty(res, name, { configurable: true, value: true });
        const body = size <= MAX_BODY ? Buffer.concat(chunks).toString('base64') : null;
        onEnd({ ...head, body }).then(() => {
            delete res.headersSent;
            delete res.writableEnded;
            if (!res.headersSent) res.statusCode = head.status; // Code after the answer may have changed it.
            original.end.call(res, chunk, ...args);
        }).catch((err) => {
            Object.assign(res, original); // E.g. an impossible status code.
            handleError(req, res, err, res.settings);
        });
        return res;
    };
}

function sendAnswer(res, { status, headers, body }) {
    res.statusCode = status;
    for (const [name, value] of headers) res.setHeader(name, value);
    res.setHeader('Idempotency-Replayed', 'true');
    if (body) res.end(Buffer.from(body, 'base64'));
    else res.end();
}

module.exports = { recordAnswer, sendAnswer };
