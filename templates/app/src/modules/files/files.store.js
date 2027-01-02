'use strict';

const { sql, table } = require('rapidfy-js');

const files = table('files', { camelCase: true, columns: ['id', 'name', 'type', 'size', 'isPublic', 'createdAt'] });

// Every query names the owner, so nobody can reach the files of someone else. Only findOpen() also finds public ones.

/** Returns { rows, total, page, limit }. */
const list = (userId, { page, limit }) => files.paginate({ where: { userId }, orderBy: { createdAt: 'desc' }, page, limit });

const find = (userId, id) => files.first({ id, userId });

/** With storageKey, which clients have no use for. */
const findStored = (userId, id) => files.first({ id, userId }, { columns: ['id', 'storageKey'] });

/** A file that this user may open. Without a user, only a public one. */
const findOpen = (userId, id) => files.first(
    [{ id }, userId ? sql`(is_public OR user_id = ${userId})` : { isPublic: true }],
    { columns: ['name', 'type', 'isPublic', 'storageKey'] },
);

const create = (userId, { name, type, size, isPublic, storageKey }) => files.insert({ userId, name, type, size, isPublic, storageKey });

const update = (userId, id, { isPublic }) => files.updateOne({ id, userId }, { isPublic });

/** Returns how many were deleted: 1 or 0. */
const remove = (userId, id) => files.delete({ id, userId });

/** How many bytes all files of a user have. */
const usedBytes = async (userId) => Number((await sql`SELECT coalesce(sum(size), 0) AS bytes FROM files WHERE user_id = ${userId}`)[0].bytes);

module.exports = { list, find, findStored, findOpen, create, update, remove, usedBytes };
