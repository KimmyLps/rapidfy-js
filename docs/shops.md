# Shops with several admins

On a marketplace, a shop has several people who run it, and each of them works only with their own shops. Its [API keys and webhooks](project-structure.md#api-keys-and-webhooks) belong to the shop too: they go on working when the person who created them leaves, and every admin of the shop can replace them.

This guide adds shops to a project from `npx rapidfy-js new`. Orders stand for everything else that belongs to a shop:

| | Admins of the shop | Other users | API key of the shop |
| --- | --- | --- | --- |
| Order something | Yes | Yes | No |
| Read the orders | Yes | No | With `orders:read` |
| Add and remove admins | Yes | No | No |
| Manage its API keys and webhooks | Yes | No | No |

For what belongs to the whole application, such as the products of a single shop, see [Products with several admins](shared-pictures.md).

## The tables

A key or a webhook belongs either to a user or to a shop, and the database makes sure of it. Use the next free number in `migrations`:

```sql title="migrations/008_shops.sql"
CREATE TABLE shops (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE shop_admins (
    shop_id uuid NOT NULL REFERENCES shops (id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    PRIMARY KEY (shop_id, user_id)
);
CREATE INDEX shops_of_user ON shop_admins (user_id);

CREATE TABLE orders (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    shop_id uuid NOT NULL REFERENCES shops (id),
    user_id uuid REFERENCES users (id) ON DELETE SET NULL, -- Who ordered.
    total integer NOT NULL, -- In the smallest unit, such as satang.
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX orders_of_shop ON orders (shop_id, created_at DESC);

ALTER TABLE api_keys
    ALTER COLUMN user_id DROP NOT NULL,
    ADD COLUMN shop_id uuid REFERENCES shops (id) ON DELETE CASCADE,
    ADD CONSTRAINT api_keys_one_owner CHECK (num_nonnulls(user_id, shop_id) = 1);
CREATE INDEX api_keys_of_shop ON api_keys (shop_id, created_at DESC);

ALTER TABLE webhooks
    ALTER COLUMN user_id DROP NOT NULL,
    ADD COLUMN shop_id uuid REFERENCES shops (id) ON DELETE CASCADE,
    ADD CONSTRAINT webhooks_one_owner CHECK (num_nonnulls(user_id, shop_id) = 1);
CREATE INDEX webhooks_of_shop ON webhooks (shop_id, created_at DESC);
```

## The queries

```javascript title="src/modules/shops/shops.store.js"
'use strict';

const { sql, table, transaction } = require('rapidfy-js');

const shops = table('shops', { camelCase: true });
const orders = table('orders', { camelCase: true, columns: ['id', 'total', 'createdAt'] });

const find = (id) => shops.first({ id });

/** The shops that a user runs. */
const list = (userId) => sql`
    SELECT shops.id, shops.name, shops.created_at AS "createdAt" FROM shops JOIN shop_admins ON shop_admins.shop_id = shops.id
    WHERE shop_admins.user_id = ${userId} ORDER BY shops.name`;

const isAdmin = async (shopId, userId) => (await sql`SELECT 1 FROM shop_admins WHERE shop_id = ${shopId} AND user_id = ${userId}`).length > 0;

/** Whoever creates a shop is its first admin. */
const create = (userId, { name }) => transaction(async (client, tx) => {
    const shop = await tx.table(shops).insert({ name });
    await tx.sql`INSERT INTO shop_admins (shop_id, user_id) VALUES (${shop.id}, ${userId})`;
    return shop;
});

const listAdmins = (shopId) => sql`
    SELECT users.id, users.name, users.email FROM shop_admins JOIN users ON users.id = shop_admins.user_id
    WHERE shop_admins.shop_id = ${shopId} ORDER BY users.name`;

/** Returns false if nobody has confirmed this address. Otherwise, someone else could have registered with it. */
async function addAdmin(shopId, email) {
    const [user] = await sql`SELECT id FROM users WHERE email = ${email.toLowerCase()} AND email_verified_at IS NOT NULL`;
    if (!user) return false;
    await sql`INSERT INTO shop_admins (shop_id, user_id) VALUES (${shopId}, ${user.id}) ON CONFLICT DO NOTHING`;
    return true;
}

/** Returns false for the last admin, who has to stay. */
const removeAdmin = (shopId, userId) => transaction(async (client, tx) => {
    // Locks the shop, so that two admins cannot remove each other at the same moment.
    await tx.sql`SELECT 1 FROM shops WHERE id = ${shopId} FOR UPDATE`;
    const others = await tx.sql`SELECT 1 FROM shop_admins WHERE shop_id = ${shopId} AND user_id <> ${userId} LIMIT 1`;
    if (others.length === 0) return false;
    await tx.sql`DELETE FROM shop_admins WHERE shop_id = ${shopId} AND user_id = ${userId}`;
    return true;
});

/** Returns { rows, total, page, limit }. */
const listOrders = (shopId, { page, limit }) => orders.paginate({ where: { shopId }, orderBy: { createdAt: 'desc' }, page, limit });

/** Saves an order. If announce(order, tx) fails, there is no order either. */
const createOrder = (shopId, userId, { total }, announce) => transaction(async (client, tx) => {
    const order = await tx.table(orders).insert({ shopId, userId, total });
    await announce(order, tx);
    return order;
});

module.exports = { find, list, isAdmin, create, listAdmins, addAdmin, removeAdmin, listOrders, createOrder };
```

## Who may do what

This middleware protects every route of a shop. It asks the database for each request, so someone who is removed is out at once. An API key opens only the shop it belongs to:

```javascript title="src/modules/shops/require-shop.js"
'use strict';

const { HttpError } = require('rapidfy-js');
const store = require('./shops.store');

/** For routes below /shops/:shopId, after the login or the check of a key. Sets req.shop. */
async function requireShop(req, res, next) {
    const { error, validated } = req.validate('params', { shopId: 'required|uuid' });
    const shop = error ? undefined : await store.find(validated.shopId);
    const isAllowed = shop && (req.apiKey ? req.apiKey.shopId === shop.id : await store.isAdmin(shop.id, req.user.sub));
    if (!isAllowed) throw new HttpError(404, 'Shop not found'); // The same answer, whether it exists or not.
    req.shop = shop;
    return next();
}

module.exports = { requireShop };
```

## The routes

```javascript title="src/modules/shops/shops.routes.js"
'use strict';

const rapidfyJs = require('rapidfy-js');
const { requireShop } = require('./require-shop');
const store = require('./shops.store');

function shopRoutes({ auth, access, webhooks }) {
    const router = rapidfyJs.Router({ prefix: '/shops', tags: ['Shops'] });
    const onlyAdmins = [auth.requireLogin, requireShop];

    router.get('/', { summary: 'List my shops' }, auth.requireLogin, async (req, res) => {
        res.json({ data: await store.list(req.user.sub) });
    });

    router.post('/', {
        summary: 'Open a shop',
        schema: { body: { name: 'required|string|max:200' } },
        responses: { 201: 'The new shop, with you as its admin' },
    }, auth.requireLogin, async (req, res) => {
        res.status(201).json({ data: await store.create(req.user.sub, req.valid.body) });
    });

    router.get('/:shopId/admins', { summary: 'List the admins' }, onlyAdmins, async (req, res) => {
        res.json({ data: await store.listAdmins(req.shop.id) });
    });

    router.post('/:shopId/admins', {
        summary: 'Add an admin',
        schema: { body: { email: 'required|email' } },
        responses: { 204: 'Added', 404: 'No account has confirmed this address' },
    }, onlyAdmins, async (req, res) => {
        if (!await store.addAdmin(req.shop.id, req.valid.body.email)) throw new rapidfyJs.HttpError(404, 'No account has confirmed this address');
        res.sendStatus(204);
    });

    router.delete('/:shopId/admins/:userId', {
        summary: 'Remove an admin',
        schema: { params: { userId: 'required|uuid' } },
        responses: { 204: 'Removed', 409: 'This is the last admin' },
    }, onlyAdmins, async (req, res) => {
        if (!await store.removeAdmin(req.shop.id, req.valid.params.userId)) throw new rapidfyJs.HttpError(409, 'A shop needs an admin');
        res.sendStatus(204);
    });

    // For the admins, and for other systems of the shop with an API key.
    router.get('/:shopId/orders', {
        summary: 'List the orders',
        schema: { query: { page: 'integer|between:1,10000', limit: 'integer|between:1,100' } },
    }, access.keys.requireScope('orders:read', { or: auth.requireLogin }), requireShop, async (req, res) => {
        const { page = 1, limit = 20 } = req.valid.query;
        const { rows, total } = await store.listOrders(req.shop.id, { page, limit });
        res.json({ data: rows, page, limit, total });
    });

    // For every user.
    router.post('/:shopId/orders', {
        summary: 'Order something',
        schema: { params: { shopId: 'required|uuid' }, body: { total: 'required|integer:32|min:1' } },
        responses: { 201: 'The new order', 404: 'There is no such shop' },
    }, auth.requireLogin, async (req, res) => {
        const shop = await store.find(req.valid.params.shopId);
        if (!shop) throw new rapidfyJs.HttpError(404, 'Shop not found');
        // The webhooks of the shop hear about it, if the order was saved.
        const data = await store.createOrder(shop.id, req.user.sub, req.valid.body, (order, tx) => webhooks.emit({ shopId: shop.id }, 'order.created', order, { tx }));
        res.status(201).json({ data });
    });

    return router;
}

module.exports = { shopRoutes };
```

Add the scope to the list in `src/modules/api-keys/access.js`, and the event to the one in `src/modules/webhooks/webhooks.sender.js`:

```javascript
const SCOPES = ['notes:read', 'notes:write', 'orders:read'];
```

```javascript
const EVENTS = ['note.created', 'note.updated', 'note.deleted', 'order.created'];
```

Then add the module to `src/app.js`, next to the others. The routes for keys and webhooks are there a second time, for shops:

```javascript
const { requireShop } = require('./modules/shops/require-shop');
const { shopRoutes } = require('./modules/shops/shops.routes');

const shop = { guards: [requireShop], ownerOf: (req) => ({ shopId: req.shop.id }) };
app.use('/api', shopRoutes({ auth, access, webhooks }));
app.use('/api', apiKeyRoutes({ auth, access, ...shop, prefix: '/shops/:shopId/api-keys' }));
app.use('/api', webhookRoutes({ auth, limit, webhooks, ...shop, prefix: '/shops/:shopId/webhooks' }));
```

Now `POST /api/shops/<id>/api-keys` creates a key of the shop. Such a key opens nothing else: at `/api/notes`, which belongs to users, it gets 403.

## Two admins, one shop

Run this test with `npm test`:

```javascript title="tests/shops.test.js"
'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const { after, before, test } = require('node:test');
const { setTimeout: sleep } = require('node:timers/promises');
const rapidfyJs = require('rapidfy-js');
const { startApp } = require('./helpers');

let app;
before(async () => { app = await startApp(); });
after(() => app.stop());

/** Registers, and opens the link in the email. */
async function register() {
    const user = await app.register();
    await app.call('POST', '/api/auth/verify-email', { body: { token: (await app.mail(user.email, '/verify-email.html')).token } });
    return user;
}

async function openShop(token) {
    return `/api/shops/${(await app.call('POST', '/api/shops', { token, body: { name: 'Mugs' } })).body.data.id}`;
}

test('keys and webhooks belong to the shop, whoever created them', async (t) => {
    const [first, second, customer] = [await register(), await register(), await register()];
    const shop = await openShop(first.token);
    assert.equal((await app.call('GET', `${shop}/admins`, { token: second.token })).status, 404);
    assert.equal((await app.call('POST', `${shop}/admins`, { token: first.token, body: { email: second.email } })).status, 204);

    // Another system of the shop, such as the one of its warehouse.
    const received = [];
    let secret;
    const warehouse = rapidfyJs();
    warehouse.post('/hook', rapidfyJs.receiveWebhook({ secret: () => secret }), (req, res) => { received.push(req.body); res.sendStatus(204); });
    const server = warehouse.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => warehouse.close());

    const { key } = (await app.call('POST', `${shop}/api-keys`, { token: first.token, body: { name: 'Warehouse', scopes: ['orders:read'] } })).body.data;
    const webhook = { url: `http://127.0.0.1:${server.address().port}/hook`, events: ['order.created'] };
    secret = (await app.call('POST', `${shop}/webhooks`, { token: first.token, body: webhook })).body.data.secret;

    // The one who created them leaves, and both go on working.
    assert.equal((await app.call('DELETE', `${shop}/admins/${first.user.id}`, { token: second.token })).status, 204);
    assert.equal((await app.call('GET', `${shop}/api-keys`, { token: first.token })).status, 404);
    const order = (await app.call('POST', `${shop}/orders`, { token: customer.token, body: { total: 900 } })).body.data;
    for (const end = Date.now() + 5000; received.length === 0 && Date.now() < end;) await sleep(10);
    assert.deepEqual(received.map(({ type, data }) => [type, data]), [['order.created', order]]);
    assert.deepEqual((await app.call('GET', `${shop}/orders`, { key })).body.data, [order]);

    // The other admin manages what the first one created.
    const [{ id }] = (await app.call('GET', `${shop}/api-keys`, { token: second.token })).body.data;
    assert.equal((await app.call('DELETE', `${shop}/api-keys/${id}`, { token: second.token })).status, 204);
    assert.equal((await app.call('GET', `${shop}/orders`, { key })).status, 401);
    assert.equal((await app.call('DELETE', `${shop}/admins/${second.user.id}`, { token: second.token })).status, 409);
});

