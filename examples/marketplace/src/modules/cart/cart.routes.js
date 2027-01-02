'use strict';

const rapidfyJs = require('rapidfy-js');
const { imageUrl } = require('../products/products.routes');
const store = require('./cart.store');

const MAX_PRODUCTS = 50;
const params = { productId: 'required|uuid' };

/** The cart of the user who is logged in, with products of any shops. It reserves nothing: that happens at the checkout. */
function cartRoutes({ access }) {
    const router = rapidfyJs.Router({ prefix: '/cart', tags: ['Cart'] });
    router.use(access.user());

    router.get('/', {
        summary: 'Show the cart',
        description: 'The total counts what can be bought right now. Send it to the checkout as expectedTotal.',
    }, async (req, res) => {
        const items = await store.list(req.user.sub);
        const total = items.filter((item) => item.isAvailable).reduce((sum, { price, quantity }) => sum + price * quantity, 0);
        res.json({ data: { items: items.map(({ imageKey, ...item }) => ({ ...item, imageUrl: imageUrl({ id: item.productId, imageKey }) })), total } });
    });

    router.put('/:productId', {
        summary: 'Put a product into the cart, or change how many',
        schema: { params, body: { quantity: 'required|integer|between:1,99' } },
        responses: { 204: 'Saved', 404: 'Nobody can buy this product', 409: 'The cart is full' },
    }, async (req, res) => {
        const { productId } = req.valid.params;
        if (await store.count(req.user.sub, productId) >= MAX_PRODUCTS) throw new rapidfyJs.HttpError(409, `A cart can have ${MAX_PRODUCTS} products`);
        if (!await store.put(req.user.sub, productId, req.valid.body.quantity)) throw new rapidfyJs.HttpError(404, 'Product not found');
        res.sendStatus(204);
    });

    router.delete('/:productId', { summary: 'Take a product out of the cart', schema: { params }, responses: { 204: 'It is not in the cart' } }, async (req, res) => {
        await store.remove(req.user.sub, req.valid.params.productId);
        res.sendStatus(204);
    });

    return router;
}

module.exports = { cartRoutes };
