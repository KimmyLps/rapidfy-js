# Requests and responses

| Request | |
| --- | --- |
| `req.params`, `req.query`, `req.body`, `req.valid` | Data of the request |
| `req.cookies`, `req.signedCookies` | Cookies |
| `req.bearerToken()`, `req.basicAuth()` | Credentials from the `Authorization` header, or `null` |
| `req.ip`, `req.protocol`, `req.secure` | Connection; set `trustProxy` behind a proxy |
| `req.get(name)`, `req.accepts('text/html')` | Headers |
| `req.signal` | Tells slow work to stop; see [Time limits](time-limits.md#time-limits) |

| Response | |
| --- | --- |
| `res.status(201).json(data)`, `res.send(data)`, `res.sendStatus(204)` | Send data; `send` takes text, buffers, streams and objects |
| `res.redirect(url, status)` | Redirect, 302 by default |
| `res.sendFile(name, { root, maxAge })`, `res.download(path, name)` | Send a file; `maxAge` is in seconds |
| `res.cookie(name, value, { maxAge, signed })`, `res.clearCookie(name)` | `maxAge` is in seconds. Cookies are `HttpOnly` and `SameSite=Lax` unless you change it |
| `res.set(name, value)`, `res.type('json')`, `res.vary(name)` | Headers |

Always pass `root` to `sendFile()` when the name comes from a client. It refuses paths outside that folder, and upper and lower case count on every system.

## Live updates

Send live updates to a browser's `EventSource`:

```javascript
app.get('/progress', (req, res) => {
  const stream = res.sse();
  const timer = setInterval(() => stream.send({ percent: getPercent() }, { event: 'progress' }), 1000);
  stream.onClose(() => clearInterval(timer));
});
```

## XML

XML bodies become objects, and numbers in them become numbers: `<order><id>7</id></order>` gives `{ order: { id: 7 } }`.

---

[All guides](README.md)
