# Content managed by admins

Some content belongs to the whole application: everyone sees it, and every admin can change it. Products are the example of this guide. In a shop, every visitor sees the pictures of the products, and every admin can change them, whoever created them. The files at [`/api/files`](project-structure.md#uploaded-files) do not fit: they belong to the user who uploaded them, count for the space of this user, and go away with the account.

Files that belong to nobody in particular, such as a price list, can go to `/api/admin/files`, where every admin manages them. A picture that is a part of something else, such as a product, is better kept with it.

So give the products routes of their own, and keep the picture as a part of the product:

| | Files at `/api/files` | Picture of a product |
| --- | --- | --- |
| Who sees it | Only the owner, or everyone at the `publicUrl` | Everyone |
| Who replaces and deletes it | Only the owner | Every admin |
| Goes away | When the owner deletes it | With the product, or when another one replaces it |
| Counts for the 500 MB of a user | Yes | No |

This guide adds them to a project from `npx rapidfy-js new`. The table and the routes stay the same for other things that everybody sees, such as articles or courses. If groups of people each have their own, such as the shops of a marketplace, see [Organizations, roles and owners](organizations.md).

## Say who the admins are

Put their email addresses into `.env`, separated by commas, and restart the server:

```bash
ADMIN_EMAILS=kim@example.com,ann@example.com
```

`requireAdmin(config)` lets only them in, after they have confirmed their address. It asks the database for every request, so it also works with tokens from before. Whoever you remove from the list is no admin any more as soon as the server has restarted.

## The table

There is no `user_id`, because a product belongs to the shop. Use the next free number in `migrations`:

```sql title="migrations/010_products.sql"
CREATE TABLE products (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL,
    price integer NOT NULL, -- In the smallest unit, such as cents.
    image_key text, -- Of the file in src/storage.js.
    image_type text,
    created_at timestamptz NOT NULL DEFAULT now()
);
```

## The queries

```javascript title="src/modules/products/products.store.js"
'use strict';

const { sql, table } = require('rapidfy-js');

const products = table('products', { camelCase: true });

/** Returns { rows, total, page, limit }. */
const list = ({ page, limit }) => products.paginate({ orderBy: { createdAt: 'desc' }, page, limit });

const find = (id) => products.first({ id });

const create = ({ name, price }) => products.insert({ name, price });

/** Changes only the fields that are in values. */
const update = (id, values) => products.updateOne({ id }, values);

/** Returns { product, oldKey }, or nothing if there is no such product. */
async function setImage(id, { key, type }) {
    // Locks the row, so that two admins who replace the picture at the same time get different old ones.
    const [row] = await sql`
        UPDATE products SET image_key = ${key}, image_type = ${type}
        FROM (SELECT id, image_key FROM products WHERE id = ${id} FOR UPDATE) AS old
        WHERE products.id = old.id
        RETURNING old.image_key AS "oldKey"`;
    return row && { product: await find(id), oldKey: row.oldKey };
}

/** Returns the product that was deleted, or nothing. */
async function remove(id) {
    const [row] = await sql`DELETE FROM products WHERE id = ${id} RETURNING image_key AS "imageKey"`;
    return row;
}

module.exports = { list, find, create, update, setImage, remove };
```

## The routes

```javascript title="src/modules/products/products.routes.js"
'use strict';

const rapidfyJs = require('rapidfy-js');
const { requireAdmin } = require('../accounts/require-admin');
const store = require('./products.store');

const params = { id: 'required|uuid' };

function productRoutes({ auth, config, storage }) {
    const router = rapidfyJs.Router({ prefix: '/products', tags: ['Products'] });

    // For everyone.
    router.get('/', {
        summary: 'List all products',
        schema: { query: { page: 'integer|between:1,10000', limit: 'integer|between:1,100' } },
    }, async (req, res) => {
        const { page = 1, limit = 20 } = req.valid.query;
        const { rows, total } = await store.list({ page, limit });
        res.json({ data: rows.map(show), page, limit, total });
    });

    router.get('/:id/image', {
        summary: 'Show the picture of a product',
        schema: { params },
        responses: { 200: 'The picture', 404: 'There is no picture' },
    }, async (req, res) => {
        const { imageKey, imageType } = found(await store.find(req.valid.params.id));
        if (!imageKey) throw new rapidfyJs.HttpError(404, 'This product has no picture');
        res.set('Cache-Control', 'public, max-age=86400'); // A new picture has another address, see show().
        await storage.send(res, imageKey, { type: imageType, inline: true });
    });

    // For every admin, whoever created the product. They have a router of their own, because its middleware runs for all its routes.
    const admin = rapidfyJs.Router();
    admin.use(auth.requireLogin, requireAdmin(config));
    admin.use(rapidfyJs.formData({ maxFileSize: '5mb', autoCleanup: true }));

    admin.post('/', {
        summary: 'Add a product',
        schema: { body: { name: 'required|string|max:200', price: 'required|integer:32|min:0' } },
        responses: { 201: 'The new product' },
    }, async (req, res) => {
        res.status(201).json({ data: show(await store.create(req.valid.body)) });
    });

    admin.patch('/:id', {
        summary: 'Change a product',
        schema: { params, body: { name: 'filled|string|max:200', price: 'filled|integer:32|min:0' } },
        responses: { 404: 'There is no such product' },
    }, async (req, res) => {
        res.json({ data: show(found(await store.update(req.valid.params.id, req.valid.body))) });
    });

    admin.put('/:id/image', {
        summary: 'Set or replace the picture',
        schema: { params, body: { image: 'required|file|mimes:image/png,image/jpeg,image/webp' } },
        responses: { 404: 'There is no such product' },
    }, async (req, res) => {
        const { image } = req.valid.body;
        if (Array.isArray(image)) throw new rapidfyJs.HttpError(400, 'Send one picture');
        const saved = await storage.save(image);
        let result;
        try {
            result = found(await store.setImage(req.valid.params.id, saved));
        } catch (err) {
            await storage.remove(saved.key); // Nobody would know about it.
            throw err;
        }
        if (result.oldKey) await storage.remove(result.oldKey);
        res.json({ data: show(result.product) });
    });

    admin.delete('/:id', {
        summary: 'Delete a product and its picture',
        schema: { params },
        responses: { 204: 'Deleted', 404: 'There is no such product' },
    }, async (req, res) => {
        const { imageKey } = found(await store.remove(req.valid.params.id));
        if (imageKey) await storage.remove(imageKey);
        res.sendStatus(204);
    });

    router.use(admin);
    return router;
}

function found(product) {
    if (!product) throw new rapidfyJs.HttpError(404, 'Product not found');
    return product;
}

/** What clients see. The address of the picture changes with the picture, so browsers never show an old one. */
function show({ id, name, price, imageKey, createdAt }) {
    return { id, name, price, imageUrl: imageKey && `/api/products/${id}/image?v=${imageKey.slice(0, 8)}`, createdAt };
}

module.exports = { productRoutes };
```

Add the module to `src/app.js`, next to the others:

```javascript
const { productRoutes } = require('./modules/products/products.routes');

app.use('/api', productRoutes({ auth, config, storage }));
```

A page shows the picture with `<img src="...">` and the `imageUrl` of the product. An admin sends a new one like this:

```javascript
const form = new FormData();
form.append('image', input.files[0]);
await fetch(`/api/products/${id}/image`, { method: 'PUT', headers: { Authorization: `Bearer ${token}` }, body: form });
```

## Two admins, one product

This test creates a product as one admin, and then changes, replaces and deletes as another. Run it with `npm test`:

```javascript title="tests/products.test.js"
'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { after, before, test } = require('node:test');
const { startApp } = require('./helpers');

const [kim, ann] = [`kim-${randomUUID()}@example.com`, `ann-${randomUUID()}@example.com`];
let app;
before(async () => { app = await startApp({ ADMIN_EMAILS: `${kim},${ann}` }); });
after(() => app.stop());

/** Registers with this address. Returns the token, and confirm() for the link in the email. */
async function register(email) {
    const { body } = await app.call('POST', '/api/auth/register', { body: { name: 'Test', email, password: 'correct horse' } });
    const confirm = async () => app.call('POST', '/api/auth/verify-email', { body: { token: (await app.mail(email, '/verify-email.html')).token } });
    return { token: body.data.token, confirm };
}

function picture(content) {
    const form = new FormData();
    form.append('image', new Blob([content], { type: 'image/png' }), 'mug.png');
    return form;
}

test('one admin creates a product, and another changes and deletes it', async () => {
    const first = await register(kim);
    const second = await register(ann);
    await first.confirm();
    await second.confirm();
    const view = (url) => fetch(app.url + url); // A visitor has no token.

    const { body: { data: { id } } } = await app.call('POST', '/api/products', { token: first.token, body: { name: 'Mug', price: 900 } });
    const path = `/api/products/${id}`;
    const old = (await app.call('PUT', `${path}/image`, { token: first.token, body: picture('old') })).body.data;
    assert.equal(await (await view(old.imageUrl)).text(), 'old');

    assert.equal((await app.call('PATCH', path, { token: second.token, body: { price: 800 } })).body.data.price, 800);
    const changed = (await app.call('PUT', `${path}/image`, { token: second.token, body: picture('new') })).body.data;
    assert.notEqual(changed.imageUrl, old.imageUrl);
    assert.equal(await (await view(changed.imageUrl)).text(), 'new');

    assert.equal((await app.call('DELETE', path, { token: second.token })).status, 204);
    assert.equal((await view(changed.imageUrl)).status, 404);
    assert.deepEqual(app.storedFiles(), []); // Neither the old picture nor the new one is left.
});

test('others cannot change products', async () => {
    const body = { name: 'Mug', price: 900 };
    assert.equal((await app.call('POST', '/api/products', { body })).status, 401);
    const { token } = await app.register();
    assert.equal((await app.call('POST', '/api/products', { token, body })).status, 403);
});
```

If the bucket does not answer at the moment when a picture is replaced or deleted, the change to the product stays, the admin sees status 503, and the old file is left over in the bucket. It harms nobody, and nobody sees it.

---

[All guides](README.md)
