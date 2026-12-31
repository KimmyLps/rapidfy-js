'use strict';

const { sql, table } = require('rapidfy-js');

const columns = ['id', 'name', 'email', 'createdAt'];
const users = table('users', { camelCase: true, columns });

/** Returns nothing if the email is taken. */
async function create({ name, email, passwordHash }) {
    const [user] = await sql`
        INSERT INTO users (name, email, password_hash) VALUES (${name}, ${email.toLowerCase()}, ${passwordHash})
        ON CONFLICT (email) DO NOTHING
        RETURNING id, name, email, created_at AS "createdAt"`;
    return user;
}

/** The only function that returns the password hash, for the login. */
const findByEmail = (email) => users.first({ email: email.toLowerCase() }, { columns: [...columns, 'passwordHash'] });

const findById = (id) => users.first({ id });

module.exports = { create, findByEmail, findById };
