# Project structure

`npx rapidfy-js new my-app` creates a project that you can build on and put into production:

```
my-app/
  src/
    server.js        Starts and stops everything
    app.js           Middleware, and one line for each module
    config.js        Reads and checks the environment variables
    database.js      Connects to PostgreSQL and runs new migrations
    redis.js         Connects to Redis, if REDIS_URL is set
    auth.js          Tokens and how long they last
    rate-limit.js    Limits for all routes, and for logins
    health.js        /health/live and /health/ready
    modules/
      accounts/      Register, log in, refresh, log out
      notes/         An example with an owner for each entry
  migrations/        Changes to the tables, in order
  public/            Files for the browser
  scripts/           The database for development and tests
  tests/             Send real requests to the application
  .env               Settings and secrets of this computer, not in Git
  Dockerfile, compose.yaml, .github/workflows/ci.yml
```

| Command | |
| --- | --- |
| `npm run dev` | Starts the server, and again when you save a file |
| `npm test` | Runs the tests with a new, empty database |
| `docker compose up --build` | Starts the server as in production, with PostgreSQL and Redis |

`npm run dev` and `npm test` need no database on your computer. They use [PGlite](https://pglite.dev), a small PostgreSQL that is only a development dependency. Set `DATABASE_URL` or `TEST_DATABASE_URL` to use a real server.

## Add a module

A module is a folder with two files. `*.routes.js` checks the request and answers it, and `*.store.js` has the [queries](databases.md). To add orders:

1. Copy `src/modules/notes` to `src/modules/orders`, and change the rules, the routes and the SQL.
2. Create the table in a new file, `migrations/002_orders.sql`. The server runs it at the next start.
3. Add the routes to `src/app.js`: `app.use('/api', orderRoutes({ auth }));`
4. Copy `tests/notes.test.js` to `tests/orders.test.js`.

A module gets what it needs as arguments, such as `auth`. That way the tests can build the application with other settings.

## Migrations

The server runs new files in `migrations` before it accepts requests. If several servers start together, one runs them and the others wait. All new files run in one transaction, so a failure changes nothing and the server does not start.

Do not change a file that has run on a real database; add another one. While you update several servers one after the other, the old version still uses the new tables, so remove a column only in the release after the one that stopped using it.

## Before the first users

* Create new values for `JWT_SECRET` and the database password on the server. `.env.example` explains every setting.
* Set `REDIS_URL`. Without it, logins end when the server restarts, and several servers do not share them.
* Put a proxy with HTTPS in front, and set `TRUST_PROXY=1`, so that rate limits see the address of the visitor: [Going to production](production.md).
* Back up the database.
* `/docs` is off when `NODE_ENV=production`. Set `DOCS=true` for a public API.

The project does not send emails, so it neither confirms addresses nor resets passwords.

## A small project

`npx rapidfy-js new my-app --minimal` creates one file for the server and one for the routes, without a database.

---

[All guides](README.md)
