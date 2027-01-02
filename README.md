<p align="center">
  <a href="https://github.com/KimmyLps/rapidfy-js">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/KimmyLps/rapidfy-js/main/docs/images/logo-dark.svg">
      <img src="https://raw.githubusercontent.com/KimmyLps/rapidfy-js/main/docs/images/logo-light.svg" alt="RapidfyJS" height="64">
    </picture>
  </a>
</p>

<h3 align="center">A web framework for Node.js</h3>

<p align="center">Describe a route once. RapidfyJS checks its requests, documents it, and gives you the types.</p>

<p align="center">
  <a href="https://www.npmjs.com/package/rapidfy-js"><img src="https://img.shields.io/npm/v/rapidfy-js?labelColor=111a2e&color=2f4fe0" alt="npm version"></a>
  <a href="https://github.com/KimmyLps/rapidfy-js/actions/workflows/ci-package.yml"><img src="https://img.shields.io/github/actions/workflow/status/KimmyLps/rapidfy-js/ci-package.yml?branch=main&event=push&label=CI&labelColor=111a2e" alt="CI"></a>
  <a href="https://github.com/KimmyLps/rapidfy-js/actions/workflows/codeql.yml"><img src="https://img.shields.io/github/actions/workflow/status/KimmyLps/rapidfy-js/codeql.yml?branch=main&event=push&label=CodeQL&labelColor=111a2e" alt="CodeQL"></a>
  <a href="https://github.com/KimmyLps/rapidfy-js/blob/main/index.d.ts"><img src="https://img.shields.io/npm/types/rapidfy-js?labelColor=111a2e&color=2f4fe0" alt="TypeScript types included"></a>
  <a href="https://nodejs.org"><img src="https://img.shields.io/node/v/rapidfy-js?labelColor=111a2e&color=2f4fe0" alt="Node.js 20 or newer"></a>
  <a href="https://github.com/KimmyLps/rapidfy-js/blob/main/LICENSE"><img src="https://img.shields.io/npm/l/rapidfy-js?labelColor=111a2e&color=2f4fe0" alt="MIT license"></a>
</p>

<p align="center">
  <a href="#quick-start"><b>Quick start</b></a> ·
  <a href="https://kimmylps.github.io/rapidfy-js/tutorial/first-route/"><b>Tutorial</b></a> ·
  <a href="https://kimmylps.github.io/rapidfy-js/#guides"><b>Guides</b></a> ·
  <a href="https://github.com/KimmyLps/rapidfy-js/tree/main/examples"><b>Examples</b></a> ·
  <a href="#speed"><b>Speed</b></a> ·
  <a href="https://github.com/KimmyLps/rapidfy-js/blob/main/CHANGELOG.md"><b>Changelog</b></a> ·
  <a href="https://github.com/KimmyLps/rapidfy-js/blob/main/CONTRIBUTING.md"><b>Contributing</b></a>
</p>

<br>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/KimmyLps/rapidfy-js/main/docs/images/one-route-dark.svg">
    <img src="https://raw.githubusercontent.com/KimmyLps/rapidfy-js/main/docs/images/one-route-light.svg" alt="One route with a schema gives you checked requests, a page of documentation, TypeScript types and a client for web pages">
  </picture>
</p>

## Quick start

Create a project, and open http://localhost:3000/docs:

```bash
npx rapidfy-js new my-app
cd my-app
npm install
npm run dev
```

