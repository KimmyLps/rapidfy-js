'use strict';

const { randomUUID } = require('crypto');
const { once } = require('events');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { setTimeout: sleep } = require('timers/promises');
const { createApp } = require('../src/app');
const { readConfig } = require('../src/config');
const database = require('../src/database');

async function freePort() {
    const server = net.createServer().listen(0, '127.0.0.1');
    await once(server, 'listening');
    const { port } = server.address();
    server.close();
    await once(server, 'close');
    return port;
}

/** Starts the application on a free port. call(method, path, { body, token, cookie, key }) sends a request. A body is JSON, or a form with files. */
async function startApp(env = {}) {
    const filesFolder = fs.mkdtempSync(path.join(os.tmpdir(), 'files-'));
    const config = readConfig({
        PORT: String(await freePort()), // The simulated payment service needs to know it.
        DATABASE_URL: process.env.DATABASE_URL,
        DATABASE_POOL_SIZE: process.env.DATABASE_POOL_SIZE,
        DATABASE_PREPARE: process.env.DATABASE_PREPARE,
        JWT_SECRET: 'only-for-tests-only-for-tests-only-for-tests',
        TWO_FACTOR_SECRET: 'another-one-for-tests-another-one-for-tests',
        WEBHOOK_SECRET: 'a-third-one-for-tests-a-third-one-for-tests',
        FILES_FOLDER: filesFolder,
        LOG_LEVEL: 'silent',
        RATE_LIMIT: '100000',
        LOGIN_RATE_LIMIT: '100000',
        ...env,
    });
    const mails = []; // Instead of a mail server.
    const app = createApp({ config, mailer: { send: async (mail) => { mails.push(mail); } } });
    app.onStart(() => database.connect(config));
    app.onClose(() => database.disconnect());
    const server = app.listen(config.port, '127.0.0.1');
    await once(server, 'listening');

    const url = `http://127.0.0.1:${server.address().port}`;

    async function call(method, address, { body, token, cookie, key } = {}) {
        const isForm = body instanceof FormData;
        const response = await fetch(url + address, {
            method,
            headers: {
                ...(body && !isForm && { 'Content-Type': 'application/json' }), ...(token && { Authorization: `Bearer ${token}` }), ...(cookie && { Cookie: cookie }),
                ...(key && { 'X-API-Key': key }),
            },
            body: body && !isForm ? JSON.stringify(body) : body,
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

    /** Registers, and opens the link in the email. */
    async function registerConfirmed() {
        const user = await register();
        await call('POST', '/api/auth/verify-email', { body: { token: (await mail(user.email, '/verify-email.html')).token } });
        return user;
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

    async function stop() {
        await app.close();
        fs.rmSync(filesFolder, { recursive: true, force: true });
    }

    /** The names of the files in the storage. */
    const storedFiles = () => fs.readdirSync(filesFolder);

    return { url, call, register, registerConfirmed, mail, mails, filesFolder, storedFiles, stop, payments: app.payments };
}

module.exports = { startApp };
