'use strict';

const { randomUUID } = require('crypto');
const { once } = require('events');
const { createApp } = require('../src/app');
const { readConfig } = require('../src/config');
const database = require('../src/database');

/** Starts the application on a free port. call(method, path, { body, token }) sends a request. */
async function startApp(env = {}) {
    const config = readConfig({
        DATABASE_URL: process.env.DATABASE_URL,
        DATABASE_PREPARE: process.env.DATABASE_PREPARE,
        JWT_SECRET: 'only-for-tests-only-for-tests-only-for-tests',
        LOG_LEVEL: 'silent',
        RATE_LIMIT: '100000',
        LOGIN_RATE_LIMIT: '100000',
        ...env,
    });
    const app = createApp({ config });
    app.onStart(() => database.connect(config));
    app.onClose(() => database.disconnect());
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');

    async function call(method, path, { body, token } = {}) {
        const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
            method,
            headers: { ...(body && { 'Content-Type': 'application/json' }), ...(token && { Authorization: `Bearer ${token}` }) },
            body: body && JSON.stringify(body),
        });
        const text = await response.text();
        return { status: response.status, body: text ? JSON.parse(text) : null };
    }

    /** The tests share a database, so each one uses accounts of its own. */
    async function register() {
        const account = { name: 'Test', email: `${randomUUID()}@example.com`, password: 'correct horse' };
        const { body } = await call('POST', '/api/auth/register', { body: account });
        return { ...account, ...body.data };
    }

    return { call, register, stop: () => app.close() };
}

module.exports = { startApp };
