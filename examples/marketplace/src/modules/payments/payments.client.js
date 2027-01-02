'use strict';

const { HttpError } = require('rapidfy-js');

/**
 * Talks to the payment service. This is the only file that knows its API, apart from the webhook in payments.routes.js. For a
 * real service, such as Omise or Stripe, change what is in here and keep the four functions.
 *
 * A charge is { id, reference, amount, currency, status: 'pending', 'paid' or 'cancelled', payUrl }.
 */
function createPaymentClient({ url, key }) {
    async function call(method, path, body) {
        let response;
        try {
            response = await fetch(url + path, {
                method,
                headers: { Authorization: `Bearer ${key}`, ...(body && { 'Content-Type': 'application/json' }) },
                body: body && JSON.stringify(body),
                signal: AbortSignal.timeout(10_000),
            });
            if (response.ok) return (await response.json()).data;
        } catch (err) {
            throw new HttpError(503, 'The payment service does not answer. Try again in a moment.', { expose: true, cause: err });
        }
        throw new HttpError(502, `The payment service answered with status ${response.status}`);
    }

    return {
        /** With the same reference, the service returns the same charge, so it is safe to try again. */
        create: ({ reference, amount, currency, description, returnUrl, webhookUrl }) => call('POST', '/charges', { reference, amount, currency, description, returnUrl, webhookUrl }),
        find: (id) => call('GET', `/charges/${id}`),
        /** Returns the charge. It is 'paid' and not 'cancelled' if the buyer was faster. */
        cancel: (id) => call('POST', `/charges/${id}/cancel`),
        /** With the same refundId, the service refunds once. */
        refund: (id, { refundId, amount }) => call('POST', `/charges/${id}/refunds`, { id: refundId, amount }),
    };
}

module.exports = { createPaymentClient };
