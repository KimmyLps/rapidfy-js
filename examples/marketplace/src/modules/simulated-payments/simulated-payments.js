'use strict';

const { createHash, randomBytes, timingSafeEqual } = require('crypto');
const rapidfyJs = require('rapidfy-js');

const { sql, transaction } = rapidfyJs;

/**
 * A payment service for development and tests. It behaves like a real one: the marketplace creates charges with a secret key,
 * the buyer pays on a page of the service, and the service tells the marketplace with a signed webhook, which it repeats until
 * it arrives. The marketplace talks to it over HTTP only, so that a real service can take its place.
 *
 * No money moves: whoever opens the page can "pay". So src/config.js turns it off in production.
 */
function simulatedPaymentRoutes({ jobs, config }) {
    const { key, webhookSecret } = config.payments;
    const router = rapidfyJs.Router({ prefix: '/simulated-payments' });
    const sender = rapidfyJs.webhooks({ secret: config.webhookSecret, allowLocal: true });

    const sendWebhook = jobs.define('simulated-payment-webhook', { attempts: 15, backoff: '2s', concurrency: 20 }, async ({ url, body }, { id, signal }) => {
        await sender.send({ url, id, secret: webhookSecret, body, signal });
    });
    const tell = (type, charge) => sendWebhook.add({ url: charge.webhookUrl, body: { type, timestamp: new Date().toISOString(), data: show(charge) } });

    const show = ({ id, reference, amount, currency, status }) => ({ id, reference, amount, currency, status, payUrl: `${config.appUrl}/pay.html#${id}` });
    const select = sql`SELECT id, reference, amount, currency, description, status, return_url AS "returnUrl", webhook_url AS "webhookUrl" FROM simulated_charges`;
    const find = async (id, run = sql) => found((await run`${select} WHERE id = ${id}`)[0]);

    /** Only one of "paid" and "cancelled" can happen. Returns the charge, and whether it has changed now. */
    async function finish(id, status) {
        const { count } = await sql`UPDATE simulated_charges SET status = ${status} WHERE id = ${id} AND status = 'pending'`;
        return { charge: await find(id), hasChanged: count > 0 };
    }

    // For the marketplace, with its key.
    const requireKey = (req, res, next) => {
        const hash = (text) => createHash('sha256').update(text).digest();
        if (!timingSafeEqual(hash(req.get('authorization') || ''), hash(`Bearer ${key}`))) throw new rapidfyJs.HttpError(401, 'Wrong key');
        return next();
    };

    router.post('/charges', {
        hidden: true,
        schema: {
            body: {
                reference: 'required|string|max:100', amount: 'required|integer|between:1,2000000000', currency: 'required|in:THB',
                description: 'required|string|max:200', returnUrl: 'required|url', webhookUrl: 'required|url',
            },
        },
    }, requireKey, async (req, res) => {
        const { reference, amount, currency, description, returnUrl, webhookUrl } = req.valid.body;
        await sql`
            INSERT INTO simulated_charges (id, reference, amount, currency, description, return_url, webhook_url)
            VALUES (${`charge_${randomBytes(16).toString('hex')}`}, ${reference}, ${amount}, ${currency}, ${description}, ${returnUrl}, ${webhookUrl})
            ON CONFLICT (reference) DO NOTHING`;
        const [charge] = await sql`${select} WHERE reference = ${reference}`;
        if (charge.amount !== amount) throw new rapidfyJs.HttpError(409, 'This reference has another amount');
        res.status(201).json({ data: show(charge) });
    });

    router.get('/charges/:id', { hidden: true }, requireKey, async (req, res) => {
        res.json({ data: show(await find(req.params.id)) });
    });

    router.post('/charges/:id/cancel', { hidden: true }, requireKey, async (req, res) => {
        res.json({ data: show((await finish(req.params.id, 'cancelled')).charge) });
    });

    router.post('/charges/:id/refunds', {
        hidden: true,
        schema: { body: { id: 'required|string|max:100', amount: 'required|integer|min:1' } },
    }, requireKey, async (req, res) => {
        const { id: refundId, amount } = req.valid.body;
        const data = await transaction(async (client, tx) => {
            await tx.sql`SELECT 1 FROM simulated_charges WHERE id = ${req.params.id} FOR UPDATE`;
            const charge = await find(req.params.id, tx.sql);
            if (charge.status !== 'paid') throw new rapidfyJs.HttpError(409, 'This charge is not paid');
            await tx.sql`INSERT INTO simulated_refunds (id, charge_id, amount) VALUES (${refundId}, ${charge.id}, ${amount}) ON CONFLICT DO NOTHING`;
            const [{ refunded }] = await tx.sql`SELECT sum(amount)::float8 AS refunded FROM simulated_refunds WHERE charge_id = ${charge.id}`;
            if (refunded > charge.amount) throw new rapidfyJs.HttpError(409, 'That is more than was paid');
            return { ...show(charge), refunded };
        });
        res.json({ data });
    });

    // For the page where the buyer pays, public/pay.html. The id is a secret that only the buyer has.
    router.get('/pages/:id', { hidden: true }, async (req, res) => {
        const { amount, currency, description, status, returnUrl } = await find(req.params.id);
        res.json({ data: { amount, currency, description, status, returnUrl } });
    });

    router.post('/pages/:id', { hidden: true, schema: { body: { answer: 'required|in:pay,refuse' } } }, async (req, res) => {
        if (req.valid.body.answer === 'refuse') {
            const refused = await find(req.params.id);
            await tell('charge.failed', refused); // The buyer can try again.
            throw new rapidfyJs.HttpError(402, 'The bank has refused the payment. Try again, or go back to the shop.');
        }
        const { charge, hasChanged } = await finish(req.params.id, 'paid');
        if (hasChanged) await tell('charge.paid', charge);
        if (charge.status !== 'paid') throw new rapidfyJs.HttpError(409, 'This payment was cancelled');
        res.json({ data: { status: charge.status, returnUrl: charge.returnUrl } });
    });

    return router;
}

function found(charge) {
    if (!charge) throw new rapidfyJs.HttpError(404, 'Charge not found');
    return charge;
}

module.exports = { simulatedPaymentRoutes };
