'use strict';

const { table } = require('rapidfy-js');

const columns = ['id', 'name', 'start', 'scopes', 'expiresAt', 'lastUsedAt', 'createdAt'];
const keys = table('api_keys', { camelCase: true, columns });
const allColumns = table('api_keys', { camelCase: true });

// The owner is an object with a column, such as { userId }. Every query has it, so nobody can reach the keys of someone else.

const list = (owner) => keys.find({ where: owner, orderBy: { createdAt: 'desc' } });

const count = (owner) => keys.count(owner);

const create = (owner, { name, keyHash, start, scopes, expiresAt }) => keys.insert({ ...owner, name, keyHash, start, scopes, expiresAt });

/** Returns how many were deleted: 1 or 0. */
const remove = (owner, id) => keys.delete({ ...owner, id });

/** Finds a key for a request, with its owner, and notes that it was used. */
async function use(keyHash) {
    const { keyHash: _, ...key } = await allColumns.first({ keyHash }) || {};
    if (!key.id) return undefined;
    // Once a minute is enough, and saves a write for most requests.
    if (!(key.lastUsedAt > Date.now() - 60_000)) await keys.update({ id: key.id }, { lastUsedAt: new Date() });
    return key;
}

module.exports = { list, count, create, remove, use };
