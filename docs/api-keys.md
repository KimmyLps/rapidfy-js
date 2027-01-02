# API keys

Other systems, such as the stock system of a shop, call your API without a person who logs in. Give each of them a key. A project from `npx rapidfy-js new` has this already, with a table and routes to manage the keys: [how it works there](project-structure.md#api-keys-and-webhooks).

In an application of your own, `apiKeys()` creates and checks the keys, and you store them:

```javascript
const table = rapidfyJs.table('api_keys', { camelCase: true });  // Columns such as key_hash and expires_at
const keys = rapidfyJs.apiKeys({
  prefix: 'shop',                                                // Keys look like shop_4fT9...
  find: (keyHash) => table.first({ keyHash }),                   // Its answer becomes req.apiKey
});

app.post('/api-keys', auth.requireLogin, async (req, res) => {
  const { key, hash, start } = keys.create();
  await table.insert({ userId: req.user.sub, keyHash: hash, start, scopes: ['orders:read'] });
  res.status(201).json({ key });                                 // Only this answer has it
});

app.get('/orders', keys.requireScope('orders:read'), listOrders);
```

The other system sends the key in a header:

```bash
curl https://www.example.com/orders -H "X-API-Key: shop_4fT9..."
```

| | |
| --- | --- |
| `keys.create()` | `key` to show once, `hash` to store, and `start`, the first characters, to recognize the key in a list |
| `keys.requireKey` | Lets any key in, and sets `req.apiKey`. Otherwise answers 401 |
| `keys.requireScope('orders:read')` | Also answers 403 unless `req.apiKey.scopes` has this scope. Also takes a function of the request |
| `keys.requireScope('orders:read', { or: auth.requireLogin })` | For people too: a request without a key has to pass this middleware. A wrong key is always refused |
| `keys.hash(key)` | The hash of a key you have |

| Option | |
| --- | --- |
| `find` | `async (hash, req) => entry`. Return nothing to refuse the key. If the entry has `expiresAt`, the key ends then. `scopes` is a list |
| `prefix` | Begins every key, so that people and tools that look for leaked secrets recognize it; `'key'` by default |
| `header` | `'X-API-Key'` by default |

* **Store the hash, never the key.** Whoever gets a copy of the table cannot use it. A key is random and long, so this needs no slow hash like a password does.
* **Delete the entry to stop a key.** `find` runs for every request, so it works at once.
* **A key is not a login.** `auth.requireLogin` does not accept it, so routes that create keys or change a password stay closed.
* **Check whose data it is.** A scope says what a key may do, and `req.apiKey` says for whom: put its owner into every query. For keys of a company or a team, which go on working when their creator leaves, see [Organizations, roles and owners](organizations.md).
* Use keys between servers. In a web page, everybody can read them.
* `app.docs()` shows a lock at these routes and a field for the key. [`cache.route()`](cache.md) does not keep their answers, unless you set `user`, and [`idempotency()`](time-limits.md#repeated-requests) keeps the answers of each `req.apiKey.id` apart.
* To limit each key, put this after the check: `rateLimit({ max: 600, key: (req) => req.apiKey.id })`.

---

[All guides](README.md)
