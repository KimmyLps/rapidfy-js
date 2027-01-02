'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const { after, before, test } = require('node:test');
const { setTimeout: sleep } = require('node:timers/promises');
const rapidfyJs = require('rapidfy-js');
const { createWebhooks } = require('../src/modules/webhooks/webhooks.sender');
const { startApp } = require('./helpers');

const { sql } = rapidfyJs;
let app;
const mails = []; // Of the jobs that a test runs itself.
before(async () => { app = await startApp(); });
after(() => app.stop());

/** Another system that receives webhooks. It checks them if it has the secret, and answers with the next of its statuses, or 204. */
async function startReceiver(t) {
    const receiver = { secret: null, received: [], statuses: [] };
    const other = rapidfyJs({ logErrors: false });
    const check = rapidfyJs.receiveWebhook({ secret: () => receiver.secret });
    other.post('/hook', check, (req, res) => {
        receiver.received.push({ id: req.webhook.id, ...req.body });
        res.sendStatus(receiver.statuses.shift() || 204);
    });
    const server = other.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => other.close());
    receiver.url = `http://127.0.0.1:${server.address().port}/hook`;
    return receiver;
}

/** Waits until check() returns something. */
async function until(check) {
    for (const end = Date.now() + 5000; Date.now() < end; await sleep(10)) {
        const result = await check();
        if (result) return result;
    }
    throw new Error(`Waited in vain: ${check}`);
}

async function addWebhook(token, receiver, events = ['note.created']) {
    const { status, body } = await app.call('POST', '/api/webhooks', { token, body: { url: receiver.url, events } });
    assert.equal(status, 201);
    receiver.secret = body.data.secret;
    return body.data;
}

/** The newest delivery, once it has this status. */
const delivery = (token, id, status) => until(async () => {
    const [newest] = (await app.call('GET', `/api/webhooks/${id}/deliveries`, { token })).body.data;
    return newest?.status === status && newest.attempts > 0 && (status !== 'waiting' || newest.error) && newest;
});

test('sends the events that the webhook asks for, with a signature', async (t) => {
    const receiver = await startReceiver(t);
    const { token } = await app.register();
    const other = await app.register();
    const { id } = await addWebhook(token, receiver, ['note.created', 'note.deleted']);

    const note = (await app.call('POST', '/api/notes', { token, body: { text: 'สวัสดี' } })).body.data;
    await app.call('PATCH', `/api/notes/${note.id}`, { token, body: { text: 'Changed' } });
    await app.call('POST', '/api/notes', { token: other.token, body: { text: 'Of someone else' } });
    await until(() => receiver.received.length === 1);
    await app.call('DELETE', `/api/notes/${note.id}`, { token });
    await until(() => receiver.received.length === 2);
    assert.deepEqual(receiver.received.map(({ type, data }) => [type, data]), [['note.created', note], ['note.deleted', { id: note.id }]]);

    const sent = await delivery(token, id, 'delivered');
    assert.deepEqual([sent.id, sent.answerStatus, sent.attempts], [receiver.received[1].id, 204, 1]);
    assert.equal(JSON.parse((await app.call('GET', `/api/webhooks/${id}/deliveries/${sent.id}`, { token })).body.data.body).type, 'note.deleted');
});

test('tries again when the receiver fails, with the same id', async (t) => {
    const receiver = await startReceiver(t);
    const { token } = await app.register();
    const { id } = await addWebhook(token, receiver);
    receiver.statuses = [500];
    await app.call('POST', '/api/notes', { token, body: { text: 'A' } });
    const waiting = await delivery(token, id, 'waiting');
    assert.equal(waiting.answerStatus, 500);
    const minutes = (new Date(waiting.nextAttemptAt) - Date.now()) / 60_000;
    assert.ok(minutes > 0.9 && minutes < 1.2, String(minutes));

    // What the job does every minute, without waiting for it.
    const jobs = rapidfyJs.jobs();
    const { sendDue } = createWebhooks({ jobs, mailer: { send: async (mail) => { mails.push(mail); } }, config: { webhookSecret: 'a-third-one-for-tests-a-third-one-for-tests', isProduction: false } });
    await jobs.start();
    t.after(() => jobs.stop());
    await sendDue();
    await sleep(50);
    assert.equal(receiver.received.length, 1); // Not before its time.
    await sql`UPDATE webhook_deliveries SET next_attempt_at = now() WHERE id = ${waiting.id}`;
    await sendDue();
    assert.equal((await delivery(token, id, 'delivered')).attempts, 2);
    assert.equal(receiver.received[0].id, receiver.received[1].id);

    // The last attempt also turns the webhook off, unless something else has arrived in the meantime.
    receiver.statuses = [500, 500];
    for (const isActive of [true, false]) {
        await sql`UPDATE webhook_deliveries SET status = 'waiting', attempts = 7, next_attempt_at = now() WHERE id = ${waiting.id}`;
        await sendDue();
        await delivery(token, id, 'failed');
        await until(async () => (await app.call('GET', `/api/webhooks/${id}`, { token })).body.data.isActive === isActive);
        await sql`UPDATE webhooks SET last_success_at = NULL WHERE id = ${id}`;
    }
    await app.call('POST', '/api/notes', { token, body: { text: 'B' } });
    assert.equal((await app.call('GET', `/api/webhooks/${id}/deliveries`, { token })).body.total, 1);

    assert.equal((await app.call('POST', `/api/webhooks/${id}/deliveries/${waiting.id}/repeat`, { token })).status, 409);
    await app.call('PATCH', `/api/webhooks/${id}`, { token, body: { isActive: true } });
    assert.equal((await app.call('POST', `/api/webhooks/${id}/deliveries/${waiting.id}/repeat`, { token })).status, 202);
    await delivery(token, id, 'delivered');
});

