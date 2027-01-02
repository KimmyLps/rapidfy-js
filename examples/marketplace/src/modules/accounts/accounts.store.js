'use strict';

const { createHash, randomBytes } = require('crypto');
const { sql, table, transaction } = require('rapidfy-js');

const columns = ['id', 'name', 'email', 'emailVerifiedAt', 'createdAt'];
const users = table('users', { camelCase: true, columns });

/** Returns nothing if the email is taken. */
async function create({ name, email, passwordHash }) {
    const [user] = await sql`
        INSERT INTO users (name, email, password_hash) VALUES (${name}, ${email.toLowerCase()}, ${passwordHash})
        ON CONFLICT (email) DO NOTHING
        RETURNING id, name, email, email_verified_at AS "emailVerifiedAt", created_at AS "createdAt"`;
    return user;
}

/** The only function that returns the password hash. Never send its result to anyone. */
const findByEmail = (email) => users.first({ email: email.toLowerCase() }, { columns: [...columns, 'passwordHash'] });

const findById = (id) => users.first({ id });

// ----------------------------------------------------
// Links in emails
// ----------------------------------------------------

const hash = (token) => createHash('sha256').update(token).digest('hex');

/** Returns a secret for a link. The purpose keeps one kind of link from working as another. */
async function createToken(userId, purpose, { hours }) {
    const token = randomBytes(32).toString('base64url');
    await sql`DELETE FROM email_tokens WHERE expires_at < now()`;
    await sql`
        INSERT INTO email_tokens (token_hash, user_id, purpose, expires_at)
        VALUES (${hash(token)}, ${userId}, ${purpose}, ${new Date(Date.now() + hours * 3_600_000)})`;
    return token;
}

/** Returns false if the link is wrong or too old. It can be opened again until then, which changes nothing. */
async function verifyEmail(token) {
    const { length } = await sql`
        UPDATE users SET email_verified_at = COALESCE(email_verified_at, now())
        FROM email_tokens
        WHERE users.id = email_tokens.user_id AND token_hash = ${hash(token)} AND purpose = 'verify-email' AND expires_at > now()
        RETURNING users.id`;
    return length > 0;
}

/** Returns false if the link is wrong, used or too old. If endLogins(userId) fails, nothing has changed. */
const resetPassword = (token, passwordHash, endLogins) => transaction(async (client, tx) => {
    // All links of the user end together. Of two requests at the same time, only one gets a row.
    const [link] = await tx.sql`
        DELETE FROM email_tokens
        WHERE purpose = 'reset-password' AND user_id = (
            SELECT user_id FROM email_tokens
            WHERE token_hash = ${hash(token)} AND purpose = 'reset-password' AND expires_at > now()
        )
        RETURNING user_id AS "userId"`;
    if (!link) return false;
    // The first time that the address is confirmed, keys and webhooks start from nothing too.
    const [{ isNew }] = await tx.sql`SELECT email_verified_at IS NULL AS "isNew" FROM users WHERE id = ${link.userId} FOR UPDATE`;
    if (isNew) {
        await tx.sql`DELETE FROM api_keys WHERE created_by = ${link.userId}`;
        await tx.sql`DELETE FROM webhooks WHERE created_by = ${link.userId}`;
    }
    // The link came by email, so the address is confirmed as well.
    await tx.sql`
        UPDATE users SET password_hash = ${passwordHash}, email_verified_at = COALESCE(email_verified_at, now())
        WHERE id = ${link.userId}`;
    await endLogins(link.userId);
    return true;
});

module.exports = { create, findByEmail, findById, createToken, verifyEmail, resetPassword };
