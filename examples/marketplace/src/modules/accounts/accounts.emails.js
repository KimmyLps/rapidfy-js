'use strict';

const accounts = require('./accounts.store');

const retries = { attempts: 5, backoff: '30s' };

/**
 * The emails of this module, as jobs. The links are created here and not in the request, so they
 * are only in the email. They come after a #, which browsers do not send, so they are in no log.
 */
function accountEmails({ jobs, mailer, config }) {
    const verifyEmail = jobs.define('verify-email', retries, async ({ userId }) => {
        const user = await accounts.findById(userId);
        if (!user || user.emailVerifiedAt) return;
        const token = await accounts.createToken(user.id, 'verify-email', { hours: 24 });
        await mailer.send({
            to: user.email,
            subject: 'Confirm your email address',
            text: `Open this link to confirm your email address. It works for 24 hours.

${config.appUrl}/verify-email.html#${token}

If you did not create an account at marketplace, ignore this email.`,
        });
    });

    const resetPassword = jobs.define('reset-password', retries, async ({ email }) => {
        const user = await accounts.findByEmail(email);
        if (!user) return;
        const token = await accounts.createToken(user.id, 'reset-password', { hours: 1 });
        await mailer.send({
            to: user.email,
            subject: 'Choose a new password',
            text: `Open this link to choose a new password. It works once, within an hour.

${config.appUrl}/reset-password.html#${token}

If you did not ask for this, ignore this email. Your password stays the same.`,
        });
    });

    return { verifyEmail, resetPassword };
}

module.exports = { accountEmails };
