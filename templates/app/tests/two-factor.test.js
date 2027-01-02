'use strict';

const assert = require('node:assert/strict');
const { createHmac, randomUUID } = require('node:crypto');
const { after, before, mock, test } = require('node:test');
const { sql } = require('rapidfy-js');
const { startApp } = require('./helpers');

let app;
before(async () => { app = await startApp({ GITHUB_CLIENT_ID: 'id', GITHUB_CLIENT_SECRET: 'hidden' }); });
after(() => app.stop());

/** What an authenticator app shows for a key (RFC 6238). Every code works once, so the tests use the one of now and then the next. */
function codeOf(key, steps = 0) {
    const bits = [...key].map((letter) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(letter).toString(2).padStart(5, '0')).join('');
    const counter = Buffer.alloc(8);
    counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000) + steps));
    const hash = createHmac('sha1', Buffer.from(bits.match(/.{8}/g).map((byte) => parseInt(byte, 2)))).update(counter).digest();
    return String((hash.readUInt32BE(hash.at(-1) & 15) & 0x7fffffff) % 1e6).padStart(6, '0');
}
const wrongCodeOf = (key) => {
    const right = [-1, 0, 1, 2].map((steps) => codeOf(key, steps));
    return ['111111', '222222', '333333', '444444', '555555'].find((code) => !right.includes(code));
};

const post = (path, body, token) => app.call('POST', `/api/auth/${path}`, { body, token });
const logIn = async ({ email, password }) => (await post('login', { email, password })).body.data;
const statusOf = async (token) => (await app.call('GET', '/api/auth/two-factor', { token })).body.data;
const readMail = (account, subject) => app.mail(account.email, subject);

async function registerVerified() {
    const account = await app.register();
    const { token } = await app.mail(account.email, '/verify-email.html');
    await post('verify-email', { token });
    return account;
}

/** An account whose login needs a code. The code of now is used up. */
async function enabled() {
    const account = await registerVerified();
    const { key } = (await post('two-factor/setup', { password: account.password }, account.token)).body.data;
    const { body } = await post('two-factor/enable', { code: codeOf(key) }, account.token);
    await readMail(account, 'need a code');
    return { ...account, key, oldToken: account.token, ...body.data };
}

test('turns it on with a first code, and ends the other logins', async () => {
    const { token, password, email } = await registerVerified();
    assert.deepEqual(await statusOf(token), { hasPassword: true, isEnabled: false, recoveryCodesLeft: 0 });
    const { status, body: { data } } = await post('two-factor/setup', { password }, token);
    assert.equal(status, 200);
    assert.match(data.uri, new RegExp(`^otpauth://totp/.*${encodeURIComponent(email)}\\?secret=${data.key}&`));
    assert.match(data.qrCode, /^data:image\/svg/);

    // Nothing has changed before the first code.
    assert.equal((await post('two-factor/enable', { code: wrongCodeOf(data.key) }, token)).status, 400);
    assert.ok((await logIn({ email, password })).token);

    const enable = await post('two-factor/enable', { code: codeOf(data.key) }, token);
    assert.equal(enable.status, 200);
    assert.equal(enable.body.data.recoveryCodes.length, 10);
    assert.equal((await app.call('GET', '/api/auth/me', { token })).status, 401);
    assert.deepEqual(await statusOf(enable.body.data.token), { hasPassword: true, isEnabled: true, recoveryCodesLeft: 10 });
    await app.mail(email, 'need a code');
    assert.equal((await post('two-factor/setup', { password }, enable.body.data.token)).status, 409);
});

test('the password alone gives no tokens, and the code finishes the login', async () => {
    const account = await enabled();
    const answer = await logIn(account);
    assert.deepEqual(Object.keys(answer), ['challenge']);
    const { challenge } = answer;
    // The challenge is no token.
    assert.equal((await app.call('GET', '/api/auth/me', { token: challenge })).status, 401);

    assert.equal((await post('two-factor/login', { challenge, code: wrongCodeOf(account.key) })).status, 400);
    const code = codeOf(account.key, 1);
    const both = await Promise.all([post('two-factor/login', { challenge, code }), post('two-factor/login', { challenge, code })]);
    assert.deepEqual(both.map(({ status }) => status).sort(), [200, 400]); // A code works once.
    const { data } = both.find(({ status }) => status === 200).body;
    assert.equal(data.user.email, account.email);
    assert.equal((await app.call('GET', '/api/auth/me', { token: data.token })).status, 200);
});

test('a recovery code works once, and the owner is told', async () => {
    const account = await enabled();
    const [first] = account.recoveryCodes;
    const { challenge } = await logIn(account);
    assert.equal((await post('two-factor/login', { challenge, code: first.toLowerCase().replaceAll('-', ' ') })).status, 200);
    assert.match((await readMail(account, 'with a recovery code')).text, /Codes left: 9/);
    assert.equal((await post('two-factor/login', { challenge, code: first })).status, 400);
});