The project is ready to build on: login with a password, Google or GitHub, two-step login, emails to confirm an address or reset a password, organizations with roles, file uploads, API keys, webhooks, PostgreSQL with migrations, checked settings, health checks, tests, Docker and CI. You need no database to start, because `npm run dev` brings one. [What is in it](https://github.com/KimmyLps/rapidfy-js/blob/main/docs/project-structure.md)

```
my-app/
  src/
    server.js        Starts and stops everything
    app.js           Middleware, and one line for each module
    config.js        Reads and checks the environment variables
    modules/
      accounts/      Register, log in, confirm the email address, reset the password
      social-login/  Log in with Google and GitHub
      two-factor/    Two-step login with codes from an app
      organizations/ Companies, teams or shops, with invitations and roles
      files/         Uploads, kept in a folder, Amazon S3 or Cloudflare R2
      api-keys/      Keys for other systems that call the API
      webhooks/      Tells other systems what has happened
      notes/         An example: routes, and the SQL behind them
  migrations/        Changes to the tables
  tests/             Send real requests to the application
  Dockerfile, compose.yaml, .github/workflows/ci.yml
```

Add a module of your own, with routes, rules, a table and tests:

```bash
npx rapidfy-js add orders title:string price:integer note:text:optional
```

For a small project without a database, use `npx rapidfy-js new my-app --minimal`.

Or add RapidfyJS to a project you have:

```bash
npm install rapidfy-js
```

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

A request with a missing name gets a 400 answer that says so, and `/docs` shows a page where you can try the route:

![The documentation page: a list of endpoints, the fields of "Create a user", and a console with its answer](https://raw.githubusercontent.com/KimmyLps/rapidfy-js/main/docs/images/api-docs.png)

New to it? The [tutorial](https://kimmylps.github.io/rapidfy-js/tutorial/first-route/) builds an application in 8 steps, and the [website](https://kimmylps.github.io/rapidfy-js/) searches all guides.

## What is included

| Feature | Guide |
| --- | --- |
| **Build an API** | |
| Routers, groups, parameters and wildcards | [Routing](https://github.com/KimmyLps/rapidfy-js/blob/main/docs/routing.md) |
| CORS, security headers, rate limits, compression, static files | [Middleware](https://github.com/KimmyLps/rapidfy-js/blob/main/docs/middleware.md) |
| Rules for the body, query and parameters, with messages in English and Thai | [Validation](https://github.com/KimmyLps/rapidfy-js/blob/main/docs/validation.md) |
| Cookies, files and live updates | [Requests and responses](https://github.com/KimmyLps/rapidfy-js/blob/main/docs/requests-and-responses.md) |
| Uploads with limits for size and type, kept on a disk, Amazon S3 or Cloudflare R2 | [File uploads](https://github.com/KimmyLps/rapidfy-js/blob/main/docs/file-uploads.md) |
| One place for errors, also from async code | [Errors](https://github.com/KimmyLps/rapidfy-js/blob/main/docs/errors.md) |
| PostgreSQL, MySQL, MariaDB and MongoDB, with transactions | [Databases](https://github.com/KimmyLps/rapidfy-js/blob/main/docs/databases.md) |
| **Connect to it** | |
| An interactive page and an OpenAPI 3.1 document | [API documentation](https://github.com/KimmyLps/rapidfy-js/blob/main/docs/api-documentation.md) |
| A client for web pages that knows every route | [Typed client](https://github.com/KimmyLps/rapidfy-js/blob/main/docs/typed-client.md) |
| JSON Web Tokens, roles, refresh tokens, logout, login with Google and GitHub, two-step login | [Login and roles](https://github.com/KimmyLps/rapidfy-js/blob/main/docs/login.md) |
| API keys with scopes for other systems | [API keys](https://github.com/KimmyLps/rapidfy-js/blob/main/docs/api-keys.md) |
| Organizations with members, roles and an audit log | [Organizations](https://github.com/KimmyLps/rapidfy-js/blob/main/docs/organizations.md) |
| Signed webhooks, sent and received, also from Stripe, Omise and GitHub | [Webhooks](https://github.com/KimmyLps/rapidfy-js/blob/main/docs/webhooks.md) |
| Rooms and broadcasts, also across servers | [WebSocket](https://github.com/KimmyLps/rapidfy-js/blob/main/docs/websocket.md) |
| **Run it** | |
| Work after the answer, with retries and schedules | [Background jobs](https://github.com/KimmyLps/rapidfy-js/blob/main/docs/background-jobs.md) |
| Answers kept in memory or Redis, cleared by group | [Cache](https://github.com/KimmyLps/rapidfy-js/blob/main/docs/cache.md) |
| Time limits, and payments that run only once | [Time limits and repeated requests](https://github.com/KimmyLps/rapidfy-js/blob/main/docs/time-limits.md) |
| OpenTelemetry traces, Prometheus metrics and logs | [Traces, metrics and logs](https://github.com/KimmyLps/rapidfy-js/blob/main/docs/observability.md) |
| Your own extensions, or those of others | [Plugins](https://github.com/KimmyLps/rapidfy-js/blob/main/docs/plugins.md) |
| Proxies, nginx and a clean shutdown | [Going to production](https://github.com/KimmyLps/rapidfy-js/blob/main/docs/production.md) |

You do not need Redis or a database to start. Add Redis when several processes or servers have to share limits, sessions, jobs or the cache.

## A look around

### Types come from the rules

TypeScript reads the schema, so you do not write the types a second time:

```typescript
app.post('/orders', {
  schema: {
    body: {
      kind: 'required|in:gift,normal',
      items: 'required|array',
      'items.*.quantity': 'required|integer',
      note: 'string',
    },
  },
}, (req, res) => {
  req.valid.body; // { kind: 'gift' | 'normal'; items: { quantity: number }[]; note?: string }
});
```

### Queries without the repetition

```javascript
const { table, sql } = rapidfyJs; // PostgreSQL, MySQL and MariaDB
const orders = table('orders');

await orders.insert({ customer: 'Ann', price: 90 });
await orders.paginate({ where: { status: 'open' }, orderBy: { created_at: 'desc' }, page: 2 });
await sql`SELECT customer, sum(price) FROM orders WHERE price > ${min} GROUP BY customer`; // Any SQL, with safe values
```

### Login and roles

```javascript
const auth = rapidfyJs.auth({ secret: process.env.JWT_SECRET, expiresIn: '1h' });

app.get('/me', auth.requireLogin, (req, res) => res.json(req.user));
app.delete('/users/:id', auth.requireRole('admin'), removeUser);
```

### Calls from a web page

`app.client('public/api.js')` writes a client from your routes. Editors complete its paths and fields:

```javascript
import { createClient } from './api.js';

const api = createClient();
const { data } = await api.post('/users', {
  body: { name: 'Kimmy', email: 'kimmy@example.com' },
});
```

### Work in the background

```javascript
const jobs = rapidfyJs.jobs(); // Pass a Redis store to keep jobs after a restart

const sendWelcome = jobs.define('send-welcome', { attempts: 5 }, async ({ email }) => {
  await mailer.send(email);
});
jobs.define('daily-report', { schedule: '0 8 * * mon-fri' }, sendReport);
app.register(jobs);

await sendWelcome.add({ email: 'kimmy@example.com' }); // In a route
```

### WebSocket

```javascript
app.ws('/chat/:room', auth.requireLogin, (socket, req) => {
  const { room } = req.params;
  socket.join(room);
  socket.onMessage((text) => socket.broadcast(room, { from: req.user.sub, text }));
});
```

## Speed

RapidfyJS answers small API requests about 3 to 4 times as fast as Express 5. Where most of the time goes into the data itself, the difference is small.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/KimmyLps/rapidfy-js/main/docs/images/express-speed-dark.svg">
  <img src="https://raw.githubusercontent.com/KimmyLps/rapidfy-js/main/docs/images/express-speed-light.svg" alt="Requests per second of RapidfyJS and Express 5.3, with the numbers of the table below">
</picture>

<details>
<summary>The numbers as a table</summary>

| Requests per second | RapidfyJS | Express 5.3 |
| --- | ---: | ---: |
| Short JSON answer | 42,892 | 11,278 |
| 10 middleware functions | 32,768 | 7,199 |
| JSON body with validation (Express with zod) | 27,408 | 7,403 |
| File of 10 KB | 13,290 | 5,254 |
| JSON body with a list of 1,000 entries, validated (Express with zod) | 2,827 | 1,786 |
| Large JSON answer, 500 entries | 2,669 | 2,568 |

</details>

Measured in December 2026 with version 2.2.0, on one CPU core with Node.js 22 and `NODE_ENV=production`: `wrk` with 64 connections, the median of 5 rounds. Rounds differ by 25% and more, and your application will differ too. The [benchmark folder](https://github.com/KimmyLps/rapidfy-js/blob/main/benchmark/README.md) has all results, and the scripts to repeat them.

Database queries with `sql` and `table()` take about as long as with the driver alone. For one row, they are faster with PostgreSQL, where they use prepared statements, and about 3 microseconds slower with MySQL:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/KimmyLps/rapidfy-js/main/docs/images/query-speed-dark.svg">
  <img src="https://raw.githubusercontent.com/KimmyLps/rapidfy-js/main/docs/images/query-speed-light.svg" alt="Time per query in microseconds, driver alone / sql / table(). PostgreSQL: 37.8 / 30.9 / 31.6 for one row, 465 / 473 / 470 for 1,000 rows. MySQL: 30.8 / 33.5 / 33.5 for one row, 191 / 202 / 190 for 1,000 rows">
</picture>

Measured in December 2026 with version 2.4.0, PostgreSQL 16 and MySQL 8.4 on the same computer as the application: 10 queries at a time, the median of 9 rounds. The [database guide](https://github.com/KimmyLps/rapidfy-js/blob/main/docs/databases.md#speed) says more.

## What is inside

RapidfyJS has four dependencies: `busboy` reads uploads, `ws` handles WebSockets, and `fast-xml-parser` and `yaml` read their formats. Tokens, signed cookies and passwords use `node:crypto`. The guide [What is inside](https://github.com/KimmyLps/rapidfy-js/blob/main/docs/what-is-inside.md) lists what each part is built on, which attacks it stops by default, and what you have to turn on.

You do not have to use all of it. Drizzle, Prisma, BullMQ, Socket.IO, zod and helmet work [next to RapidfyJS](https://github.com/KimmyLps/rapidfy-js/blob/main/docs/other-libraries.md).

## Requirements

* Node.js 20 or newer.
* TypeScript is optional. The types are included and need TypeScript 5.3 or newer.
* For a database, its driver: `pg`, `mysql2` or `mongodb`.

Versions 1.x no longer get fixes, and several of their security problems are only fixed in 2.0. The changelog lists [what to check when you upgrade](https://github.com/KimmyLps/rapidfy-js/blob/main/CHANGELOG.md#upgrading-from-1x).

## Community

* **Questions, bugs and ideas:** open an [issue](https://github.com/KimmyLps/rapidfy-js/issues/new/choose).
* **Your first change:** the [contributing guide](https://github.com/KimmyLps/rapidfy-js/blob/main/CONTRIBUTING.md) explains the setup and the tests. Everyone follows the [code of conduct](https://github.com/KimmyLps/rapidfy-js/blob/main/CODE_OF_CONDUCT.md).
* **Security problems:** report them privately, as the [security policy](https://github.com/KimmyLps/rapidfy-js/blob/main/SECURITY.md) describes.
* **New versions:** the [releases](https://github.com/KimmyLps/rapidfy-js/releases) and the [changelog](https://github.com/KimmyLps/rapidfy-js/blob/main/CHANGELOG.md) say what changed. To hear about them, choose Watch, Custom, Releases on GitHub.

## License

[MIT](https://github.com/KimmyLps/rapidfy-js/blob/main/LICENSE). The documentation page includes the [JetBrains Mono](https://github.com/JetBrains/JetBrainsMono) and [Anuphan](https://github.com/cadsondemak/Anuphan) fonts under the SIL Open Font License and [Swagger UI](https://github.com/swagger-api/swagger-ui) under the Apache License 2.0.
