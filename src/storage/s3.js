'use strict';

const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const https = require('https');
const { pipeline } = require('stream');
const { setTimeout: sleep } = require('timers/promises');
const HttpError = require('../core/HttpError');
const contentDisposition = require('../utils/content-disposition');
const parseDuration = require('../utils/duration');
const { checkKey, readSource, describe, notFound } = require('./common');
const { createSigner, encode, sha256 } = require('./signature');

const ATTEMPTS = 3;
const RETRY = [429, 500, 502, 503, 504];
const EMPTY = sha256('');
const LONGEST_LINK = 7 * 24 * 60 * 60;

/** Where the bucket is: { protocol, hostname, port, host, path }. */
function locateBucket({ bucket, region, endpoint, pathStyle }) {
    // In the host name, as AWS recommends. Its certificate does not cover names with dots.
    const isInHost = pathStyle === undefined ? !endpoint && !bucket.includes('.') : !pathStyle;
    const url = new URL(endpoint || `https://s3.${region}.amazonaws.com`);
    let path = url.pathname.replace(/\/+$/, '');
    if (path === `/${bucket}`) path = ''; // Cloudflare shows the address of R2 with the bucket.
    return {
        protocol: url.protocol,
        hostname: isInHost ? `${bucket}.${url.hostname}` : url.hostname.replace(/^\[|\]$/g, ''),
        port: url.port,
        host: isInHost ? `${bucket}.${url.host}` : url.host,
        path: isInHost ? path : `${path}/${encode(bucket)}`,
    };
}

function checkOptions({ bucket, region, endpoint, credentials, timeout }) {
    if (typeof bucket !== 'string' || !bucket) throw new TypeError("s3Files() needs the 'bucket' option");
    if (endpoint !== undefined && !(URL.canParse(endpoint) && /^https?:$/.test(new URL(endpoint).protocol))) {
        throw new TypeError("s3Files(): 'endpoint' must be an address such as 'https://<account>.r2.cloudflarestorage.com'");
    }
    if (!endpoint && !region) throw new TypeError("s3Files() needs the 'region' of the bucket at AWS, such as 'eu-central-1', or the 'endpoint' of another service");
    if (typeof credentials !== 'function' && !(credentials && credentials.accessKeyId && credentials.secretAccessKey)) {
        throw new TypeError("s3Files() needs 'credentials' with accessKeyId and secretAccessKey, or a function that returns them");
    }
    if (!Number.isInteger(timeout) || timeout <= 0) throw new TypeError("s3Files(): 'timeout' must be a number of milliseconds");
}

async function readText(stream) {
    let text = '';
    for await (const chunk of stream.setEncoding('utf8')) if (text.length < 10_000) text += chunk;
    return text;
}

/** An answer that means that the settings are wrong. Its details are for the log, so it has no `status` for the client. */
async function readError(response) {
    const text = await readText(response);
    const field = (name) => (text.match(new RegExp(`<${name}>([^<]*)</${name}>`)) || [])[1];
    const code = field('Code');
    const region = response.headers['x-amz-bucket-region'];
    const err = new Error(`The file storage answered ${response.statusCode}${code ? ` ${code}` : ''}${field('Message') ? `: ${field('Message')}` : ''}${
        [301, 307, 400].includes(response.statusCode) && region ? ` (the bucket is in the region ${region})` : ''}`);
    err.name = 'FileStorageError';
    err.code = code;
    return err;
}

async function hashFile(filePath) {
    const hash = crypto.createHash('sha256');
    let size = 0;
    for await (const chunk of fs.createReadStream(filePath)) {
        hash.update(chunk);
        size += chunk.length;
    }
    return { hash: hash.digest('hex'), size };
}

/** Only one range, because the answer to several has another format. */
const readRange = (header) => (/^bytes=(\d+-\d*|-\d+)$/.test(header || '') ? header : undefined);

