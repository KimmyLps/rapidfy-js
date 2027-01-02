'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { after, before, mock, test } = require('node:test');
const { sql } = require('rapidfy-js');
const { readConfig } = require('../src/config');
const { startApp } = require('./helpers');

// Google and GitHub answer with this person, and everything else goes through.
let person;
const realFetch = fetch;
const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
mock.method(globalThis, 'fetch', async (url, init) => {
    if (url === 'https://oauth2.googleapis.com/token') {
        const claims = { iss: 'https://accounts.google.com', aud: 'google-id', exp: Date.now() / 1000 + 60, sub: person.id, email: person.email, email_verified: person.verified ?? true, hd: person.domain, name: 'Kim' };
        return Response.json({ access_token: 'access', id_token: `header.${encode(claims)}.signature` });
    }
    if (url === 'https://github.com/login/oauth/access_token') return Response.json({ access_token: 'access' });
    if (url === 'https://api.github.com/user') return Response.json({ id: person.id, login: 'kim' });
    if (url === 'https://api.github.com/user/emails') return Response.json([{ email: person.email, primary: true, verified: person.verified ?? true }]);
    return realFetch(url, init);
});

let app;
const keys = { GOOGLE_CLIENT_ID: 'google-id', GOOGLE_CLIENT_SECRET: 'hidden', GITHUB_CLIENT_ID: 'github-id', GITHUB_CLIENT_SECRET: 'hidden' };
before(async () => { app = await startApp(keys); });
after(() => app.stop());

const gmail = () => ({ id: randomUUID(), email: `${randomUUID()}@gmail.com` });

/** What the browser has when it comes back from the provider. */
async function open(provider) {
    const response = await realFetch(`${app.url}/api/auth/social/${provider}/start`, { redirect: 'manual' });
    assert.equal(response.status, 302);
    const state = new URL(response.headers.get('location')).searchParams.get('state');
    return { body: { code: 'code', state }, cookie: response.headers.get('set-cookie').split(';')[0] };
}

/** Goes to the provider and comes back. The purpose is 'login' or 'connect'. */
async function visit(provider, who, { purpose = 'login', token } = {}) {
    person = who;
    return app.call('POST', `/api/auth/social/${provider}/${purpose}`, { ...await open(provider), token });
}

async function registerVerified() {
    const account = await app.register();
    const { token } = await app.mail(account.email, '/verify-email.html');
    await app.call('POST', '/api/auth/verify-email', { body: { token } });
    return account;
}
const connections = async (token) => (await app.call('GET', '/api/auth/social/connections', { token })).body.data.map(({ provider }) => provider);

for (const provider of ['google', 'github']) {
    test(`${provider}: the first login creates an account, and the next one finds it`, async () => {
        const who = gmail();
        const { status, body } = await visit(provider, { ...who, email: who.email.toUpperCase() });
        assert.equal(status, 200);
        assert.equal(body.data.user.email, who.email);
        assert.ok(body.data.user.emailVerifiedAt);
        assert.equal((await app.call('GET', '/api/auth/me', { token: body.data.token })).status, 200);
        assert.deepEqual(await connections(body.data.token), [provider]);

        // The id counts, and not the address, which can change.
        const again = await visit(provider, { ...who, email: 'new@example.com' });
        assert.equal(again.body.data.user.id, body.data.user.id);
        // Without a password, no password is right.
        assert.equal((await app.call('POST', '/api/auth/login', { body: { email: who.email, password: 'null' } })).status, 401);
    });
}

test('two tabs at once create one account', async () => {
    const who = gmail();
    const answers = await Promise.all([1, 2, 3].map(() => visit('github', who)));
    assert.equal(new Set(answers.map(({ body }) => body.data.user.id)).size, 1);
});

test('an address that the provider has not confirmed creates no account', async () => {
    const who = { ...gmail(), verified: false };
    assert.equal((await visit('google', who)).status, 403);
    assert.equal((await visit('github', who)).status, 403);
});

test('Google gets into an account from before, if the address is from Google and confirmed here', async () => {
    const account = await registerVerified();
    const { status, body } = await visit('google', { id: randomUUID(), email: account.email, domain: 'example.com' });
    assert.equal(status, 200);
    assert.equal(body.data.user.id, account.user.id);
    assert.match((await app.mail(account.email, 'connected to a Google account')).subject, /Google/);
});

