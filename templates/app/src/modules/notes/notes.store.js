'use strict';

const { sql, table } = require('rapidfy-js');

const notes = table('notes', { camelCase: true, columns: ['id', 'text', 'createdAt', 'updatedAt'] });

// Every query names the owner, so nobody can reach the notes of someone else.

/** Returns { rows, total, page, limit }. */
const list = (userId, { page, limit }) => notes.paginate({ where: { userId }, orderBy: { createdAt: 'desc' }, page, limit });

const find = (userId, id) => notes.first({ id, userId });

const create = (userId, { text }) => notes.insert({ userId, text });

const update = (userId, id, { text }) => notes.updateOne({ id, userId }, { text, updatedAt: sql`now()` });

/** Returns how many were deleted: 1 or 0. */
const remove = (userId, id) => notes.delete({ id, userId });

module.exports = { list, find, create, update, remove };
