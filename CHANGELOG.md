# Changelog

## Unreleased

- Error messages of the rules `in`, `not_in` and `mimes` have a space after each comma: `Role must be one of: admin, member.` If your tests compare the whole message, change them. The code of the error and the names of the fields stay the same.

## 2.6.2

Please update from every earlier 2.x version, also from 2.6.1, which has the same code as 2.6.0 apart from its number.

- The rules `file` and `mimes` are stricter about what counts as an upload: what came through `formData()`, or what your own middleware has put into `req.files`.
- `save()`, `send()` and `link()` of `diskFiles()` and `s3Files()` treat a file as plain bytes if its type is not a single valid one.
- New projects from `npx rapidfy-js new` are stricter about the limits in `src/limits.js`, the ids of organizations, open invitations after a change of roles, and keys and webhooks after a new password. For a project you have, copy the changes in `src/access.js`, `src/owner.js` and the modules `accounts`, `api-keys`, `files`, `organizations` and `webhooks`.

## 2.6.0

- `apiKeys()` lets other systems call the API with a key, which has scopes and can end. Your database only needs its hash. [How to use it](docs/api-keys.md)
- `receiveWebhook()` checks the signature of webhooks from Stripe, Omise, GitHub, and every service that follows Standard Webhooks. `webhooks()` signs and sends them, only to public addresses. [How to use them](docs/webhooks.md)
- New projects from `npx rapidfy-js new` have routes to manage API keys and webhooks. What a receiver does not accept is sent again for about two days. They have a new setting, `WEBHOOK_SECRET`. [How it works, and how to add it to a project you have](docs/project-structure.md#api-keys-and-webhooks)
- New projects from `npx rapidfy-js new` have organizations, such as companies, teams or shops: invitations by email, roles that each organization can add to, and files, API keys and webhooks that stay when a member leaves. The application itself can own them too, and so can what you add, such as projects. An audit log says who did what, and `src/limits.js` how much each owner may have. [How it works, and how to add your own](docs/organizations.md)
- In new projects, a new API key or a new secret of a webhook takes the place of the old one without an interruption, and the owner gets an email when a webhook is turned off.
- `s3Files()` keeps uploaded files in a bucket of Amazon S3, Cloudflare R2 or another service with the same API, so that several servers share them, without extra packages. `diskFiles()` has the same methods for a folder, such as during development. [How to use them](docs/file-uploads.md#keep-the-files)
- New projects from `npx rapidfy-js new` have routes to upload, list, open and delete files. A file is private, or public for everyone. The files are in the folder `.files`, or in a bucket after you set the `S3_` variables. [How it works, and how to add it to a project you have](docs/project-structure.md#uploaded-files)
- New projects know who is an admin: list the addresses in `ADMIN_EMAILS`, and use `requireAdmin` in your routes. [An example with products that several admins manage](docs/shared-pictures.md)
- `twoFactor()` adds a second step to a login: codes from an app such as Google Authenticator, with a QR code to set it up and recovery codes for a lost phone, without extra packages. [How to use it](docs/login.md#two-step-login)
- New projects from `npx rapidfy-js new` have it, for logins with a password, Google and GitHub. They have a new setting, `TWO_FACTOR_SECRET`. [How it works, and how to add it to a project you have](docs/project-structure.md#two-step-login)
- `oauth()` logs people in with Google, GitHub or another service with OAuth 2.0, with PKCE and without extra packages. [How to use it](docs/login.md#login-with-google-and-github)
- New projects from `npx rapidfy-js new` have it, with a login page. Put the keys of Google or GitHub into `.env` to turn it on. [How it works, and what happens if the email has an account](docs/project-structure.md#login-with-google-and-github)
- In new projects, `npm run dev` and `npm test` use one connection to the small database. Several at the same time could mix up their queries, so that a test failed now and then. For a project you have, copy `scripts/with-database.js` and `tests/helpers.js`.
- `npx rapidfy-js add orders title:string price:integer` adds a module to a project from `npx rapidfy-js new`: routes with rules, the queries, a migration for the table, and tests. It also adds the routes to `src/app.js`. [How to use it](docs/project-structure.md#add-a-module)
- New rule `filled` refuses an empty value, but only if the field was sent. Use it for changes that can leave out a field, but not empty it. A rule of your own with this name needs a new one.

## 2.5.0

- New projects from `npx rapidfy-js new` confirm email addresses and reset forgotten passwords, with pages for the links. `npm run dev` prints the emails; set `SMTP_URL` to send them. [How it works, and how to add it to a project you have](docs/project-structure.md#emails)
- Tested on Windows and macOS as well as Linux, including new projects from `npx rapidfy-js new`.
- `static()`, and `res.sendFile()` with `root`, find a file only by its exact name on Windows and macOS, as on Linux. Before, `/Logo.png` also found `logo.png` there and then failed on a Linux server. If an address gives 404 now, write it like the file.
- On Windows, the error page for development shows the source of ES modules too.
- `npx rapidfy-js new "My App"` prints a `cd` command that works for a folder with a space in its name.

## 2.4.0

- `table('orders')` has the everyday queries for PostgreSQL, MySQL and MariaDB: `find`, `first`, `count`, `paginate`, `insert`, `insertMany`, `update`, `updateOne` and `delete`, with types for TypeScript.
- `` sql`SELECT * FROM orders WHERE id = ${id}` `` runs any SQL and keeps the values apart from it, in the same way for all three databases. [How to use both](docs/databases.md)
- With PostgreSQL, both use prepared statements, which makes small queries faster than with the driver alone. `prepare: false` in `connectDB()` turns them off.
- `transaction()` passes `{ sql, table }` as a second argument, for queries that belong to the transaction.
- New projects from `npx rapidfy-js new` use them.

## 2.3.0

- `npx rapidfy-js new` creates a project that is ready for production: modules, login with refresh tokens, PostgreSQL with migrations, checked settings, health checks, tests, Docker and CI. It runs without installing a database. For the small project of before, add `--minimal`.

## 2.2.0

- An `async` rule is an error now. Before, one from `addRule()` accepted every value, whatever it answered, and an `async` function in the rules of a field refused every value. If you have one, move its check to the handler: [how to do that](docs/validation.md#checks-that-have-to-wait).
- New rule `required_if:type,company` makes a field required when another field has one of the values. A rule of your own with this name needs a new one.

## 2.1.1

- With a Redis Cluster, `redisBroker()`, `redisSessions()` and `redisJobs()` keep the order of their messages, so `closeRoom()` no longer overtakes the message before it on other servers.
- With a cluster client of the `redis` package, broadcasts between servers go on after a node of the cluster has failed. Before, servers that listened on this node got no messages until it came back, and other messages were lost.
- An object as the name of a room, such as an `ObjectId` of MongoDB, is an error now. Before, each object was a room of its own, so messages did not arrive. Use `String(id)`.
- The guides describe Redis Cluster and what to watch for with MongoDB and MySQL.

## 2.1.0

- New rule `integer:32` accepts only numbers that fit an `INTEGER` column of a database, so that a larger one gets a 400 answer instead of failing in the query. `integer:16` and `integer:64` do the same for `SMALLINT` and `BIGINT`. `integer` alone works as before.
- `app.docs()` shows the lock by itself for routes behind `auth.requireLogin` and `auth.requireRole()`. What a route says with `security` still counts first.
- `app.docs()` also shows the `Idempotency-Key` header when `idempotency()` was added with `app.use()`, and no longer for GET routes, which do not need it.
- `app.sockets.closeRoom(room, code, reason)` closes the WebSockets of a room, also on other servers.
- The typed client knows which routes need an `Idempotency-Key` header, and TypeScript refuses a call without it. If your page sets this header for all calls in `createClient({ headers })`, pass it with each call instead.
- `app.observe()` costs much less: a small route with metrics and without logs answers about 1.5 times as many requests per second as before. The rest of the cost comes from Node.js itself, and is smaller in newer versions. What it reports is the same.
- Files up to 64 KB are sent more than twice as fast by `static()` and `res.sendFile()`.
- When a client sent its next request before the answer to the last one was out and then left, files stayed open and `http_server_active_requests` never went down again. Both are fixed, and `req.signal` now reports it too.
- `app.observe()` no longer logs an error when a client leaves before it has received an answer such as 404. The request counts as `aborted`, like the others.
- The package takes less than half the space after installation. Swagger UI (`ui: 'swagger'`) is now stored compressed, and works as before.

## 2.0.1

- Validation is faster, above all for long lists: a request with 1,000 entries is answered about 3 times as fast as in 2.0.0. What the rules accept, return and report is the same.

## 2.0.0

RapidfyJS 2.0 is a rewrite. It fixes security problems of 1.x, and adds API documentation, login, WebSockets, background jobs and more. Existing applications need [a few changes](#upgrading-from-1x).

### Security fixes

- A single `GET //` request no longer crashes the process.
- Middleware added with `router.use()` now runs. Before, it was silently skipped, so a guard such as an authentication check on a router protected nothing.
- `app.use('/path', middleware)` works. Before, it made every request fail with status 500.
- CORS no longer combines "any origin" with credentials, which let every website read responses with a visitor's cookies.
- Request bodies are limited to 1 MB by default. Before, there was no limit.
- Uploads get a random file name, so two files with the same name no longer overwrite each other. Files over the size limit are rejected instead of being cut off silently.
- `__proto__` keys in JSON, query strings and forms are dropped, and XML with a DOCTYPE is refused.
- Messages of unexpected errors are hidden when `NODE_ENV=production`.

### Upgrading from 1.x

| Before | Now |
| --- | --- |
| Node.js 16 | Node.js 20 or newer |
| Database drivers were installed with the framework | Install the one you use: `npm install pg`, `mysql2` or `mongodb` |
| Wrong method on a known path: 404 | 405 with an `Allow` header |
| `req.params.name` was still encoded (`a%20b`) | Decoded (`a b`) |
| `?a=1&a=2` gave `'2'` | Gives `['1', '2']` |
| Unknown validation rules printed a warning | They throw an error |
| `max` and `min` ignored numbers and lists | They compare the value of numbers and the length of lists |
| Messages such as `The Name field failed the required validation.` | `Name is required.`, or your own text |
| `cors({ credentials: true })` allowed every origin | It throws until you set `origin` |
| Uploads were stored under their original name | `file.tempFilePath` has a random name; set `filename` to choose your own |
| Extra or oversized files were dropped or cut off | The request fails with 413 |
| `app.use('/a', router)` ignored the router's own `prefix` | Both are combined |
| `res.send(buffer)` was sent as `text/html` | `application/octet-stream`; call `res.type()` first to change it |

### Added

- API documentation generated from the routes: `app.docs()`.
- Route options with `schema`: the request is validated, converted and documented from one definition.
- Middleware: `static`, `secureHeaders`, `rateLimit`, `compress`, `logger`, `requestId`, `text`, `raw`.
- Login: `auth()` with JSON Web Tokens and roles, `hashPassword()` and `verifyPassword()`.
- Refresh tokens and logout: `auth({ sessions })` with `login()`, `refresh()`, `logout()` and `logoutAll()`, and `redisSessions()` to share the sessions between servers. A refresh token that is used twice ends its session. When a session ends, its WebSockets are closed, also on other servers.
- Route cache: `cache()` keeps the answers of routes, `clear()` clears them by group, and `redisCache()` shares them between servers.
- `redisStore()`, so that `rateLimit()` works across processes. A store that fails gives status 503, or no limit with `passOnStoreError`.
- WebSocket routes: `app.ws()` and `router.ws()` with the middleware, login and validation of normal routes, rooms, and `app.sockets.broadcast()`.
- `app.sockets.use(redisBroker(client))`, so that broadcasts to a room reach the clients of every process and server, and `app.sockets.count(room)` and `app.sockets.onCount()` count all of them.
- Plugins: `app.register()`, `app.extend()`, and `app.onStart()`, which `listen()` waits for.
- Routing: nested routers, `group()`, `route()`, wildcards, optional and constrained parameters, automatic `HEAD`, `OPTIONS` and 405 answers.
- Error middleware, `app.onError()`, `app.onNotFound()` and `HttpError`.
- `app.close()`, `app.onClose()` and `app.enableGracefulShutdown()`.
- Requests: `ip`, `cookies`, `signedCookies`, `accepts()`, `get()`. Responses: `cookie()`, `download()`, `sse()`, `sendStatus()`, `type()`, `set()`, `vary()`; byte ranges and caching for files.
- Validation: nested fields, 20 new rules, custom rules, and messages in English and Thai.
- `connectDB`, `query`, `pgQuery`, `mongoDB`, `transaction` and `disconnectDB` are available on the package, as the README always said.
- TypeScript types, and `npx rapidfy-js new <folder>` to create a project.
- TypeScript works out the type of `req.valid` from the rules of a route's `schema`, also for WebSocket routes and `req.validate()`. `Infer` and `InferSchema` give those types a name. This needs TypeScript 5.3 or newer.
- `app.client('public/api.js')` and `npx rapidfy-js client` write a client for web pages, with types for the paths, parameters, bodies and described answers of all routes.
- Time limits: the `timeout` option of the application and of routes answers 503, and `req.signal` stops the work, also when the client leaves.
- `idempotency()` runs a request such as a payment only once, however often it is sent, and `redisIdempotency()` shares that between servers.
- `cors()` allows the `Idempotency-Key` header by default.
- Traces, metrics and logs: `app.observe()` sends OpenTelemetry traces with the database queries and `fetch()` calls of each request, serves metrics for Prometheus, and writes logs that name their request. With `req.trace()`, `req.log` and `app.metrics` you add your own.
- Background jobs: `jobs()` runs work after the answer, later or on a schedule, and tries again when it fails. With `redisJobs()` the jobs outlive a restart, and several servers share them.

### Fixed

- `date_format` accepts formats such as `DD/MM/YYYY` and `HH:mm`, and rejects dates that do not exist.
- `query()` with an array in `IN (?)` returns the matching rows. Before, the driver compared with the text of the array, so it matched nothing.
- PostgreSQL transactions called a method that the driver does not have.
- Passwords that contain `:` in `req.basicAuth()`, characters split between network packets in bodies, and Thai text without a charset.
- Calling `next()` in the last handler answers 404 instead of leaving the request open.

### If you used a beta

These changes were made between the beta versions.

**Changed since 2.0.0-beta.4**

- Validating long lists takes about half the time.

**Fixed since 2.0.0-beta.4**

- `req.ip` recognizes an IPv4 address in every IPv6 spelling, such as `::ffff:c000:201`. Behind a proxy that writes addresses like this, `rateLimit()` counted all IPv4 visitors as one.

**Changed since 2.0.0-beta.3**

- Middleware with a path treats repeated slashes in the address as one, and `*` and `.` in a path also stand for line breaks.
- Paths with several parameters in one segment, such as `/:year-:month-:day`, are matched in a short time for every address.
- `rateLimit()` counts IPv6 visitors by their /64 network. Pass `key: (req) => req.ip` for single addresses.
- An answer to a failed validation lists 100 problems at most.
- `static()` answers 404 for hidden folders, as it does for hidden files.
- A visitor who reads slowly no longer holds up others who wait for the same answer of `cache()`.

**Changed since 2.0.0-beta.2**

- `in:a,b` accepts one value only. Before, a client could also send a list, such as `?status=a&status=b`. For a list, write `array|in:a,b`.
- Optional fields that were left empty are not in `req.valid`: an empty text for `integer`, `numeric`, `boolean`, `object`, `file` and `in`, and `null` without the `nullable` rule. In a list, such an entry is refused.
- Lists in `req.valid` keep an entry that has none of the declared fields, as `{}`. Before, it was missing.
- With `array|file`, a single file also arrives as a list.
- The documentation marks an object as required when one of its fields is.
- `autoCleanup` of `formData()` deletes the files when the handler is done. Before, they were gone as soon as the client left, while the handler was still working with them.

**Fixed since 2.0.0-beta.0**

- The `locale` application option also applies to routes with a `schema`. Before, only `req.validate()` used it.
- The files of an upload are deleted when the request is refused afterwards, e.g. by validation or a login. Before, they stayed on the disk.
- The documentation includes the `<field>_confirmation` that the `confirmed` rule needs, so trying such a route works.
- `auth.closeOnExpiry(socket)` replaces the timer that the README suggested. That timer closed the connection at once with `loadUser`, or with a token that lasts longer than 24 days.
- Rooms with a number and with the same number as text are one room.
- An error answer to a request without a body no longer closes the connection.
