'use strict';

const { HttpError, sql, transaction } = require('rapidfy-js');
const audit = require('../audit-log/audit-log.store');
const { addRefund, returnToStock } = require('../payments/payments.store');

const PAY_WITHIN_MINUTES = 30;
const MAX_TOTAL = 2_000_000_000; // Satang, what an integer column can hold.

// ----------------------------------------------------
// Checkout
// ----------------------------------------------------

/**
 * Turns the cart into one payment, with one order for each shop, and takes the products from the stock. All of it, or nothing.
 *
 * Many people can buy the last one at the same moment. The rows of the products are locked, so the second checkout waits for
 * the first and then sees what is left. Every checkout locks them in the same order, so no two wait for each other forever.
 * Returns the id of the payment.
 */
const checkout = (userId, { expectedTotal, recipient, phone, address }) => transaction(async (client, tx) => {
    // Two checkouts of the same user happen one after the other, and the second finds an empty cart.
    await tx.sql`SELECT 1 FROM users WHERE id = ${userId} FOR NO KEY UPDATE`;
    await tx.sql`
        SELECT 1 FROM products WHERE id IN (SELECT product_id FROM cart_items WHERE user_id = ${userId}) ORDER BY id FOR NO KEY UPDATE`;
    const items = await tx.sql`
        SELECT products.id, products.name, price, stock, quantity, shop_id AS "shopId", open_shops.name AS "shopName",
            (is_listed AND open_shops.id IS NOT NULL) AS "isAvailable"
        FROM cart_items JOIN products ON products.id = product_id LEFT JOIN open_shops ON open_shops.id = shop_id
        WHERE user_id = ${userId} ORDER BY products.id`;
    if (items.length === 0) throw new HttpError(409, 'Your cart is empty');

    for (const { name, stock, quantity, isAvailable } of items) {
        if (!isAvailable) throw new HttpError(409, `"${name}" is no longer for sale. Take it out of your cart.`);
        if (stock === 0) throw new HttpError(409, `"${name}" is sold out. Take it out of your cart.`);
        if (stock < quantity) throw new HttpError(409, `There are only ${stock} of "${name}" left`);
    }
    const sum = (list) => list.reduce((total, { price, quantity }) => total + price * quantity, 0);
    const amount = sum(items);
    // Nobody pays another price than the one they have seen.
    if (amount !== expectedTotal) throw new HttpError(409, 'A price has changed. Look at your cart again.');
    if (amount > MAX_TOTAL) throw new HttpError(409, 'This is too much for one payment');

    await tx.sql`
        UPDATE products SET stock = stock - bought.quantity
        FROM unnest(${items.map(({ id }) => id)}::uuid[], ${items.map(({ quantity }) => quantity)}::int[]) AS bought (id, quantity)
        WHERE products.id = bought.id`;
    const [{ id: paymentId }] = await tx.sql`
        INSERT INTO payments (buyer_id, amount, expires_at) VALUES (${userId}, ${amount}, now() + ${PAY_WITHIN_MINUTES}::int * interval '1 minute')
        RETURNING id`;
    for (const shopId of new Set(items.map((item) => item.shopId))) {
        const list = items.filter((item) => item.shopId === shopId);
        const [{ id: orderId }] = await tx.sql`
            INSERT INTO orders (payment_id, buyer_id, shop_id, shop_name, total, recipient, phone, address)
            VALUES (${paymentId}, ${userId}, ${shopId}, ${list[0].shopName}, ${sum(list)}, ${recipient}, ${phone}, ${address})
            RETURNING id`;
        await tx.table('order_items').insertMany(list.map(({ id, name, price, quantity }) => ({ order_id: orderId, product_id: id, name, price, quantity })));
    }
    await tx.sql`DELETE FROM cart_items WHERE user_id = ${userId}`;
    return paymentId;
});

// ----------------------------------------------------
// Read
// ----------------------------------------------------

