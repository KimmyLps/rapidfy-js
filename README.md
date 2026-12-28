# RapidfyJS

[![npm version](https://badge.fury.io/js/rapidfy-js.svg)](https://badge.fury.io/js/rapidfy-js)
[![CI Node.js Package](https://github.com/KimmyLps/rapidfy-js/actions/workflows/ci-package.yml/badge.svg?branch=main&event=push)](https://github.com/KimmyLps/rapidfy-js/actions/workflows/ci-package.yml)

A fast web framework for [Node.js](https://nodejs.org). Describe a route once, and RapidfyJS validates its requests and documents it.

```javascript
const rapidfyJs = require('rapidfy-js');

const app = rapidfyJs();
app.use(rapidfyJs.json());

app.post('/users', {
  summary: 'Create a user',
  schema: { body: { name: 'required|string|max:255', email: 'required|email' } },
}, (req, res) => {
  res.status(201).json({ data: req.valid.body });
});

app.docs({ info: { title: 'My API', version: '1.0.0' } });
app.listen(3000, () => console.log('Open http://localhost:3000/docs'));
```

A request with a missing name gets a 400 answer that says so, and `/docs` shows a page where you can try the route.

* [Install](#install)
* [Routing](#routing)
* [Middleware](#middleware)
* [Validation](#validation)
* [API documentation](#api-documentation)
* [Requests and responses](#requests-and-responses)
* [File uploads](#file-uploads)
* [Errors](#errors)
* [Databases](#databases)
* [Going to production](#going-to-production)

Upgrading from 1.x? Read the [changelog](CHANGELOG.md) first.

## Install

RapidfyJS needs Node.js 20 or newer. Start a new project:

```bash
npx rapidfy-js new my-app
```

Or add it to an existing one:

```bash
npm install rapidfy-js
```

TypeScript types are included, and names in a path such as `/users/:id` are checked in `req.params`.

## Routing

```javascript
app.get('/users/:id', (req, res) => res.json({ id: req.params.id }));
app.get('/orders/:id(\\d+)', handler);   // Digits only
app.get('/posts/:page?', handler);       // Optional parameter
app.get('/files/*', handler);            // The rest of the path is in req.params['*']
app.route('/notes').get(list).post(create);
```

If several routes match, the one registered first runs. It can call `next()` to continue with the following one.

Routers keep related routes together. Their middleware applies to all of their routes and to no others:

```javascript
const router = rapidfyJs.Router({ prefix: '/api/v1' });
router.use(requireLogin);
router.get('/profile', (req, res) => res.json(req.user));
app.use(router);

app.group('/admin', requireAdmin, (admin) => {
  admin.get('/stats', showStats);
});
```

## Middleware

Middleware runs before the routes, in the order you add it. Give it a path to limit it to that part of the site.

```javascript
app.use(rapidfyJs.logger());
app.use('/api', rapidfyJs.rateLimit({ max: 100, windowMs: 60_000 }));
app.use((req, res, next) => { req.startedAt = Date.now(); next(); });
```

| Function | What it does | Main options |
| --- | --- | --- |
| `json()`, `urlencoded()`, `xml()`, `text()`, `raw()` | Read the body into `req.body` | `limit` (`'1mb'`), `rawBody` |
| `formData()` | Reads forms with files | See [File uploads](#file-uploads) |
| `static(folder)` | Serves files | `maxAge`, `index`, `spa` |
| `cors()` | Allows requests from other websites | `origin`, `credentials`, `methods` |
| `secureHeaders()` | Sets security headers such as a content security policy | Any header name, with a new value or `false` |
| `rateLimit()` | Limits requests per client | `max`, `windowMs`, `key`, `store` |
| `compress()` | Compresses responses with Brotli or gzip | `threshold` (`'1kb'`) |
| `logger()` | Logs requests | `format` (`dev`, `short`, `tiny`, `combined`, `json`), `stream`, `skip` |
| `requestId()` | Adds an id in `req.id` and `X-Request-Id` | `header`, `trustHeader` |

`rateLimit()` counts in memory. If you run several processes, pass a `store` with an `increment(key, windowMs)` method that returns `{ count, resetAt }`.

## Validation

Put rules in a route's `schema`. The checked values are in `req.valid`, which holds only fields that have a rule. Text from the path, the query and forms is converted for `integer`, `numeric`, `boolean` and `array`.

```javascript
app.get('/orders', {
  schema: { query: { page: 'integer|min:1', status: 'in:open,paid' } },
}, (req, res) => res.json(req.valid.query));

app.post('/orders', {
  schema: {
    body: {
      'customer.email': 'required|email',
      items: 'required|array|max:50',
      'items.*.sku': 'required|string|size:8',
      'items.*.quantity': 'required|integer|between:1,99',
    },
  },
}, createOrder);
```

To handle the result yourself, call `req.validate()` in a handler:

```javascript
const result = req.validate('body', { name: 'required|string' }, {
  messages: { 'name.required': 'Tell us your name.' },
});
if (result.error) return res.status(400).json({ errors: result.errors });
```

| Kind | Rules |
| --- | --- |
| Presence | `required`, `nullable` |
| Type | `string`, `numeric`, `integer`, `boolean`, `array`, `object`, `file` |
| Size | `min:n`, `max:n`, `size:n`, `between:a,b` (length of text and lists, value of numbers, `5mb` for files) |
| Format | `email`, `url`, `uuid`, `ip`, `alpha`, `alpha_num`, `date`, `date_format:DD/MM/YYYY HH:mm`, `regex:/^a/i`, `mimes:image/png,image/*` |
| Comparison | `in:a,b`, `not_in:a,b`, `same:other`, `confirmed` (needs a matching `<field>_confirmation`) |

Write an array when a rule contains `|`. Arrays also take regular expressions and functions:

```javascript
{ code: ['required', /^(A|B)\d+$/, (value) => value !== 'A0' || 'This code is reserved.'] }
```

Add your own rules, or switch the messages to Thai:

```javascript
rapidfyJs.addRule('slug', (value) => /^[a-z0-9-]+$/.test(value), '{field} may only contain a-z, 0-9 and "-".');
const app = rapidfyJs({ locale: 'th' }); // กรุณาระบุ Name
```

## API documentation

`app.docs()` serves an interactive page at `/docs` and the OpenAPI 3.1 document at `/openapi.json`. Both are created from your routes and their schemas.

```javascript
app.docs({
  path: '/docs',
  info: { title: 'Shop API', version: '1.2.0', description: 'Orders and products.' },
  securitySchemes: { token: { type: 'http', scheme: 'bearer' } },
  apis: ['./routes/**/*.js'],          // Also read @openapi comments and YAML files
  guard: requireAdmin,                 // Middleware that protects the documentation
});

app.delete('/orders/:id', {
  summary: 'Cancel an order',
  description: 'Paid orders are refunded.',
  tags: ['Orders'],
  security: [{ token: [] }],
  responses: { 204: 'Cancelled', 404: 'No order has this id' },
}, requireLogin, cancelOrder);
```

`security` describes a route; it does not protect it. Add middleware for that, like `requireLogin` above. Set `hidden: true` to leave a route out. If you prefer Swagger UI, pass `ui: 'swagger'`.

## Requests and responses

| Request | |
| --- | --- |
| `req.params`, `req.query`, `req.body`, `req.valid` | Data of the request |
| `req.cookies`, `req.signedCookies` | Cookies |
| `req.bearerToken()`, `req.basicAuth()` | Credentials from the `Authorization` header, or `null` |
| `req.ip`, `req.protocol`, `req.secure` | Connection; set `trustProxy` behind a proxy |
| `req.get(name)`, `req.accepts('text/html')` | Headers |

| Response | |
| --- | --- |
| `res.status(201).json(data)`, `res.send(data)`, `res.sendStatus(204)` | Send data; `send` takes text, buffers, streams and objects |
| `res.redirect(url, status)` | Redirect, 302 by default |
| `res.sendFile(name, { root, maxAge })`, `res.download(path, name)` | Send a file |
| `res.cookie(name, value, { maxAge, signed })`, `res.clearCookie(name)` | Cookies are `HttpOnly` and `SameSite=Lax` unless you change it |
| `res.set(name, value)`, `res.type('json')`, `res.vary(name)` | Headers |

Always pass `root` to `sendFile()` when the name comes from a client. It refuses paths outside that folder.

Send live updates to a browser's `EventSource`:

```javascript
app.get('/progress', (req, res) => {
  const stream = res.sse();
  const timer = setInterval(() => stream.send({ percent: getPercent() }, { event: 'progress' }), 1000);
  stream.onClose(() => clearInterval(timer));
});
```

XML bodies become objects, and numbers in them become numbers: `<order><id>7</id></order>` gives `{ order: { id: 7 } }`.

## File uploads

```javascript
app.use('/photos', rapidfyJs.formData({
  uploadDir: path.join(__dirname, 'uploads'),
  maxFileSize: '10mb',
  maxFiles: 5,
  allowedTypes: ['image/*'],
}));

app.post('/photos', {
  schema: { body: { title: 'string', photo: 'required|file|mimes:image/png,image/jpeg' } },
}, (req, res) => {
  const { photo } = req.valid.body; // { filename, mimetype, size, tempFilePath }
  res.status(201).json({ name: photo.filename, size: photo.size });
});
```

Several files in one field arrive as an array. Use `storage: 'memory'` to get `file.buffer` instead of a file on disk, and `autoCleanup: true` to delete the files after the response. The sender decides what `mimetype` says, so check the content too if it matters.

## Errors

Throw an error anywhere, also in async handlers:

```javascript
throw new rapidfyJs.HttpError(404, 'Order not found');
```

```json
{ "status": "error", "code": 404, "message": "Order not found", "data": null, "metadata": null }
```

Other errors become status 500 and are logged. Their message is hidden when `NODE_ENV=production`. With `NODE_ENV=development`, browsers get a page that shows the failing line.

```javascript
app.onNotFound((req, res) => res.status(404).json({ message: 'Nothing here' }));
app.onError((err, req, res) => res.status(err.status || 500).json({ message: 'Something went wrong' }));
router.use((err, req, res, next) => next(err)); // Four parameters: handles errors of this router
```

## Databases

Install the driver for your database: `npm install pg`, `mysql2` or `mongodb`.

```javascript
await rapidfyJs.connectDB('default', 'postgres', { host: 'localhost', user: 'app', password: '...', database: 'shop' });
const users = await rapidfyJs.pgQuery('SELECT * FROM users WHERE id = $1', [1]);

await rapidfyJs.connectDB('main', 'mysql', { host: 'localhost', user: 'app', database: 'shop' });
const orders = await rapidfyJs.query('SELECT * FROM orders WHERE id IN (?)', [[1, 2]], 'main');

await rapidfyJs.connectDB('logs', 'mongodb', { uri: 'mongodb://localhost:27017/logs' });
const events = await rapidfyJs.mongoDB('logs', 'logs').collection('events').find().toArray();
```

MySQL 8 checks passwords with `caching_sha2_password`, so `mysql2` refuses a connection without TLS. Pass `ssl: {}` with your provider's certificate, or `allowPublicKeyRetrieval: true` for a database on your own machine.

`transaction()` commits when the function finishes and rolls back when it throws (PostgreSQL, MySQL and MariaDB):

```javascript
await rapidfyJs.transaction(async (client) => {
  await client.query('UPDATE accounts SET balance = balance - 10 WHERE id = 1');
  await client.query('UPDATE accounts SET balance = balance + 10 WHERE id = 2');
});
```

`rapidfyJs.db.health()` tells you which connections answer.

## Going to production

```javascript
const app = rapidfyJs({
  trustProxy: 1,                              // One proxy, such as nginx, in front of the app
  cookieSecret: process.env.COOKIE_SECRET,    // For signed cookies
  etag: true,                                 // Answer 304 when a response has not changed
});

app.use(rapidfyJs.secureHeaders());
app.use(rapidfyJs.rateLimit());
app.onClose(() => rapidfyJs.disconnectDB());
app.enableGracefulShutdown();                 // Finish running requests on SIGTERM
```

Set `NODE_ENV=production`, and protect `/docs` with `guard` if the API is not public.

## Contributing

Report bugs and ideas in the [issues](https://github.com/KimmyLps/rapidfy-js/issues). To work on the code:

```bash
git clone https://github.com/KimmyLps/rapidfy-js.git
cd rapidfy-js
npm install
npm test
npm run dev   # Starts examples/v1 with documentation at http://localhost:3000/docs
```

## License

[MIT](LICENSE). The documentation page includes the [JetBrains Mono](https://github.com/JetBrains/JetBrainsMono) and [Anuphan](https://github.com/cadsondemak/Anuphan) fonts under the SIL Open Font License and [Swagger UI](https://github.com/swagger-api/swagger-ui) under the Apache License 2.0.
