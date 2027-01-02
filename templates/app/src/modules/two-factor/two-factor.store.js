'use strict';

const { sql, transaction } = require('rapidfy-js');

/* The argument twoFactor is that of src/auth.js, which creates and checks the codes. */

const isEnabled = async (userId) => {
    const { length } = await sql`SELECT 1 FROM two_factor WHERE user_id = ${userId} AND enabled_at IS NOT NULL`;
    return length > 0;
};

async function status(userId) {
    const [row] = await sql`
        SELECT password_hash IS NOT NULL AS "hasPassword", enabled_at IS NOT NULL AS "isEnabled",
            (SELECT count(*)::integer FROM recovery_codes WHERE recovery_codes.user_id = users.id) AS "recoveryCodesLeft"
        FROM users LEFT JOIN two_factor ON two_factor.user_id = users.id
        WHERE users.id = ${userId}`;
    return row;
}

/** Keeps a key until its first code. Returns false if the account has codes already. */
async function prepare(userId, encryptedKey) {
    const { length } = await sql`
        INSERT INTO two_factor (user_id, encrypted_key) VALUES (${userId}, ${encryptedKey})
        ON CONFLICT (user_id) DO UPDATE SET encrypted_key = excluded.encrypted_key WHERE two_factor.enabled_at IS NULL
        RETURNING user_id`;
    return length > 0;
}

/** Uses up a code of the app or a recovery code. Returns 'app', 'recovery', or nothing if it is wrong or was used before. */
async function useCode(tx, twoFactor, userId, code, { enabled = true } = {}) {
    // Locks the row, so that of two requests with the same code only one gets through.
    const [row] = await tx.sql`
        SELECT encrypted_key AS "encryptedKey", last_step AS "lastStep" FROM two_factor
        WHERE user_id = ${userId} AND (enabled_at IS NOT NULL) = ${enabled} FOR UPDATE`;
    if (!row) return undefined;
    const step = twoFactor.verify(code, row.encryptedKey);
    if (step !== null) {
        if (step <= row.lastStep) return undefined;
        await tx.sql`UPDATE two_factor SET last_step = ${step} WHERE user_id = ${userId}`;
        return 'app';
    }
    const { length } = await tx.sql`
        DELETE FROM recovery_codes WHERE user_id = ${userId} AND code_hash = ${twoFactor.hashRecoveryCode(code)} RETURNING user_id`;
    return length > 0 ? 'recovery' : undefined;
}

async function createRecoveryCodes(tx, twoFactor, userId) {
    const { codes, hashes } = twoFactor.createRecoveryCodes();
    await tx.sql`DELETE FROM recovery_codes WHERE user_id = ${userId}`;
    for (const hash of hashes) await tx.sql`INSERT INTO recovery_codes (user_id, code_hash) VALUES (${userId}, ${hash})`;
    return codes;
}

/** The code of a login. Returns like useCode(). */
const check = (twoFactor, userId, code) => transaction((client, tx) => useCode(tx, twoFactor, userId, code));

/** Turns it on with the first code, and returns the recovery codes. If endLogins(userId) fails, nothing has changed. */
const enable = (twoFactor, userId, code, endLogins) => transaction(async (client, tx) => {
    if (!await useCode(tx, twoFactor, userId, code, { enabled: false })) return undefined;
    await tx.sql`UPDATE two_factor SET enabled_at = now() WHERE user_id = ${userId}`;
    const codes = await createRecoveryCodes(tx, twoFactor, userId);
    await endLogins(userId);
    return codes;
});

/** Returns new recovery codes, or nothing if the code is wrong. */
const renewRecoveryCodes = (twoFactor, userId, code) => transaction(async (client, tx) => (
    await useCode(tx, twoFactor, userId, code) ? createRecoveryCodes(tx, twoFactor, userId) : undefined
));

/** Returns false if the code is wrong. */
const disable = (twoFactor, userId, code) => transaction(async (client, tx) => {
    if (!await useCode(tx, twoFactor, userId, code)) return false;
    await tx.sql`DELETE FROM recovery_codes WHERE user_id = ${userId}`;
    await tx.sql`DELETE FROM two_factor WHERE user_id = ${userId}`;
    return true;
});

module.exports = { isEnabled, status, prepare, check, enable, renewRecoveryCodes, disable };
