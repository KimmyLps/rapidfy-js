'use strict';

const rapidfyJs = require('rapidfy-js');
const { requirePermission } = require('../../access');
const audit = require('../audit-log/audit-log.store');
const store = require('./shops.store');

const query = { page: 'integer|between:1,10000', limit: 'integer|between:1,100' };
const params = { shopId: 'required|uuid' };
const notFound = { 404: 'There is no such shop' };

/**
 * A shop is an organization, so people create one at POST /api/organizations, and invite their team there. These routes have
 * what only a shop needs.
 */
function shopRoutes({ access, shop }) {
    const router = rapidfyJs.Router({ tags: ['Shops'] });

    router.get('/shops', { summary: 'List the open shops', schema: { query } }, async (req, res) => {
        const { page = 1, limit = 20 } = req.valid.query;
        const { rows, total } = await store.listOpen({ page, limit });
        res.json({ data: rows, page, limit, total });
    });

    router.get('/shops/:shopId', { summary: 'Show an open shop', schema: { params }, responses: notFound }, async (req, res) => {
        res.json({ data: found(await store.findOpen(req.valid.params.shopId)) });
    });

    router.get('/shops/:shopId/settings', {
        summary: 'Show the settings of a shop, for its team',
        description: 'With what you may do there, or null if you run the marketplace and may do everything.',
        responses: notFound,
    }, shop('shop'), async (req, res) => {
        res.json({ data: { ...req.shop, permissions: req.permissions ?? null } });
    });

    router.patch('/shops/:shopId/settings', {
        summary: 'Open or close a shop, or describe it',
        description: 'A new shop is closed. Nobody sees its products until it opens.',
        schema: { body: { description: 'string|max:2000', isOpen: 'boolean' } },
        responses: notFound,
    }, shop('shop'), async (req, res) => {
        const { description, isOpen } = req.valid.body;
        const data = await audit.record(req, 'shop.changed', (tx) => store.update(req.shop.id, { description, isOpen }, tx), () => ({ details: { description, isOpen } }));
        res.json({ data: { ...req.shop, ...data } });
    });

    // Runs before the route that deletes an organization, because people have paid for these orders.
    router.delete('/organizations/:organizationId', { hidden: true }, access.organization(), requirePermission('organization:delete'), async (req, res, next) => {
        if (await store.hasOpenOrders(req.owner.id)) throw new rapidfyJs.HttpError(409, 'Send or cancel the open orders first');
        return next();
    });

    // For those who run the marketplace.
    router.get('/admin/shops', { summary: 'List all shops', schema: { query } }, access.app(), async (req, res) => {
        const { page = 1, limit = 20 } = req.valid.query;
        const { rows, total } = await store.listAll({ page, limit });
        res.json({ data: rows, page, limit, total });
    });

    router.post('/admin/shops/:shopId/suspend', {
        summary: 'Hide a shop and its products',
        description: 'Its team can still send the orders it has. The reason is in the audit log of the shop.',
        schema: { params, body: { reason: 'required|string|max:500' } },
        responses: { 204: 'Hidden', 404: 'There is no such shop, or it is suspended already' },
    }, access.app(), async (req, res) => {
        const { shopId } = req.valid.params;
        const { reason } = req.valid.body;
        found(await audit.record(inLogOf(shopId, req), 'shop.suspended', (tx) => store.suspend(shopId, reason, tx), () => ({ details: { reason } })));
        res.sendStatus(204);
    });

    router.post('/admin/shops/:shopId/resume', {
        summary: 'Show a suspended shop again',
        schema: { params },
        responses: { 204: 'Visible, if the team has opened it', 404: 'There is no such shop, or it is not suspended' },
    }, access.app(), async (req, res) => {
        const { shopId } = req.valid.params;
        found(await audit.record(inLogOf(shopId, req), 'shop.resumed', (tx) => store.resume(shopId, tx)));
        res.sendStatus(204);
    });

    return router;
}

/** So that the team sees what the marketplace has done. */
const inLogOf = (shopId, req) => ({ owner: { type: 'organization', id: shopId }, actor: req.actor });

function found(shop) {
    if (!shop) throw new rapidfyJs.HttpError(404, 'Shop not found');
    return shop;
}

module.exports = { shopRoutes };
