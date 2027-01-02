'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readConfig } = require('../src/config');
const { startApp } = require('./helpers');

test('reports that it is ready', async (t) => {
    const app = await startApp();
    t.after(() => app.stop());
    assert.deepEqual(await app.call('GET', '/health/ready'), { status: 200, body: { status: 'ok', checks: { database: true } } });
});

test('names every wrong setting at once', () => {
    assert.throws(() => readConfig({ PORT: 'abc', JWT_SECRET: 'short' }), (err) => ['PORT', 'JWT_SECRET', 'TWO_FACTOR_SECRET', 'DATABASE_URL'].every((name) => err.message.includes(name)));
});

test('checks the settings for emails, and never shows the password of the mail server', () => {
    const env = { DATABASE_URL: 'postgres://localhost/app', JWT_SECRET: 'x'.repeat(32), TWO_FACTOR_SECRET: 'y'.repeat(32), NODE_ENV: 'production' };
    const smtp = { SMTP_URL: 'smtps://me:secret@smtp.example.com', MAIL_FROM: 'no-reply@example.com' };
    assert.equal(readConfig({ ...env, ...smtp, APP_URL: 'https://example.com/' }).appUrl, 'https://example.com');
    assert.throws(() => readConfig({ ...env, SMTP_URL: smtp.SMTP_URL }), /MAIL_FROM[^]*APP_URL/);
    assert.throws(() => readConfig({ ...env, SMTP_URL: 'me:secret@smtp.example.com' }), (err) => /SMTP_URL/.test(err.message) && !/secret/.test(err.message));
});

test('hides the documentation in production', () => {
    const env = { DATABASE_URL: 'postgres://localhost/app', JWT_SECRET: 'x'.repeat(32), TWO_FACTOR_SECRET: 'y'.repeat(32) };
    assert.equal(readConfig(env).docs, true);
    assert.equal(readConfig({ ...env, NODE_ENV: 'production' }).docs, false);
});

test('limits how often a password can be tried', async (t) => {
    const app = await startApp({ LOGIN_RATE_LIMIT: '2' });
    t.after(() => app.stop());
    const body = { email: 'nobody@example.com', password: 'a guess' };
    const statuses = [];
    for (let i = 0; i < 3; i++) statuses.push((await app.call('POST', '/api/auth/login', { body })).status);
    assert.deepEqual(statuses, [401, 401, 429]);
});
