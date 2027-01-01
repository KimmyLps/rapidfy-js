'use strict';

const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');
const { startApp } = require('./helpers');

let app;
before(async () => { app = await startApp(); });
after(() => app.stop());

test('a new account can log in, and its password stays secret', async () => {
    const { email, password } = await app.register();
    const { status, body } = await app.call('POST', '/api/auth/login', { body: { email: email.toUpperCase(), password } });
    assert.equal(status, 200);
    assert.deepEqual(Object.keys(body.data.user).sort(), ['createdAt', 'email', 'emailVerifiedAt', 'id', 'name']);

    const me = await app.call('GET', '/api/auth/me', { token: body.data.token });
    assert.equal(me.body.data.email, email);
});

test('refuses a wrong password, an unknown email and a second account', async () => {
    const { name, email, password } = await app.register();
    const wrong = await app.call('POST', '/api/auth/login', { body: { email, password: 'wrong password' } });
    const unknown = await app.call('POST', '/api/auth/login', { body: { email: `x${email}`, password } });
    assert.equal(wrong.status, 401);
    assert.deepEqual(unknown, wrong);
    assert.equal((await app.call('POST', '/api/auth/register', { body: { name, email, password } })).status, 409);
});

test('a refresh gives new tokens, and a logout ends them', async () => {
    const { refreshToken } = await app.register();
    const { status, body } = await app.call('POST', '/api/auth/refresh', { body: { refreshToken } });
    assert.equal(status, 200);

    await app.call('POST', '/api/auth/logout', { body: { refreshToken: body.data.refreshToken } });
    assert.equal((await app.call('GET', '/api/auth/me', { token: body.data.token })).status, 401);
    assert.equal((await app.call('POST', '/api/auth/refresh', { body: { refreshToken: body.data.refreshToken } })).status, 401);
});
