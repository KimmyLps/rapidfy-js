'use strict';

const { sql, table } = require('rapidfy-js');
const { ownerColumns } = require('../../owner');

const files = table('files', { camelCase: true, columns: ['id', 'name', 'type', 'size', 'isPublic', 'createdBy', 'createdAt'] });
const stored = ['id', 'name', 'type', 'storageKey', 'createdBy']; // With storageKey, which clients have no use for.

// Every query has the owner, { type, id }, so nobody can reach the files of someone else. Only findPublic() needs none.

/** Returns { rows, total, page, limit }. */
const list = (owner, { page, limit }) => files.paginate({ where: ownerColumns(owner), orderBy: { createdAt: 'desc' }, page, limit });

const find = (owner, id) => files.first({ ...ownerColumns(owner), id });

const findStored = (owner, id) => files.first({ ...ownerColumns(owner), id }, { columns: stored });

const findPublic = (id) => files.first([
    { id, isPublic: true },
    sql`NOT EXISTS (SELECT 1 FROM organizations WHERE owner_type = 'organization' AND organizations.id::text = owner_id AND deleted_at IS NOT NULL)`,
], { columns: stored });

const create = (owner, { name, type, size, isPublic, storageKey, createdBy }, tx) => tx.table(files).insert({
    ...ownerColumns(owner), name, type, size, isPublic, storageKey, createdBy,
});

const update = (owner, id, { isPublic }, tx) => tx.table(files).updateOne({ ...ownerColumns(owner), id }, { isPublic });

/** Returns how many were deleted: 1 or 0. */
const remove = (owner, id, tx) => tx.table(files).delete({ ...ownerColumns(owner), id });

/** How many bytes all files of an owner have. */
async function usedBytes(owner, { sql: run } = { sql }) {
    const { ownerType, ownerId } = ownerColumns(owner);
    return Number((await run`SELECT coalesce(sum(size), 0) AS bytes FROM files WHERE owner_type = ${ownerType} AND owner_id = ${ownerId}`)[0].bytes);
}

/** Removes the content of a file from the storage, after its row was deleted. If this fails, the job tries again. */
async function removeContent(storageKey, storage) {
    await storage.remove(storageKey);
    await sql`DELETE FROM files_to_remove WHERE storage_key = ${storageKey}`;
}

/** The content that is still in the storage, although the row is gone. */
const findContentToRemove = async () => (await sql`SELECT storage_key AS "storageKey" FROM files_to_remove LIMIT 1000`).map(({ storageKey }) => storageKey);

module.exports = { list, find, findStored, findPublic, create, update, remove, usedBytes, removeContent, findContentToRemove };