const selectOrders = sql`
    SELECT orders.id, orders.number::int, orders.payment_id AS "paymentId", orders.shop_id AS "shopId", shop_name AS "shopName", total, orders.status,
        recipient, phone, address, tracking_number AS "trackingNumber", cancelled_by AS "cancelledBy", cancel_reason AS "cancelReason",
        CASE WHEN refunds.id IS NULL THEN NULL WHEN refunds.done_at IS NULL THEN 'on its way' ELSE 'done' END AS refund,
        orders.created_at AS "createdAt", orders.updated_at AS "updatedAt",
        (SELECT json_agg(json_build_object('productId', product_id, 'name', name, 'price', price, 'quantity', quantity) ORDER BY name, id)
            FROM order_items WHERE order_id = orders.id) AS items
    FROM orders LEFT JOIN refunds ON refunds.order_id = orders.id`;

/** `where` says whose orders, such as sql`buyer_id = ${id}`. Returns { rows, total }. */
async function list(where, { status, page, limit }) {
    const filter = status ? sql`${where} AND orders.status = ${status}` : where;
    const rows = await sql`${selectOrders} WHERE ${filter} ORDER BY orders.created_at DESC, orders.id LIMIT ${limit} OFFSET ${(page - 1) * limit}`;
    const [{ total }] = await sql`SELECT count(*)::int AS total FROM orders WHERE ${filter}`;
    return { rows, total };
}

const ofBuyer = (userId) => sql`orders.buyer_id = ${userId}`;
const ofShop = (shopId) => sql`orders.shop_id = ${shopId}`;
const everyone = sql`true`;

async function find(where, id, { sql: run } = { sql }) {
    const [order] = await run`${selectOrders} WHERE ${where} AND orders.id = ${id}`;
    return order;
}

// ----------------------------------------------------
// Change. Each one locks the order first, so that it cannot be sent and cancelled at the same moment.
// ----------------------------------------------------

/** Returns the order, or nothing if there is none. In the functions below, tell(type, order, tx) tells the webhooks of the shop. */
function change(where, id, allowed, work) {
    return transaction(async (client, tx) => {
        const [locked] = await tx.sql`SELECT id, status, total, payment_id AS "paymentId", shop_id AS "shopId" FROM orders WHERE ${where} AND id = ${id} FOR NO KEY UPDATE`;
        if (!locked) return undefined;
        if (!allowed.includes(locked.status)) throw new HttpError(409, `This order is ${locked.status.replace('_', ' ')}`);
        await work(tx, locked);
        return find(where, id, tx);
    });
}

const ship = (by, shopId, id, { trackingNumber }, tell) => change(ofShop(shopId), id, ['paid'], async (tx) => {
    await tx.sql`UPDATE orders SET status = 'shipped', tracking_number = ${trackingNumber}, updated_at = now() WHERE id = ${id}`;
    await audit.add(tx, by, 'order.shipped', { targetId: id, details: { trackingNumber } });
    await tell('order.shipped', await find(ofShop(shopId), id, tx), tx);
});

/** For an order that is paid but not sent. The buyer gets the money for this order back, and the products go back to the stock. */
const cancelPaid = (by, shopId, id, { reason, cancelledBy }, tell) => change(ofShop(shopId), id, ['paid'], async (tx, { paymentId, total }) => {
    await tx.sql`UPDATE orders SET status = 'cancelled', cancelled_by = ${cancelledBy}, cancel_reason = ${reason}, updated_at = now() WHERE id = ${id}`;
    await returnToStock(tx, [id]);
    await addRefund(tx, { paymentId, orderId: id, amount: total });
    await audit.add(tx, by, 'order.cancelled', { targetId: id, details: { reason } });
    await tell('order.cancelled', await find(ofShop(shopId), id, tx), tx);
});

const complete = (userId, id, tell) => change(ofBuyer(userId), id, ['shipped'], async (tx) => {
    await tx.sql`UPDATE orders SET status = 'completed', updated_at = now() WHERE id = ${id}`;
    await tell('order.completed', await find(ofBuyer(userId), id, tx), tx);
});

module.exports = { checkout, list, find, ofBuyer, ofShop, everyone, ship, cancelPaid, complete };
