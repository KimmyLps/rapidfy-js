'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { after, before, test } = require('node:test');
const { startApp } = require('./helpers');
const { createMarket } = require('./market');

const adminEmail = `admin-${randomUUID()}@example.com`;
let app;
let market;
before(async () => { app = await startApp({ ADMIN_EMAILS: adminEmail }); market = createMarket(app); });
after(() => app.stop());

const status = async (...args) => (await app.call(...args)).status;

function picture(content) {
    const form = new FormData();
    form.append('image', new Blob([content], { type: 'image/png' }), 'mug.png');
    return form;
}

let admin; // Runs the marketplace.
async function logInAdmin() {
    if (admin) return admin;
    const { body } = await app.call('POST', '/api/auth/register', { body: { name: 'Admin', email: adminEmail, password: 'correct horse' } });
    await app.call('POST', '/api/auth/verify-email', { body: { token: (await app.mail(adminEmail, '/verify-email.html')).token } });
    admin = body.data;
    return admin;
}

test('one person in a shop adds a product, and another changes and deletes it', async () => {
    const shop = await market.openShop();
    const [kim, ann] = [await market.join(shop), await market.join(shop)];
    const { id } = await market.send('POST', `${shop.path}/products`, { token: kim.token, body: { name: 'Mug', price: 9000, stock: 3 } });
    const path = `${shop.path}/products/${id}`;

    await market.send('PUT', `${path}/image`, { token: kim.token, body: picture('old') });
    const { imageUrl } = await market.send('PUT', `${path}/image`, { token: ann.token, body: picture('new') });
    assert.equal(await (await fetch(app.url + imageUrl)).text(), 'new'); // Visitors need no login.
    const changed = await market.send('PATCH', path, { token: ann.token, body: { price: 8000 } });
    assert.deepEqual([changed.name, changed.price, changed.stock], ['Mug', 8000, 3]);
    assert.equal(await status('DELETE', path, { token: ann.token }), 204);

    const log = await market.send('GET', `/api/organizations/${shop.id}/audit-log`, { token: shop.owner.token });
    assert.deepEqual(log.filter(({ targetId }) => targetId === id).map(({ action, actorId }) => [action, actorId === ann.user.id ? 'ann' : 'kim']).reverse(), [
        ['product.created', 'kim'], ['product.image_changed', 'kim'], ['product.image_changed', 'ann'], ['product.updated', 'ann'], ['product.deleted', 'ann'],
    ]);
});

test('the team of one shop cannot reach another', async () => {
    const [mine, other] = [await market.openShop(), await market.openShop()];
    const product = await market.addProduct(other);
    const { token } = mine.owner;
    const path = `${other.path}/products/${product.id}`;
    for (const [method, url, body] of [
        ['GET', `${other.path}/products`], ['POST', `${other.path}/products`, { name: 'Mug', price: 1 }], ['PATCH', path, { price: 1 }], ['DELETE', path],
        ['POST', `${path}/stock`, { change: 1 }], ['GET', `${other.path}/orders`], ['GET', `${other.path}/settings`], ['PATCH', `${other.path}/settings`, { isOpen: false }],
        // The product of the other shop, below the own one.
        ['PATCH', `${mine.path}/products/${product.id}`, { price: 1 }], ['DELETE', `${mine.path}/products/${product.id}`], ['POST', `${mine.path}/products/${product.id}/stock`, { change: 1 }],
    ]) assert.equal(await status(method, url, { token, body }), 404, `${method} ${url}`);
    assert.equal(await status('PUT', `${mine.path}/products/${product.id}/image`, { token, body: picture('x') }), 404);
    assert.equal(await status('GET', `${other.path}/products`), 401);
    assert.equal((await market.findProduct(other, product.id)).price, product.price);

    // Somebody who has left is out at once, although the login goes on.
    const former = await market.join(other);
    assert.equal(await status('GET', `${other.path}/products`, { token: former.token }), 200);
    await market.send('DELETE', `/api/organizations/${other.id}/members/${former.user.id}`, { token: other.owner.token });
    assert.equal(await status('GET', `${other.path}/products`, { token: former.token }), 404);
});

