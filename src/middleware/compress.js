'use strict';

const zlib = require('zlib');
const parseBytes = require('../utils/bytes');

const COMPRESSIBLE = /^(text\/(?!event-stream)|application\/(json|javascript|xml|yaml|manifest\+json|wasm)|image\/svg\+xml|.+\+(json|xml)\b)/i;

/** The best encoding both sides know, preferring Brotli. */
function chooseEncoding(header) {
    const quality = {};
    for (const item of header.toLowerCase().split(',')) {
        const [name, ...params] = item.trim().split(';');
        const q = params.map((param) => /^\s*q=([\d.]+)/.exec(param)).find(Boolean);
        quality[name.trim()] = q ? Number(q[1]) : 1;
    }
    const score = (name) => (quality[name] !== undefined ? quality[name] : quality['*'] || 0);
    if (score('br') > 0 && score('br') >= score('gzip')) return 'br';
    return score('gzip') > 0 ? 'gzip' : null;
}

/**
 * Compresses responses with Brotli or gzip.
 * @param {object} [options]
 * @param {number|string} [options.threshold='1kb'] - Smaller responses are sent as they are.
 */
function compress(options = {}) {
    const threshold = parseBytes(options.threshold === undefined ? '1kb' : options.threshold);

    return (req, res, next) => {
        const encoding = chooseEncoding(req.headers['accept-encoding'] || '');
        const original = { writeHead: res.writeHead, write: res.write, end: res.end };
        let encoder = null;
        let decided = false;

        /** Settles, once and before the headers go out, whether this response gets compressed. */
        function decide(bodyLength) {
            if (decided) return;
            decided = true;
            const type = String(res.getHeader('Content-Type') || '');
            if (!COMPRESSIBLE.test(type) || res.hasHeader('Content-Encoding')
                || [204, 206, 304].includes(res.statusCode) || /no-transform/.test(String(res.getHeader('Cache-Control') || ''))) return;
            res.vary('Accept-Encoding');

            const declared = res.getHeader('Content-Length');
            const length = declared !== undefined ? Number(declared) : bodyLength;
            if (!encoding || req.method === 'HEAD' || (length !== undefined && length < threshold)) return;

            res.removeHeader('Content-Length');
            res.removeHeader('Accept-Ranges');
            res.setHeader('Content-Encoding', encoding);
            const etag = res.getHeader('ETag');
            if (etag && !String(etag).startsWith('W/')) res.setHeader('ETag', `W/${etag}`);

            encoder = encoding === 'br'
                ? zlib.createBrotliCompress({ params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } })
                : zlib.createGzip();
            encoder.on('data', (chunk) => { if (!original.write.call(res, chunk)) encoder.pause(); });
            encoder.on('end', () => original.end.call(res));
            encoder.on('error', () => res.destroy());
            encoder.on('drain', () => res.emit('drain'));
            res.on('drain', () => encoder.resume());
            res.on('close', () => encoder.destroy());
        }

        res.writeHead = function writeHead(status, ...args) {
            if (!decided) {
                res.statusCode = status;
                const headers = args.find((arg) => arg && typeof arg === 'object');
                if (headers && !Array.isArray(headers)) {
                    for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
                    args.splice(args.indexOf(headers), 1);
                }
                decide();
            }
            return original.writeHead.call(res, status, ...args);
        };

        res.write = function write(chunk, ...args) {
            if (!decided) decide();
            if (!encoder) return original.write.call(res, chunk, ...args);
            if (!res.headersSent) res.writeHead(res.statusCode);
            return encoder.write(chunk, ...args);
        };

        res.end = function end(chunk, ...args) {
            const callback = [chunk, ...args].find((arg) => typeof arg === 'function');
            const data = typeof chunk === 'function' ? undefined : chunk;
            const charset = typeof args[0] === 'string' ? args[0] : undefined;
            if (!decided) decide(data ? Buffer.byteLength(data, charset) : 0);
            if (!encoder) return original.end.call(res, chunk, ...args);
            if (encoder.writableEnded) return res;
            if (!res.headersSent) res.writeHead(res.statusCode);
            if (callback) res.once('finish', callback);
            encoder.end(data, charset);
            return res;
        };
        return next();
    };
}

module.exports = compress;
module.exports.chooseEncoding = chooseEncoding;
