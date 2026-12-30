'use strict';

const fs = require('fs');
const path = require('path');
const { finished, pipeline } = require('stream');
const HttpError = require('../core/HttpError');
const { mimeType } = require('./mime');

/**
 * Up to this many bytes are read at once instead of streamed, which takes far fewer steps.
 * It is the size of one piece of a stream, so slow clients do not make it take more memory.
 */
const SMALL = 64 * 1024;

/** Resolves a file path and, when a root is given, refuses to leave it. */
function resolveFile(filePath, root) {
    if (typeof filePath !== 'string') throw new TypeError('sendFile() needs a file path');
    if (filePath.includes('\0')) throw new HttpError(400, 'Invalid file path');
    if (!root) return path.resolve(filePath);
    const base = path.resolve(root);
    const absolute = path.resolve(base, `.${path.sep}${filePath}`);
    if (absolute !== base && !absolute.startsWith(base.endsWith(path.sep) ? base : base + path.sep)) {
        throw new HttpError(403, 'Forbidden');
    }
    return absolute;
}

const hasDotfile = (absolute, root) => (root ? path.relative(path.resolve(root), absolute) : path.basename(absolute))
    .split(path.sep).some((part) => part.startsWith('.') && part !== '..' && part.length > 1);

function isFresh(req, etag, modified) {
    const ifNoneMatch = req.headers['if-none-match'];
    if (ifNoneMatch) {
        return ifNoneMatch.trim() === '*' || ifNoneMatch.split(',').some((tag) => tag.trim().replace(/^W\//, '') === etag.replace(/^W\//, ''));
    }
    const since = Date.parse(req.headers['if-modified-since']);
    return !Number.isNaN(since) && Math.floor(modified / 1000) * 1000 <= since;
}

/** @returns {{start: number, end: number}|'invalid'|null} null means "send the whole file". */
function parseRange(header, size) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(header || '');
    if (!match || (!match[1] && !match[2])) return null;
    const start = match[1] ? Number(match[1]) : Math.max(size - Number(match[2]), 0);
    const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
    return start > end || start >= size ? 'invalid' : { start, end };
}

/** Reads one part of an open file. */
async function readPart(handle, start, length) {
    const buffer = Buffer.allocUnsafe(length);
    let filled = 0;
    while (filled < length) {
        const { bytesRead } = await handle.read(buffer, filled, length - filled, start + filled);
        if (bytesRead === 0) throw new Error('The file became shorter while it was read');
        filled += bytesRead;
    }
    return buffer;
}

/**
 * Sends a file with conditional requests (304) and byte ranges (206).
 * @returns {Promise<void>} Rejects with an HttpError before anything has been sent.
 */
async function sendFile(req, res, filePath, options = {}) {
    const absolute = resolveFile(filePath, options.root);
    if (options.dotfiles !== 'allow' && options.root && hasDotfile(absolute, options.root)) throw new HttpError(404, 'File Not Found');

    let handle;
    try {
        handle = await fs.promises.open(absolute, 'r');
    } catch (err) {
        if (['ENOENT', 'ENOTDIR', 'ENAMETOOLONG', 'EISDIR'].includes(err.code)) throw new HttpError(404, 'File Not Found', { cause: err });
        throw err;
    }

    try {
        const stats = await handle.stat();
        if (!stats.isFile()) throw new HttpError(404, 'File Not Found');

        const etag = `W/"${stats.size.toString(16)}-${Math.floor(stats.mtimeMs).toString(16)}"`;
        if (!res.hasHeader('Content-Type')) res.setHeader('Content-Type', mimeType(absolute));
        for (const [name, value] of Object.entries(options.headers || {})) res.setHeader(name, value);
        if (!res.hasHeader('Cache-Control')) {
            const maxAge = options.maxAge || 0;
            res.setHeader('Cache-Control', `public, max-age=${maxAge}${options.immutable ? ', immutable' : ''}`);
        }
        res.setHeader('ETag', etag);
        res.setHeader('Last-Modified', stats.mtime.toUTCString());
        res.setHeader('Accept-Ranges', 'bytes');

        const readable = req.method === 'GET' || req.method === 'HEAD';
        if (readable && res.statusCode === 200 && isFresh(req, etag, stats.mtimeMs)) {
            res.statusCode = 304;
            res.removeHeader('Content-Type');
            res.end();
            return;
        }

        // Weak validators cannot guarantee identical bytes, so If-Range only works with a date here.
        const ifRange = req.headers['if-range'];
        const rangeAllowed = readable && (!ifRange || Date.parse(ifRange) === Math.floor(stats.mtimeMs / 1000) * 1000);
        const range = rangeAllowed && res.statusCode === 200 ? parseRange(req.headers.range, stats.size) : null;
        if (range === 'invalid') {
            throw new HttpError(416, undefined, { headers: { 'Content-Range': `bytes */${stats.size}` } });
        }
        if (range) {
            res.statusCode = 206;
            res.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${stats.size}`);
        }
        const length = range ? range.end - range.start + 1 : stats.size;
        res.setHeader('Content-Length', length);

        if (req.method === 'HEAD' || stats.size === 0) {
            res.end();
            return;
        }

        if (length <= SMALL) {
            const body = await readPart(handle, range ? range.start : 0, length);
            const opened = handle;
            handle = null;
            await opened.close();
            // The time limit may have answered in the meantime.
            if (res.headersSent || res.writableEnded || res.destroyed) return;
            await new Promise((resolve) => {
                finished(res, () => resolve());
                res.end(body);
            });
            return;
        }

        const stream = handle.createReadStream(range || {});
        handle = null; // The stream closes the file from here on.
        await new Promise((resolve) => {
            // On failure pipeline() destroys the response, because part of it may be out already.
            pipeline(stream, res, () => resolve());
        });
    } finally {
        if (handle) await handle.close();
    }
}

module.exports = { sendFile, isFresh, resolveFile };
