'use strict';

const jsQR = require('jsqr');
const rapidfyJs = require('..');
const { createMatrix } = require('../src/auth/qr-code');
const { toBase32, stepAt, codeAt } = require('../src/auth/totp');

const SECRET = 's'.repeat(32);
const create = (options) => rapidfyJs.twoFactor({ issuer: 'My App', secret: SECRET, ...options });
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const toBytes = (key) => Buffer.from([...key].map((letter) => ALPHABET.indexOf(letter).toString(2).padStart(5, '0')).join('').match(/.{8}/g).map((bits) => parseInt(bits, 2)));
/** What the app of the user shows. */
const codeOf = (key, secondsFromNow = 0) => codeAt(toBytes(key), stepAt(Date.now() + secondsFromNow * 1000));

/** Reads a matrix like a camera, 3 pixels for each module. */
function scan({ size, dark }) {
    const width = (size + 8) * 3;
    const pixels = new Uint8ClampedArray(width * width * 4).fill(255);
    for (let y = 0; y < width; y++) {
        for (let x = 0; x < width; x++) {
            if (dark[Math.floor(y / 3) - 4]?.[Math.floor(x / 3) - 4]) pixels.fill(0, (y * width + x) * 4, (y * width + x) * 4 + 3);
        }
    }
    return Buffer.from(jsQR(pixels, width, width).binaryData).toString();
}

beforeEach(() => jest.useFakeTimers({ now: 1_800_000_010_000 }));
afterEach(() => jest.useRealTimers());

describe('codes of the app', () => {
    // RFC 6238, appendix B. It shows 8 digits, and apps the last 6 of them.
    test.each([[59, '287082'], [1111111109, '081804'], [1111111111, '050471'], [1234567890, '005924'], [2000000000, '279037'], [20000000000, '353130']])('at second %i', (second, code) => {
        expect(codeAt(Buffer.from('12345678901234567890'), stepAt(second * 1000))).toBe(code);
    });

    test('Base32 as in RFC 4648', () => {
        expect(['f', 'fo', 'foo', 'foob', 'fooba', 'foobar'].map((text) => toBase32(Buffer.from(text)))).toEqual(['MY', 'MZXQ', 'MZXW6', 'MZXW6YQ', 'MZXW6YTB', 'MZXW6YTBOI']);
    });

    test('accepts the code of now and those next to it, and says which one it was', () => {
        const { verify, ...twoFactor } = create();
        const { key, encryptedKey } = twoFactor.create('kim@example.com');
        const now = stepAt(Date.now());
        expect([-60, -30, 0, 30, 60].map((seconds) => verify(codeOf(key, seconds), encryptedKey))).toEqual([null, now - 1, now, now + 1, null]);
        expect(verify(` ${codeOf(key).replace(/(?<=^...)/, ' ')} `, encryptedKey)).toBe(now);
        for (const wrong of ['', '12345', '1234567', 'abcdef', undefined, null, 123456, ['123456']]) expect(verify(wrong, encryptedKey)).toBeNull();
    });
});

