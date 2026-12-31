'use strict';

const { pgQuery } = require('rapidfy-js');

const COLUMNS = 'id, name, email, created_at AS "createdAt"';

/** Returns nothing if the email is taken. */
async function create({ name, email, passwordHash }) {
    const [user] = await pgQuery(
        `INSERT INTO users (name, email, password_hash) VALUES ($1, lower($2), $3)
        ON CONFLICT (email) DO NOTHING RETURNING ${COLUMNS}`,
        [name, email, passwordHash],
    );
    return user;
}

/** The only function that returns the password hash, for the login. */
async function findByEmail(email) {
    const [user] = await pgQuery(`SELECT ${COLUMNS}, password_hash AS "passwordHash" FROM users WHERE email = lower($1)`, [email]);
    return user;
}

async function findById(id) {
    const [user] = await pgQuery(`SELECT ${COLUMNS} FROM users WHERE id = $1`, [id]);
    return user;
}

module.exports = { create, findByEmail, findById };