test('nobody else gets into an account with its address', async () => {
    const account = await registerVerified();
    // The provider checked this address once, but does not know whose it is today.
    assert.equal((await visit('google', { id: randomUUID(), email: account.email })).status, 409);
    assert.equal((await visit('github', { id: randomUUID(), email: account.email })).status, 409);

    // Whoever created this account never showed that the address is theirs.
    const trap = await app.register();
    assert.equal((await visit('google', { id: randomUUID(), email: trap.email, domain: 'example.com' })).status, 409);
    assert.deepEqual(await connections(trap.token), []);
});

test('connects a login to an account, and removes it', async () => {
    const { user, email, token } = await registerVerified();
    const who = gmail();
    assert.equal((await visit('github', who, { purpose: 'connect', token })).status, 204);
    await app.mail(email, 'connected to a GitHub account');
    assert.equal((await visit('github', who)).body.data.user.id, user.id);

    // Again, another one of GitHub, and the same one for someone else.
    assert.equal((await visit('github', who, { purpose: 'connect', token })).status, 204);
    assert.equal((await visit('github', gmail(), { purpose: 'connect', token })).status, 409);
    const other = await registerVerified();
    assert.equal((await visit('github', who, { purpose: 'connect', token: other.token })).status, 409);
    assert.equal((await visit('github', who, { purpose: 'connect' })).status, 401);

    assert.equal((await app.call('DELETE', '/api/auth/social/github', { token })).status, 204);
    assert.deepEqual(await connections(token), []);
    assert.notEqual((await visit('github', who)).body.data.user.id, user.id);
});

test('an account needs a confirmed address for it, or a login that confirms it', async () => {
    const { email, token } = await app.register();
    assert.equal((await visit('github', gmail(), { purpose: 'connect', token })).status, 403);
    assert.equal((await visit('github', { id: randomUUID(), email, verified: false }, { purpose: 'connect', token })).status, 403);
    assert.equal((await visit('github', { id: randomUUID(), email }, { purpose: 'connect', token })).status, 204);
    assert.ok((await app.call('GET', '/api/auth/me', { token })).body.data.emailVerifiedAt);
});

test('the last way into an account stays', async () => {
    const who = gmail();
    const { token } = (await visit('google', who)).body.data;
    const remove = (provider) => app.call('DELETE', `/api/auth/social/${provider}`, { token });
    assert.equal((await remove('google')).status, 409);

    await visit('github', gmail(), { purpose: 'connect', token });
    const statuses = await Promise.all([remove('google'), remove('github')]);
    assert.deepEqual(statuses.map(({ status }) => status).sort(), [204, 409]);

    // A password is a way in too.
    await app.call('POST', '/api/auth/forgot-password', { body: { email: who.email } });
    const link = await app.mail(who.email, '/reset-password.html#');
    await app.call('POST', '/api/auth/reset-password', { body: { token: link.token, password: 'new password' } });
    const login = await app.call('POST', '/api/auth/login', { body: { email: who.email, password: 'new password' } });
    const [last] = await connections(login.body.data.token);
    assert.equal((await app.call('DELETE', `/api/auth/social/${last}`, { token: login.body.data.token })).status, 204);
});

test('works only with the cookie of the browser that started', async () => {
    person = gmail();
    const { body } = await open('google');
    assert.equal((await app.call('POST', '/api/auth/social/google/login', { body })).status, 400);
    const [{ total }] = await sql`SELECT count(*) AS total FROM users WHERE email = ${person.email}`;
    assert.equal(Number(total), 0);
});

test('only logins with keys are there', async () => {
    assert.deepEqual((await app.call('GET', '/api/auth/social')).body.data, ['google', 'github']);
    assert.equal((await app.call('GET', '/api/auth/social/other/start')).status, 400);

    const env = { DATABASE_URL: 'postgres://localhost/app', JWT_SECRET: 'x'.repeat(32), TWO_FACTOR_SECRET: 'y'.repeat(32), WEBHOOK_SECRET: 'z'.repeat(32) };
    assert.deepEqual(readConfig(env).socialLogins, {});
    assert.throws(() => readConfig({ ...env, GOOGLE_CLIENT_ID: 'a' }), /GOOGLE_CLIENT_SECRET is missing/);
    assert.throws(() => readConfig({ ...env, ...keys, NODE_ENV: 'production' }), /APP_URL is missing/);
});
