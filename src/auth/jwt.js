'use strict';

const crypto = require('crypto');

const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const HEADER = encode({ alg: 'HS256', typ: 'JWT' });

const signature = (input, secret) => crypto.createHmac('sha256', secret).update(input).digest('base64url');

function isEqual(a, b) {
    const [left, right] = [Buffer.from(a), Buffer.from(b)];
    return left.length === right.length && crypto.timingSafeEqual(left, right);
}

/** @returns {object|null} The object in a part of a token, or null if there is none. */
function decode(part) {
    try {
        const value = JSON.parse(Buffer.from(part, 'base64url').toString('utf-8'));
        return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null;
    } catch {
        return null;
    }
}

/** Creates a JSON Web Token (RFC 7519) signed with HMAC SHA-256. */
function signToken(claims, secret) {
    const input = `${HEADER}.${encode(claims)}`;
    return `${input}.${signature(input, secret)}`;
}

/** @returns {object|null} The claims, or null unless one of the secrets signed the token. */
function readToken(token, secrets) {
    const parts = typeof token === 'string' ? token.split('.') : [];
    if (parts.length !== 3) return null;
    const input = `${parts[0]}.${parts[1]}`;
    if (!secrets.some((secret) => isEqual(signature(input, secret), parts[2]))) return null;
    // The token never chooses how it is checked: only HS256 is accepted, whatever the header asks for.
    const header = decode(parts[0]);
    if (!header || header.alg !== 'HS256' || header.crit !== undefined) return null;
    return decode(parts[1]);
}

module.exports = { encode, decode, signToken, readToken, signature, isEqual };
