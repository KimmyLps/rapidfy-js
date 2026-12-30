# Middleware

Middleware runs before the routes, in the order you add it. Give it a path to limit it to that part of the site.

```javascript
app.use(rapidfyJs.logger());
app.use('/api', rapidfyJs.rateLimit({ max: 100, windowMs: 60_000 }));
app.use((req, res, next) => { req.startedAt = Date.now(); next(); });
```

| Function | What it does | Main options |
| --- | --- | --- |
| `json()`, `urlencoded()`, `xml()`, `text()`, `raw()` | Read the body into `req.body` | `limit` (`'1mb'`), `rawBody` |
| `formData()` | Reads forms with files | See [File uploads](file-uploads.md) |
| `static(folder)` | Serves files | `maxAge`, `index`, `spa` |
| `cors()` | Allows requests from other websites | `origin`, `credentials`, `methods` |
| `secureHeaders()` | Sets security headers such as a content security policy | Any header name, with a new value or `false` |
| `rateLimit()` | Limits requests per client | `max`, `windowMs`, `key`, `store`, `passOnStoreError` |
| `compress()` | Compresses responses with Brotli or gzip | `threshold` (`'1kb'`) |
| `cache().route()` | Keeps the answers of routes | See [Cache](cache.md) |
| `logger()` | Logs requests | `format` (`dev`, `short`, `tiny`, `combined`, `json`), `stream`, `skip` |
| `idempotency()` | Runs a request only once, however often it is sent | See [Repeated requests](time-limits.md#repeated-requests) |
| `requestId()` | Adds an id in `req.id` and `X-Request-Id` | `header`, `trustHeader` |

`rateLimit()` counts requests by IP address, and for IPv6 by the /64 network, because one visitor has all of its addresses. Pass `key` to count by something else.

The counts are in the memory of one process. If you run several, let them count together in Redis, with a client of the [`redis`](https://www.npmjs.com/package/redis) or [`ioredis`](https://www.npmjs.com/package/ioredis) package:

```javascript
const redis = require('redis').createClient({ url: process.env.REDIS_URL });
redis.on('error', (err) => console.error('Redis:', err.message));
await redis.connect();

app.use(rapidfyJs.rateLimit({ max: 100, store: rapidfyJs.redisStore(redis) }));
app.use('/search', rapidfyJs.rateLimit({ max: 10, store: rapidfyJs.redisStore(redis, { prefix: 'search:' }) }));
```

Every limit needs its own `prefix`. While Redis does not answer, requests get status 503. Set `passOnStoreError: true` to let them through without a limit instead; keep the default for a login route, where the limit stops people from guessing passwords.

For another database, pass a `store` with an `increment(key, windowMs)` method that returns `{ count, resetAt }`.

---

[All guides](README.md)