test('with a transaction, only what was saved is sent', async (t) => {
    const receiver = await startReceiver(t);
    const { token, user } = await app.register();
    await addWebhook(token, receiver);
    const jobs = rapidfyJs.jobs();
    const webhooks = createWebhooks({ jobs, mailer: { send: async (mail) => { mails.push(mail); } }, config: { webhookSecret: 'a-third-one-for-tests-a-third-one-for-tests', isProduction: false } });
    await jobs.start();
    t.after(() => jobs.stop());
    const run = (number, fails) => rapidfyJs.transaction(async (client, tx) => {
        await webhooks.emit({ type: 'user', id: user.id }, 'note.created', { number }, { tx });
        if (fails) throw new Error('Undo');
    });
    await assert.rejects(run(1, true), /Undo/);
    await run(2);
    await until(() => receiver.received.length > 0);
    assert.deepEqual(receiver.received.map(({ data }) => data.number), [2]);
});

test('stops when the receiver says that it is gone', async (t) => {
    const receiver = await startReceiver(t);
    const { token, email } = await app.registerConfirmed();
    const { id } = await addWebhook(token, receiver);
    receiver.statuses = [410];
    await app.call('POST', `/api/webhooks/${id}/test`, { token });
    await delivery(token, id, 'failed');
    await until(async () => !(await app.call('GET', `/api/webhooks/${id}`, { token })).body.data.isActive);
    assert.equal(receiver.received[0].type, 'test');
    assert.ok((await app.mail(email, receiver.url)).subject.includes('turned off'));
    const [entry] = (await app.call('GET', '/api/audit-log', { token })).body.data;
    assert.deepEqual([entry.action, entry.actorType, entry.targetId], ['webhook.turned_off', 'system', id]);
});

test('a new secret replaces the old one, at once if it has leaked', async (t) => {
    const receiver = await startReceiver(t);
    const { token } = await app.register();
    const { id, secret } = await addWebhook(token, receiver);
    assert.equal((await app.call('GET', `/api/webhooks/${id}`, { token })).body.data.secret, undefined);
    const renewed = (await app.call('POST', `/api/webhooks/${id}/secret`, { token, body: { hours: 0 } })).body.data.secret;
    assert.notEqual(renewed, secret);
    await app.call('POST', `/api/webhooks/${id}/test`, { token });
    assert.equal((await delivery(token, id, 'waiting')).answerStatus, 401); // The receiver still has the old one.
    receiver.secret = renewed;
    await app.call('POST', `/api/webhooks/${id}/test`, { token });
    await until(() => receiver.received.length === 1);
});

test('nobody reaches the webhooks of someone else', async (t) => {
    const receiver = await startReceiver(t);
    const { token } = await app.register();
    const other = await app.register();
    const { id } = await addWebhook(token, receiver);
    for (const [method, path, body] of [['GET', ''], ['PATCH', '', { isActive: false }], ['DELETE', ''], ['POST', '/secret'], ['POST', '/test'], ['GET', '/deliveries']]) {
        assert.equal((await app.call(method, `/api/webhooks/${id}${path}`, { token: other.token, body })).status, 404, `${method} ${path}`);
        assert.equal((await app.call(method, `/api/webhooks/${id}${path}`, { body })).status, 401, `${method} ${path}`);
    }
    assert.equal((await app.call('GET', '/api/webhooks', { token })).body.data[0].isActive, true);
});

test('with a new secret, the old one is good for some hours too', async (t) => {
    const receiver = await startReceiver(t);
    const { token } = await app.register();
    const { id, secret } = await addWebhook(token, receiver);
    const renewed = (await app.call('POST', `/api/webhooks/${id}/secret`, { token })).body.data.secret;
    for (const [i, known] of [secret, renewed].entries()) {
        receiver.secret = known;
        await app.call('POST', `/api/webhooks/${id}/test`, { token });
        await until(() => receiver.received.length === i + 1);
    }
    await sql`UPDATE webhooks SET old_secret_until = now() WHERE id = ${id}`;
    receiver.secret = secret;
    await app.call('POST', `/api/webhooks/${id}/test`, { token });
    assert.equal((await delivery(token, id, 'waiting')).answerStatus, 401);
});
