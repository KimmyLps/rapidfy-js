'use strict';

const { sql, transaction } = require('rapidfy-js');

/*
 * The profile of a person comes from login.finish() of oauth(). The email of a profile is not enough to get into
 * an account: the address can have a new owner since the provider checked it. emailAuthoritative says that the
 * provider itself hands out the address, such as Google for gmail.com, so it is still theirs.
 */

const userOf = async (tx, { provider, id }) => {
    const [row] = await tx.sql`SELECT user_id AS "userId" FROM social_logins WHERE provider = ${provider} AND provider_id = ${id}`;
    return row?.userId;
};

/** Returns false if this login, or another one of the same provider, is connected already. */
const add = async (tx, userId, { provider, id, email }) => {
    const { length } = await tx.sql`
        INSERT INTO social_logins (provider, provider_id, user_id, email) VALUES (${provider}, ${id}, ${userId}, ${email})
        ON CONFLICT DO NOTHING
        RETURNING user_id`;
    return length > 0;
};

/**
 * Finds the account of a profile, or creates one. Returns { userId, connected }, where connected says that an
 * account from before got this login, or { problem }: 'unverified' or 'taken'.
 */
const logIn = (profile) => transaction(async (client, tx) => {
    const known = await userOf(tx, profile);
    if (known) return { userId: known };
    if (!profile.emailVerified) return { problem: 'unverified' };

    const email = profile.email.toLowerCase();
    const name = (profile.name || email.split('@')[0]).slice(0, 100);
    const [created] = await tx.sql`
        INSERT INTO users (name, email, email_verified_at) VALUES (${name}, ${email}, now())
        ON CONFLICT (email) DO NOTHING
        RETURNING id`;
    if (created) {
        await add(tx, created.id, profile);
        return { userId: created.id };
    }

    // The same person in two tabs: the other one was faster.
    const since = await userOf(tx, profile);
    if (since) return { userId: since };
    // An address that nobody has confirmed here could be the trap of someone else, who knows the password.
    const [user] = await tx.sql`SELECT id, email_verified_at IS NOT NULL AS "isVerified" FROM users WHERE email = ${email}`;
    if (profile.emailAuthoritative && user?.isVerified && await add(tx, user.id, profile)) return { userId: user.id, connected: true };
    return { problem: 'taken' };
});

/** Adds a login to an account. Returns { connected }, or { problem }: 'unverified', 'used' or 'another'. */
const connect = (userId, profile) => transaction(async (client, tx) => {
    const owner = await userOf(tx, profile);
    if (owner) return owner === userId ? { connected: false } : { problem: 'used' };
    // Otherwise someone could register with the address of another person, and keep a way in after they took it over.
    const { length } = await tx.sql`
        UPDATE users SET email_verified_at = COALESCE(email_verified_at, now())
        WHERE id = ${userId} AND (email_verified_at IS NOT NULL OR email = ${profile.emailVerified ? profile.email.toLowerCase() : null})
        RETURNING id`;
    if (length === 0) return { problem: 'unverified' };
    return await add(tx, userId, profile) ? { connected: true } : { problem: 'another' };
});

/** Returns false if it is the only way into the account. */
const disconnect = (userId, provider) => transaction(async (client, tx) => {
    // Locks the account, so that two requests cannot remove the last two ways at the same time.
    const [user] = await tx.sql`SELECT password_hash IS NOT NULL AS "hasPassword" FROM users WHERE id = ${userId} FOR UPDATE`;
    const logins = await tx.sql`SELECT provider FROM social_logins WHERE user_id = ${userId}`;
    if (!user?.hasPassword && logins.every((login) => login.provider === provider)) return logins.length === 0;
    await tx.sql`DELETE FROM social_logins WHERE user_id = ${userId} AND provider = ${provider}`;
    return true;
});

const list = (userId) => sql`
    SELECT provider, email, created_at AS "createdAt" FROM social_logins WHERE user_id = ${userId} ORDER BY created_at`;

module.exports = { logIn, connect, disconnect, list };
