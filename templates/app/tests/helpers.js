'use strict';

const { randomUUID } = require('crypto');
const { once } = require('events');
const { setTimeout: sleep } = require('timers/promises');
const { createApp } = require('../src/app');
const { readConfig } = require('../src/config');
const database = require('../src/database');

/** Starts the application on a free port. call(method, path, { body, token, cookie }) sends a request. */
async function startApp(env = {}) {
    const config = readConfig({
        DATABASE_URL: process.env.DATABASE_URL,
        DATABASE_POOL_SIZE: process.env.DATABASE_POOL_SIZE,
        DATABASE_PREPARE: process.env.DATABASE_PREPARE,
        JWT_SECRET: 'only-for-tests-only-for-tests-only-for-tests',
        TWO_FACTOR_SECRET: 'another-one-for-tests-another-one-for-tests',
        LOG_LEVEL: 'silent',
        RATE_LIMIT: '100000',
        LOGIN_RATE_LIMIT: '100000',
        ...env,
    });
    const mails = []; // Instead of a mail server.
    const app = createApp({ config, mailer: { send: async (mail) => { mails.push(mail); } } });
    app.onStart(() => database.connect(config));
    app.onClose(() => database.disconnect());
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');

    const url = `http://127.0.0.1:${server.address().port}`;

    async function call(method, path, { body, token, cookie } = {}) {
        const response = await fetch(url + path, {
            method,
            headers: {
                ...(body && { 'Content-Type': 'application/json' }), ...(token && { Authorization: `Bearer ${token}` }), ...(cookie && { Cookie: cookie }),
            },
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

    /** Waits for an email, removes it from the list, and returns it with the token of its link. */
    async function mail(to, page) {
        for (const end = Date.now() + 5000; Date.now() < end; await sleep(10)) {
            const index = mails.findIndex((entry) => entry.to === to && entry.text.includes(page));
            if (index < 0) continue;
            const [found] = mails.splice(index, 1);
            return { ...found, token: found.text.match(/#([\w-]+)$/m)?.[1] };
        }
        throw new Error(`No email with ${page} came to ${to}`);
    }

    return { url, call, register, mail, mails, stop: () => app.close() };
}

module.exports = { startApp };
