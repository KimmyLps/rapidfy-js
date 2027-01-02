'use strict';

const rapidfyJs = require('rapidfy-js');
const { EVENTS } = require('./webhooks.sender');
const store = require('./webhooks.store');

const MAX_WEBHOOKS = 10;

const params = { id: 'required|uuid' };
const deliveryParams = { ...params, deliveryId: 'required|uuid' };
const eachEvent = ['required', `in:${EVENTS.join(',')}`];

/**
 * Addresses that hear about events. They belong to the user, unless the options say something else, such as a shop with several admins:
 *   webhookRoutes({ auth, limit, webhooks, prefix: '/shops/:shopId/webhooks', guards: [requireMember], ownerOf: (req) => ({ shopId: req.shop.id }) })
 */
function webhookRoutes({ auth, limit, webhooks, prefix = '/webhooks', guards = [], ownerOf = (req) => ({ userId: req.user.sub }) }) {
    const router = rapidfyJs.Router({ prefix, tags: ['Webhooks'] });
    router.use(auth.requireLogin, ...guards);
    // Nobody can use this server to flood another one.
    const limitSending = limit('webhook-test', 20, { key: (req) => req.user.sub });

    const findOwn = async (req) => found(await store.find(ownerOf(req), req.valid.params.id));

    function checkUrl(url) {
        const problem = url !== undefined && webhooks.checkUrl(url);
        if (problem) throw new rapidfyJs.HttpError(400, 'Validation failed', { details: { url: [`${problem}.`] } });
    }

    router.get('/', { summary: 'List the webhooks' }, async (req, res) => {
        res.json({ data: (await store.list(ownerOf(req))).map(show) });
    });

    router.post('/', {
        summary: 'Add a webhook',
        description: 'The receiver checks the signature of each request with the secret, which only this answer shows.',
        schema: { body: { url: 'required|url|max:2000', events: `required|array|max:${EVENTS.length}`, 'events.*': eachEvent } },
        responses: { 201: 'The new webhook with its secret', 409: 'There are too many webhooks' },
    }, async (req, res) => {
        const { url, events } = req.valid.body;
        checkUrl(url);
        const owner = ownerOf(req);
        if (await store.count(owner) >= MAX_WEBHOOKS) throw new rapidfyJs.HttpError(409, `There can be ${MAX_WEBHOOKS} webhooks. Delete one first.`);
        const webhook = await store.create(owner, { url, events: [...new Set(events)] });
        res.set('Cache-Control', 'no-store').status(201).json({ data: { ...show(webhook), secret: webhooks.secretOf(webhook) } });
    });

    router.get('/:id', { summary: 'Show a webhook', schema: { params }, responses: { 404: 'There is no such webhook' } }, async (req, res) => {
        res.json({ data: show(await findOwn(req)) });
    });

    router.patch('/:id', {
        summary: 'Change a webhook, or turn it off and on',
        description: 'What was waiting when it was turned off is sent when it is on again.',
        schema: { params, body: { url: 'filled|url|max:2000', events: `filled|array|max:${EVENTS.length}`, 'events.*': eachEvent, isActive: 'filled|boolean' } },
        responses: { 404: 'There is no such webhook' },
    }, async (req, res) => {
        const { url, events, isActive } = req.valid.body;
        checkUrl(url);
        res.json({ data: show(found(await store.update(ownerOf(req), req.valid.params.id, { url, events: events && [...new Set(events)], isActive }))) });
    });

    router.delete('/:id', {
        summary: 'Delete a webhook and its deliveries',
        schema: { params },
        responses: { 204: 'Deleted', 404: 'There is no such webhook' },
    }, async (req, res) => {
        found(await store.remove(ownerOf(req), req.valid.params.id));
        res.sendStatus(204);
    });

    router.post('/:id/secret', {
        summary: 'Replace the secret',
        description: 'The old one is not used any more. What the receiver refuses until it has the new one is sent again later.',
        schema: { params },
        responses: { 200: 'The webhook with its new secret', 404: 'There is no such webhook' },
    }, async (req, res) => {
        const webhook = found(await store.renewSecret(ownerOf(req), req.valid.params.id));
        res.set('Cache-Control', 'no-store').json({ data: { ...show(webhook), secret: webhooks.secretOf(webhook) } });
    });

    router.post('/:id/test', {
        summary: 'Send a test',
        schema: { params },
        responses: { 202: 'The delivery, which is sent in the background', 404: 'There is no such webhook', 409: 'The webhook is off' },
    }, limitSending, async (req, res) => {
        const { id } = active(await findOwn(req));
        res.status(202).json({ data: await webhooks.sendTest(id) });
    });

    router.get('/:id/deliveries', {
        summary: 'List what was sent, for 30 days',
        schema: { params, query: { page: 'integer|between:1,10000', limit: 'integer|between:1,100' } },
        responses: { 404: 'There is no such webhook' },
    }, async (req, res) => {
        const { id } = await findOwn(req);
        const { page = 1, limit: perPage = 20 } = req.valid.query;
        const { rows, total } = await store.listDeliveries(id, { page, limit: perPage });
        res.json({ data: rows, page, limit: perPage, total });
    });

    router.get('/:id/deliveries/:deliveryId', {
        summary: 'Show a delivery with its content',
        schema: { params: deliveryParams },
        responses: { 404: 'There is no such delivery' },
    }, async (req, res) => {
        const { id } = await findOwn(req);
        res.json({ data: found(await store.findDelivery(id, req.valid.params.deliveryId), 'Delivery') });
    });

    router.post('/:id/deliveries/:deliveryId/repeat', {
        summary: 'Send a delivery again',
        schema: { params: deliveryParams },
        responses: { 202: 'The delivery, which is sent in the background', 404: 'There is no such delivery', 409: 'The webhook is off' },
    }, limitSending, async (req, res) => {
        const { id } = active(await findOwn(req));
        res.status(202).json({ data: found(await webhooks.repeat(id, req.valid.params.deliveryId), 'Delivery') });
    });

    return router;
}

function found(entry, name = 'Webhook') {
    if (!entry) throw new rapidfyJs.HttpError(404, `${name} not found`);
    return entry;
}

function active(webhook) {
    if (webhook.disabledAt) throw new rapidfyJs.HttpError(409, 'This webhook is off. Turn it on first.');
    return webhook;
}

const show = ({ id, url, events, disabledAt, lastSuccessAt, createdAt }) => ({ id, url, events, isActive: !disabledAt, lastSuccessAt, createdAt });

module.exports = { webhookRoutes };
