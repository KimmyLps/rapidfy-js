'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createClient } = require('redis');
const { createApp } = require('../src/app');
const { readConfig } = require('../src/config');
const { startApp } = require('./helpers');

test('reports that it is ready', async (t) => {
    const app = await startApp();
    t.after(() => app.stop());
    assert.deepEqual(await app.call('GET', '/health/ready'), { status: 200, body: { status: 'ok', checks: { database: true } } });
});

test('can be built with Redis', () => {
    const config = readConfig({ DATABASE_URL: 'postgres://localhost/app', JWT_SECRET: 'x'.repeat(32), TWO_FACTOR_SECRET: 'y'.repeat(32), WEBHOOK_SECRET: 'z'.repeat(32) });
    assert.doesNotThrow(() => createApp({ config, mailer: {}, redis: createClient() })); // It is not connected, and does not have to be.
});

test('names every wrong setting at once', () => {
    assert.throws(() => readConfig({ PORT: 'abc', JWT_SECRET: 'short' }), (err) => ['PORT', 'JWT_SECRET', 'TWO_FACTOR_SECRET', 'WEBHOOK_SECRET', 'DATABASE_URL'].every((name) => err.message.includes(name)));
});

test('checks the settings for emails, and never shows the password of the mail server', () => {
    const env = { DATABASE_URL: 'postgres://localhost/app', JWT_SECRET: 'x'.repeat(32), TWO_FACTOR_SECRET: 'y'.repeat(32), WEBHOOK_SECRET: 'z'.repeat(32), NODE_ENV: 'production' };
    const smtp = { SMTP_URL: 'smtps://me:secret@smtp.example.com', MAIL_FROM: 'no-reply@example.com' };
    assert.equal(readConfig({ ...env, ...smtp, APP_URL: 'https://example.com/' }).appUrl, 'https://example.com');
    assert.throws(() => readConfig({ ...env, SMTP_URL: smtp.SMTP_URL }), /MAIL_FROM[^]*APP_URL/);
    assert.throws(() => readConfig({ ...env, SMTP_URL: 'me:secret@smtp.example.com' }), (err) => /SMTP_URL/.test(err.message) && !/secret/.test(err.message));
});

test('checks the settings of the bucket, and uses a folder without them', () => {
    const env = { DATABASE_URL: 'postgres://localhost/app', JWT_SECRET: 'x'.repeat(32), TWO_FACTOR_SECRET: 'y'.repeat(32), WEBHOOK_SECRET: 'z'.repeat(32) };
    const s3 = { S3_BUCKET: 'files', S3_ACCESS_KEY_ID: 'id', S3_SECRET_ACCESS_KEY: 'secret' };
    assert.equal(readConfig(env).s3, null);
    assert.equal(readConfig({ ...env, ...s3, S3_ENDPOINT: 'https://1.r2.cloudflarestorage.com' }).s3.bucket, 'files');
    assert.throws(() => readConfig({ ...env, ...s3 }), /S3_REGION/);
    assert.throws(() => readConfig({ ...env, S3_REGION: 'eu-central-1' }), /S3_BUCKET[^]*S3_ACCESS_KEY_ID[^]*S3_SECRET_ACCESS_KEY/);
});

test('hides the documentation in production', () => {
    const env = { DATABASE_URL: 'postgres://localhost/app', JWT_SECRET: 'x'.repeat(32), TWO_FACTOR_SECRET: 'y'.repeat(32), WEBHOOK_SECRET: 'z'.repeat(32) };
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

test('in production, webhooks only go to public addresses with HTTPS', async (t) => {
    const app = await startApp({ NODE_ENV: 'production' });
    t.after(() => app.stop());
    const { token } = await app.register();
    const add = (url) => app.call('POST', '/api/webhooks', { token, body: { url, events: ['note.created'] } });
    for (const url of ['http://example.com', 'https://localhost/hook', 'https://169.254.169.254/latest', 'https://10.0.0.1/']) {
        const { status, body } = await add(url);
        assert.deepEqual([status, Object.keys(body.errors)], [400, ['url']], url);
    }
    assert.equal((await add('https://example.com/hook')).status, 201);
});
