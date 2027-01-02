'use strict';

const { sql, table } = require('rapidfy-js');
const { ownerColumns } = require('../../owner');

const keys = table('api_keys', { camelCase: true, columns: ['id', 'name', 'start', 'scopes', 'createdBy', 'expiresAt', 'replacedAt', 'lastUsedAt', 'createdAt'] });
const allColumns = table('api_keys', { camelCase: true });

// Every query has the owner, { type, id }, so nobody can reach the keys of someone else. Changes run in a transaction, tx.

const list = (owner) => keys.find({ where: ownerColumns(owner), orderBy: { createdAt: 'desc' } });

/** Without those that a new one has replaced. */
const count = (owner, tx) => tx.table(keys).count({ ...ownerColumns(owner), replacedAt: null });

const create = (owner, { name, keyHash, start, scopes, expiresAt, createdBy }, tx) => tx.table(keys).insert({
    ...ownerColumns(owner), name, keyHash, start, scopes, expiresAt, createdBy,
});

/**
 * Creates a key that may do the same and lasts as long, and ends the old one after some hours. Returns the new key, or nothing
 * if the old one does not exist, has ended, or was replaced before.
 */
async function replace(owner, id, { keyHash, start, createdBy, hours }, tx) {
    const table = tx.table(keys);
    const [old] = await table.find({ where: [{ ...ownerColumns(owner), id, replacedAt: null }, sql`(expires_at IS NULL OR expires_at > now())`] });
    // Of two requests at the same time, only one changes the row.
    if (!old || !await table.update({ id, replacedAt: null }, { replacedAt: sql`now()`, expiresAt: sql`least(expires_at, now() + ${hours}::int * interval '1 hour')` })) return undefined;
    await table.delete([{ ...ownerColumns(owner) }, sql`replaced_at IS NOT NULL AND expires_at < now() - interval '30 days'`]);
    const expiresAt = old.expiresAt && new Date(Date.now() + (old.expiresAt - old.createdAt));
    return create(owner, { name: old.name, scopes: old.scopes, keyHash, start, createdBy, expiresAt }, tx);
}

const find = (owner, id) => keys.first({ ...ownerColumns(owner), id });

/** Returns how many were deleted: 1 or 0. */
const remove = (owner, id, tx) => tx.table(keys).delete({ ...ownerColumns(owner), id });

/** Finds a key for a request, with its owner, and notes that it was used. */
async function use(keyHash) {
    const key = await allColumns.first({ keyHash });
    if (!key) return undefined;
    // Once a minute is enough, and saves a write for most requests.
    if (!(key.lastUsedAt > Date.now() - 60_000)) await keys.update({ id: key.id }, { lastUsedAt: new Date() });
    const { id, name, scopes, expiresAt, ownerType, ownerId } = key;
    return { id, name, scopes, expiresAt, owner: { type: ownerType, id: ownerId } };
}

module.exports = { list, count, create, replace, find, remove, use };
