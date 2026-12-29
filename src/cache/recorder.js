'use strict';

const { isFresh } = require('../utils/send-file');

// Belong to one connection or are written anew for every answer.
const NOT_KEPT = new Set(['age', 'connection', 'content-length', 'date', 'keep-alive', 'transfer-encoding', 'x-cache']);
const CONDITIONS = ['if-none-match', 'if-modified-since'];

/** Headers given to writeHead(): an object, a list of pairs, or a flat list. */
function headerEntries(headers) {
    if (!Array.isArray(headers)) return Object.entries(headers);
    if (Array.isArray(headers[0])) return headers;
    return headers.flatMap((name, i) => (i % 2 ? [] : [[name, headers[i + 1]]]));
}

/** Whether the visitor already has this answer. */
function isKnown(req, headers) {
    const etag = headers.get('etag');
    const modified = Date.parse(headers.get('last-modified'));
    if (req.headers['if-none-match'] ? !etag : Number.isNaN(modified)) return false;
    return isFresh(req, etag, modified);
}

/**
 * Collects the answer that is sent through a response.
 * @param {object} options
 * @param {number} options.maxSize - Larger answers are not kept.
 * @param {(status: number, headers: Map, before: object) => boolean} options.canKeep - Decides when the headers go out.
 * @param {(answer: { headers: Array, removed: string[], body: string }) => void} options.onAnswer
 * @param {() => void} options.onRefuse - This answer cannot be kept.
 */
function recordAnswer(req, res, { maxSize, canKeep, onAnswer, onRefuse }) {
    const original = { writeHead: res.writeHead, write: res.write, end: res.end };
    const before = res.getHeaders(); // Set by the middleware in front, which also runs for an answer from the cache.
    // The handler must give the whole answer, not "304 Not Modified", or there would be nothing to keep.
    const conditions = CONDITIONS.filter((name) => req.headers[name] !== undefined).map((name) => [name, req.headers[name]]);
    for (const [name] of conditions) delete req.headers[name];

    const chunks = [];
    let size = 0;
    let headers = null;
    let isKept = true;
    let ended = false;

    function refuse() {
        if (!isKept) return;
        isKept = false;
        chunks.length = 0;
        onRefuse();
    }

    /** Must run before the headers go out, because other middleware such as compress() changes them then. */
    function readHead(status = res.statusCode, given = []) {
        if (headers) return;
        for (const [name, value] of conditions) req.headers[name] = value;
        headers = new Map(Object.entries(res.getHeaders()));
        const added = new Map();
        for (const [name, value] of given) {
            const key = String(name).toLowerCase();
            added.set(key, added.has(key) ? [].concat(added.get(key), value) : value);
        }
        for (const [name, value] of added) headers.set(name, value);
        if (canKeep(status, headers, before)) return;
        res.setHeader('X-Cache', 'BYPASS');
        refuse();
    }

    function keep(chunk, encoding) {
        if (!isKept || chunk === undefined || chunk === null || typeof chunk === 'function') return;
        const bytes = Buffer.from(chunk, typeof encoding === 'string' ? encoding : undefined);
        size += bytes.length;
        if (size > maxSize) refuse();
        else chunks.push(bytes);
    }

    res.writeHead = function writeHead(status, ...args) {
        const given = args.find((arg) => arg && typeof arg === 'object');
        readHead(status, given ? headerEntries(given) : []);
        return original.writeHead.call(res, status, ...args);
    };

    res.write = function write(chunk, ...args) {
        readHead();
        keep(chunk, args[0]);
        return original.write.call(res, chunk, ...args);
    };

    res.end = function end(chunk, ...args) {
        if (ended) return original.end.call(res, chunk, ...args);
        ended = true;
        readHead();
        keep(chunk, args[0]);
        if (!isKept) return original.end.call(res, chunk, ...args);
        // Without its visitor, the handler may have stopped half-way.
        if (res.destroyed) {
            refuse();
            return original.end.call(res, chunk, ...args);
        }
        onAnswer({
            headers: [...headers].filter(([name, value]) => !NOT_KEPT.has(name) && String(before[name]) !== String(value)),
            removed: Object.keys(before).filter((name) => !headers.has(name)),
            body: Buffer.concat(chunks).toString('base64'),
        });
        if (!res.headersSent && isKnown(req, headers)) return sendNotModified(res, original.end);
        return original.end.call(res, chunk, ...args);
    };
}

function sendNotModified(res, end = res.end) {
    res.statusCode = 304;
    res.removeHeader('Content-Type');
    res.removeHeader('Content-Length');
    return end.call(res);
}

function sendAnswer(req, res, { headers, removed, body, savedAt }) {
    for (const name of removed) res.removeHeader(name);
    for (const [name, value] of headers) res.setHeader(name, value);
    res.setHeader('Age', String(Math.max(Math.floor((Date.now() - savedAt) / 1000), 0)));
    res.setHeader('X-Cache', 'HIT');
    if (isKnown(req, new Map(headers))) return sendNotModified(res);
    const bytes = Buffer.from(body, 'base64');
    res.setHeader('Content-Length', bytes.length);
    return res.end(bytes);
}

module.exports = { recordAnswer, sendAnswer };
