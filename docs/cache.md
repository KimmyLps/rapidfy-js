# Cache

A route that asks the database for the same thing again and again can keep its answer. `clear()` removes answers by group when the data changes:

```javascript
const cache = rapidfyJs.cache({ store: rapidfyJs.redisCache(redis) });

app.get('/products', cache.route({ expiresIn: '5m', groups: 'products' }), listProducts);
app.get('/products/:id', cache.route({
  expiresIn: '1h',
  groups: (req) => ['products', `product:${req.params.id}`],
}), showProduct);

app.put('/products/:id', async (req, res) => {
  await saveProduct(req.params.id, req.body);
  await cache.clear(`product:${req.params.id}`);    // Or several: cache.clear('products', 'home')
  res.sendStatus(204);
});
```

`redis` is a connected client, as for [`rateLimit()`](middleware.md). Without a `store`, answers are in the memory of one process, and `clear()` only reaches that one. `cache.clearAll()` clears everything.

The header `X-Cache` shows what happened: `HIT` is an answer from the cache, `MISS` one from your handler, and with `BYPASS` the cache was not used. If many visitors ask for the same thing at once, the handler runs once in every process and the others wait for its answer.

## Logged-in users

An answer for one user must not reach another. So, by default, requests with a cookie, an `Authorization` header, an [API key](api-keys.md) or `req.user` do not use the cache. Say what is right for the route:

| `user` | |
| --- | --- |
| `false` | The answer is the same for everyone, also with a login or cookies |
| `true` | Every user has their own answer, by `req.user.sub` or `req.user.id` |
| `(req) => req.session.userId` | The same with a login of your own, such as `(req) => req.apiKey.id` |

Put `cache.route()` after the login. Whatever comes after it does not run for an answer from the cache.

## What is kept

| Option of `cache.route()` | |
| --- | --- |
| `expiresIn` | Seconds, or a text such as `'5m'`; `'1m'` by default |
| `groups` | Names for `clear()`: a text, a list, or a function of the request |
| `user` | See above |
| `key` | What else the answer depends on, e.g. `(req) => req.get('accept-language')` |

* Every address has its own answer, including the host and the query, so let your proxy pass on the `Host` header, as in [Going to production](production.md). If the handler reads anything else, such as a header, return it from `key`.
* Only answers to `GET` with status 200 and up to 1 MB are kept; `cache({ maxSize })` changes the size. Answers that set a cookie, have `Cache-Control: no-store` or `private`, or a `Vary` header without a `key`, are not kept. `private` is fine with an answer per user.
* Clear a group after the change is saved, and after a transaction has ended. An answer that was being prepared before `clear()` is not kept.
* While Redis does not answer, routes work without the cache. `clear()` then fails, and old answers can come back with Redis until they expire.
* Applications that share a Redis server need their own `redisCache(redis, { prefix: 'shop:' })`.

For another database, pass a `store` with the methods `get`, `set`, `versions` and `clear`; the TypeScript type `CacheStore` describes them.

---

[All guides](README.md)
