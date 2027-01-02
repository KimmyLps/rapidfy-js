'use strict';

const rapidfyJs = require('rapidfy-js');
const payments = require('../payments/payments.store');
const { show: showPayment } = require('../payments/payments.routes');
const store = require('./orders.store');

const STATUSES = ['awaiting_payment', 'paid', 'shipped', 'completed', 'cancelled'];
const params = { id: 'required|uuid' };
const query = { page: 'integer|between:1,10000', limit: 'integer|between:1,100', status: `in:${STATUSES.join(',')}` };
const notFound = { 404: 'There is no such order' };

/** Answers with a page of orders. `where` says whose. */
async function sendList(req, res, where) {
    const { page = 1, limit = 20, status } = req.valid.query;
    const { rows, total } = await store.list(where, { status, page, limit });
    res.json({ data: rows, page, limit, total });
}

/** For buyers: each sees only their own orders. */
function orderRoutes({ access, limit, redis, payments: paymentService, tell }) {
    const router = rapidfyJs.Router({ tags: ['Orders'] });
    const buyer = access.user();
    // Who clicks twice, or sends the request again after a broken connection, gets the first answer again and no second order.
    const once = rapidfyJs.idempotency(redis ? { store: rapidfyJs.redisIdempotency(redis) } : {});

    router.post('/checkout', {
        summary: 'Order everything in the cart',
        description: 'Keeps the products for 30 minutes. There is one payment, and an order for each shop. Send the buyer to payUrl. If it is null, the payment service did not answer: try /payments/{id}/start.',
        schema: {
            body: {
                expectedTotal: 'required|integer|min:1',
                recipient: 'required|string|max:200',
                phone: ['required', 'string', 'regex:/^[0-9+() -]{6,30}$/'],
                address: 'required|string|max:1000',
            },
        },
        responses: { 201: 'The payment', 409: 'Something in the cart is sold out, or costs something else now' },
    }, buyer, limit('checkout', 20, { key: (req) => req.user.sub }), once, async (req, res) => {
        const payment = await payments.find(await store.checkout(req.user.sub, req.valid.body));
        // The orders are there already, so a payment service that does not answer is no reason to fail.
        res.status(201).json({ data: showPayment(await paymentService.start(payment).catch(() => payment)) });
    });

    router.get('/orders', { summary: 'List my orders', schema: { query } }, buyer, (req, res) => sendList(req, res, store.ofBuyer(req.user.sub)));

    router.get('/orders/:id', { summary: 'Show one of my orders', schema: { params }, responses: notFound }, buyer, async (req, res) => {
        res.json({ data: found(await store.find(store.ofBuyer(req.user.sub), req.valid.params.id)) });
    });

    router.post('/orders/:id/received', {
        summary: 'Say that an order has arrived',
        schema: { params },
        responses: { ...notFound, 409: 'It was not sent' },
    }, buyer, async (req, res) => {
        res.json({ data: found(await store.complete(req.user.sub, req.valid.params.id, tell)) });
    });

    // For those who run the marketplace. They change orders at /shops/{shopId}/orders, like the team of the shop.
    router.get('/admin/orders', { summary: 'List the orders of all shops', schema: { query } }, access.app('orders'), (req, res) => sendList(req, res, store.everyone));

    return router;
}

/** For the team of a shop: only its own orders, also if the buyer has ordered from others at the same time. */
function shopOrderRoutes({ shop, payments: paymentService, emails, tell }) {
    const router = rapidfyJs.Router({ prefix: '/shops/:shopId/orders', tags: ['Orders of a shop'] });
    router.use(shop('orders'));

    router.get('/', { summary: 'List the orders of the shop', schema: { query } }, (req, res) => sendList(req, res, store.ofShop(req.shop.id)));

    router.get('/:id', { summary: 'Show an order of the shop', schema: { params }, responses: notFound }, async (req, res) => {
        res.json({ data: found(await store.find(store.ofShop(req.shop.id), req.valid.params.id)) });
    });

    router.post('/:id/ship', {
        summary: 'Say that an order was sent',
        schema: { params, body: { trackingNumber: 'required|string|max:100' } },
        responses: { ...notFound, 409: 'It is not paid, or not open any more' },
    }, async (req, res) => {
        const order = found(await store.ship(req, req.shop.id, req.valid.params.id, req.valid.body, tell));
        await emails.shipped.add({ orderIds: [order.id] });
        res.json({ data: order });
    });

    router.post('/:id/cancel', {
        summary: 'Cancel an order that was not sent',
        description: 'The buyer gets the money for this order back. Other orders of the same payment stay.',
        schema: { params, body: { reason: 'required|string|max:500' } },
        responses: { ...notFound, 409: 'It is not paid, or was sent already' },
    }, async (req, res) => {
        const cancelledBy = req.isMarketplace ? 'marketplace' : 'shop';
        const order = found(await store.cancelPaid(req, req.shop.id, req.valid.params.id, { ...req.valid.body, cancelledBy }, tell));
        await paymentService.sendRefunds();
        await emails.cancelled.add({ orderIds: [order.id] });
        res.json({ data: order });
    });

    return router;
}

function found(order) {
    if (!order) throw new rapidfyJs.HttpError(404, 'Order not found');
    return order;
}

module.exports = { orderRoutes, shopOrderRoutes };
