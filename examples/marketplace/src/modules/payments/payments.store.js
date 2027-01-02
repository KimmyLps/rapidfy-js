'use strict';

const { HttpError, sql, table, transaction } = require('rapidfy-js');

const payments = table('payments', {
    camelCase: true,
    columns: ['id', 'amount', 'currency', 'status', 'chargeId', 'payUrl', 'expiresAt', 'paidAt', 'createdAt'],
});

const find = (id) => payments.first({ id });

const findOfBuyer = (userId, id) => payments.first({ buyerId: userId, id });

const setCharge = (id, { chargeId, payUrl }) => payments.updateOne({ id }, { chargeId, payUrl });

/** Locks it until the end of the transaction, so that it cannot be paid and cancelled at the same moment. */
const lock = async (tx, id) => (await tx.sql`SELECT id, status, amount, currency FROM payments WHERE id = ${id} FOR NO KEY UPDATE`)[0];

/** Puts the products of orders back into the stock, in the order in which a checkout locks them. Those that were deleted are left out. */
async function returnToStock(tx, orderIds) {
    await tx.sql`
        SELECT 1 FROM products WHERE id IN (SELECT product_id FROM order_items WHERE order_id = ANY(${orderIds}::uuid[])) ORDER BY id FOR NO KEY UPDATE`;
    await tx.sql`
        UPDATE products SET stock = stock + returned.quantity
        FROM (SELECT product_id, sum(quantity)::int AS quantity FROM order_items WHERE order_id = ANY(${orderIds}::uuid[]) GROUP BY product_id) AS returned
        WHERE products.id = returned.product_id`;
}

/** A job sends it. Nothing happens if this order, or this late payment, has a refund already. */
const addRefund = (tx, { paymentId, orderId = null, amount }) => tx.sql`
    INSERT INTO refunds (payment_id, order_id, amount) VALUES (${paymentId}, ${orderId}, ${amount}) ON CONFLICT DO NOTHING`;

/**
 * The payment service says that a charge is paid. Returns the ids of the orders that are paid now, which is an empty list if
 * they were before. `receivedId` is the id of the webhook, if this comes from one. `tell(orderIds, tx)` runs in the same transaction.
 */
const markPaid = ({ reference, id: chargeId, amount, currency }, { receivedId, tell }) => transaction(async (client, tx) => {
    if (receivedId) {
        const isNew = await tx.sql`INSERT INTO received_webhooks (id) VALUES (${receivedId}) ON CONFLICT DO NOTHING RETURNING id`;
        if (isNew.length === 0) return [];
    }
    const payment = await lock(tx, reference);
    if (!payment) throw new HttpError(422, 'There is no such payment');
    if (payment.amount !== amount || payment.currency !== currency) throw new HttpError(422, `The payment ${reference} has another amount`);
    if (payment.status === 'paid') return [];
    if (payment.status === 'cancelled') {
        // The time was over, and somebody else may have bought the products since.
        await tx.sql`UPDATE payments SET charge_id = ${chargeId} WHERE id = ${reference}`;
        await addRefund(tx, { paymentId: reference, amount });
        return [];
    }
    await tx.sql`UPDATE payments SET status = 'paid', paid_at = now(), charge_id = ${chargeId} WHERE id = ${reference}`;
    const orderIds = (await tx.sql`UPDATE orders SET status = 'paid', updated_at = now() WHERE payment_id = ${reference} RETURNING id`).map(({ id }) => id);
    await tell(orderIds, tx);
    return orderIds;
});

/** Cancels a payment that nobody has paid, and returns the products to the stock. Returns whether it did. */
const cancel = (id, cancelledBy) => transaction(async (client, tx) => {
    const payment = await lock(tx, id);
    if (payment?.status !== 'pending') return false;
    await tx.sql`UPDATE payments SET status = 'cancelled' WHERE id = ${id}`;
    const orders = await tx.sql`
        UPDATE orders SET status = 'cancelled', cancelled_by = ${cancelledBy}, updated_at = now() WHERE payment_id = ${id} RETURNING id`;
    await returnToStock(tx, orders.map((order) => order.id));
    return true;
});

/** Payments whose time is over, and those that are open for some minutes, in case a webhook did not arrive. */
const findToCheck = () => sql`
    SELECT id, charge_id AS "chargeId", expires_at < now() AS "isOver" FROM payments
    WHERE status = 'pending' AND (expires_at < now() OR charge_id IS NOT NULL AND created_at < now() - interval '2 minutes')
    ORDER BY expires_at LIMIT 500`;

const findOpenRefunds = () => sql`
    SELECT refunds.id, refunds.amount, charge_id AS "chargeId" FROM refunds JOIN payments ON payments.id = payment_id
    WHERE done_at IS NULL ORDER BY refunds.created_at LIMIT 500`;

const finishRefund = (id) => sql`UPDATE refunds SET done_at = now() WHERE id = ${id}`;

/** Services send a webhook again for some days at most. */
const removeOldWebhooks = () => sql`DELETE FROM received_webhooks WHERE received_at < now() - interval '30 days'`;

module.exports = { find, findOfBuyer, setCharge, returnToStock, addRefund, markPaid, cancel, findToCheck, findOpenRefunds, finishRefund, removeOldWebhooks };
