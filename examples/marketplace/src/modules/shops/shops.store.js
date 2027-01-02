'use strict';

const { sql, table } = require('rapidfy-js');

const openShops = table('open_shops', { camelCase: true, columns: ['id', 'name', 'description', 'createdAt'] });
const shops = table('shops', { camelCase: true, columns: ['id', 'description', 'isOpen', 'suspendedAt', 'suspendedReason'] });

/** For visitors. Returns { rows, total, page, limit }. */
const listOpen = ({ page, limit }) => openShops.paginate({ orderBy: { name: 'asc', id: 'asc' }, page, limit });

const findOpen = (id) => openShops.first({ id });

const selectAll = sql`
    SELECT shops.id, organizations.name, description, is_open AS "isOpen", suspended_at AS "suspendedAt", suspended_reason AS "suspendedReason",
        deleted_at AS "deletedAt", created_at AS "createdAt"
    FROM shops JOIN organizations ON organizations.id = shops.id`;

/** For the team and the marketplace: whether it is open or not. */
async function find(id) {
    const [shop] = await sql`${selectAll} WHERE shops.id = ${id}`;
    return shop;
}

/** For the marketplace. */
async function listAll({ page, limit }) {
    const rows = await sql`${selectAll} ORDER BY created_at DESC, shops.id LIMIT ${limit} OFFSET ${(page - 1) * limit}`;
    return { rows, total: await shops.count() };
}

const update = (id, { description, isOpen }, tx) => tx.table(shops).updateOne({ id }, { description, isOpen });

const suspend = (id, reason, tx) => tx.table(shops).updateOne({ id, suspendedAt: null }, { suspendedAt: sql`now()`, suspendedReason: reason });

const resume = (id, tx) => tx.table(shops).updateOne([{ id }, sql`suspended_at IS NOT NULL`], { suspendedAt: null, suspendedReason: null });

/** Whether there are orders that somebody waits for. */
const hasOpenOrders = async (id) => (await sql`SELECT 1 FROM orders WHERE shop_id = ${id} AND status IN ('awaiting_payment', 'paid') LIMIT 1`).length > 0;

module.exports = { listOpen, findOpen, find, listAll, update, suspend, resume, hasOpenOrders };
