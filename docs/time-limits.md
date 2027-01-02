# Time limits and repeated requests

## Time limits

A slow database or service should not keep visitors waiting forever. Set a limit for the application, and another one for routes that need it:

```javascript
const app = rapidfyJs({ timeout: 30_000 });          // Milliseconds; no limit by default

app.get('/rates', { timeout: 3000 }, async (req, res) => {
  const response = await fetch('https://example.com/rates', { signal: req.signal });
  res.json(await response.json());
});
app.post('/import', { timeout: 0 }, importEverything); // No limit
```

After the limit the client gets status 503, through your [error handlers](errors.md) if you have any. The limit covers everything until the answer starts, including middleware and reading the body, so give routes with large uploads more time. Downloads and live updates that have started are not cut off.

JavaScript cannot stop a running function from outside. `req.signal` is an [`AbortSignal`](https://nodejs.org/api/globals.html#class-abortsignal) that tells it to stop, when the time is over and also when the client leaves. Pass it to `fetch()` and everything else that takes a `signal`, and check it in long loops with `req.signal.throwIfAborted()`. Work that ignores it continues, but its answer is dropped.

## Repeated requests

People click "Pay" twice, and apps send a request again when the connection breaks. `idempotency()` makes sure that the work is done once:

```javascript
app.post('/payments', auth.requireLogin, rapidfyJs.idempotency({
  store: rapidfyJs.redisIdempotency(redis),
}), async (req, res) => {
  const payment = await charge(req.body, { idempotencyKey: req.idempotencyKey });
  res.status(201).json(payment);
});
```

The client creates a random key for every operation, and sends the same key when it tries again:

```javascript
const key = crypto.randomUUID(); // Once per payment, not once per click
await fetch('/payments', { method: 'POST', headers: { 'Idempotency-Key': key, 'Content-Type': 'application/json' }, body });
```

| The request comes again | Answer |
| --- | --- |
| After the first one was answered | The same answer, with the header `Idempotency-Replayed: true` |
| While the first one is running | 409 with `Retry-After` |
| With the same key but other data | 422 |
| Without a key | 400 |

| Option | |
| --- | --- |
| `store` | `redisIdempotency(client, { prefix, timeout })`. By default, answers are in the memory of one process and are lost when it stops |
| `expiresIn` | How long answers are kept; `'24h'` by default |
| `required` | With `false`, requests without a key run without protection |
| `user` | Whose key it is, e.g. `(req) => req.session.userId`, so that nobody gets the answer of someone else. By default `req.user.sub`, `req.user.id` or `req.apiKey.id`, or else the `Authorization` header |
| `keepAnswer` | `(status, req) => boolean`, which answers are final. By default all except 4xx |

* Put it after the login, which has to set `req.user`, and after the middleware that reads the body. If your login uses cookies and does not set `req.user`, pass `user`.
* After a 4xx the request can run again with the same key, because a refusal should not have changed anything. After a 5xx, also that of a time limit, nobody knows how far the work got, so the client gets the same error again. It should check what happened before it tries with a new key.
* If the client leaves, the work continues, so that the next try gets the answer. `req.signal` then only stops it at the time limit.
* If the server crashes during the work, the key is free again after a minute, and the work can run a second time. Pass `req.idempotencyKey` on to your payment provider, as above, or save it in a `UNIQUE` column.
* While the store does not answer, requests get status 503 and do not run.
* Answers over 1 MB are not kept. Repeating such a request gives 409, and the work does not run again.

For another database, pass a `store` with the methods `start`, `renew`, `save` and `release`; the TypeScript type `IdempotencyStore` describes them.

---

[All guides](README.md)
