'use strict';

const accounts = require('../accounts/accounts.store');
const organizations = require('../organizations/organizations.store');

/** Returns tell({ owner, url }), which writes to those who can turn the webhook on again. */
function webhookEmails({ jobs, mailer, config }) {
    /** Only confirmed addresses, because the owner has chosen what the email says. Add the types of src/owner.js that you have added. */
    const findAddresses = {
        user: async ({ id }) => {
            const user = await accounts.findById(id);
            return user?.emailVerifiedAt ? [user.email] : [];
        },
        organization: ({ id }) => organizations.findEmails(id, 'webhooks:write'),
        app: () => config.adminEmails,
    };

    // One job for each address, so that a repetition after a failure reaches nobody twice.
    const send = jobs.define('webhook-turned-off', { attempts: 5, backoff: '30s' }, async ({ to, url }) => {
        await mailer.send({
            to,
            subject: 'A webhook was turned off',
            text: `marketplace could not reach this address for about two days, or it has answered that it is gone:

${url}

It gets no more events until you turn the webhook on again.`,
        });
    });

    return async ({ owner, url }) => {
        for (const to of await findAddresses[owner.type]?.(owner) ?? []) await send.add({ to, url });
    };
}

module.exports = { webhookEmails };
