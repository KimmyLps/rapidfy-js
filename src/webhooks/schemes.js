'use strict';

/*
 * How services sign their webhooks. All of them use HMAC SHA-256. read(req) returns
 *   { id, timestamp, prefix, signatures }: what is signed is the prefix and then the body, as it was sent.
 * Nothing that read() returns can be trusted before one of the signatures has been checked.
 */

const isBase64 = (text) => /^[A-Za-z0-9+/_-]+={0,2}$/.test(text);

function decodeSecret(secret) {
    const text = secret.replace(/^whsec_/, '');
    const key = isBase64(text) ? Buffer.from(text, 'base64') : Buffer.alloc(0);
    if (key.length < 16) throw new TypeError('This is not the secret of a webhook: it must be base64 with at least 16 bytes, such as whsec_...');
    return key;
}

/** "t=1,v1=a,v1=b" as [['t', '1'], ['v1', 'a'], ['v1', 'b']]. */
const pairs = (text) => text.split(',').map((part) => part.trim().split(/=(.*)/s, 2));

module.exports = {
    decodeSecret,
    schemes: {
        // https://www.standardwebhooks.com, which is also what webhooks().send() sends.
        standard: {
            encoding: 'base64',
            toKey: decodeSecret,
            read({ headers }) {
                const name = headers['webhook-id'] ? 'webhook' : 'svix'; // Services that use Svix still send the older names.
                const [id, timestamp, list] = ['id', 'timestamp', 'signature'].map((part) => headers[`${name}-${part}`] || '');
                // With a dot in the id, the same signature would fit another id, time and body.
                if (!id || id.includes('.')) return null;
                const signatures = list.split(' ').filter((entry) => entry.startsWith('v1,')).map((entry) => entry.slice(3));
                return { id, timestamp, prefix: `${id}.${timestamp}.`, signatures };
            },
        },
        // https://docs.stripe.com/webhooks
        stripe: {
            encoding: 'hex',
            toKey: (secret) => secret, // As it is, with whsec_.
            hasIdInBody: true,
            read({ headers }) {
                const entries = pairs(headers['stripe-signature'] || '');
                const timestamp = (entries.find(([name]) => name === 't') || [])[1] || '';
                return { timestamp, prefix: `${timestamp}.`, signatures: entries.filter(([name]) => name === 'v1').map(([, value]) => value || '') };
            },
        },
        // https://docs.omise.co/api-webhooks
        omise: {
            encoding: 'hex',
            toKey: decodeSecret,
            hasIdInBody: true,
            read({ headers }) {
                const timestamp = headers['omise-signature-timestamp'] || '';
                return { timestamp, prefix: `${timestamp}.`, signatures: (headers['omise-signature'] || '').split(',').map((entry) => entry.trim()) };
            },
        },
        // https://docs.github.com/webhooks/using-webhooks/validating-webhook-deliveries
        github: {
            encoding: 'hex',
            toKey: (secret) => secret,
            hasNoTimestamp: true,
            read: ({ headers }) => ({
                id: headers['x-github-delivery'],
                prefix: '',
                signatures: [(headers['x-hub-signature-256'] || '').replace(/^sha256=/, '')],
            }),
        },
    },
};
