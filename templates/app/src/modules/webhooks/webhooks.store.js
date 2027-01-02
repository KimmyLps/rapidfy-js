'use strict';

const { sql, table } = require('rapidfy-js');

const webhooks = table('webhooks', { camelCase: true, columns: ['id', 'url', 'events', 'secretVersion', 'disabledAt', 'lastSuccessAt', 'createdAt'] });
const deliveries = table('webhook_deliveries', {
    camelCase: true,
    columns: ['id', 'type', 'status', 'attempts', 'answerStatus', 'error', 'nextAttemptAt', 'deliveredAt', 'createdAt'],
});

// ----------------------------------------------------
// For the owner: an object with a column, such as { userId }
// ----------------------------------------------------

const list = (owner) => webhooks.find({ where: owner, orderBy: { createdAt: 'desc' } });

const count = (owner) => webhooks.count(owner);

const find = (owner, id) => webhooks.first({ ...owner, id });

const create = (owner, { url, events }) => webhooks.insert({ ...owner, url, events });

const update = (owner, id, { url, events, isActive }) => webhooks.updateOne({ ...owner, id }, {
    url, events, disabledAt: isActive === undefined ? undefined : isActive ? null : new Date(),
});

const renewSecret = (owner, id) => webhooks.updateOne({ ...owner, id }, { secretVersion: sql`secret_version + 1` });

/** Returns how many were deleted: 1 or 0. */
const remove = (owner, id) => webhooks.delete({ ...owner, id });

// These need the id of a webhook that find() has returned to its owner.

/** Returns { rows, total, page, limit }. */
const listDeliveries = (webhookId, { page, limit }) => deliveries.paginate({ where: { webhookId }, orderBy: { createdAt: 'desc' }, page, limit });

const findDelivery = (webhookId, id) => deliveries.first({ webhookId, id }, { columns: [...deliveries.options.columns, 'body'] });

const addDelivery = (webhookId, type, body) => deliveries.insert({ webhookId, type, body });

/** Sends it again from the first attempt. */
const restart = (webhookId, id) => deliveries.updateOne({ webhookId, id }, { status: 'waiting', attempts: 0, nextAttemptAt: sql`now()` });

// ----------------------------------------------------
// For the sender
// ----------------------------------------------------

/** Adds a delivery for each webhook of the owner that wants this event, and returns their ids. */
async function addDeliveries(owner, type, body, tx) {
    const [hooks, all] = tx ? [tx.table(webhooks), tx.table(deliveries)] : [webhooks, deliveries];
    const found = await hooks.find({ where: [{ ...owner, disabledAt: null }, sql`${type} = ANY(events)`], columns: ['id'] });
    const ids = [];
    for (const { id: webhookId } of found) ids.push((await all.insert({ webhookId, type, body })).id);
    return ids;
}

/**
 * Takes a delivery that is due for one attempt, or returns nothing. Nobody else can take it for two minutes, and
 * afterwards it is due again, in case this server stops before the end.
 */
async function claim(id) {
    const [delivery] = await sql`
        UPDATE webhook_deliveries AS delivery SET attempts = attempts + 1, next_attempt_at = now() + interval '2 minutes'
        FROM webhooks
        WHERE delivery.id = ${id} AND delivery.status = 'waiting' AND delivery.next_attempt_at <= now()
            AND webhooks.id = delivery.webhook_id AND webhooks.disabled_at IS NULL
        RETURNING delivery.id, delivery.body, delivery.attempts, webhooks.id AS "webhookId", webhooks.url,
            webhooks.secret_version AS "secretVersion"`;
    return delivery;
}

async function succeed({ id, webhookId }, answerStatus) {
    await deliveries.update({ id }, { status: 'delivered', answerStatus, error: null, nextAttemptAt: null, deliveredAt: sql`now()` });
    await webhooks.update({ id: webhookId }, { lastSuccessAt: sql`now()` });
}

/** Without minutes until the next attempt, it has failed for good. */
const fail = ({ id }, { answerStatus = null, error, minutes }) => deliveries.update({ id }, {
    status: minutes === undefined ? 'failed' : 'waiting',
    answerStatus,
    error,
    nextAttemptAt: minutes === undefined ? null : sql`now() + ${minutes}::float * interval '1 minute'`,
});

/** Turns a webhook off. With a delivery, only if nothing has arrived since that one was created. Returns whether it did. */
async function disable(webhookId, deliveryId = null) {
    const { length } = await sql`
        UPDATE webhooks SET disabled_at = now()
        WHERE id = ${webhookId} AND disabled_at IS NULL AND (${deliveryId}::uuid IS NULL OR last_success_at IS NULL
            OR last_success_at < (SELECT created_at FROM webhook_deliveries WHERE id = ${deliveryId}))
        RETURNING id`;
    return length > 0;
}

/** The ids of deliveries whose time has come. */
const findDue = async () => (await sql`
    SELECT delivery.id FROM webhook_deliveries AS delivery JOIN webhooks ON webhooks.id = delivery.webhook_id
    WHERE delivery.status = 'waiting' AND delivery.next_attempt_at <= now() AND webhooks.disabled_at IS NULL
    ORDER BY delivery.next_attempt_at LIMIT 1000`).map(({ id }) => id);

const removeOld = () => sql`DELETE FROM webhook_deliveries WHERE created_at < now() - interval '30 days'`;

module.exports = {
    list, count, find, create, update, renewSecret, remove, listDeliveries, findDelivery, addDelivery, restart,
    addDeliveries, claim, succeed, fail, disable, findDue, removeOld,
};
