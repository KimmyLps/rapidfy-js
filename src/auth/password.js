'use strict';

const crypto = require('crypto');
const { promisify } = require('util');

// One of the settings OWASP recommends for scrypt. It uses 32 MB of memory per password.
const COST = { ln: 15, r: 8, p: 3 };
const FORMAT = /^\$scrypt\$ln=(\d{1,2}),r=(\d{1,2}),p=(\d{1,2})\$([\w+/]+)\$([\w+/]+)$/;

const toText = (buffer) => buffer.toString('base64').replace(/=+$/, '');

function derive(password, salt, { ln, r, p }) {
    const N = 2 ** ln;
    // The same character can be typed as one or two code points, depending on the keyboard.
    return promisify(crypto.scrypt)(password.normalize('NFKC'), salt, 32, { N, r, p, maxmem: 256 * N * r });
}

/**
 * Hashes a password for storage.
 * @param {string} password
 * @returns {Promise<string>} A text that includes the salt and the settings.
 */
async function hashPassword(password) {
    if (typeof password !== 'string' || password === '') throw new TypeError('hashPassword() needs a password');
    const salt = crypto.randomBytes(16);
    const key = await derive(password, salt, COST);
    return `$scrypt$ln=${COST.ln},r=${COST.r},p=${COST.p}$${toText(salt)}$${toText(key)}`;
}

/**
 * Compares a password with a stored hash. Pass undefined as the hash when the user does not exist:
 * the answer is false and takes the same time, so it does not reveal which users exist.
 * @returns {Promise<boolean>}
 */
async function verifyPassword(password, hash) {
    if (typeof password !== 'string') return false;
    if (hash === undefined || hash === null) {
        await derive(password, crypto.randomBytes(16), COST);
        return false;
    }
    const match = FORMAT.exec(hash);
    if (!match) throw new TypeError('verifyPassword() needs a hash that hashPassword() created');
    const [ln, r, p] = match.slice(1, 4).map(Number);
    const expected = Buffer.from(match[5], 'base64');
    const actual = await derive(password, Buffer.from(match[4], 'base64'), { ln, r, p });
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

module.exports = { hashPassword, verifyPassword };
