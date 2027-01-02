'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { after, before, test } = require('node:test');
const rapidfyJs = require('rapidfy-js');
const { readConfig } = require('../src/config');
const { startApp } = require('./helpers');
const { createMarket, until } = require('./market');

const { sql } = rapidfyJs;
let app;
let market;
before(async () => { app = await startApp(); market = createMarket(app); });
after(() => app.stop());

const status = async (...args) => (await app.call(...args)).status;
const stockOf = async (shop, product) => (await market.findProduct(shop, product.id)).stock;
const showPayment = (buyer, { id }) => market.send('GET', `/api/payments/${id}`, { token: buyer.token });
const refunded = async (payment) => Number((await sql`
    SELECT coalesce(sum(simulated_refunds.amount), 0) AS sum FROM simulated_refunds JOIN simulated_charges ON simulated_charges.id = charge_id WHERE reference = ${payment.id}`)[0].sum);

test('one payment for two shops: each sees only its own order', async () => {
    const [cups, books] = [await market.openShop('Cups'), await market.openShop('Books')];
    const [cup, book] = [await market.addProduct(cups, { price: 12000 }), await market.addProduct(books, { price: 30000 })];
    const [buyer, stranger] = [await app.registerConfirmed(), await app.register()];
    await market.put(buyer, cup, 2);
    await market.put(buyer, book);

    const { status: code, body: { data: payment } } = await market.checkout(buyer);
    assert.equal(code, 201);
    assert.deepEqual([payment.amount, payment.status], [54000, 'pending']);
    assert.deepEqual([await stockOf(cups, cup), await stockOf(books, book)], [3, 4]); // Kept for the buyer.
    assert.equal((await market.send('GET', '/api/cart', { token: buyer.token })).items.length, 0);
    assert.equal((await market.checkout(buyer)).status, 409); // The cart is empty.

    assert.equal((await market.answerPage(payment, 'refuse')).status, 402);
    assert.equal((await showPayment(buyer, payment)).status, 'pending');
    assert.equal((await market.answerPage(payment)).status, 200);
    await until(async () => (await showPayment(buyer, payment)).status === 'paid');
    const { text } = await app.mail(buyer.email, '/orders');
    assert.match(text, /^#\d+ {2}Cups {2}240\.00 baht$/m); // Which shop comes first differs.
    assert.match(text, /^#\d+ {2}Books {2}300\.00 baht$/m);

    const mine = await market.orders(buyer);
    assert.deepEqual(mine.map(({ shopName, total }) => [shopName, total]).sort(), [['Books', 30000], ['Cups', 24000]]);
    const [order, ...others] = await market.send('GET', `${cups.path}/orders`, { token: cups.owner.token });
    assert.deepEqual([others.length, order.total, order.items], [0, 24000, [{ productId: cup.id, name: cup.name, price: 12000, quantity: 2 }]]);
    const bookOrder = mine.find(({ shopName }) => shopName === 'Books');
    assert.equal(await status('GET', `${cups.path}/orders/${bookOrder.id}`, { token: cups.owner.token }), 404);
    assert.equal(await status('POST', `${cups.path}/orders/${bookOrder.id}/ship`, { token: cups.owner.token, body: { trackingNumber: 'TH1' } }), 404);

    // Nobody else sees the orders or the payment.
    assert.deepEqual(await market.orders(stranger), []);
    assert.equal(await status('GET', `/api/orders/${order.id}`, { token: stranger.token }), 404);
    assert.equal(await status('GET', `/api/payments/${payment.id}`, { token: stranger.token }), 404);
    assert.equal(await status('POST', `/api/payments/${payment.id}/cancel`, { token: stranger.token }), 404);

    // Later changes to the product do not change the order.
    await market.send('DELETE', `${cups.path}/products/${cup.id}`, { token: cups.owner.token });
    assert.equal((await market.send('GET', `/api/orders/${order.id}`, { token: buyer.token })).items[0].name, cup.name);
});

test('an order is sent and received, and cannot be cancelled after that', async () => {
    const shop = await market.openShop();
    const member = await market.join(shop);
    const buyer = await app.registerConfirmed();
    const [{ id }] = await market.buy(buyer, await market.addProduct(shop));
    const ofShop = (action, body) => app.call('POST', `${shop.path}/orders/${id}/${action}`, { token: member.token, body });
    assert.equal(await status('POST', `/api/orders/${id}/received`, { token: buyer.token }), 409);
    assert.equal((await ofShop('ship', { trackingNumber: 'TH123' })).body.data.status, 'shipped');
    assert.match((await app.mail(buyer.email, 'Tracking')).text, /TH123/);
    assert.deepEqual([(await ofShop('ship', { trackingNumber: 'TH123' })).status, (await ofShop('cancel', { reason: 'x' })).status], [409, 409]);
    assert.equal((await market.send('POST', `/api/orders/${id}/received`, { token: buyer.token })).status, 'completed');
});

test('a shop cancels its order: that money goes back, and the other order stays', async () => {
    const [one, two] = [await market.openShop(), await market.openShop()];
    const [first, second] = [await market.addProduct(one, { price: 7000 }), await market.addProduct(two, { price: 9000 })];
    const buyer = await app.registerConfirmed();
    const orders = await market.buy(buyer, first, second);
    const { id, paymentId } = orders.find(({ shopId }) => shopId === one.id);
    // An open order keeps the shop from being deleted.
    assert.equal(await status('DELETE', `/api/organizations/${one.id}`, { token: one.owner.token }), 409);
    const cancel = () => app.call('POST', `${one.path}/orders/${id}/cancel`, { token: one.owner.token, body: { reason: 'Broken' } });
    const answers = await Promise.all([cancel(), cancel()]);
    assert.deepEqual(answers.map((answer) => answer.status).sort(), [200, 409]);

    await until(async () => (await market.send('GET', `/api/orders/${id}`, { token: buyer.token })).refund === 'done');
    assert.equal(await refunded({ id: paymentId }), 7000);
    assert.equal(await stockOf(one, first), 5);
    assert.deepEqual((await market.orders(buyer)).map((order) => order.status).sort(), ['cancelled', 'paid']);
    assert.match((await app.mail(buyer.email, 'Broken')).text, /70\.00 baht back/);
    assert.equal(await status('DELETE', `/api/organizations/${one.id}`, { token: one.owner.token }), 204);
    assert.equal((await market.orders(buyer)).length, 2); // The buyer still has the order.
});

test('the last one is sold once, and a checkout is complete or nothing', async () => {
    const shop = await market.openShop();
    const [rare, common] = [await market.addProduct(shop, { stock: 1 }), await market.addProduct(shop, { stock: 50 })];
    const buyers = await Promise.all(Array.from({ length: 6 }, () => app.register()));
    for (const buyer of buyers) {
        await market.put(buyer, common);
        await market.put(buyer, rare);
    }
    const answers = await Promise.all(buyers.map((buyer) => market.checkout(buyer)));
    assert.deepEqual(answers.map((answer) => answer.status).sort(), [201, 409, 409, 409, 409, 409]);
    assert.match(answers.find((answer) => answer.status === 409).body.message, /sold out/);
    assert.deepEqual([await stockOf(shop, rare), await stockOf(shop, common)], [0, 49]);
});

test('clicking twice orders once, and a changed price is refused', async () => {
    const shop = await market.openShop();
    const product = await market.addProduct(shop);
    const buyer = await app.register();
    await market.put(buyer, product);
    await market.send('PATCH', `${shop.path}/products/${product.id}`, { token: shop.owner.token, body: { price: 20000 } });
    assert.match((await market.checkout(buyer, { expectedTotal: 10000 })).body.message, /price has changed/);

    const key = randomUUID();
    const click = () => fetch(`${app.url}/api/checkout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyer.token}`, 'Idempotency-Key': key },
        body: JSON.stringify({ expectedTotal: 20000, recipient: 'Ann', phone: '0812345678', address: 'Bangkok' }),
    });
    const first = await (await click()).json();
    assert.deepEqual(await (await click()).json(), first);
    assert.equal((await market.orders(buyer)).length, 1);
    assert.equal(await stockOf(shop, product), 4);
});

