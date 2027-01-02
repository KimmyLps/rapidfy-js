'use strict';

const rapidfyJs = require('rapidfy-js');
const audit = require('../audit-log/audit-log.store');
const store = require('./products.store');

const params = { id: 'required|uuid' };
const paging = { page: 'integer|between:1,10000', limit: 'integer|between:1,100' };
const price = 'integer|between:1,100000000';
const notFound = { 404: 'There is no such product' };

/** What everybody sees. */
function publicProductRoutes({ storage }) {
    const router = rapidfyJs.Router({ prefix: '/products', tags: ['Products'] });

    router.get('/', {
        summary: 'Find products of all open shops',
        schema: { query: { ...paging, search: 'string|max:100', shopId: 'uuid' } },
    }, async (req, res) => {
        const { page = 1, limit = 20, search, shopId } = req.valid.query;
        const { rows, total } = await store.listVisible({ search, shopId, page, limit });
        res.json({ data: rows.map(show), page, limit, total });
    });

    router.get('/:id', { summary: 'Show a product', schema: { params }, responses: notFound }, async (req, res) => {
        res.json({ data: show(found(await store.findVisible(req.valid.params.id))) });
    });

    router.get('/:id/image', {
        summary: 'Show the picture of a product',
        schema: { params },
        responses: { 200: 'The picture', 404: 'There is no picture' },
    }, async (req, res) => {
        await sendImage(res, found(await store.findVisible(req.valid.params.id)), storage, 'public, max-age=86400'); // A new picture has another address, see show().
    });

    return router;
}

/** For the team of a shop: everybody whose role has products:write changes every product, whoever has created it. */
function shopProductRoutes({ shop, storage, webhooks }) {
    const router = rapidfyJs.Router({ prefix: '/shops/:shopId/products', tags: ['Products of a shop'] });
    router.use(shop('products'));
    router.use(rapidfyJs.formData({ maxFileSize: '5mb', autoCleanup: true }));

    /** Changes a product, notes who did it and tells the webhooks of the shop: everything, or nothing. */
    const change = async (req, action, work, details = {}) => {
        const { id } = req.valid.params;
        return show(found(await audit.record(req, `product.${action}`, async (tx) => {
            const product = await work(tx, id);
            if (product) await webhooks.emit(req.owner, 'product.updated', show(product), { tx });
            return product;
        }, () => ({ targetId: id, details }))));
    };

    router.get('/', { summary: 'List all products of the shop, also hidden ones', schema: { query: paging } }, async (req, res) => {
        const { page = 1, limit = 20 } = req.valid.query;
        const { rows, total } = await store.list(req.shop.id, { page, limit });
        res.json({ data: rows.map((product) => showInShop(product)), page, limit, total });
    });

    router.post('/', {
        summary: 'Add a product',
        description: 'The price is in satang: 100 is 1 baht.',
        schema: { body: { name: 'required|string|max:200', description: 'string|max:5000', price: `required|${price}`, stock: 'integer|between:0,1000000', isListed: 'boolean' } },
        responses: { 201: 'The new product', 409: 'The shop has too many' },
    }, async (req, res) => {
        const product = await audit.record(req, 'product.created', async (tx) => {
            const created = await store.create(req.shop.id, { ...req.valid.body, createdBy: req.user?.sub }, tx);
            await webhooks.emit(req.owner, 'product.created', show(created), { tx });
            return created;
        }, ({ id, name }) => ({ targetId: id, details: { name } }));
        res.status(201).json({ data: showInShop(product) });
    });

    router.get('/:id/image', { summary: 'Show the picture, also of a hidden product', schema: { params }, responses: notFound }, async (req, res) => {
        await sendImage(res, found(await store.find(req.shop.id, req.valid.params.id)), storage, 'private, max-age=86400');
    });

    router.patch('/:id', {
        summary: 'Change a product',
        schema: { params, body: { name: 'filled|string|max:200', description: 'string|max:5000', price: `filled|${price}`, isListed: 'boolean' } },
        responses: notFound,
    }, async (req, res) => {
        const { name, description, price: newPrice, isListed } = req.valid.body;
        const values = { name, description, price: newPrice, isListed };
        res.json({ data: await change(req, 'updated', (tx, id) => store.update(req.shop.id, id, values, tx), values) });
    });

    router.post('/:id/stock', {
        summary: 'Add to the stock, or take from it',
        description: 'With change: 5 or change: -2. It cannot be set to a number, because somebody may be buying one right now.',
        schema: { params, body: { change: 'required|integer|between:-1000000,1000000' } },
        responses: { ...notFound, 409: 'There is less in stock' },
    }, async (req, res) => {
        const { change: by } = req.valid.body;
        const product = found(await store.find(req.shop.id, req.valid.params.id));
        if (product.stock + by > 2_000_000_000) throw new rapidfyJs.HttpError(409, 'That is too much');
        const data = await change(req, 'stock_changed', async (tx, id) => {
            const changed = await store.changeStock(req.shop.id, id, by, tx);
            if (!changed) throw new rapidfyJs.HttpError(409, 'There is less than that in stock');
            return changed;
        }, { change: by });
        res.json({ data });
    });

    router.put('/:id/image', {
        summary: 'Set or replace the picture',
        schema: { params, body: { image: 'required|file|mimes:image/png,image/jpeg,image/webp' } },
        responses: notFound,
    }, async (req, res) => {
        const { image } = req.valid.body;
        if (Array.isArray(image)) throw new rapidfyJs.HttpError(400, 'Send one picture');
        found(await store.find(req.shop.id, req.valid.params.id));
        const saved = await storage.save(image);
        try {
            res.json({ data: await change(req, 'image_changed', (tx, id) => store.setImage(req.shop.id, id, saved, tx)) });
        } catch (err) {
            await storage.remove(saved.key); // Nobody would know about it.
            throw err;
        }
    });

    router.delete('/:id', {
        summary: 'Delete a product',
        description: 'Orders keep its name and price.',
        schema: { params },
        responses: { 204: 'Deleted', ...notFound },
    }, async (req, res) => {
        const { id } = req.valid.params;
        found(await audit.record(req, 'product.deleted', async (tx) => {
            const product = await store.remove(req.shop.id, id, tx);
            if (product) await webhooks.emit(req.owner, 'product.deleted', { id }, { tx });
            return product;
        }, ({ name }) => ({ targetId: id, details: { name } })));
        res.sendStatus(204);
    });

    return router;
}

async function sendImage(res, { imageKey, imageType }, storage, caching) {
    if (!imageKey) throw new rapidfyJs.HttpError(404, 'This product has no picture');
    res.set('Cache-Control', caching);
    await storage.send(res, imageKey, { type: imageType, inline: true });
}

function found(product) {
    if (!product) throw new rapidfyJs.HttpError(404, 'Product not found');
    return product;
}

/** The address of the picture changes with the picture, so browsers never show an old one. */
const imageUrl = ({ id, imageKey }) => imageKey && `/api/products/${id}/image?v=${imageKey.slice(0, 8)}`;

/** What clients see: without the key in the storage. */
const show = ({ imageKey, imageType, ...product }) => ({ ...product, imageUrl: imageUrl({ id: product.id, imageKey }) });

/** Pictures in a closed shop are only for its team. */
const showInShop = (product) => ({ ...show(product), teamImageUrl: product.imageKey && `/api/shops/${product.shopId}/products/${product.id}/image?v=${product.imageKey.slice(0, 8)}` });

module.exports = { publicProductRoutes, shopProductRoutes, imageUrl };
