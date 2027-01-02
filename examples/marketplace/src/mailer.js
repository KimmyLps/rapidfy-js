'use strict';

const nodemailer = require('nodemailer');

/** Returns { send({ to, subject, text, html }) }. Add html if your emails should have a design. */
function createMailer({ smtpUrl, mailFrom, isProduction }) {
    if (smtpUrl) {
        const transport = nodemailer.createTransport({
            url: smtpUrl, connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 30_000,
        });
        return {
            // As an object, the address is never read as a list of several.
            send: ({ to, ...mail }) => transport.sendMail({ ...mail, from: mailFrom, to: { name: '', address: to } }),
        };
    }
    return {
        async send({ to, subject, text }) {
            // Never into the log of a real server: whoever reads it could use the links.
            if (isProduction) throw Object.assign(new Error('SMTP_URL is not set, so this email was not sent'), { retry: false });
            console.log(`\n--- Email to ${to} (not sent, because SMTP_URL is not set)\n${subject}\n\n${text}\n---\n`);
        },
    };
}

module.exports = { createMailer };
