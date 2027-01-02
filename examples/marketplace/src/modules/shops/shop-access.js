'use strict';

const { HttpError } = require('rapidfy-js');
const { requireAdmin } = require('../accounts/require-admin');
const organizations = require('../organizations/organizations.store');
const shops = require('./shops.store');

/**
 * For routes below /shops/:shopId, as shop('products'). It lets in
 *   the team of this shop, each with what their role allows
 *   API keys of this shop, each with its scopes
 *   those who run the marketplace (ADMIN_EMAILS), who may do everything in every shop, also in one that was deleted
 * and nobody else. Every query of these routes has the id of the shop, so the team of one shop never reaches another.
 */
const createShopAccess = ({ access, config }) => (name) => access.custom(name, async (req) => {
    const { error, validated } = req.validate('params', { shopId: 'required|uuid' });
    const id = error ? undefined : validated.shopId.toLowerCase();
    req.shop = id && await shops.find(id);
    // The same answer, whether it exists or not.
    if (!req.shop) throw new HttpError(404, 'Shop not found');
    const owner = { type: 'organization', id };
    if (req.actor.type === 'api_key') {
        if (req.shop.deletedAt) throw new HttpError(404, 'Shop not found');
        return owner; // access.custom() refuses the keys of others.
    }
    const member = await organizations.findOfMember(id, req.user.sub);
    if (member) {
        req.permissions = member.permissions;
        return owner;
    }
    await requireAdmin(config)(req, null, () => {}).catch((err) => { throw err.status === 403 ? new HttpError(404, 'Shop not found') : err; });
    req.isMarketplace = true;
    return owner;
});

module.exports = { createShopAccess };
