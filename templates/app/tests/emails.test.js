'use strict';

const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');
const { sql } = require('rapidfy-js');
const { createMailer } = require('../src/mailer');
const { requireAdmin } = require('../src/modules/accounts/require-admin');
const { requireVerifiedEmail } = require('../src/modules/accounts/require-verified-email');
const { startApp } = require('./helpers');

let app;
before(async () => { app = await startApp(); });
after(() => app.stop());

const post = async (path, body, token) => (await app.call('POST', `/api/auth/${path}`, { body, token })).status;
const expire = (email) => sql`
    UPDATE email_tokens SET expires_at = now() - interval '1 second' WHERE user_id = (SELECT id FROM users WHERE email = ${email})`;

test('the link in the first email confirms the address', async () => {
    const { user, email, token } = await app.register();
    assert.equal(user.emailVerifiedAt, null);
    const req = { user: { sub: user.id } };
    await assert.rejects(requireVerifiedEmail(req, {}, () => {}), { status: 403 });
    const admin = requireAdmin({ adminEmails: [email] });
    await assert.rejects(admin(req, {}, () => {}), { status: 403 }); // Anyone can register with the address of an admin.

    const link = await app.mail(email, '/verify-email.html');
    assert.equal(await post('verify-email', { token: link.token }), 204);
    const { body } = await app.call('GET', '/api/auth/me', { token });
    assert.ok(body.data.emailVerifiedAt);
    assert.equal(await requireVerifiedEmail(req, {}, () => 'next'), 'next');
    assert.equal(await admin(req, {}, () => 'next'), 'next');
    await assert.rejects(requireAdmin({ adminEmails: [] })(req, {}, () => {}), { status: 403 });

    // Opened again, it changes nothing.
    assert.equal(await post('verify-email', { token: link.token }), 204);
    assert.equal((await app.call('GET', '/api/auth/me', { token })).body.data.emailVerifiedAt, body.data.emailVerifiedAt);
});

test('sends the email to confirm again, but not too often', async () => {
    const { email, token } = await app.register();
    const first = await app.mail(email, '/verify-email.html');
    assert.equal(await post('verify-email/resend', undefined, token), 202);
    const second = await app.mail(email, '/verify-email.html');
    assert.notEqual(second.token, first.token);

    assert.equal(await post('verify-email/resend'), 401);
    assert.deepEqual([await post('verify-email/resend', undefined, token), await post('verify-email/resend', undefined, token)], [202, 202]);
    assert.equal(await post('verify-email/resend', undefined, token), 429);
});

test('a new password ends every login, and the link works once', async () => {
    const { email, password, token, refreshToken } = await app.register();
    assert.equal(await post('forgot-password', { email: email.toUpperCase() }), 202);
    const link = await app.mail(email, '/reset-password.html');

    assert.equal(await post('reset-password', { token: link.token, password: 'short' }), 400);
    assert.equal(await post('reset-password', { token: link.token, password: 'new password' }), 204);
    assert.equal((await app.call('GET', '/api/auth/me', { token })).status, 401);
    assert.equal(await post('refresh', { refreshToken }), 401);
    assert.equal(await post('login', { email, password }), 401);

    const login = await app.call('POST', '/api/auth/login', { body: { email, password: 'new password' } });
    assert.equal(login.status, 200);
    assert.ok(login.body.data.user.emailVerifiedAt); // The link came by email.
    assert.equal(await post('reset-password', { token: link.token, password: 'another password' }), 400);
});

test('of two links, and of two requests at once, only one sets a password', async () => {
    const { email } = await app.register();
    const links = [];
    for (let i = 0; i < 2; i++) {
        await post('forgot-password', { email });
        links.push((await app.mail(email, '/reset-password.html')).token);
    }
    const statuses = await Promise.all([links[0], links[0], links[1]].map((token, i) => post('reset-password', { token, password: `password ${i}` })));
    assert.deepEqual(statuses.sort(), [204, 400, 400]);
});

test('a link does not work after its time, or for something else', async () => {
    const { email } = await app.register();
    const verify = await app.mail(email, '/verify-email.html');
    assert.equal(await post('reset-password', { token: verify.token, password: 'new password' }), 400);

    await post('forgot-password', { email });
    const reset = await app.mail(email, '/reset-password.html');
    assert.equal(await post('verify-email', { token: reset.token }), 400);
    await expire(email);
    assert.equal(await post('verify-email', { token: verify.token }), 400);
    assert.equal(await post('reset-password', { token: reset.token, password: 'new password' }), 400);
});

test('does not reveal who has an account', async () => {
    const { email } = await app.register();
    const unknown = `x${email}`;
    const ask = (address) => app.call('POST', '/api/auth/forgot-password', { body: { email: address } });
    assert.deepEqual(await ask(unknown), await ask(email));
    await app.mail(email, '/reset-password.html');
    assert.ok(!app.mails.some(({ to }) => to === unknown));

    for (const address of [email, unknown]) {
        await ask(address);
        await ask(address);
        assert.equal((await ask(address)).status, 429);
    }
});

test('the tokens are not in the database', async () => {
    const { email } = await app.register();
    const { token } = await app.mail(email, '/verify-email.html');
    const rows = await sql`SELECT token_hash FROM email_tokens`;
    assert.ok(rows.length > 0 && !JSON.stringify(rows).includes(token));
});

test('a production server without a mail server does not print links', async () => {
    await assert.rejects(createMailer({ isProduction: true }).send({ to: 'kim@example.com', text: 'link' }), { retry: false });
});
