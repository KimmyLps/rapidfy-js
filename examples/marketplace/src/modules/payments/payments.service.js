'use strict';

const store = require('./payments.store');

/** Runs work for each entry, ten at a time. One that fails does not stop the others, and its turn comes again with the next run. */
async function forEach(entries, work, onError) {
    const waiting = [...entries];
    const next = async () => {
        for (let entry = waiting.shift(); entry; entry = waiting.shift()) await work(entry).catch(onError);
    };
    await Promise.all(Array.from({ length: 10 }, next));
}

/**
 * What happens between the orders and the payment service. When a payment arrives, onPaid(orderIds, tx) runs in the same
 * transaction, and afterPaid(orderIds) after it.
 */
function createPayments({ jobs, client, config, onPaid, afterPaid }) {
    /** Returns the payment with the address where the buyer pays. */
    async function start(payment) {
        if (payment.chargeId) return payment;
        const { id, payUrl } = await client.create({
            reference: payment.id,
            amount: payment.amount,
            currency: payment.currency,
            description: 'Your order at Marketplace',
            returnUrl: `${config.appUrl}/#/payments/${payment.id}`,
            webhookUrl: `${config.payments.returnTo}/api/payments/webhook`,
        });
        return store.setCharge(payment.id, { chargeId: id, payUrl });
    }

    async function settle(charge, receivedId) {
        const orderIds = await store.markPaid(charge, { receivedId, tell: onPaid });
        if (orderIds.length > 0) await afterPaid(orderIds);
    }

    /** Asks the service first, because the buyer may be paying right now. Returns whether it was cancelled. */
    async function cancel({ id, chargeId }, cancelledBy) {
        const charge = chargeId && await client.cancel(chargeId);
        if (charge?.status === 'paid') {
            await settle(charge);
            return false;
        }
        return store.cancel(id, cancelledBy);
    }

    // If the service does not answer, everything stays as it is until the next minute.
    const report = (err) => console.error(`Payments: ${err.message}`);

    async function check() {
        await forEach(await store.findToCheck(), async (payment) => {
            if (payment.isOver) return cancel(payment, 'time');
            const charge = await client.find(payment.chargeId);
            return charge.status === 'paid' && settle(charge);
        }, report);
        await forEach(await store.findOpenRefunds(), async ({ id, amount, chargeId }) => {
            await client.refund(chargeId, { refundId: id, amount });
            await store.finishRefund(id);
        }, report);
    }

    const checkNow = jobs.define('check-payments', { schedule: '1m', concurrency: 1 }, check);
    jobs.define('clean-received-webhooks', { schedule: '15 3 * * *' }, async () => { await store.removeOldWebhooks(); });

    return {
        start, settle, cancel, check,
        /** Sends refunds at once. If this fails, they go with the next minute. */
        sendRefunds: () => checkNow.add({}, { id: 'refunds' }).catch(() => {}),
    };
}

module.exports = { createPayments };