test('a product that was hidden cannot be ordered', async () => {
    const shop = await market.openShop();
    const product = await market.addProduct(shop);
    const buyer = await app.register();
    await market.put(buyer, product);
    await market.send('PATCH', `${shop.path}/products/${product.id}`, { token: shop.owner.token, body: { isListed: false } });
    assert.deepEqual((await market.send('GET', '/api/cart', { token: buyer.token })).items.map((item) => item.isAvailable), [false]);
    assert.match((await market.checkout(buyer)).body.message, /no longer for sale/);
    assert.equal(await status('PUT', `/api/cart/${product.id}`, { token: buyer.token, body: { quantity: 1 } }), 404);
});

// ----------------------------------------------------
// Payments that do not go as planned
// ----------------------------------------------------

const makeLate = ({ id }) => sql`UPDATE payments SET expires_at = now() - interval '1 second' WHERE id = ${id}`;

async function order(product) {
    const buyer = await app.register();
    await market.put(buyer, product);
    return { buyer, payment: (await market.checkout(buyer)).body.data };
}

test('a payment that nobody makes ends, and the products come back', async () => {
    const shop = await market.openShop();
    const product = await market.addProduct(shop);
    const [late, cancelled, open] = [await order(product), await order(product), await order(product)];
    assert.equal(await stockOf(shop, product), 2);
    await makeLate(late.payment);
    await app.payments.check();
    assert.equal(await status('POST', `/api/payments/${cancelled.payment.id}/cancel`, { token: cancelled.buyer.token }), 204);
    assert.equal(await status('POST', `/api/payments/${cancelled.payment.id}/cancel`, { token: cancelled.buyer.token }), 409);
    assert.equal(await stockOf(shop, product), 4);
    assert.deepEqual((await market.orders(late.buyer)).map((entry) => [entry.status, entry.cancelledBy]), [['cancelled', 'time']]);
    assert.equal((await showPayment(open.buyer, open.payment)).status, 'pending');
    assert.equal((await market.answerPage(late.payment)).status, 409); // The service does not take the money any more.
});

