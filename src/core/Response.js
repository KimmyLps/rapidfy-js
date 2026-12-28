'use strict';

const crypto = require('crypto');
const { ServerResponse, STATUS_CODES } = require('http');
const path = require('path');
const { pipeline } = require('stream');
const { serializeCookie, sign } = require('../utils/cookies');
const { resolveType } = require('../utils/mime');
const { sendFile, isFresh } = require('../utils/send-file');
const handleError = require('./ErrorHandler');
const EventStream = require('./EventStream');

class Response extends ServerResponse {
    /** Sets the status code; chainable: res.status(201).json(...) */
    status(code) {
        this.statusCode = code;
        return this;
    }

    /** Sets one header, or several from an object. */
    set(name, value) {
        if (typeof name === 'object') {
            for (const [key, item] of Object.entries(name)) this.setHeader(key, item);
        } else {
            this.setHeader(name, value);
        }
        return this;
    }

    get(name) {
        return this.getHeader(name);
    }

    /** Sets Content-Type from a full type or a short name: res.type('json'). */
    type(type) {
        this.setHeader('Content-Type', resolveType(type));
        return this;
    }

    /** Adds a request header name to Vary without repeating it. */
    vary(name) {
        const current = String(this.getHeader('Vary') || '').split(',').map((item) => item.trim()).filter(Boolean);
        if (!current.some((item) => item === '*' || item.toLowerCase() === name.toLowerCase())) {
            this.setHeader('Vary', [...current, name].join(', '));
        }
        return this;
    }

    /** Sends text, HTML, a Buffer, a stream, or an object as JSON. */
    send(data) {
        if (this.headersSent || this.writableEnded) return this;
        if (data === undefined || data === null) {
            this.end();
            return this;
        }
        if (typeof data.pipe === 'function') {
            if (!this.hasHeader('Content-Type')) this.setHeader('Content-Type', 'application/octet-stream');
            // Wait for the first bytes, so that a stream that cannot start still gets a proper error answer.
            const fail = (err) => handleError(this.req, this, err, this.settings);
            data.once('error', fail);
            data.once('readable', () => {
                data.removeListener('error', fail);
                pipeline(data, this, () => {}); // Later failures close the connection.
            });
            return this;
        }
        const isBinary = data instanceof Uint8Array;
        if (typeof data === 'object' && !isBinary) return this.json(data);
        if (!this.hasHeader('Content-Type')) {
            this.setHeader('Content-Type', isBinary ? 'application/octet-stream' : 'text/html; charset=utf-8');
        }
        return this._sendBody(isBinary ? data : String(data));
    }

    /** Sends any value as JSON. */
    json(data) {
        if (this.headersSent || this.writableEnded) return this;
        const body = JSON.stringify(data === undefined ? null : data);
        if (!this.hasHeader('Content-Type')) this.setHeader('Content-Type', 'application/json; charset=utf-8');
        return this._sendBody(body);
    }

    _sendBody(body) {
        const { method } = this.req;
        if (this.settings.etag && this.statusCode === 200 && (method === 'GET' || method === 'HEAD')) {
            if (!this.hasHeader('ETag')) {
                this.setHeader('ETag', `W/"${crypto.createHash('sha1').update(body).digest('base64url')}"`);
            }
            if (this.req.headers['if-none-match'] && isFresh(this.req, this.getHeader('ETag'), 0)) {
                this.statusCode = 304;
                this.removeHeader('Content-Type');
                this.end();
                return this;
            }
        }
        if (![204, 304].includes(this.statusCode)) this.setHeader('Content-Length', Buffer.byteLength(body));
        this.end(body);
        return this;
    }

    /** Sends only a status with its standard text. */
    sendStatus(code) {
        return this.status(code).type('txt').send(STATUS_CODES[code] || String(code));
    }

    /**
     * Redirects the request to the specified URL.
     * @param {string} url - The URL to redirect to.
     * @param {number} [status=302] - The HTTP status code for the redirection.
     */
    redirect(url, status = 302) {
        if (this.headersSent || this.writableEnded) return this;
        // Headers are ASCII only. Encode other characters, but keep escapes that are already there.
        this.setHeader('Location', encodeURI(url).replace(/%25([0-9a-f]{2})/gi, '%$1'));
        this.statusCode = status;
        this.end();
        return this;
    }

    /**
     * Streams a file, with support for caching (304) and partial downloads (206).
     * @param {string} filePath - Absolute path, or a path inside `options.root`.
     * @param {object} [options]
     * @param {string} [options.root] - Never serve files outside this folder. Use it for any path that comes from a client.
     * @param {number} [options.maxAge=0] - Cache time in seconds.
     * @param {boolean} [options.immutable=false]
     * @param {object} [options.headers]
     */
    async sendFile(filePath, options) {
        if (this.headersSent || this.writableEnded) return;
        try {
            await sendFile(this.req, this, filePath, options);
        } catch (err) {
            handleError(this.req, this, err, this.settings);
        }
    }

    /** Sends a file as a download. */
    download(filePath, fileName = path.basename(filePath), options) {
        const ascii = fileName.replace(/[^\x20-\x7e]|["\\%]/g, '_');
        const encoded = encodeURIComponent(fileName).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
        this.setHeader('Content-Disposition', `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`);
        return this.sendFile(filePath, options);
    }

    /**
     * Sets a cookie. Defaults: Path=/, HttpOnly and SameSite=Lax.
     * @param {object} [options] - { maxAge (seconds), expires, domain, path, secure, httpOnly, sameSite, signed }
     */
    cookie(name, value, options = {}) {
        const { signed, ...attributes } = { path: '/', httpOnly: true, sameSite: 'lax', ...options };
        let text = typeof value === 'string' ? value : JSON.stringify(value);
        if (signed) {
            if (!this.settings.cookieSecret) throw new Error("Signed cookies need the 'cookieSecret' application option");
            text = sign(name, text, this.settings.cookieSecret);
        }
        this.appendHeader('Set-Cookie', serializeCookie(name, text, attributes));
        return this;
    }

    /** Removes a cookie. Pass the same path and domain it was set with. */
    clearCookie(name, options = {}) {
        return this.cookie(name, '', { ...options, signed: false, expires: new Date(0), maxAge: 0 });
    }

    /**
     * Opens a Server-Sent Events stream.
     * @example const stream = res.sse(); stream.send({ progress: 50 }); stream.close();
     */
    sse(options) {
        return new EventStream(this.req, this, options);
    }
}

Response.prototype.settings = {};

module.exports = Response;
