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
* [Login and roles](#login-and-roles)
* [API documentation](#api-documentation)
* [Typed client](#typed-client)
* [WebSocket](#websocket)
* [Background jobs](#background-jobs)
* [Plugins](#plugins)
* [Time limits and repeated requests](#time-limits-and-repeated-requests)
* [Cache](#cache)
* [Requests and responses](#requests-and-responses)
* [File uploads](#file-uploads)
* [Errors](#errors)
* [Databases](#databases)
* [Traces, metrics and logs](#traces-metrics-and-logs)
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

TypeScript types are included (TypeScript 5.3 or newer). Names in a path such as `/users/:id` are checked in `req.params`, and `req.valid` gets its [types from the rules](#types-from-the-rules).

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
| `rateLimit()` | Limits requests per client | `max`, `windowMs`, `key`, `store`, `passOnStoreError` |
| `compress()` | Compresses responses with Brotli or gzip | `threshold` (`'1kb'`) |
| `cache().route()` | Keeps the answers of routes | See [Cache](#cache) |
| `logger()` | Logs requests | `format` (`dev`, `short`, `tiny`, `combined`, `json`), `stream`, `skip` |
| `idempotency()` | Runs a request only once, however often it is sent | See [Repeated requests](#repeated-requests) |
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

Optional fields that were left empty, such as `?page=` for an `integer` or `null` without `nullable`, are not in `req.valid`. A list of choices needs both rules: `array|in:a,b`.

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

### Types from the rules

TypeScript reads the rules, so you do not write the types a second time:

```typescript
app.post('/orders', {
  schema: {
    query: { notify: 'boolean' },
    body: { 'customer.email': 'required|email', kind: 'required|in:gift,normal', 'items.*.quantity': 'required|integer' },
  },
}, (req, res) => {
  req.valid.query.notify;  // boolean | undefined
  req.valid.body;          // { customer: { email: string }; kind: 'gift' | 'normal'; items?: { quantity: number }[] }
  req.valid.body.knid;     // Error: no such field
});
```

It works the same in `app.ws()` and `req.validate()`. If the rules are in a constant, add `as const`. `Infer` gives the type a name:

```typescript
const orderRules = { id: 'required|integer', note: 'nullable|string' } as const;
type Order = rapidfyJs.Infer<typeof orderRules>; // { id: number; note?: string | null }
```

Fields without a rule for their type, such as `required` alone or only a function, are `any`. A `file` field is one file or a list, because a client can send several; with `array|file` it is always a list.

## Login and roles

`auth()` creates and checks JSON Web Tokens (JWT), without extra packages. The secret needs at least 32 bytes: `node -p "crypto.randomBytes(32).toString('hex')"`.

```javascript
const auth = rapidfyJs.auth({ secret: process.env.JWT_SECRET, expiresIn: '1h' });

app.post('/login', {
  schema: { body: { email: 'required|email', password: 'required|string' } },
}, rapidfyJs.rateLimit({ max: 10 }), async (req, res) => {
  const { email, password } = req.valid.body;
  const user = await findUser(email);
  // Also call this for an unknown user, so that the time it takes does not reveal who has an account.
  if (!await rapidfyJs.verifyPassword(password, user?.passwordHash)) {
    throw new rapidfyJs.HttpError(401, 'Wrong email or password');
  }
  res.json({ token: auth.sign({ sub: user.id, roles: user.roles }) });
});

app.get('/me', auth.requireLogin, (req, res) => res.json(req.user));
app.delete('/users/:id', auth.requireRole('admin'), removeUser);
app.group('/reports', auth.requireRole('admin', 'editor'), (reports) => { /* ... */ });
```

Clients send the token as `Authorization: Bearer <token>`. Store passwords with `await rapidfyJs.hashPassword(password)`, never as plain text. Anyone can read what is inside a token, so do not put secrets in it.

| | |
| --- | --- |
| `auth.requireLogin` | Sets `req.user` to the claims of the token, or answers 401 |
| `auth.requireRole('admin', 'editor')` | Also answers 403 unless the user has one of the roles, in `user.roles` or `user.role` |
| `auth.optionalLogin` | Lets visitors in with `req.user = null`; a wrong or expired token still gets 401 |
| `auth.closeOnExpiry(socket, code, reason)` | Closes a [WebSocket](#websocket) when its token expires |
| `auth.sign(claims, { expiresIn })`, `auth.verify(token)` | Create and check a token yourself |

| Option | |
| --- | --- |
| `secret` | A list replaces a secret without logging everyone out: the first one signs, all of them verify |
| `expiresIn` | Seconds, or `'30s'`, `'15m'`, `'12h'`, `'7d'`; one hour by default |
| `loadUser` | `async (claims, req) => user`, the value for `req.user`. Return nothing to refuse the token |
| `getToken` | Where the token is, e.g. `(req) => req.cookies.token` |
| `getRoles` | Where the roles are, e.g. `(user) => user.permissions` |
| `issuer`, `audience` | Added to new tokens and required in received ones |
| `sessions` | Turns on [refresh tokens and logout](#refresh-tokens-and-logout) |

A token from `sign()` stays valid until it expires, even if the user is deleted or loses a role. Use `loadUser` to look the user up on every request when that has to take effect at once.

### Refresh tokens and logout

With `sessions`, users stay logged in without a token that is valid for weeks: the access token is short, and a refresh token gets the next one.

```javascript
const auth = rapidfyJs.auth({
  secret: process.env.JWT_SECRET,
  expiresIn: '15m',
  sessions: { expiresIn: '30d', store: rapidfyJs.redisSessions(redis) },
});

app.post('/login', async (req, res) => {
  const user = await checkPassword(req.body);                       // As above
  res.json(await auth.login({ sub: user.id, roles: user.roles }));  // { token, refreshToken, expiresIn, refreshExpiresIn }
});

app.post('/refresh', async (req, res) => {
  res.json(await auth.refresh(req.body.refreshToken, async ({ sub }) => {
    const user = await findUserById(sub);
    return user && { roles: user.roles };                           // Up-to-date roles; nothing ends the session
  }));
});

app.post('/logout', async (req, res) => {
  await auth.logout(req.body.refreshToken);
  res.sendStatus(204);
});
```

| | |
| --- | --- |
| `auth.login(claims)` | Starts a session. `sub` must be the id of the user |
| `auth.refresh(refreshToken, renewClaims)` | Gives new tokens, or fails with 401. Without `renewClaims` the claims stay the same |
| `auth.logout(refreshToken)` | Ends this session. A wrong token is ignored |
| `auth.logoutAll(userId)` | Ends all sessions of a user, e.g. after a new password |

| Option of `sessions` | |
| --- | --- |
| `store` | `redisSessions(client, { prefix, timeout })`. By default, sessions are in the memory of one process and end when it stops |
| `expiresIn` | How long a login lasts without a refresh; `'30d'` by default. Every refresh starts it again |
| `instantLogout` | Looks the session up on every request, so a logout also stops the access token. With `false` that saves a query, but the access token works until it expires |
| `reuseWindow` | Seconds in which the previous refresh token still works (`10`), for two tabs that refresh together or an answer that got lost |

A refresh token works once, so the client must store the new one each time. If an old one comes back after the `reuseWindow`, somebody has a copy: the session ends, and the user has to log in again. While the store does not answer, requests with a session get status 503.

In a browser, keep the refresh token away from scripts, in a cookie: `res.cookie('refresh', refreshToken, { maxAge: refreshExpiresIn, secure: true, sameSite: 'strict' })`.

When a session ends, its [WebSockets](#websocket) are closed with code 4002 and the reason "Session ended", also on other servers that use the same Redis. They stay open while the session lasts, so they do not need `closeOnExpiry()`. If a server misses the message, e.g. because Redis was away, it notices within a minute.

For another database, pass a `store` with the methods `create`, `get`, `replace`, `delete` and `deleteUser`; the TypeScript type `SessionStore` describes them. `publish` and `subscribe` are optional: without them, other servers close the WebSockets within a minute instead of at once.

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
}, auth.requireLogin, cancelOrder);
```

`security` describes a route; it does not protect it. Add middleware for that, like `auth.requireLogin` above. Set `hidden: true` to leave a route out. If you prefer Swagger UI, pass `ui: 'swagger'`.

## Typed client

Web pages can call the API with functions that know every route. `app.client()` writes them from your routes when the application starts:

```javascript
app.client('public/api.js'); // And its types: public/api.d.ts
```

```javascript
import { createClient, ApiError } from './api.js';

const api = createClient();
const { data } = await api.get('/orders', { query: { status: 'open' } });
await api.delete('/orders/:id', { params: { id: 7 } });

try {
  await api.post('/orders', { body: { items: [] } });
} catch (err) {
  if (err instanceof ApiError) console.log(err.status, err.errors); // 400 { 'customer.email': ['Customer email is required.'] }
}
```

The editor completes paths and fields, also in JavaScript, and TypeScript refuses a wrong one. The file needs no other package and no build step: `<script type="module">` can import it. If your pages have their own project, write it there, e.g. `app.client('../web/src/api.js')`.

* The answer has a type if the route describes it: `responses: { 200: { schema: { 'data.*.id': 'required|integer' } } }`. Otherwise it is `any`. The description is not compared with what the handler sends.
* Fields that take files accept a `File` or `Blob`, and the client then sends a form. You can also pass a `FormData`.
* Commit both files, or write them before you deploy: nothing is written when `NODE_ENV=production`. Routes with `hidden: true` are left out.
* Without access to the code, use the address or a copy of the OpenAPI document: `npx rapidfy-js client http://localhost:3000/openapi.json src/api.js`.

| Option of `createClient()` | |
| --- | --- |
| `baseUrl` | Address of the API; by default the site of the page. Another site needs [`cors()`](#middleware) |
| `headers` | An object, or a function for values that change: ``() => ({ authorization: `Bearer ${token}` })`` |
| `credentials` | `'include'` sends cookies to another site |
| `fetch` | Your own function in place of `fetch()`, e.g. to refresh a login and try again |

Each call also takes `headers` and `signal`, e.g. `signal: AbortSignal.timeout(5000)`. `Input<'post', '/orders'>` and `Output<'post', '/orders'>` are the types of a route.

## WebSocket

`app.ws()` opens connections that stay open, for chats, games and live pages. Try `node examples/chat`.

```javascript
app.ws('/chat/:room', auth.requireLogin, (socket, req) => {
  const { room } = req.params;
  socket.join(room);
  socket.onMessage((text) => socket.broadcast(room, { from: req.user.sub, text })); // Everyone else in the room
  socket.onClose(() => app.sockets.broadcast(room, { left: req.user.sub }));
});

app.post('/news', auth.requireRole('admin'), (req, res) => {
  res.json({ receivers: app.sockets.broadcast('news', req.body) }); // From anywhere in the application
});
```

In the browser: `new WebSocket('wss://example.com/chat/1')`. Middleware runs before the connection opens, also that of the application and the router, and can refuse it with a normal answer such as 401.

| Socket | |
| --- | --- |
| `socket.send(data)` | Text and buffers are sent as they are, everything else as JSON |
| `socket.onMessage((data, { isBinary }) => ...)` | Text arrives as a string, bytes as a buffer |
| `socket.onClose((code, reason) => ...)`, `socket.close(code, reason)` | Use codes from 4000 to 4999 for your own reasons |
| `socket.join(room)`, `socket.leave(room)`, `socket.broadcast(room, data)` | Rooms; a closed connection leaves them by itself |
| `app.sockets.broadcast(room, data)`, `app.sockets.in(room)`, `app.sockets.size` | All open connections; `broadcast` returns the number of receivers |
| `app.sockets.count(room)` | Number of connections in a room. Someone with two open tabs counts twice |
| `app.sockets.onCount((room, count) => ...)` | Runs shortly after that number changed |

| Option, as in `app.ws(path, { json: true }, handler)` | |
| --- | --- |
| `json` | Parse every text message, and close the connection when it is not JSON |
| `schema` | Rules for `params` and `query`. Check messages yourself |
| `origin` | Other websites that may connect, like in `cors()`. By default only pages of the same host can |
| `maxPayload`, `maxBuffer` | Largest message from a client (`'1mb'`); data that may wait for a slow client before it is cut off (`'16mb'`) |
| `heartbeat` | Milliseconds between checks that the client is still there (`30000`) |
| `protocols` | Subprotocols, best first |

Browsers cannot send an `Authorization` header with a WebSocket. Put the token in a cookie and read it with `getToken: (req) => req.bearerToken() || req.cookies.token`. Login is only checked when the connection opens. With [`sessions`](#refresh-tokens-and-logout) the connection closes when the user logs out. Without them, close it when the token ends, and with `socket.close()` when the user loses access:

```javascript
app.ws('/chat/:room', auth.requireLogin, (socket, req) => {
  auth.closeOnExpiry(socket); // Code 4001, "Token expired"
  // ...
});
```

An error in a callback closes that connection only. For a server of your own, such as HTTPS, add `server.on('upgrade', app.handleUpgrade)`, and call `await app.ready()` first.

### Several processes or servers

Rooms live in the memory of one process. If you run several, let broadcasts reach all of them through Redis, with a client of the [`redis`](https://www.npmjs.com/package/redis) or [`ioredis`](https://www.npmjs.com/package/ioredis) package:

```javascript
const redis = require('redis').createClient({ url: process.env.REDIS_URL });
redis.on('error', (err) => console.error('Redis:', err.message));
await redis.connect();

app.sockets.use(rapidfyJs.redisBroker(redis)); // Before app.listen()
```

`socket.broadcast()` and `app.sockets.broadcast()` stay the same, and `app.sockets.count(room)` counts the connections of all processes. The number that `broadcast()` returns, `app.sockets.in(room)` and `app.sockets.size` only count connections of the same process.

To show how many people are online, let every process tell its own clients:

```javascript
app.sockets.onCount((room, people) => {
  for (const socket of app.sockets.in(room)) socket.send({ people });
});
```

* `listen()` waits until Redis answers. If it does not within `timeout` (`5000` ms), the server reports an `error` and does not start.
* Changes in other processes reach `count()` a moment later. A process that crashed is still counted for up to 20 seconds. While Redis is down, only the connections of the same process remain in the count.
* If Redis fails later, broadcasts still reach the clients of the same process, and the error is logged. What the other processes miss in that time is not sent again, so keep messages that must not get lost in a database.
* Applications that share a Redis server need different names: `redisBroker(redis, { channel: 'shop' })`. The database number does not separate them.
* Anyone who can publish on that Redis server can write to your clients, so do not leave it open to others.

To use something other than Redis, pass an object with `publish(message)` and `subscribe(onMessage, onError)`. `subscribe` may be `async` and returns a function that ends it.

## Background jobs

Visitors should not have to wait for an email to be sent. `jobs()` does such work in the background, and tries again when it fails:

```javascript
const jobs = rapidfyJs.jobs({ store: rapidfyJs.redisJobs(redis) }); // A connected client, as for rateLimit()

const sendReceipt = jobs.define('send-receipt', { attempts: 5, backoff: '30s' }, async ({ orderId }, job) => {
  await mailer.send(await createReceipt(orderId), { signal: job.signal });
});

app.post('/orders', async (req, res) => {
  const order = await createOrder(req.body);
  await sendReceipt.add({ orderId: order.id });
  res.status(201).json(order);
});

app.register(jobs); // Runs the jobs while the application runs
```

The data of a job can be anything that JSON can hold. Without `store`, jobs are in the memory of one process and are lost when it stops, which is enough for development.

### Schedules

```javascript
jobs.define('daily-report', { schedule: '0 8 * * mon-fri', timezone: 'Asia/Bangkok' }, async (data, { scheduledFor }) => {
  await sendReport(scheduledFor);
});
jobs.define('clean-up', { schedule: '15m' }, deleteOldFiles);
```

A schedule is a cron expression (minute, hour, day, month, weekday) or a duration. If several servers share a Redis, only one of them runs each time. If the previous run has not ended, the next one is left out. Runs that were missed while no server was up are made up for once, at the next start.

| Option of `define()` | |
| --- | --- |
| `attempts` | How often a job may run until it works (`3`) |
| `backoff` | Wait before the second attempt (`'10s'`). It doubles each time, up to an hour. Or a function `(attempt, err) => seconds` |
| `concurrency` | Jobs of this kind that one process runs at the same time (`5`) |
| `timeout` | Milliseconds until an attempt counts as failed; no limit by default. The code only stops if it uses `job.signal` |
| `schedule`, `timezone` | See above. The default time zone is that of the server, which is often UTC |
| `catchUp` | `false` skips missed runs of a schedule |

| Method | |
| --- | --- |
| `type.add(data, { delay: '10m' })` | Runs later; `at` takes a `Date` |
| `type.add(data, { id: 'order-7' })` | Adds nothing while a job with this id is waiting or running. Returns `{ id, added }` |
| `type.failed({ limit })` | Jobs that used up their attempts, with their data and error. The last 1000 are kept |
| `type.retry(id)`, `type.remove(id)` | Runs a failed job again; deletes a waiting or failed one |
| `type.counts()` | `{ waiting, delayed, running, failed }` |

`type` is what `define()` returns, such as `sendReceipt`. The second parameter of the function has the `id`, `attempt`, `attempts`, `createdAt`, `signal` and, for a schedule, `scheduledFor`.

* **A job can run twice**, for example if a server crashes just before it is done. Write it so that this does no harm: check whether the receipt was sent, or pass the job's `id` to the payment service as its idempotency key.
* If trying again is pointless, throw an error with `retry: false`: `throw Object.assign(new Error('Unknown address'), { retry: false })`.
* Failures are printed. To handle them yourself, pass `jobs({ onError: (err, job, next) => ... })`. Without `next`, the job will not run again; without `job`, Redis has a problem.
* With [`app.observe()`](#traces-metrics-and-logs), every attempt is a trace with its queries as steps, `job_duration_seconds` measures jobs by name and result, and failures are in the log.
* When the application closes, running jobs may finish within its `timeout`. After that, `job.signal` is aborted and they go back into the queue. If a server crashes, others take its jobs over after 30 seconds. Code that blocks the process for that long looks like a crash too.
* Applications that share a Redis server need different names: `redisJobs(redis, { prefix: 'shop:' })`. Set `maxmemory-policy noeviction` in Redis, or it may delete jobs when its memory is full, and turn on [persistence](https://redis.io/docs/latest/operate/oss_and_stack/management/persistence/) to keep them when Redis itself restarts.

Heavy work slows down the requests of the same process, so give it one of its own. Define the jobs in a file that both load. The web server only adds jobs and does not call `app.register(jobs)`, and the worker is:

```javascript
// worker.js
const { jobs } = require('./jobs');

jobs.start();
process.once('SIGTERM', () => jobs.stop().then(() => process.exit(0)));
```

## Plugins

A plugin is a function that receives the application, so it can add anything you can: routes, middleware, WebSockets, or methods of its own.

```javascript
// rapidfy-plugin-mailer
module.exports = {
  name: 'mailer',
  requires: [],                       // Names of plugins that must be registered before
  register(app, options) {
    const mailer = createMailer(options);
    app.onStart(() => mailer.connect());  // listen() waits for this
    app.onClose(() => mailer.disconnect());
    app.extend({
      app: { mailer },
      request: { get language() { return this.get('accept-language') || 'en'; } },
      response: { ok(data) { return this.json({ status: 'success', data }); } },
    });
    app.get('/mail/status', (req, res) => res.ok({ connected: mailer.connected }));
  },
};
```

```javascript
app.register(require('rapidfy-plugin-mailer'), { from: 'shop@example.com' });
```

* `register` must not be `async`, so that middleware always runs in the order it was added. Slow work goes in `app.onStart()`. If that fails, the server reports an `error` and does not start.
* `extend()` refuses names that already exist, so two plugins cannot overwrite each other without notice. Check for an optional plugin with `app.hasPlugin('mailer')`.
* A plugin can also be just a function: `app.register((app, options) => { ... })`.
* To publish one on npm, call it `rapidfy-plugin-<name>` and list `rapidfy-js` in its `peerDependencies`.

## Time limits and repeated requests

### Time limits

A slow database or service should not keep visitors waiting forever. Set a limit for the application, and another one for routes that need it:

```javascript
const app = rapidfyJs({ timeout: 30_000 });          // Milliseconds; no limit by default

app.get('/rates', { timeout: 3000 }, async (req, res) => {
  const response = await fetch('https://example.com/rates', { signal: req.signal });
  res.json(await response.json());
});
app.post('/import', { timeout: 0 }, importEverything); // No limit
```

After the limit the client gets status 503, through your [error handlers](#errors) if you have any. The limit covers everything until the answer starts, including middleware and reading the body, so give routes with large uploads more time. Downloads and live updates that have started are not cut off.

JavaScript cannot stop a running function from outside. `req.signal` is an [`AbortSignal`](https://nodejs.org/api/globals.html#class-abortsignal) that tells it to stop, when the time is over and also when the client leaves. Pass it to `fetch()` and everything else that takes a `signal`, and check it in long loops with `req.signal.throwIfAborted()`. Work that ignores it continues, but its answer is dropped.

### Repeated requests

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
| `user` | Whose key it is, e.g. `(req) => req.session.userId`, so that nobody gets the answer of someone else. By default `req.user.sub` or `req.user.id`, or else the `Authorization` header |
| `keepAnswer` | `(status, req) => boolean`, which answers are final. By default all except 4xx |

* Put it after the login, which has to set `req.user`, and after the middleware that reads the body. If your login uses cookies and does not set `req.user`, pass `user`.
* After a 4xx the request can run again with the same key, because a refusal should not have changed anything. After a 5xx, also that of a time limit, nobody knows how far the work got, so the client gets the same error again. It should check what happened before it tries with a new key.
* If the client leaves, the work continues, so that the next try gets the answer. `req.signal` then only stops it at the time limit.
* If the server crashes during the work, the key is free again after a minute, and the work can run a second time. Pass `req.idempotencyKey` on to your payment provider, as above, or save it in a `UNIQUE` column.
* While the store does not answer, requests get status 503 and do not run.
* Answers over 1 MB are not kept. Repeating such a request gives 409, and the work does not run again.

For another database, pass a `store` with the methods `start`, `renew`, `save` and `release`; the TypeScript type `IdempotencyStore` describes them.

## Cache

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

`redis` is a connected client, as for [`rateLimit()`](#middleware). Without a `store`, answers are in the memory of one process, and `clear()` only reaches that one. `cache.clearAll()` clears everything.

The header `X-Cache` shows what happened: `HIT` is an answer from the cache, `MISS` one from your handler, and with `BYPASS` the cache was not used. If many visitors ask for the same thing at once, the handler runs once in every process and the others wait for its answer.

### Logged-in users

An answer for one user must not reach another. So, by default, requests with a cookie, an `Authorization` header or `req.user` do not use the cache. Say what is right for the route:

| `user` | |
| --- | --- |
| `false` | The answer is the same for everyone, also with a login or cookies |
| `true` | Every user has their own answer, by `req.user.sub` or `req.user.id` |
| `(req) => req.session.userId` | The same with a login of your own, such as an API key in another header |

Put `cache.route()` after the login. Whatever comes after it does not run for an answer from the cache.

### What is kept

| Option of `cache.route()` | |
| --- | --- |
| `expiresIn` | Seconds, or a text such as `'5m'`; `'1m'` by default |
| `groups` | Names for `clear()`: a text, a list, or a function of the request |
| `user` | See above |
| `key` | What else the answer depends on, e.g. `(req) => req.get('accept-language')` |

* Every address has its own answer, including the host and the query, so let your proxy pass on the `Host` header, as [below](#going-to-production). If the handler reads anything else, such as a header, return it from `key`.
* Only answers to `GET` with status 200 and up to 1 MB are kept; `cache({ maxSize })` changes the size. Answers that set a cookie, have `Cache-Control: no-store` or `private`, or a `Vary` header without a `key`, are not kept. `private` is fine with an answer per user.
* Clear a group after the change is saved, and after a transaction has ended. An answer that was being prepared before `clear()` is not kept.
* While Redis does not answer, routes work without the cache. `clear()` then fails, and old answers can come back with Redis until they expire.
* Applications that share a Redis server need their own `redisCache(redis, { prefix: 'shop:' })`.

For another database, pass a `store` with the methods `get`, `set`, `versions` and `clear`; the TypeScript type `CacheStore` describes them.

## Requests and responses

| Request | |
| --- | --- |
| `req.params`, `req.query`, `req.body`, `req.valid` | Data of the request |
| `req.cookies`, `req.signedCookies` | Cookies |
| `req.bearerToken()`, `req.basicAuth()` | Credentials from the `Authorization` header, or `null` |
| `req.ip`, `req.protocol`, `req.secure` | Connection; set `trustProxy` behind a proxy |
| `req.get(name)`, `req.accepts('text/html')` | Headers |
| `req.signal` | Tells slow work to stop; see [Time limits](#time-limits) |

| Response | |
| --- | --- |
| `res.status(201).json(data)`, `res.send(data)`, `res.sendStatus(204)` | Send data; `send` takes text, buffers, streams and objects |
| `res.redirect(url, status)` | Redirect, 302 by default |
| `res.sendFile(name, { root, maxAge })`, `res.download(path, name)` | Send a file; `maxAge` is in seconds |
| `res.cookie(name, value, { maxAge, signed })`, `res.clearCookie(name)` | `maxAge` is in seconds. Cookies are `HttpOnly` and `SameSite=Lax` unless you change it |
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

A route checks its `schema` before its own middleware runs, so `formData()` has to come first, as above. If only users may upload, check the login before the files are read:

```javascript
app.use('/photos', auth.requireLogin, rapidfyJs.formData({ uploadDir }));
```

If the request is answered with an error, or repeats one that [`idempotency()`](#repeated-requests) has answered, its files are deleted. Several files in one field arrive as an array. Use `storage: 'memory'` to get `file.buffer` instead of a file on disk, and `autoCleanup: true` to delete the files after the response. The sender decides what `mimetype` says, so check the content too if it matters.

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

## Traces, metrics and logs

`app.observe()` shows what happens inside your application: which requests are slow, which step takes the time, and what was logged on the way. It needs no extra packages.

```javascript
app.observe({
  service: 'shop',
  traces: { endpoint: 'http://localhost:4318' },     // An OpenTelemetry collector
  metrics: { guard: auth.requireRole('monitor') },   // For Prometheus, at /metrics
  skip: (req) => req.url === '/health',              // Not in traces and logs
});

app.post('/orders', async (req, res) => {
  const price = await req.trace('calculate price', () => calculatePrice(req.body));
  req.log.info('Order created', { price });
  res.status(201).json({ price });
});
```

**Traces** show each request as a line of steps with their duration. SQL queries, MongoDB commands and calls with `fetch()` become steps by themselves; wrap anything else in `req.trace(name, fn)`. `fetch()` also passes the trace on, so that other services appear in it.

* Spans go to `endpoint` as OTLP over HTTP with JSON, usually port 4318. Jaeger, Grafana Tempo and the OpenTelemetry Collector accept it. Without an endpoint nothing is sent, but logs still have trace ids.
* Queries are sent without their values, and addresses without the part after `?`, because both can contain personal data. Traces and logs do contain the IP address of the visitor, and the full path.
* `sampleRate: 0.1` sends one in ten traces. A caller that sends a `traceparent` header decides for its own trace; `trustHeader: false` ignores the header, for a service that strangers call directly.
* Call `observe()` before `connectDB()` to see MongoDB commands. Queries only become steps inside a request or `app.trace()`.

**Logs** are lines of JSON, or text when you look at them in a terminal. Each has the `trace_id` of its request, and `request_id` with `requestId()`. Every request also gets a line, so you do not need `logger()`, and errors with status 500 and above are logged here with their stack. In code that has no `req`, use `app.log`: it finds the running request.

**Metrics** count requests by route and status, and measure database queries, `fetch()`, open WebSockets, memory, CPU and the event loop. Add your own:

```javascript
const orders = app.metrics.counter('orders_total', { help: 'Paid orders' });
orders.add(1, { method: 'card' });   // Labels need few different values: no user ids
```

`/metrics` only exists if you set `metrics`; `metrics: true` opens it to everyone who can reach the server. If you run several processes, each has its own numbers.

| | |
| --- | --- |
| `req.log.info(message, fields)`, also `debug`, `warn`, `error` | Writes a line. Pass an error as `fields` to log its stack |
| `req.trace(name, attributes, fn)`, `app.trace(...)` | Times a step and returns the result of `fn`. `attributes` is optional. `fn` receives the span, with `span.set(name, value)` and `span.fail(err)` |
| `req.traceId` | To find the request again, e.g. in an error message for the user |
| `span.traceparent` | Header that passes the trace on, for HTTP clients other than `fetch()` |
| `app.metrics.counter()`, `gauge()`, `histogram()` | `counter.add(n, labels)`, `gauge.set(n, labels)`, `histogram.record(n, labels)` |
| `app.metrics.text()` | All metrics, to serve them on another port |

| Option | |
| --- | --- |
| `service` | Name of the application in traces and logs |
| `traces` | `endpoint`, `headers`, `sampleRate`, `trustHeader`; `false` turns them off |
| `metrics` | `path` (`'/metrics'`), `guard` |
| `logs` | `level` (`'info'`), `format` (`'json'` or `'text'`), `stream`, `requests: false` for no line per request; `false` turns them off |
| `skip` | `(req) => boolean`, requests to leave out of traces and logs |

The usual variables work too: `OTEL_SERVICE_NAME`, `OTEL_RESOURCE_ATTRIBUTES`, `OTEL_EXPORTER_OTLP_ENDPOINT` and `OTEL_EXPORTER_OTLP_HEADERS`. Options win over them.

## Going to production

```javascript
const app = rapidfyJs({
  trustProxy: 1,                              // One proxy, such as nginx, in front of the app
  cookieSecret: process.env.COOKIE_SECRET,    // For signed cookies
  timeout: 30_000,                            // Answer 503 after 30 seconds
  etag: true,                                 // Answer 304 when a response has not changed
});

app.use(rapidfyJs.secureHeaders());
app.use(rapidfyJs.rateLimit());
app.onClose(() => rapidfyJs.disconnectDB());
app.enableGracefulShutdown();                 // Finish running requests and jobs on SIGTERM
```

Behind nginx, pass on the address that the visitor used. Without the `Host` line, WebSockets from your own pages are refused with status 403, and without the two lines above it, they do not open at all:

```nginx
location / {
  proxy_pass http://127.0.0.1:3000;
  proxy_http_version 1.1;
  proxy_set_header Upgrade $http_upgrade;
  proxy_set_header Connection $connection_upgrade;
  proxy_set_header Host $http_host;
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  proxy_set_header X-Forwarded-Proto $scheme;
}

# Outside of server { }
map $http_upgrade $connection_upgrade { default upgrade; '' ''; }
```

Set `NODE_ENV=production`, and protect `/docs` with `guard` if the API is not public.

## Contributing

Bug reports, ideas and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) explains the setup, the tests and how changes are merged. Report security problems privately, as the [security policy](SECURITY.md) describes.

## License

[MIT](LICENSE). The documentation page includes the [JetBrains Mono](https://github.com/JetBrains/JetBrainsMono) and [Anuphan](https://github.com/cadsondemak/Anuphan) fonts under the SIL Open Font License and [Swagger UI](https://github.com/swagger-api/swagger-ui) under the Apache License 2.0.
