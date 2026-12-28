'use strict';

const crypto = require('crypto');

const TOKEN = /^[\w!#$%&'*+\-.^`|~]+$/;

function parseCookies(header) {
    const cookies = {};
    if (!header) return cookies;
    for (const pair of header.split(';')) {
        const equals = pair.indexOf('=');
        if (equals === -1) continue;
        const name = pair.slice(0, equals).trim();
        if (name === '__proto__' || Object.prototype.hasOwnProperty.call(cookies, name)) continue;
        const value = pair.slice(equals + 1).trim().replace(/^"(.*)"$/, '$1');
        try {
            cookies[name] = decodeURIComponent(value);
        } catch {
            cookies[name] = value;
        }
    }
    return cookies;
}

function serializeCookie(name, value, options = {}) {
    if (!TOKEN.test(name)) throw new TypeError(`Invalid cookie name: ${name}`);
    const parts = [`${name}=${encodeURIComponent(value)}`];
    for (const [key, label] of [['domain', 'Domain'], ['path', 'Path']]) {
        if (!options[key]) continue;
        if (/[;\r\n]/.test(options[key])) throw new TypeError(`Invalid cookie ${key}`);
        parts.push(`${label}=${options[key]}`);
    }
    if (options.maxAge !== undefined) parts.push(`Max-Age=${Math.floor(options.maxAge)}`);
    if (options.expires) parts.push(`Expires=${options.expires.toUTCString()}`);
    if (options.httpOnly) parts.push('HttpOnly');
    if (options.secure) parts.push('Secure');
    if (options.sameSite) {
        const sameSite = { strict: 'Strict', lax: 'Lax', none: 'None' }[String(options.sameSite).toLowerCase()];
        if (!sameSite) throw new TypeError(`Invalid cookie sameSite: ${options.sameSite}`);
        parts.push(`SameSite=${sameSite}`);
    }
    return parts.join('; ');
}

const signature = (name, value, secret) => crypto.createHmac('sha256', secret).update(`${name}=${value}`).digest('base64url');

/** The cookie name is part of the signature, so a signed value cannot be reused for another cookie. */
function sign(name, value, secret) {
    return `${value}.${signature(name, value, secret)}`;
}

/** @returns {string|null} The original value, or null when the signature is wrong. */
function unsign(name, signed, secret) {
    const dot = signed.lastIndexOf('.');
    if (dot === -1) return null;
    const value = signed.slice(0, dot);
    const expected = Buffer.from(signature(name, value, secret));
    const actual = Buffer.from(signed.slice(dot + 1));
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual) ? value : null;
}

module.exports = { parseCookies, serializeCookie, sign, unsign };
