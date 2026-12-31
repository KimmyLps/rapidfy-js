'use strict';

const { pgQuery } = require('rapidfy-js');

const COLUMNS = 'id, text, created_at AS "createdAt", updated_at AS "updatedAt"';

// Every query names the owner, so nobody can reach the notes of someone else.

async function list(userId, { page, limit }) {
    const [rows, [{ total }]] = await Promise.all([
        pgQuery(
            `SELECT ${COLUMNS} FROM notes WHERE user_id = $1 ORDER BY created_at DESC, id LIMIT $2 OFFSET $3`,
            [userId, limit, (page - 1) * limit],
        ),
        pgQuery('SELECT count(*)::int AS total FROM notes WHERE user_id = $1', [userId]),
    ]);
    return { rows, total };
}

async function find(userId, id) {
    const [note] = await pgQuery(`SELECT ${COLUMNS} FROM notes WHERE id = $1 AND user_id = $2`, [id, userId]);
    return note;
}

async function create(userId, { text }) {
    const [note] = await pgQuery(`INSERT INTO notes (user_id, text) VALUES ($1, $2) RETURNING ${COLUMNS}`, [userId, text]);
    return note;
}

async function update(userId, id, { text }) {
    const [note] = await pgQuery(
        `UPDATE notes SET text = $3, updated_at = now() WHERE id = $1 AND user_id = $2 RETURNING ${COLUMNS}`,
        [id, userId, text],
    );
    return note;
}

async function remove(userId, id) {
    const [note] = await pgQuery('DELETE FROM notes WHERE id = $1 AND user_id = $2 RETURNING id', [id, userId]);
    return note;
}

module.exports = { list, find, create, update, remove };
