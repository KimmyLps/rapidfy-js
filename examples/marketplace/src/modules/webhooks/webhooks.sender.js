'use strict';

const rapidfyJs = require('rapidfy-js');
const audit = require('../audit-log/audit-log.store');
const { webhookEmails } = require('./webhooks.emails');
const store = require('./webhooks.store');

/** What a webhook can ask for. Add the events of your modules. */
const EVENTS = [
    'product.created', 'product.updated', 'product.deleted',
    'order.paid', 'order.shipped', 'order.completed', 'order.cancelled',
    'file.created', 'file.deleted',
];

/** Minutes until the second attempt, the third and so on: 8 attempts within about two days. */
const DELAYS = [1, 5, 30, 120, 300, 720, 1440];

/** Tells other systems what has happened. Receivers can check the signature as on https://www.standardwebhooks.com. */
function createWebhooks({ jobs, mailer, config }) {
    // During development, the receiver can be a program on this computer.
    const sender = rapidfyJs.webhooks({ secret: config.webhookSecret, allowLocal: !config.isProduction });
    const secretOf = ({ id, secretVersion }) => sender.secretOf(`${id}:${secretVersion}`);
    const tellOwner = webhookEmails({ jobs, mailer, config });

    /** Nobody wants it, or nothing has arrived for days. The owner hears about it by email. */
    async function turnOff(webhookId, deliveryId = null) {
        const webhook = await rapidfyJs.transaction(async (client, tx) => {
            const disabled = await store.disable(webhookId, deliveryId, tx);
            if (!disabled) return undefined;
            const owner = { type: disabled.ownerType, id: disabled.ownerId };
            await audit.add(tx, { owner }, 'webhook.turned_off', { targetId: webhookId, details: { url: disabled.url } });
            return { owner, url: disabled.url };
        });
        if (webhook) await tellOwner(webhook);
    }

    /** One attempt. The table knows when the next one is due, so the job itself is not repeated. */
    const deliver = jobs.define('send-webhook', { attempts: 1, concurrency: 20 }, async ({ id }, { signal }) => {
        const delivery = await store.claim(id);
        if (!delivery) return; // Another job has sent it, or the webhook was turned off.
        const { webhookId, secretVersion, hasOldSecret, url, body, attempts } = delivery;
        const versions = hasOldSecret ? [secretVersion, secretVersion - 1] : [secretVersion];
        try {
            const { status } = await sender.send({ url, id, body, secret: versions.map((version) => secretOf({ id: webhookId, secretVersion: version })), signal });
            await store.succeed(delivery, status);
        } catch (err) {
            if (err.name !== 'WebhookError' || signal.aborted) throw err; // It is due again in two minutes.
            const minutes = err.retry === false ? undefined : DELAYS[attempts - 1];
            // Not all at the same moment.
            await store.fail(delivery, { answerStatus: err.answerStatus, error: err.message, minutes: minutes && minutes * (1 + Math.random() / 10) });
            if (err.answerStatus === 410) await turnOff(webhookId); // "Gone": the receiver wants no more.
            else if (minutes === undefined) await turnOff(webhookId, id);
        }
    });

    /** Adds jobs for deliveries. If that fails, such as without Redis, they are due in the table and sendDue() finds them. */
    const start = (ids, options) => Promise.allSettled(ids.map((id) => deliver.add({ id }, { ...options, id })));

    const sendDue = async () => start(await store.findDue());
    jobs.define('repeat-webhooks', { schedule: '1m' }, sendDue);
    jobs.define('clean-webhooks', { schedule: '0 3 * * *' }, async () => { await store.removeOld(); });

    const createBody = (type, data, owner) => JSON.stringify({ type, timestamp: new Date().toISOString(), owner, data });

    /**
     * Tells the webhooks of an owner, and those of the application itself, about an event:
     *   webhooks.emit(req.owner, 'note.created', note)
     * With { tx } from transaction((client, tx) => ...), it is only sent if the transaction succeeds.
     */
    async function emit(owner, type, data, { tx } = {}) {
        if (!EVENTS.includes(type)) throw new Error(`Add '${type}' to EVENTS in webhooks.sender.js`);
        const ids = await store.addDeliveries(owner, type, createBody(type, data, { type: owner.type, id: owner.id }), tx);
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
