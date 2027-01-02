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
      social-login/  Log in with Google and GitHub
      two-factor/    Two-step login with codes from an app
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
| `migrations/005_orders.sql` | The table, with the next free number |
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

## Login with Google and GitHub

It is off until you add the keys of a provider to `.env`:

1. Register your application: [clients of Google](https://console.cloud.google.com/auth/clients), type "Web application", or [OAuth apps of GitHub](https://github.com/settings/developers).
2. Enter `http://localhost:3000/login.html` as the redirect URI of Google, or the callback URL of GitHub. For the real server, it is `APP_URL` with `/login.html`. Use other keys there than on your computer.
3. Put the two keys into `.env`, and open `http://localhost:3000/login.html`:

```bash
GOOGLE_CLIENT_ID=...
GOOGLE_CLIENT_SECRET=...
GITHUB_CLIENT_ID=...
GITHUB_CLIENT_SECRET=...
```

| Route | |
| --- | --- |
| `GET /api/auth/social` | The logins that are set up |
| `GET /api/auth/social/google/start` | Link to it from your page. It opens the page of Google |
| `POST /api/auth/social/google/login` | Logs in with the `code` and `state` that Google added to the address, and answers like `/api/auth/login` |
| `POST /api/auth/social/google/connect` | Adds the login to the account of the user |
| `GET /api/auth/social/connections` | The logins of the user |
| `DELETE /api/auth/social/google` | Removes one, unless it is the only way into the account |

What happens with the email address:

| The address | |
| --- | --- |
| Is new | Creates an account without a password. People can choose one with "Forgot your password?" |
| Is not confirmed at Google or GitHub | 403. They have to confirm it there first |
| Has an account, is from gmail.com or Google Workspace, and was confirmed in your application | Connects Google to this account, and logs in |
| Has an account in any other case | 409. They log in as before, and connect the new login on the same page |

The last row protects accounts. Google and GitHub check other addresses only once, so an address can have a new owner since. And if nobody has confirmed an address in your application, someone else can have created the account. Everyone who gets a new login on an account that was there before is told by email.

`public/login.html` also has the login with a password. It keeps the tokens in the tab, where every script of the page can read them, so use it as a start. If you have a page of your own, change `callbackUrl` in `src/modules/social-login/social-login.routes.js`. The page and the API need the same host, because the login depends on a cookie. Google has [rules for the button](https://developers.google.com/identity/branding-guidelines).

To add this to a project from before, create a new one next to it and copy `src/modules/social-login`, the pages `login.html`, `login.js`, the two logos and `003_social_logins.sql`, with the next free number. Compare `app.js`, `config.js`, `compose.yaml` and `style.css`. To leave it out of a new project, delete the module and its two lines in `app.js`.

## Two-step login

Users can turn on a second step at `/login.html`: after the password, they enter a code from an app such as Google Authenticator. They need a confirmed email address first. There is nothing to set up, because `npx rapidfy-js new` has put a `TWO_FACTOR_SECRET` into `.env`.

| Route | |
| --- | --- |
| `GET /api/auth/two-factor` | Whether it is on, and how many recovery codes are left |
| `POST /api/auth/two-factor/setup` | Checks the password, and answers with a QR code for the app. Changes nothing yet |
| `POST /api/auth/two-factor/enable` | Turns it on with a first code, and answers with 10 recovery codes and new tokens. All other logins end |
| `POST /api/auth/two-factor/login` | Finishes a login with the `challenge` and a code |
| `POST /api/auth/two-factor/recovery-codes` | Replaces the recovery codes. Needs a code |
| `POST /api/auth/two-factor/disable` | Turns it off. Needs a code |

If an account needs a code, `/api/auth/login` and the login with Google or GitHub answer with `{ "data": { "challenge": "..." } }` instead of the user and tokens. Send it with the code to `/two-factor/login` within 5 minutes. Wherever a code is needed, a recovery code works too, once.

| Together with | |
| --- | --- |
| Google and GitHub | They replace the password, and not the code. An account without a password needs none for the setup |
| A new password by email | Changes only the password. The next login still needs a code, so access to the mailbox is not enough |
| Logins that are open | Go on when they refresh their tokens, without another code |

* An account gets 5 codes in 15 minutes, right or wrong. `limitCodes` in `two-factor.routes.js` has the numbers.
* The owner gets an email when it is turned on or off, when there are new recovery codes, and when one was used for a login.
* Keep a copy of `TWO_FACTOR_SECRET`, apart from the backups of the database. Without it, people can only log in with a recovery code.
* Someone who has lost the phone and the recovery codes needs your help. Make sure who it is, and then turn it off in the database. Deleting the row also makes the old recovery codes useless:

```sql
DELETE FROM two_factor WHERE user_id = (SELECT id FROM users WHERE email = 'kim@example.com');
```

If you add another way to log in, end it with `logIn(userId)` from `src/modules/two-factor/log-in.js`, as the others do. With `auth.login()`, it would skip the code.

To add this to a project from before, create a new one next to it and copy `src/modules/two-factor`, `public/two-factor.js`, `tests/two-factor.test.js` and `004_two_factor.sql`, with the next free number. Add a `TWO_FACTOR_SECRET` to `.env`, and compare `auth.js`, `app.js`, `config.js`, `compose.yaml`, the two other modules for logins, `login.html`, `login.js`, `style.css` and `tests/helpers.js`.

## Before the first users

* Create new values for `JWT_SECRET`, `TWO_FACTOR_SECRET` and the database password on the server. `.env.example` explains every setting.
* Set `SMTP_URL`, `MAIL_FROM` and `APP_URL`. Without a mail server, the server sends no emails and says so when it starts.
* Set `REDIS_URL`. Without it, logins end when the server restarts, and several servers do not share them.
* Put a proxy with HTTPS in front, and set `TRUST_PROXY=1`, so that rate limits see the address of the visitor: [Going to production](production.md).
* Back up the database.
* `/docs` is off when `NODE_ENV=production`. Set `DOCS=true` for a public API.

## A small project

`npx rapidfy-js new my-app --minimal` creates one file for the server and one for the routes, without a database.

---

[All guides](README.md)
