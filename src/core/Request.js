'use strict';

const { IncomingMessage } = require('http');
const net = require('net');
const { parseCookies, unsign } = require('../utils/cookies');
const { createSignal } = require('./cancellation');
const validateRequest = require('./Validator');

/** Turns URLSearchParams into an object. A repeated key becomes an array. */
function toObject(searchParams) {
    const result = {};
    for (const [rawKey, value] of searchParams) {
        const isList = rawKey.endsWith('[]') && rawKey.length > 2;
        const key = isList ? rawKey.slice(0, -2) : rawKey;
        if (key === '__proto__') continue;
        if (!Object.prototype.hasOwnProperty.call(result, key)) result[key] = isList ? [value] : value;
        else if (Array.isArray(result[key])) result[key].push(value);
        else result[key] = [result[key], value];
    }
    return result;
}

/** An IPv4 address can also be written as an IPv6 one, e.g. "::ffff:192.0.2.1" or "::ffff:c000:201". */
function plainAddress(address) {
    if (address && address.startsWith('::ffff:') && net.isIPv4(address.slice(7))) return address.slice(7); // How Node.js writes it.
    if (!address || !/:ffff:/i.test(address) || !net.isIPv6(address) || address.includes('%')) return address;
    const mapped = /^\[::ffff:([0-9a-f]+):([0-9a-f]+)\]$/.exec(new URL(`http://[${address}]`).hostname); // The shortest spelling.
    if (!mapped) return address;
    return mapped.slice(1).map((part) => parseInt(part, 16)).map((part) => `${part >> 8}.${part & 255}`).join('.');
}

/** Defines a getter that is computed once and can still be overwritten by middleware. */
function lazy(prototype, name, compute) {
    const key = Symbol(name);
    Object.defineProperty(prototype, name, {
        configurable: true,
        enumerable: true,
        get() {
            if (this[key] === undefined) this[key] = compute(this);
            return this[key];
        },
        set(value) { this[key] = value; },
    });
}

class Request extends IncomingMessage {
    /** Reads a request header, ignoring case. */
    get(name) {
        return this.headers[name.toLowerCase()];
    }

    /** @returns {string|null} Token of an "Authorization: Bearer ..." header. */
    bearerToken() {
        const match = /^bearer +(\S+)$/i.exec(this.headers.authorization || '');
        return match ? match[1] : null;
    }

    /** @returns {{username: string, password: string}|null} */
    basicAuth() {
        const match = /^basic +(\S+)$/i.exec(this.headers.authorization || '');
        if (!match) return null;
        const decoded = Buffer.from(match[1], 'base64').toString('utf-8');
        const colon = decoded.indexOf(':'); // Passwords may contain ":" themselves.
        if (colon === -1) return null;
        return { username: decoded.slice(0, colon), password: decoded.slice(colon + 1) };
    }

    /**
     * Validates request data (body, params, query) against string-based rules.
     * @param {string|string[]} sources - Sources to check: ['body', 'params', 'query'].
     * @param {object} rules - Object defining string validation rules.
     * @param {object} [options] - { messages, labels, locale }
     * @returns {{ error: boolean, errors?: object, validated?: object }}
     */
    validate(sources, rules, options) {
        return validateRequest(this, sources, rules, { locale: this.settings.locale, ...options });
    }

    /** Whether the client accepts a media type, e.g. req.accepts('text/html'). */
    accepts(type) {
        const accept = this.headers.accept;
        if (!accept) return true;
        const [group] = type.split('/');
        return accept.split(',').some((item) => {
            const [name, ...params] = item.trim().toLowerCase().split(';');
            if (params.some((param) => /^\s*q=0(\.0*)?\s*$/.test(param))) return false;
            return name === '*/*' || name === type || name === `${group}/*`;
        });
    }

    get secure() {
        return this.protocol === 'https';
    }
}

/** Proxy entries of a header such as X-Forwarded-For that the application was told to trust. */
function trusted(req, header, trustProxy) {
    const values = String(req.headers[header] || '').split(',').map((value) => value.trim()).filter(Boolean);
    if (!trustProxy || values.length === 0) return undefined;
    // `true` trusts every hop; a number trusts that many hops counted from the server.
    return trustProxy === true ? values[0] : values[Math.max(values.length - trustProxy, 0)];
}

lazy(Request.prototype, 'query', (req) => {
    const mark = req.url.indexOf('?');
    return mark === -1 ? {} : toObject(new URLSearchParams(req.url.slice(mark + 1)));
});
lazy(Request.prototype, 'cookies', (req) => parseCookies(req.headers.cookie));
lazy(Request.prototype, 'signedCookies', (req) => {
    const secret = req.settings.cookieSecret;
    const signed = {};
    if (!secret) return signed;
    for (const [name, value] of Object.entries(req.cookies)) {
        const original = unsign(name, value, secret);
        if (original !== null) signed[name] = original;
    }
    return signed;
});
lazy(Request.prototype, 'ip', (req) => {
    const forwarded = trusted(req, 'x-forwarded-for', req.settings.trustProxy);
    return plainAddress(forwarded && net.isIP(forwarded) ? forwarded : req.socket.remoteAddress);
});
lazy(Request.prototype, 'protocol', (req) => {
    const forwarded = trusted(req, 'x-forwarded-proto', req.settings.trustProxy);
    if (forwarded === 'https' || forwarded === 'http') return forwarded;
    return req.socket.encrypted ? 'https' : 'http';
});
/** An AbortSignal for the work of this request: aborted when the client leaves or the time limit is over. */
lazy(Request.prototype, 'signal', createSignal);

Request.prototype.settings = {};
/** Whether the client asks for a WebSocket connection. */
Request.prototype.isWebSocket = false;
/** Set by app.observe(). */
Request.prototype._observation = undefined;

module.exports = { Request, toObject };
