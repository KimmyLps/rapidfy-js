'use strict';

const { sql, table } = require('rapidfy-js');

const cart = table('cart_items', { camelCase: true });

/** Prices and stock are those of this moment: the cart keeps nothing but the quantity. `isAvailable` is false for what left the marketplace. */
const list = (userId) => sql`
    SELECT products.id AS "productId", products.name, price, stock, image_key AS "imageKey", quantity, shop_id AS "shopId", organizations.name AS "shopName",
        (is_listed AND open_shops.id IS NOT NULL) AS "isAvailable"
    FROM cart_items JOIN products ON products.id = product_id JOIN organizations ON organizations.id = shop_id LEFT JOIN open_shops ON open_shops.id = shop_id
    WHERE user_id = ${userId} ORDER BY organizations.name, shop_id, cart_items.created_at, products.id`;

const count = (userId, otherThan) => cart.count([{ userId }, sql`product_id <> ${otherThan}`]);

/** Returns false if nobody can buy this product. */
async function put(userId, productId, quantity) {
    const { count: changed } = await sql`
        INSERT INTO cart_items (user_id, product_id, quantity)
        SELECT ${userId}, products.id, ${quantity}::int FROM products JOIN open_shops ON open_shops.id = shop_id WHERE products.id = ${productId} AND is_listed
        ON CONFLICT (user_id, product_id) DO UPDATE SET quantity = EXCLUDED.quantity`;
    return changed > 0;
}

const remove = (userId, productId) => cart.delete({ userId, productId });

module.exports = { list, count, put, remove };