test('new recovery codes replace the old ones, and turning it off needs a code', async () => {
    const account = await enabled();
    const { token, recoveryCodes: [first, second] } = account;
    const renewed = await post('two-factor/recovery-codes', { code: first }, token);
    assert.equal(renewed.body.data.recoveryCodes.length, 10);
    await readMail(account, 'new recovery codes');

    assert.equal((await post('two-factor/disable', { code: second }, token)).status, 400);
    assert.equal((await post('two-factor/disable', { code: codeOf(account.key, 1) }, token)).status, 204);
    await readMail(account, 'do not need a code');
    assert.ok((await logIn(account)).token);
    assert.deepEqual(await statusOf(token), { hasPassword: true, isEnabled: false, recoveryCodesLeft: 0 });
});

test('a few wrong codes stop the guessing for this account only', async () => {
    const [account, other] = [await enabled(), await enabled()];
    const { challenge } = await logIn(account);
    const code = wrongCodeOf(account.key);
    for (let i = 0; i < 5; i++) assert.equal((await post('two-factor/login', { challenge, code })).status, 400);
    // Neither a new challenge nor the routes of the settings give more guesses.
    const again = await logIn(account);
    assert.equal((await post('two-factor/login', { challenge: again.challenge, code: codeOf(account.key, 1) })).status, 429);
    assert.equal((await post('two-factor/disable', { code: codeOf(account.key, 1) }, account.token)).status, 429);
    assert.equal((await post('two-factor/login', { ...await logIn(other), code: codeOf(other.key, 1) })).status, 200);
});

test('a login that was left open is not enough to lock the owner out', async () => {
    const { token } = await registerVerified();
    assert.equal((await post('two-factor/setup', {}, token)).status, 400);
    assert.equal((await post('two-factor/setup', { password: 'wrong password' }, token)).status, 400);

    // Neither is an account with the address of someone else.
    const trap = await app.register();
    assert.equal((await post('two-factor/setup', { password: trap.password }, trap.token)).status, 403);
    assert.equal((await post('two-factor/setup', { password: trap.password })).status, 401);
});

test('a new password does not replace the code', async () => {
    const account = await enabled();
    await post('forgot-password', { email: account.email });
    const { token } = await app.mail(account.email, '/reset-password.html#');
    assert.equal((await post('reset-password', { token, password: 'new password' })).status, 204);
    assert.deepEqual(Object.keys(await logIn({ ...account, password: 'new password' })), ['challenge']);
});

test('a login with GitHub needs the code too, and no password to turn it on', async (t) => {
    const realFetch = fetch;
    const person = { id: randomUUID(), email: `${randomUUID()}@example.com` };
    const answers = {
        'https://github.com/login/oauth/access_token': { access_token: 'access' },
        'https://api.github.com/user': { id: person.id, login: 'kim' },
        'https://api.github.com/user/emails': [{ email: person.email, primary: true, verified: true }],
    };
    mock.method(globalThis, 'fetch', async (url, init) => (answers[url] ? Response.json(answers[url]) : realFetch(url, init)));
    t.after(() => mock.restoreAll());
    const visit = async () => {
        const start = await realFetch(`${app.url}/api/auth/social/github/start`, { redirect: 'manual' });
        const state = new URL(start.headers.get('location')).searchParams.get('state');
        const cookie = start.headers.get('set-cookie').split(';')[0];
        return (await app.call('POST', '/api/auth/social/github/login', { body: { code: 'code', state }, cookie })).body.data;
    };

    const { token } = await visit();
    assert.equal((await statusOf(token)).hasPassword, false);
    const { key } = (await post('two-factor/setup', {}, token)).body.data;
    assert.equal((await post('two-factor/enable', { code: codeOf(key) }, token)).status, 200);

    const answer = await visit();
    assert.deepEqual(Object.keys(answer), ['challenge']);
    assert.equal((await post('two-factor/login', { ...answer, code: codeOf(key, 1) })).body.data.user.email, person.email);
});

test('a wrong challenge has to start again, and turning it off ends the open ones', async () => {
    assert.equal((await post('two-factor/login', { challenge: 'a.b', code: '123456' })).status, 401);
    const account = await enabled();
    const { challenge } = await logIn(account);
    await post('two-factor/disable', { code: account.recoveryCodes[0] }, account.token);
    assert.equal((await post('two-factor/login', { challenge, code: codeOf(account.key, 1) })).status, 400);
});

test('the keys and recovery codes are not in the database', async () => {
    const { key, recoveryCodes } = await enabled();
    const rows = JSON.stringify([await sql`SELECT * FROM two_factor`, await sql`SELECT * FROM recovery_codes`]);
    assert.ok(rows.length > 100 && ![key, ...recoveryCodes].some((secret) => rows.includes(secret)));
});
