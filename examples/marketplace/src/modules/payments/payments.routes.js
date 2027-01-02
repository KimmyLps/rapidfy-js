'use strict';

const rapidfyJs = require('rapidfy-js');
const store = require('./payments.store');

const params = { id: 'required|uuid' };
const notFound = { 404: 'There is no such payment of yours' };

function paymentRoutes({ access, payments, config }) {
    const router = rapidfyJs.Router({ prefix: '/payments', tags: ['Payments'] });

    router.post('/webhook', {
        summary: 'For the payment service: a charge has changed',
        description: 'With a signature as on https://www.standardwebhooks.com. What the browser of the buyer says about a payment is never believed.',
        responses: { 204: 'Understood', 401: 'The signature is wrong' },
    }, rapidfyJs.receiveWebhook({ secret: config.payments.webhookSecret }), async (req, res) => {
        const { type, data } = req.body;
        if (type === 'charge.paid') await payments.settle(data, req.webhook.id);
        res.sendStatus(204);
    });

    const buyer = rapidfyJs.Router();
    buyer.use(access.user());

    buyer.get('/:id', { summary: 'Show one of my payments', schema: { params }, responses: notFound }, async (req, res) => {
        res.json({ data: show(found(await store.findOfBuyer(req.user.sub, req.valid.params.id))) });
    });

    buyer.post('/:id/start', {
        summary: 'Get the address to pay at',
        description: 'The checkout has sent it already, unless the payment service did not answer.',
        schema: { params },
        responses: { ...notFound, 409: 'It is paid or cancelled' },
    }, async (req, res) => {
        res.json({ data: show(await payments.start(pending(await store.findOfBuyer(req.user.sub, req.valid.params.id)))) });
    });

    buyer.post('/:id/cancel', {
        summary: 'Cancel a payment with all its orders',
        description: 'Only before it is paid.',
        schema: { params },
        responses: { 204: 'Cancelled', ...notFound, 409: 'It is paid or cancelled' },
    }, async (req, res) => {
        if (!await payments.cancel(pending(await store.findOfBuyer(req.user.sub, req.valid.params.id)), 'buyer')) throw new rapidfyJs.HttpError(409, 'This payment is not open any more');
        res.sendStatus(204);
    });

    router.use(buyer);
    return router;
}

function found(payment) {
    if (!payment) throw new rapidfyJs.HttpError(404, 'Payment not found');
    return payment;
}

function pending(payment) {
    if (found(payment).status !== 'pending') throw new rapidfyJs.HttpError(409, `This payment is ${payment.status}`);
    return payment;
}

const show = ({ chargeId, ...payment }) => ({ ...payment, payUrl: payment.status === 'pending' ? payment.payUrl : null });

module.exports = { paymentRoutes, show };
