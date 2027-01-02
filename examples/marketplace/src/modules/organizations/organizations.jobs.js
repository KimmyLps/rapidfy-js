'use strict';

const store = require('./organizations.store');

/** Returns the job that sends an invitation. Another one removes what deleted organizations have left, every night. */
function organizationJobs({ jobs, mailer, config }) {
    const sendInvitation = jobs.define('organization-invitation', { attempts: 5, backoff: '30s' }, async ({ id }) => {
        const invitation = await store.findInvitation(id);
        if (!invitation) return;
        const { email, organizationName, inviterName } = invitation;
        await mailer.send({
            to: email,
            subject: `Invitation to ${organizationName}`,
            text: `${inviterName || 'Somebody'} invites you to ${organizationName} at marketplace.

Log in with this address, or create an account with it, to accept within 7 days:

${config.appUrl}

If you do not know this organization, ignore this email.`,
        });
    });

    jobs.define('remove-organizations', { schedule: '30 3 * * *' }, async () => {
        for (const id of await store.findToErase()) await store.erase(id);
    });

    return { sendInvitation };
}

module.exports = { organizationJobs };