describe('keys', () => {
    test('the QR code has the address for the app', () => {
        const { key, uri, qrCode } = create({ issuer: 'ร้าน & Co' }).create('kim+a@example.com');
        expect(key).toMatch(/^[A-Z2-7]{32}$/);
        const url = new URL(uri);
        expect([url.protocol, url.host, decodeURIComponent(url.pathname)]).toEqual(['otpauth:', 'totp', '/ร้าน & Co:kim+a@example.com']);
        expect(Object.fromEntries(url.searchParams)).toEqual({ secret: key, issuer: 'ร้าน & Co' });
        expect(uri).not.toContain('+'); // Some apps would show it instead of a space.

        const svg = Buffer.from(qrCode.replace('data:image/svg+xml;base64,', ''), 'base64').toString();
        const size = Number(/viewBox="0 0 (\d+)/.exec(svg)[1]) - 8;
        const dark = Array.from({ length: size }, () => []);
        for (const [, x, y] of svg.matchAll(/M(\d+) (\d+)h1v1h-1z/g)) dark[y - 4][x - 4] = true;
        expect(scan({ size, dark })).toBe(uri);
    });

    // The versions have different patterns: 1, 2, 7 and 14 add some, and 10 has a longer length.
    test.each([1, 14, 15, 26, 90, 122, 180, 213, 214, 365, 700, 1500, 2331])('a QR code for %i bytes', (length) => {
        const text = 'x'.repeat(length);
        expect(scan(createMatrix(text))).toBe(text);
    });

    test('a text that is too long for a QR code is an error', () => {
        expect(() => createMatrix('x'.repeat(2332))).toThrow('too long');
    });

    test('are encrypted, and survive a new secret as long as the old one is in the list', () => {
        const old = create();
        const { key, encryptedKey } = old.create('kim');
        expect(encryptedKey).not.toContain(key);
        expect(Buffer.from(encryptedKey, 'base64url').includes(toBytes(key))).toBe(false);

        const next = 'n'.repeat(32);
        expect(create({ secret: [next, SECRET] }).verify(codeOf(key), encryptedKey)).toBe(stepAt(Date.now()));
        expect(() => create({ secret: next }).verify(codeOf(key), encryptedKey)).toThrow('No secret of twoFactor() can decrypt this key');
        const changed = Buffer.from(encryptedKey, 'base64url');
        changed[15] ^= 1;
        expect(() => old.verify(codeOf(key), changed.toString('base64url'))).toThrow('can decrypt');
        for (const wrong of [undefined, null, '', key]) expect(() => old.verify('123456', wrong)).toThrow('needs the encryptedKey');
    });
});

describe('the time between the password and the code', () => {
    test('a challenge has its data for 5 minutes', () => {
        const { createChallenge, readChallenge } = create();
        const challenge = createChallenge({ userId: 7 });
        jest.advanceTimersByTime(299_000);
        expect(readChallenge(challenge)).toEqual({ userId: 7 });
        expect(create({ secret: ['n'.repeat(32), SECRET] }).readChallenge(challenge)).toEqual({ userId: 7 });
        jest.advanceTimersByTime(1000);
        expect(() => readChallenge(challenge)).toThrow(expect.objectContaining({ status: 401 }));
    });

    test('nobody can change or forge one', () => {
        const { createChallenge, readChallenge } = create();
        const [, mac] = createChallenge('kim').split('.');
        const payload = Buffer.from(JSON.stringify({ data: 'eve', expiresAt: Date.now() + 1000 })).toString('base64url');
        const others = [create({ secret: 'n'.repeat(32) }).createChallenge('kim'), rapidfyJs.auth({ secret: SECRET }).sign({ sub: 'kim' })];
        for (const wrong of [`${payload}.${mac}`, `${payload}.`, payload, '', undefined, null, {}, ...others]) {
            expect(() => readChallenge(wrong)).toThrow(expect.objectContaining({ status: 401 }));
        }
        expect(() => createChallenge()).toThrow('needs data');
    });

    test('it is no login, although both can have the same secret', () => {
        expect(() => rapidfyJs.auth({ secret: SECRET }).verify(create().createChallenge({ sub: 'kim', exp: 9e9 }))).toThrow('Invalid token');
    });
});

describe('recovery codes', () => {
    test('are all different, and only their hashes are for the database', () => {
        const { createRecoveryCodes, hashRecoveryCode } = create();
        const { codes, hashes } = createRecoveryCodes();
        expect(new Set(codes).size).toBe(10);
        for (const code of codes) expect(code).toMatch(/^([0-9A-HJKMNP-TV-Z]{4}-){3}[0-9A-HJKMNP-TV-Z]{4}$/);
        expect(codes.map(hashRecoveryCode)).toEqual(hashes);
        expect(createRecoveryCodes(3).codes).toHaveLength(3);
        for (const wrong of [0, 1.5, '3']) expect(() => createRecoveryCodes(wrong)).toThrow('a number from 1');
    });

    test('work however people type them', () => {
        const { hashRecoveryCode } = create();
        expect(hashRecoveryCode(' olil 2345abcd-EFGH ')).toBe(hashRecoveryCode('0111-2345-ABCD-EFGH'));
        expect(hashRecoveryCode('0111-2345-ABCD-EFGJ')).not.toBe(hashRecoveryCode('0111-2345-ABCD-EFGH'));
    });
});

test('wrong options are errors at the start', () => {
    for (const [options, message] of [
        [{ issuer: undefined }, 'needs an issuer'], [{ issuer: 'a:b' }, 'needs an issuer'], [{ secret: 'short' }, 'at least 32 bytes'],
        [{ secret: undefined }, 'twoFactor() needs a secret'], [{ challengeExpiresIn: 'soon' }, 'challengeExpiresIn must be'], [{ digits: 8 }, "Unknown twoFactor option 'digits'"],
    ]) expect(() => create(options)).toThrow(message);
    expect(() => create().create('')).toThrow('needs the name of the account');
});
