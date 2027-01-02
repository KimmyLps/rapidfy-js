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
    jobs.js          Work in the background, such as emails
    mailer.js        Sends emails, or prints them
    health.js        /health/live and /health/ready
    modules/
      accounts/      Register, log in, log out, confirm the email address, reset the password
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

A module is a folder with two files. `*.routes.js` checks the request and answers it, and `*.store.js` has the [queries](databases.md). If a module sends emails, they are in `*.emails.js`. One command in the folder of the project adds a module:

```bash
npx rapidfy-js add orders title:string price:integer note:text:optional
npm test
```

| It creates | |
| --- | --- |
| `src/modules/orders/orders.routes.js` | Routes to list, add, show, change and delete orders, with a rule for each field |
| `src/modules/orders/orders.store.js` | The queries. Every user reaches only their own orders |
| `migrations/003_orders.sql` | The table, with the next free number |
| `tests/orders.test.js` | Tests for all routes |

It also adds the routes to `src/app.js`, so they are at `/api/orders` and in the documentation. The files are yours: change what you need. If a file, a table or a name exists already, the command says so and changes nothing.

Write a field as `name:type`, and add `:optional` if it can stay empty. Without fields, the module has a `name`.

| Type | Accepts | Column |
| --- | --- | --- |
| `string` | Text up to 200 characters | `text` |
| `text` | Text up to 5,000 characters | `text` |
| `integer` | Whole numbers up to 2,147,483,647 | `integer` |
| `number` | Any number. It is not exact, so store money as an `integer` in the smallest unit, such as cents | `double precision` |
| `boolean` | `true` or `false` | `boolean` |
| `date` | A day, such as `2027-01-31` | `date` |
| `email`, `url` | An email address, or an address that starts with `http` or `https` | `text` |
| `uuid` | An id, such as that of another table. Add `REFERENCES` to the migration yourself | `uuid` |

The server creates the table the next time it starts, and `npm run dev` restarts by itself. To change the table before that, stop `npm run dev` before you run the command. Afterwards, write another migration.

A module gets what it needs as arguments, such as `auth`. That way the tests can build the application with other settings.

## Migrations

The server runs new files in `migrations` before it accepts requests. If several servers start together, one runs them and the others wait. All new files run in one transaction, so a failure changes nothing and the server does not start.

Do not change a file that has run on a real database; add another one. While you update several servers one after the other, the old version still uses the new tables, so remove a column only in the release after the one that stopped using it.

## Emails

| Route | |
| --- | --- |
| `POST /api/auth/verify-email` | Confirms the address with the token from the email that every new account gets |
| `POST /api/auth/verify-email/resend` | Sends that email again |
| `POST /api/auth/forgot-password` | Sends a link to choose a new password |
| `POST /api/auth/reset-password` | Sets the password with the token from the email, and ends all logins of the account |

The links open `public/verify-email.html` and `public/reset-password.html`, which call these routes. `npm run dev` prints the emails instead of sending them, so you can click the links there. To send them, set three variables. `npx rapidfy-js new` has put them into `.env` as comments:

```bash
SMTP_URL=smtps://user:password@smtp.example.com:465
MAIL_FROM=My App <no-reply@example.com>
APP_URL=https://www.example.com
```

* Emails are [background jobs](background-jobs.md), so nobody waits for the mail server, and a failed email is tried again. With Redis, they also survive a restart.
* The link to confirm an address works for 24 hours, the one for a new password once and within an hour. The database has only a hash of their tokens, and the token is behind a `#`, so it is in no log.
* `forgot-password` always gives the same answer, so it does not reveal who has an account. `register` does say when an address is taken.
* An address gets at most 3 emails for a new password in 15 minutes.
* People can log in before they have confirmed their address. Add `requireVerifiedEmail` after `auth.requireLogin` to the routes that need it.

If your project is from before these emails, create a new one next to it and copy `src/mailer.js`, `src/jobs.js`, `src/modules/accounts`, the pages and `002_email_tokens.sql`. Give the migration the next free number, and compare `app.js`, `server.js`, `config.js` and `rate-limit.js`. Accounts that exist already count as not confirmed.

## Before the first users

* Create new values for `JWT_SECRET` and the database password on the server. `.env.example` explains every setting.
* Set `SMTP_URL`, `MAIL_FROM` and `APP_URL`. Without a mail server, the server sends no emails and says so when it starts.
* Set `REDIS_URL`. Without it, logins end when the server restarts, and several servers do not share them.
* Put a proxy with HTTPS in front, and set `TRUST_PROXY=1`, so that rate limits see the address of the visitor: [Going to production](production.md).
* Back up the database.
* `/docs` is off when `NODE_ENV=production`. Set `DOCS=true` for a public API.

## A small project

`npx rapidfy-js new my-app --minimal` creates one file for the server and one for the routes, without a database.

---

[All guides](README.md)
