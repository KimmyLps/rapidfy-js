'use strict';

const { sql, table } = require('rapidfy-js');
const { ownerColumns } = require('../../owner');

const webhooks = table('webhooks', { camelCase: true, columns: ['id', 'url', 'events', 'secretVersion', 'oldSecretUntil', 'createdBy', 'disabledAt', 'lastSuccessAt', 'createdAt'] });
const deliveries = table('webhook_deliveries', {
    camelCase: true,
    columns: ['id', 'type', 'status', 'attempts', 'answerStatus', 'error', 'nextAttemptAt', 'deliveredAt', 'createdAt'],
});

// ----------------------------------------------------
// For the owner, { type, id }. Changes run in a transaction, tx.
// ----------------------------------------------------

const list = (owner) => webhooks.find({ where: ownerColumns(owner), orderBy: { createdAt: 'desc' } });

const count = (owner, tx) => tx.table(webhooks).count(ownerColumns(owner));

const find = (owner, id) => webhooks.first({ ...ownerColumns(owner), id });

const create = (owner, { url, events, createdBy }, tx) => tx.table(webhooks).insert({ ...ownerColumns(owner), url, events, createdBy });

const update = (owner, id, { url, events, isActive }, tx) => tx.table(webhooks).updateOne({ ...ownerColumns(owner), id }, {
    url, events, disabledAt: isActive === undefined ? undefined : isActive ? null : new Date(),
});

/** The old secret also signs for some hours, so that the receiver can change to the new one at any time until then. */
const renewSecret = (owner, id, hours, tx) => tx.table(webhooks).updateOne({ ...ownerColumns(owner), id }, {
    secretVersion: sql`secret_version + 1`, oldSecretUntil: hours === 0 ? null : sql`now() + ${hours}::int * interval '1 hour'`,
});

/** Returns how many were deleted: 1 or 0. */
const remove = (owner, id, tx) => tx.table(webhooks).delete({ ...ownerColumns(owner), id });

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

/** Adds a delivery for each webhook of the owner, and of the application itself, that wants this event. Returns their ids. */
async function addDeliveries(owner, type, body, tx) {
    const [hooks, all] = tx ? [tx.table(webhooks), tx.table(deliveries)] : [webhooks, deliveries];
    const { ownerType, ownerId } = ownerColumns(owner);
    const found = await hooks.find({
        where: [{ disabledAt: null }, sql`${type} = ANY(events)`, sql`(owner_type = ${ownerType} AND owner_id = ${ownerId} OR owner_type = 'app')`],
        columns: ['id'],
    });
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
            webhooks.secret_version AS "secretVersion", coalesce(webhooks.old_secret_until > now(), false) AS "hasOldSecret"`;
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

/** Turns a webhook off. With a delivery, only if nothing has arrived since that one was created. Returns it if it did. */
async function disable(webhookId, deliveryId, tx) {
    const [webhook] = await tx.sql`
        UPDATE webhooks SET disabled_at = now()
        WHERE id = ${webhookId} AND disabled_at IS NULL AND (${deliveryId}::uuid IS NULL OR last_success_at IS NULL
            OR last_success_at < (SELECT created_at FROM webhook_deliveries WHERE id = ${deliveryId}))
        RETURNING url, owner_type AS "ownerType", owner_id AS "ownerId"`;
    return webhook;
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
