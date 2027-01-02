'use strict';

const rapidfyJs = require('rapidfy-js');
const store = require('./webhooks.store');

/** What a webhook can ask for. Add the events of your modules. */
const EVENTS = ['note.created', 'note.updated', 'note.deleted'];

/** Minutes until the second attempt, the third and so on: 8 attempts within about two days. */
const DELAYS = [1, 5, 30, 120, 300, 720, 1440];

/** Tells other systems what has happened. Receivers can check the signature as on https://www.standardwebhooks.com. */
function createWebhooks({ jobs, config }) {
    // During development, the receiver can be a program on this computer.
    const sender = rapidfyJs.webhooks({ secret: config.webhookSecret, allowLocal: !config.isProduction });
    const secretOf = ({ id, secretVersion }) => sender.secretOf(`${id}:${secretVersion}`);

    /** One attempt. The table knows when the next one is due, so the job itself is not repeated. */
    const deliver = jobs.define('send-webhook', { attempts: 1, concurrency: 20 }, async ({ id }, { signal }) => {
        const delivery = await store.claim(id);
        if (!delivery) return; // Another job has sent it, or the webhook was turned off.
        const { webhookId, secretVersion, url, body, attempts } = delivery;
        try {
            const { status } = await sender.send({ url, id, body, secret: secretOf({ id: webhookId, secretVersion }), signal });
            await store.succeed(delivery, status);
        } catch (err) {
            if (err.name !== 'WebhookError' || signal.aborted) throw err; // It is due again in two minutes.
            const minutes = err.retry === false ? undefined : DELAYS[attempts - 1];
            // Not all at the same moment.
            await store.fail(delivery, { answerStatus: err.answerStatus, error: err.message, minutes: minutes && minutes * (1 + Math.random() / 10) });
            if (err.answerStatus === 410) await store.disable(webhookId); // "Gone": the receiver wants no more.
            else if (minutes === undefined) await store.disable(webhookId, id);
        }
    });

    /** Adds jobs for deliveries. If that fails, such as without Redis, they are due in the table and sendDue() finds them. */
    const start = (ids, options) => Promise.allSettled(ids.map((id) => deliver.add({ id }, { ...options, id })));

    const sendDue = async () => start(await store.findDue());
    jobs.define('repeat-webhooks', { schedule: '1m' }, sendDue);
    jobs.define('clean-webhooks', { schedule: '0 3 * * *' }, async () => { await store.removeOld(); });

    const createBody = (type, data) => JSON.stringify({ type, timestamp: new Date().toISOString(), data });

    /**
     * Tells the webhooks of an owner about an event: webhooks.emit({ userId }, 'note.created', note)
     * With { tx } from transaction((client, tx) => ...), it is only sent if the transaction succeeds.
     */
    async function emit(owner, type, data, { tx } = {}) {
        if (!EVENTS.includes(type)) throw new Error(`Add '${type}' to EVENTS in webhooks.sender.js`);
        const ids = await store.addDeliveries(owner, type, createBody(type, data), tx);
        // Until the transaction has ended, the job would not see the delivery.
        await start(ids, tx && { delay: 1 });
    }

    /** Sends a test, whatever events the webhook asks for. Returns the delivery. */
    async function sendTest(webhookId) {
        const delivery = await store.addDelivery(webhookId, 'test', createBody('test', { message: 'It works' }));
        await start([delivery.id]);
        return delivery;
    }

    /** Sends a delivery again. Returns it, or nothing. */
    async function repeat(webhookId, id) {
        const delivery = await store.restart(webhookId, id);
        if (delivery) await start([id]);
        return delivery;
    }

    return { emit, sendTest, repeat, sendDue, secretOf, checkUrl: sender.checkUrl };
}

module.exports = { createWebhooks, EVENTS };
