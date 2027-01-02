'use strict';

const accounts = require('../accounts/accounts.store');
const store = require('./two-factor.store');

const MESSAGES = {
    enabled: () => ({
        subject: 'Your login needs a code now',
        text: 'Logins to your account at marketplace need a code from your authenticator app now. Keep the recovery codes in a safe place: they are the way in if you lose your phone.',
    }),
    disabled: () => ({
        subject: 'Your login needs no code any more',
        text: 'Logins to your account at marketplace do not need a code from your authenticator app any more.',
    }),
    renewed: () => ({
        subject: 'You have new recovery codes',
        text: 'Your account at marketplace has new recovery codes. The old ones do not work any more.',
    }),
    recovery: ({ recoveryCodesLeft }) => ({
        subject: 'A recovery code was used',
        text: `Someone logged in to your account at marketplace with a recovery code. Codes left: ${recoveryCodesLeft}.`,
    }),
};

/** Tells people what changed, in case it was not them. Returns a job for { userId, event }. */
function twoFactorEmails({ jobs, mailer, config }) {
    return jobs.define('two-factor-changed', { attempts: 5, backoff: '30s' }, async ({ userId, event }) => {
        const user = await accounts.findById(userId);
        if (!user) return;
        const { subject, text } = MESSAGES[event](await store.status(userId));
        await mailer.send({
            to: user.email,
            subject,
            text: `${text}

If that was not you, choose a new password. It ends all logins:

${config.appUrl}/reset-password.html`,
        });
    });
}

module.exports = { twoFactorEmails };
