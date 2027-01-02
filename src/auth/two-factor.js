'use strict';

const crypto = require('crypto');
const HttpError = require('../core/HttpError');
const parseDuration = require('../utils/duration');
const { encode, decode, signature, isEqual } = require('./jwt');
const { createQrCode } = require('./qr-code');
const readSecrets = require('./secrets');
const { toBase32, stepAt, codeAt } = require('./totp');

const OPTIONS = ['issuer', 'secret', 'challengeExpiresIn'];
const KEY_LENGTH = 20; // Bytes, as RFC 4226 recommends.
const IV_LENGTH = 12;
const TAG_LENGTH = 16;
// The clock of a phone can be a little wrong, and typing takes time. The current step is the most likely one.
const STEPS = [0, -1, 1];
// Without I, L, O and U, which are easy to mix up (Crockford's Base32).
const RECOVERY_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const RECOVERY_LENGTH = 16; // Characters of 5 bits. With 80 random bits, a fast hash is enough.

const isText = (value) => typeof value === 'string' && value !== '';

function createRecoveryCode() {
    const characters = Array.from(crypto.randomBytes(RECOVERY_LENGTH), (byte) => RECOVERY_ALPHABET[byte & 31]).join('');
    return characters.match(/.{4}/g).join('-');
}

/** The hash to store and to look for. Upper and lower case, spaces and hyphens make no difference. */
function hashRecoveryCode(code) {
    const characters = String(code).toUpperCase().replace(/[\s-]/g, '').replaceAll('O', '0').replace(/[IL]/g, '1');
    return crypto.createHash('sha256').update(characters).digest('hex');
}

/** @returns {{ codes: string[], hashes: string[] }} The codes are for the user, and the hashes for the database. */
function createRecoveryCodes(count = 10) {
    if (!Number.isInteger(count) || count < 1) throw new TypeError('createRecoveryCodes() needs a number from 1');
    const codes = Array.from({ length: count }, createRecoveryCode);
    return { codes, hashes: codes.map(hashRecoveryCode) };
}

/**
 * The second step of a login: codes from an authenticator app (TOTP, RFC 6238), and recovery codes for a lost phone.
 *
 * It stores nothing. The application stores the encrypted key of a user, the last step that was used, and the
 * hashes of the recovery codes.
 *
 * @param {object} options
 * @param {string} options.issuer - The name of the application, which the app shows.
 * @param {string|Buffer|Array} options.secret - Encrypts the keys. At least 32 bytes. In a list the first one encrypts
 *   and all of them decrypt. Without the secret of a key, its user cannot log in any more.
 * @param {string|number} [options.challengeExpiresIn='5m'] - Time to enter the code after the password.
 */
function twoFactor(options = {}) {
    for (const name of Object.keys(options)) {
        if (!OPTIONS.includes(name)) throw new TypeError(`Unknown twoFactor option '${name}'`);
    }
    const { issuer, challengeExpiresIn = '5m' } = options;
    if (!isText(issuer) || issuer.includes(':')) throw new TypeError('twoFactor() needs an issuer, the name of your application without a colon');
    const secrets = readSecrets(options.secret, 'twoFactor()');
    const challengeLifetime = parseDuration(challengeExpiresIn, 'challengeExpiresIn');
    // Keys of their own, so that the secret can also have other uses.
    const encryptionKeys = secrets.map((secret) => Buffer.from(crypto.hkdfSync('sha256', secret, '', 'rapidfy-js two-factor key', 32)));
    const sign = (payload, secret) => signature(`two-factor:${payload}`, secret);

    function encrypt(key) {
        const iv = crypto.randomBytes(IV_LENGTH);
        const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKeys[0], iv);
        return Buffer.concat([iv, cipher.update(key), cipher.final(), cipher.getAuthTag()]).toString('base64url');
    }

    function decrypt(encryptedKey) {
        const bytes = Buffer.from(isText(encryptedKey) ? encryptedKey : '', 'base64url');
        if (bytes.length !== IV_LENGTH + KEY_LENGTH + TAG_LENGTH) throw new TypeError('verify() needs the encryptedKey from create()');
        for (const encryptionKey of encryptionKeys) {
            const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey, bytes.subarray(0, IV_LENGTH), { authTagLength: TAG_LENGTH });
            decipher.setAuthTag(bytes.subarray(-TAG_LENGTH));
            try {
                return Buffer.concat([decipher.update(bytes.subarray(IV_LENGTH, -TAG_LENGTH)), decipher.final()]);
            } catch {
                // Encrypted with another secret of the list.
            }
        }
        // An error of the server and not of the user, who would otherwise read that the code is wrong.
        throw new Error('No secret of twoFactor() can decrypt this key. Add the secret that encrypted it to the list');
    }

    /**
     * Creates a key for a user. Ask for a first code before you turn the second step on.
     * @param {string} account - What the app shows next to the issuer, such as the email address.
     * @returns {{ key: string, encryptedKey: string, uri: string, qrCode: string }}
     */
    function create(account) {
        if (!isText(account)) throw new TypeError('create() needs the name of the account, such as the email address');
        const bytes = crypto.randomBytes(KEY_LENGTH);
        const key = toBase32(bytes);
        const uri = `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${key}&issuer=${encodeURIComponent(issuer)}`;
        return { key, encryptedKey: encrypt(bytes), uri, qrCode: createQrCode(uri) };
    }

    /**
     * Checks a code. Each code works for about a minute and a half, so accept a step only if it is higher
     * than the last one of this user: otherwise a code that someone has seen works again.
     * @returns {number|null} The step of the code, or null if it is wrong.
     */
    function verify(code, encryptedKey) {
        const digits = typeof code === 'string' ? code.replace(/\s/g, '') : '';
        if (!/^\d{6}$/.test(digits)) return null; // Also without the secret, so that recovery codes go on working.
        const key = decrypt(encryptedKey);
        const now = stepAt(Date.now());
        const offset = STEPS.find((difference) => isEqual(codeAt(key, now + difference), digits));
        return offset === undefined ? null : now + offset;
    }

    /**
     * A token that says that the first step is done. Unlike one of auth(), it opens no route.
     * @param {*} data - Such as the id of the user. Readable for the user, but not changeable.
     */
    function createChallenge(data) {
        if (data === undefined || data === null) throw new TypeError('createChallenge() needs data, such as the id of the user');
        const payload = encode({ data, expiresAt: Date.now() + challengeLifetime * 1000 });
        return `${payload}.${sign(payload, secrets[0])}`;
    }

    /** Returns the data of a challenge, or throws an HttpError with status 401. */
    function readChallenge(challenge) {
        const [payload, actual, ...rest] = typeof challenge === 'string' ? challenge.split('.') : [];
        const isSigned = actual && rest.length === 0 && secrets.some((secret) => isEqual(sign(payload, secret), actual));
        const content = isSigned ? decode(payload) : null;
        if (!content || !(content.expiresAt > Date.now())) throw new HttpError(401, 'This login has expired. Start again.');
        return content.data;
    }

    return { create, verify, createChallenge, readChallenge, createRecoveryCodes, hashRecoveryCode };
}

module.exports = twoFactor;
