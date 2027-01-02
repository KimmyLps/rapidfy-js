'use strict';

const assert = require('node:assert/strict');
const { setTimeout: sleep } = require('node:timers/promises');
const { randomUUID } = require('node:crypto');

/** Waits until check() returns something. */
async function until(check) {
    for (const end = Date.now() + 10_000; Date.now() < end; await sleep(20)) {
        const result = await check();
        if (result) return result;
    }
    throw new Error(`Waited in vain: ${check}`);
}

/** What the tests do again and again, as people do it with the API. */
function createMarket(app) {
    /** Sends a request that has to work, and returns its data. */
    async function send(method, path, options) {
        const { status, body } = await app.call(method, path, options);
        assert.ok(status < 300, `${method} ${path}: ${status} ${JSON.stringify(body)}`);
        return body?.data;
    }

    /** An open shop, with its owner. */
    async function openShop(name = 'Shop') {
        const owner = await app.registerConfirmed();
        const { id } = await send('POST', '/api/organizations', { token: owner.token, body: { name } });
        await send('PATCH', `/api/shops/${id}/settings`, { token: owner.token, body: { isOpen: true } });
        return { id, owner, path: `/api/shops/${id}` };
    }

    /** Another person in the team. */
    async function join(shop, role = 'member') {
        const user = await app.registerConfirmed();
        const { id } = await send('POST', `/api/organizations/${shop.id}/invitations`, { token: shop.owner.token, body: { email: user.email, role } });
        await send('POST', `/api/invitations/${id}/accept`, { token: user.token });
        return user;
    }

    const addProduct = (shop, values = {}) => send('POST', `${shop.path}/products`, { token: shop.owner.token, body: { name: `Mug ${randomUUID()}`, price: 10000, stock: 5, ...values } });

    const findProduct = async (shop, id) => (await send('GET', `${shop.path}/products?limit=100`, { token: shop.owner.token })).find((product) => product.id === id);

    const put = (buyer, product, quantity = 1) => send('PUT', `/api/cart/${product.id}`, { token: buyer.token, body: { quantity } });

    /** Orders the cart. Returns the whole answer, because it can be refused. */
    async function checkout(buyer, values = {}) {
        const { total } = await send('GET', '/api/cart', { token: buyer.token });
        const response = await fetch(`${app.url}/api/checkout`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyer.token}`, 'Idempotency-Key': randomUUID() },
            body: JSON.stringify({ expectedTotal: total || 1, recipient: 'Ann', phone: '0812345678', address: '1 Main Road, Bangkok', ...values }),
        });
        return { status: response.status, body: await response.json() };
    }

    /** What the button on the page of the payment service does. */
    const answerPage = (payment, answer = 'pay') => app.call('POST', `/simulated-payments/pages/${payment.payUrl.split('#')[1]}`, { body: { answer } });

    const orders = (buyer) => send('GET', '/api/orders', { token: buyer.token });

    /** Puts products into the cart, orders and pays them. Returns the orders when the webhook has arrived. */
    async function buy(buyer, ...products) {
        for (const product of products) await put(buyer, product);
        const { status, body } = await checkout(buyer);
        assert.equal(status, 201, JSON.stringify(body));
        assert.equal((await answerPage(body.data)).status, 200);
        return until(async () => {
            const mine = (await orders(buyer)).filter(({ paymentId }) => paymentId === body.data.id);
            return mine.every((order) => order.status === 'paid') && mine;
        });
    }

    return { send, openShop, join, addProduct, findProduct, put, checkout, answerPage, orders, buy };
}

module.exports = { createMarket, until };