test('a payment counts although its webhook never arrived', async () => {
    const shop = await market.openShop();
    const { buyer, payment } = await order(await market.addProduct(shop));
    // Paid at the service, which could not tell.
    await sql`UPDATE simulated_charges SET status = 'paid' WHERE reference = ${payment.id}`;
    await makeLate(payment);
    await app.payments.check();
    assert.deepEqual((await market.orders(buyer)).map((entry) => entry.status), ['paid']);
});

test('money that comes after the order was cancelled goes back', async () => {
    const shop = await market.openShop();
    const product = await market.addProduct(shop);
    const { buyer, payment } = await order(product);
    await sql`UPDATE payments SET status = 'cancelled' WHERE id = ${payment.id}`;
    await market.answerPage(payment);
    await until(async () => { await app.payments.check(); return await refunded(payment) === payment.amount; });
    await app.payments.check();
    assert.equal(await refunded(payment), payment.amount); // Once.
    assert.equal((await showPayment(buyer, payment)).status, 'cancelled');
});

test('only the payment service can say that something is paid', async () => {
    const shop = await market.openShop();
    const { buyer, payment } = await order(await market.addProduct(shop));
    const { payments: { webhookSecret, key } } = readConfig({
        DATABASE_URL: 'postgres://x', JWT_SECRET: 'x'.repeat(32), TWO_FACTOR_SECRET: 'x'.repeat(32), WEBHOOK_SECRET: 'a-third-one-for-tests-a-third-one-for-tests',
    });
    const url = `${app.url}/api/payments/webhook`;
    const sender = rapidfyJs.webhooks({ secret: 'x'.repeat(32), allowLocal: true });
    const body = (values) => JSON.stringify({ type: 'charge.paid', data: { id: `charge-${payment.id}`, reference: payment.id, amount: payment.amount, currency: 'THB', ...values } });
    const send = (secret, values, id = randomUUID()) => sender.send({ url, id, secret, body: body(values) }).then(({ status: code }) => code, (err) => err.answerStatus);

    assert.equal(await status('POST', '/api/payments/webhook', { body: JSON.parse(body()) }), 401);
    assert.equal(await send(sender.secretOf('somebody else')), 401);
    assert.equal(await send(webhookSecret, { amount: 1 }), 422); // Paid less than it costs.
    assert.equal((await showPayment(buyer, payment)).status, 'pending');
    const id = randomUUID();
    assert.deepEqual([await send(webhookSecret, {}, id), await send(webhookSecret, {}, id), await send(webhookSecret)], [204, 204, 204]);
    assert.equal((await showPayment(buyer, payment)).status, 'paid');

    // And nobody makes charges or refunds there without the key.
    assert.equal(await status('POST', '/simulated-payments/charges/x/refunds', { token: 'wrong', body: { id: 'x', amount: 1 } }), 401);
    assert.equal(await status('GET', '/simulated-payments/charges/x', { token: key }), 404);
});

test('webhooks tell a shop about its own orders only', async () => {
    const [mine, other] = [await market.openShop(), await market.openShop()];
    const { token } = mine.owner;
    const webhooks = `/api/organizations/${mine.id}/webhooks`;
    const webhook = await market.send('POST', webhooks, { token, body: { url: 'http://127.0.0.1:9/hook', events: ['order.paid'] } });
    await market.buy(await app.registerConfirmed(), await market.addProduct(mine), await market.addProduct(other));
    const deliveries = await market.send('GET', `${webhooks}/${webhook.id}/deliveries`, { token });
    assert.deepEqual(deliveries.map(({ type }) => type), ['order.paid']);
});

test('a real server does not start with simulated payments by accident', () => {
    const env = { NODE_ENV: 'production', DATABASE_URL: 'postgres://x', JWT_SECRET: 'x'.repeat(32), TWO_FACTOR_SECRET: 'x'.repeat(32), WEBHOOK_SECRET: 'x'.repeat(32) };
    assert.throws(() => readConfig(env), /PAYMENT_URL is missing/);
    assert.equal(readConfig({ ...env, SIMULATED_PAYMENTS: 'true' }).payments.isSimulated, true);
    assert.throws(() => readConfig({ ...env, PAYMENT_URL: 'https://pay.example.com' }), /PAYMENT_KEY is missing[^]*PAYMENT_WEBHOOK_SECRET is missing/);
});
