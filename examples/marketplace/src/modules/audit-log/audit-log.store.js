'use strict';

const { table, transaction } = require('rapidfy-js');
const { ownerColumns } = require('../../owner');

const log = table('audit_log', { camelCase: true, columns: ['id', 'actorType', 'actorId', 'actorName', 'action', 'targetId', 'details', 'createdAt'] });

const SYSTEM = { type: 'system', id: null }; // What the application does by itself.

/** Adds an entry within a transaction. */
async function add(tx, { owner, actor = SYSTEM }, action, { targetId = null, details = {} } = {}) {
    const { ownerType, ownerId } = ownerColumns(owner);
    const [named] = actor.type === 'system' ? [] : await (actor.type === 'user'
        ? tx.sql`SELECT name FROM users WHERE id = ${actor.id}`
        : tx.sql`SELECT name FROM api_keys WHERE id = ${actor.id}`);
    await tx.sql`
        INSERT INTO audit_log (owner_type, owner_id, actor_type, actor_id, actor_name, action, target_id, details)
        VALUES (${ownerType}, ${ownerId}, ${actor.type}, ${actor.id}, ${named?.name ?? null}, ${action}, ${targetId}, ${JSON.stringify(details)}::jsonb)`;
}

/**
 * Changes something and notes who did it: both, or neither. Nothing is noted if the change returns nothing or 0.
 *   const key = await audit.record(req, 'api_key.created', (tx) => store.create(req.owner, values, tx), (key) => ({ targetId: key.id }));
 * The first argument is the request, or another object with { owner, actor }.
 */
const record = (by, action, change, describe) => transaction(async (client, tx) => {
    const result = await change(tx);
    if (result) await add(tx, by, action, describe?.(result));
    return result;
});

/** Returns { rows, total, page, limit }. */
const list = (owner, { page, limit }) => log.paginate({ where: ownerColumns(owner), orderBy: { createdAt: 'desc' }, page, limit });

module.exports = { add, record, list };