test('a key opens only its own shop, and an admin only theirs', async () => {
    const [one, two] = [await register(), await register()];
    const [shop, other] = [await openShop(one.token), await openShop(two.token)];
    const { key } = (await app.call('POST', `${shop}/api-keys`, { token: one.token, body: { name: 'A', scopes: ['orders:read', 'notes:read'] } })).body.data;
    assert.equal((await app.call('GET', `${shop}/orders`, { key })).status, 200);
    assert.equal((await app.call('GET', `${other}/orders`, { key })).status, 404);
    assert.equal((await app.call('GET', '/api/notes', { key })).status, 403);
    assert.equal((await app.call('GET', `${shop}/admins`, { key })).status, 401);
    for (const path of ['orders', 'admins', 'api-keys', 'webhooks']) {
        assert.equal((await app.call('GET', `${other}/${path}`, { token: one.token })).status, 404, path);
        assert.equal((await app.call('GET', `/api/shops/wrong/${path}`, { token: one.token })).status, 404, path);
    }
    assert.deepEqual((await app.call('GET', '/api/api-keys', { token: one.token })).body.data, []); // Not among their own.
});
```

* **When an admin leaves, replace the keys and secrets they have seen.** They go on working, which is the point, also for the one who left.
* For more roles in a shop, such as people who only pack orders, add a column `role` to `shop_admins` and check it in `requireShop`.
* A payment service that reports to your application is the other direction: [Receive webhooks](webhooks.md#receive-webhooks).

---

[All guides](README.md)
