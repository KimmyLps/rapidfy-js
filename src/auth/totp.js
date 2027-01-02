'use strict';

const crypto = require('crypto');

const PERIOD = 30; // Seconds. Google Authenticator and others ignore any other value, as with the 6 digits and SHA-1.
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** Base32 (RFC 4648) without padding, the form in which apps take a key. */
function toBase32(bytes) {
    let bits = '';
    for (const byte of bytes) bits += byte.toString(2).padStart(8, '0');
    return bits.match(/.{1,5}/g).map((group) => ALPHABET[parseInt(group.padEnd(5, '0'), 2)]).join('');
}

/** The number of the 30 seconds that a moment belongs to. */
const stepAt = (milliseconds) => Math.floor(milliseconds / 1000 / PERIOD);

/** The code of an authenticator app (RFC 6238) for a step. */
function codeAt(key, step) {
    const counter = Buffer.alloc(8);
    counter.writeBigUInt64BE(BigInt(step));
    const hash = crypto.createHmac('sha1', key).update(counter).digest();
    const number = hash.readUInt32BE(hash.at(-1) & 15) & 0x7fffffff;
    return String(number % 1e6).padStart(6, '0');
}

module.exports = { toBase32, stepAt, codeAt };