/**
 * Keeps files in a bucket of Amazon S3, Cloudflare R2 or another service with the same API, so that several
 * servers share them. diskFiles() has the same methods.
 * @param {object} options
 * @param {string} options.bucket
 * @param {{ accessKeyId: string, secretAccessKey: string, sessionToken?: string }|Function} options.credentials - A function
 *   is called for every request, for keys that change.
 * @param {string} [options.region] - Needed for AWS.
 * @param {string} [options.endpoint] - Address of another service than AWS.
 * @param {boolean} [options.pathStyle] - Whether the bucket is in the path or in the host name. By default, in the path if there is an `endpoint`.
 * @param {number} [options.timeout=30000] - Milliseconds without any progress until a request is tried again.
 */
function s3Files(options = {}) {
    const { bucket, credentials, endpoint, timeout = 30_000 } = options;
    checkOptions({ ...options, timeout });
    const region = options.region || (new URL(endpoint).hostname.endsWith('.r2.cloudflarestorage.com') ? 'auto' : 'us-east-1');
    const address = locateBucket({ ...options, region });
    const signer = createSigner({ region });
    const transport = address.protocol === 'https:' ? https : http;
    const pathOf = (key) => `${address.path}/${checkKey(key).split('/').map(encode).join('/')}`;
    const getCredentials = async () => (typeof credentials === 'function' ? credentials() : credentials);

    /** Sends a request once. Rejects if there is no answer. */
    async function attempt({ method, path, headers, payloadHash = EMPTY, openBody }) {
        const signed = signer.signHeaders({ method, host: address.host, path, headers, payloadHash, credentials: await getCredentials() });
        return new Promise((resolve, reject) => {
            const request = transport.request({
                method, path, headers: signed, protocol: address.protocol, hostname: address.hostname, port: address.port,
            });
            request.on('response', resolve);
            request.on('error', reject);
            request.setTimeout(timeout, () => request.destroy(new Error(`The file storage did not answer within ${timeout} ms`)));
            if (!openBody) request.end();
            else pipeline(openBody(), request, () => {}); // An early refusal ends this too, so only the events above count.
        });
    }

    /**
     * Sends a request, again if the service is busy or the connection breaks. Every request here can run twice.
     * @returns {Promise<http.IncomingMessage>} With one of the `expected` statuses.
     */
    async function request(details, expected) {
        for (let count = 1; ; count++) {
            let failure;
            try {
                const response = await attempt(details);
                if (expected.includes(response.statusCode)) {
                    // From here on, the reader sets the pace: a paused video is no failure.
                    response.socket.setTimeout(0);
                    return response;
                }
                failure = await readError(response);
                if (!response.req.writableFinished) response.req.destroy(); // Refused before it had everything.
                if (response.statusCode === 404 && failure.code !== 'NoSuchBucket') throw notFound(failure);
                if (!RETRY.includes(response.statusCode)) throw failure;
            } catch (err) {
                if (err === failure || err instanceof HttpError || err instanceof TypeError) throw err;
                failure = err;
            }
            if (count === ATTEMPTS) throw new HttpError(503, undefined, { cause: failure, expose: false });
            await sleep(100 * 4 ** (count - 1) * (0.5 + Math.random()));
        }
    }

    return {
        async save(file, saveOptions) {
            const { buffer, filePath, filename, key, type } = readSource(file, saveOptions);
            // The service compares the hash, so a file that was damaged on the way is refused.
            const { hash, size } = buffer ? { hash: sha256(buffer), size: buffer.byteLength } : await hashFile(filePath);
            const opened = [];
            const openFile = () => {
                const stream = fs.createReadStream(filePath);
                opened.push(stream);
                return stream;
            };
            try {
                const response = await request({
                    method: 'PUT',
                    path: pathOf(key),
                    // For whoever opens the file without send() or link(), such as through a public address of the bucket.
                    headers: { 'content-type': type, 'content-length': size, 'content-disposition': contentDisposition('attachment', filename) },
                    payloadHash: hash,
                    openBody: buffer ? () => [buffer] : openFile,
                }, [200]);
                response.resume();
            } finally {
                // So that the caller can delete the file now. Windows does not like that while it is open.
                await Promise.all(opened.filter((stream) => !stream.closed).map((stream) => new Promise((resolve) => {
                    stream.once('close', resolve).on('error', () => {}).destroy();
                })));
            }
            return { key, size, type };
        },

        async send(res, key, sendOptions) {
            const { req } = res;
            const { type, disposition } = describe(key, sendOptions);
            const headers = {};
            // compress() marks the tag of what it has changed as weak.
            if (req.headers['if-none-match']) headers['if-none-match'] = req.headers['if-none-match'].replace(/\bW\//g, '');
            else if (req.headers['if-modified-since']) headers['if-modified-since'] = req.headers['if-modified-since'];
            const range = readRange(req.headers.range);
            const ifRange = req.headers['if-range'];
            const part = range && {
                range,
                // "This part, or everything if the file has changed": S3 only knows the first half.
                ...(ifRange && { [ifRange.includes('"') ? 'if-match' : 'if-unmodified-since']: ifRange }),
            };

            const method = req.method === 'HEAD' ? 'HEAD' : 'GET';
            const details = { method, path: pathOf(key) };
            let response = await request({ ...details, headers: { ...headers, ...part } }, [200, 206, 304, 412, 416]);
            if (response.statusCode === 412) {
                response.resume();
                response = await request({ ...details, headers }, [200, 304]);
            }
            // The client may have left, or the time limit may have answered in the meantime.
            if (res.headersSent || res.writableEnded || res.destroyed) {
                response.destroy();
                return;
            }
            if (response.statusCode === 416) {
                response.resume();
                const contentRange = response.headers['content-range'];
                throw new HttpError(416, undefined, { headers: contentRange ? { 'Content-Range': contentRange } : {} });
            }

            for (const name of ['ETag', 'Last-Modified']) {
                if (response.headers[name.toLowerCase()]) res.setHeader(name, response.headers[name.toLowerCase()]);
            }
            if (!res.hasHeader('Cache-Control')) res.setHeader('Cache-Control', 'private, no-cache');
            res.statusCode = response.statusCode;
            if (response.statusCode === 304) {
                response.resume();
                res.end();
                return;
            }
            for (const name of ['Content-Length', 'Content-Range', 'Content-Encoding']) {
                if (response.headers[name.toLowerCase()]) res.setHeader(name, response.headers[name.toLowerCase()]);
            }
            res.setHeader('Accept-Ranges', 'bytes');
            res.setHeader('Content-Type', type);
            res.setHeader('Content-Disposition', disposition);
            res.setHeader('X-Content-Type-Options', 'nosniff');
            if (method === 'HEAD') {
                response.resume();
                res.end();
                return;
            }
            await new Promise((resolve) => {
                // On failure pipeline() destroys the response, because part of it may be out already.
                pipeline(response, res, () => resolve());
            });
        },

        read: async (key) => request({ method: 'GET', path: pathOf(key) }, [200]),

        async remove(key) {
            try {
                (await request({ method: 'DELETE', path: pathOf(key) }, [200, 204])).resume();
            } catch (err) {
                if (err.status !== 404) throw err;
            }
        },

        async link(key, { expiresIn = '5m', ...linkOptions } = {}) {
            const seconds = parseDuration(expiresIn, 'expiresIn');
            if (seconds > LONGEST_LINK) throw new TypeError('A link works for 7 days at most');
            const path = pathOf(key);
            const { type, disposition } = describe(key, linkOptions);
            const query = signer.signQuery({
                method: 'GET',
                host: address.host,
                path,
                query: { 'response-content-type': type, 'response-content-disposition': disposition },
                expiresIn: seconds,
                credentials: await getCredentials(),
            });
            return `${address.protocol}//${address.host}${path}?${query}`;
        },
    };
}

module.exports = s3Files;
