'use strict';

const { HttpError, sql, table } = require('rapidfy-js');
const { limitsOf } = require('../../limits');

const products = table('products', {
    camelCase: true,
    columns: ['id', 'shopId', 'name', 'description', 'price', 'stock', 'isListed', 'imageKey', 'imageType', 'createdBy', 'createdAt', 'updatedAt'],
});

// ----------------------------------------------------
// For visitors: only what is listed, in shops that are open
// ----------------------------------------------------

const selectVisible = sql`
    SELECT products.id, shop_id AS "shopId", open_shops.name AS "shopName", products.name, products.description, price, stock, image_key AS "imageKey", image_type AS "imageType"
    FROM products JOIN open_shops ON open_shops.id = shop_id
    WHERE is_listed`;

/** Returns { rows, total }. */
async function listVisible({ search, shopId, page, limit }) {
    const filters = [sql`is_listed`];
    if (shopId) filters.push(sql`shop_id = ${shopId}`);
    if (search) filters.push(sql`products.name ILIKE ${`%${search.replace(/[\\%_]/g, '\\$&')}%`}`);
    const where = sql.join(filters, ' AND ');
    const rows = await sql`${selectVisible} AND ${where} ORDER BY products.created_at DESC, products.id LIMIT ${limit} OFFSET ${(page - 1) * limit}`;
    const [{ total }] = await sql`SELECT count(*)::int AS total FROM products JOIN open_shops ON open_shops.id = shop_id WHERE ${where}`;
    return { rows, total };
}

async function findVisible(id) {
    const [product] = await sql`${selectVisible} AND products.id = ${id}`;
    return product;
}

// ----------------------------------------------------
// For the team of a shop. Every query has the shop, and none asks who has created the product.
// ----------------------------------------------------

/** Returns { rows, total, page, limit }. */
const list = (shopId, { page, limit }) => products.paginate({ where: { shopId }, orderBy: { createdAt: 'desc', id: 'asc' }, page, limit });

const find = (shopId, id) => products.first({ shopId, id });

async function create(shopId, { name, description, price, stock, isListed, createdBy }, tx) {
    const limits = await limitsOf({ type: 'organization', id: shopId });
    if (await tx.table(products).count({ shopId }) >= limits.products) throw new HttpError(409, `A shop can have ${limits.products} products`);
    return tx.table(products).insert({ shopId, name, description, price, stock, isListed, createdBy });
}

/** Changes only the fields that are in values. */
const update = (shopId, id, { name, description, price, isListed }, tx) => tx.table(products).updateOne({ shopId, id }, {
    name, description, price, isListed, updatedAt: sql`now()`,
});

/**
 * Adds to the stock, or takes from it. It is never set to a number, because somebody may buy one between the moment when a
 * person counts and the moment when they save. Returns nothing if there is no such product, or less than that in stock.
 */
const changeStock = (shopId, id, change, tx) => tx.table(products).updateOne([{ shopId, id }, sql`stock + ${change}::int >= 0`], {
    stock: sql`stock + ${change}::int`, updatedAt: sql`now()`,
});

/** A trigger sees to it that the old picture leaves the storage. */
const setImage = (shopId, id, { key, type }, tx) => tx.table(products).updateOne({ shopId, id }, { imageKey: key, imageType: type, updatedAt: sql`now()` });

/** Returns the product that was deleted, or nothing. Orders keep its name and price. */
async function remove(shopId, id, tx) {
    const [product] = await tx.sql`DELETE FROM products WHERE shop_id = ${shopId} AND id = ${id} RETURNING id, name`;
    return product;
}

module.exports = { listVisible, findVisible, list, find, create, update, changeStock, setImage, remove };