test('a shop can have a role that only packs orders, and keys for other systems', async () => {
    const shop = await market.openShop();
    const { token } = shop.owner;
    await market.send('PUT', `/api/organizations/${shop.id}/roles/packer`, { token, body: { permissions: ['orders:read', 'orders:write'] } });
    const packer = await market.join(shop, 'packer');
    assert.equal(await status('GET', `${shop.path}/orders`, { token: packer.token }), 200);
    assert.equal(await status('GET', `${shop.path}/products`, { token: packer.token }), 403);

    const product = await market.addProduct(shop);
    const { key } = await market.send('POST', `/api/organizations/${shop.id}/api-keys`, { token, body: { name: 'Warehouse', scopes: ['products:read', 'products:write'] } });
    assert.equal((await market.send('POST', `${shop.path}/products/${product.id}/stock`, { key, body: { change: 10 } })).stock, 15);
    assert.equal(await status('GET', `${shop.path}/orders`, { key }), 403);
    assert.equal(await status('GET', `${(await market.openShop()).path}/products`, { key }), 403);
});

test('visitors only see what is listed in open shops', async () => {
    const shop = await market.openShop();
    const { token } = shop.owner;
    const name = `100% wool_${randomUUID()}`;
    const product = await market.addProduct(shop, { name });
    const search = async (text) => (await market.send('GET', `/api/products?search=${encodeURIComponent(text)}`)).map(({ id }) => id);
    assert.deepEqual(await search(name.toUpperCase()), [product.id]);
    assert.deepEqual(await search(name.replaceAll('%', '_')), []); // % and _ are only letters here.

    const visible = async () => [await status('GET', `/api/products/${product.id}`), (await search(name)).length, await status('GET', `/api/shops/${shop.id}`)];
    await market.send('PATCH', `${shop.path}/products/${product.id}`, { token, body: { isListed: false } });
    assert.deepEqual(await visible(), [404, 0, 200]);
    await market.send('PATCH', `${shop.path}/products/${product.id}`, { token, body: { isListed: true } });
    await market.send('PATCH', `${shop.path}/settings`, { token, body: { isOpen: false } });
    assert.deepEqual(await visible(), [404, 0, 404]);
});

test('those who run the marketplace look after every shop, and nobody else does', async () => {
    const shop = await market.openShop();
    const product = await market.addProduct(shop);
    const { token } = await logInAdmin();
    const path = `${shop.path}/products/${product.id}`;
    assert.equal((await market.send('PATCH', path, { token, body: { name: 'Better name' } })).name, 'Better name');
    assert.ok((await market.send('GET', '/api/admin/shops?limit=100', { token })).some(({ id }) => id === shop.id));

    for (const [method, url, body] of [['GET', '/api/admin/shops'], ['GET', '/api/admin/orders'], ['POST', `/api/admin/shops/${shop.id}/suspend`, { reason: 'x' }]]) {
        assert.equal(await status(method, url, { token: shop.owner.token, body }), 403, url);
    }
    const suspend = () => status('POST', `/api/admin/shops/${shop.id}/suspend`, { token, body: { reason: 'Sells fakes' } });
    assert.equal(await suspend(), 204);
    assert.equal(await suspend(), 404);
    assert.equal(await status('GET', `/api/products/${product.id}`), 404);
    // The team cannot undo it, but sees why.
    const settings = await market.send('PATCH', `${shop.path}/settings`, { token: shop.owner.token, body: { isOpen: true } });
    assert.equal(settings.suspendedReason, 'Sells fakes');
    assert.equal(await status('GET', `/api/products/${product.id}`), 404);
    assert.equal(await status('POST', `/api/admin/shops/${shop.id}/resume`, { token }), 204);
    assert.equal(await status('GET', `/api/products/${product.id}`), 200);
});

test('a stock never falls below 0, and wrong values are refused', async () => {
    const shop = await market.openShop();
    const { token } = shop.owner;
    const { id } = await market.addProduct(shop, { stock: 2 });
    const change = (by) => status('POST', `${shop.path}/products/${id}/stock`, { token, body: { change: by } });
    assert.deepEqual([await change(-2), await change(-1), await change(1.5), await change(1)], [200, 409, 400, 200]);
    for (const body of [{ name: 'Mug' }, { name: 'Mug', price: 0 }, { name: 'Mug', price: 1, stock: -1 }, { name: '', price: 1 }]) {
        assert.equal(await status('POST', `${shop.path}/products`, { token, body }), 400, JSON.stringify(body));
    }
    assert.equal(await status('PATCH', `${shop.path}/products/${id}`, { token, body: {} }), 200);
    assert.equal(await status('PATCH', `${shop.path}/settings`, { token, body: {} }), 200);
});
