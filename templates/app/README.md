# {{name}}

An API built with [RapidfyJS](https://github.com/KimmyLps/rapidfy-js), with login (also with Google and GitHub, and in two steps), emails, organizations, file uploads, API keys, webhooks, PostgreSQL and tests.

```bash
npm install
npm run dev   # http://localhost:3000, with the API documentation at /docs
npm test
```

You need Node.js 20.12 or newer, and no database: `npm run dev` brings a small PostgreSQL that keeps its data in `.data`. To use another one, set `DATABASE_URL` in `.env`.

Without `REDIS_URL`, logins are in the memory of the server, so you have to log in again after it restarts.

Without `SMTP_URL`, `npm run dev` prints the emails, with their links, instead of sending them.

## Where things are

```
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
  access.js        Who gets in: users, organizations, admins and API keys
  permissions.js   What keys and roles can be allowed to do
  owner.js         Whom files, keys and webhooks can belong to
  limits.js        How much each of them may have
  storage.js       Keeps uploaded files in a bucket, or in a folder
  health.js        /health/live and /health/ready
  modules/
    accounts/      Register, log in, log out, confirm the email address, reset the password
    social-login/  Log in with Google and GitHub
    two-factor/    Two-step login with codes from an app
    organizations/ Companies, teams or shops, with invitations and roles
    files/         Uploads, private or public
    api-keys/      Keys for other systems that call the API
    webhooks/      Tells other systems what has happened
    audit-log/     Who did what
    notes/         An example with an owner for each entry
migrations/        Changes to the tables, in order
public/            Files for the browser
scripts/           The database for development and tests
tests/             Send real requests to the application
```

A module has two files: `*.routes.js` checks the request and answers it, `*.store.js` has the [queries](https://github.com/KimmyLps/rapidfy-js/blob/main/docs/databases.md). A module that sends emails has them in `*.emails.js`.

## Add a module

```bash
npx rapidfy-js add orders title:string price:integer note:text:optional
npm test
```

This creates the routes, the queries, a migration for the table and the tests, and adds the routes to `src/app.js`. Then change the files as you need. The server creates the table at the next start.

The types are `string`, `text`, `integer`, `number`, `boolean`, `date`, `email`, `url` and `uuid`. [More about them](https://github.com/KimmyLps/rapidfy-js/blob/main/docs/project-structure.md#add-a-module)

## Emails

A new account gets an email to confirm its address, and `POST /api/auth/forgot-password` sends a link to choose a new password. Both links open a page in `public`. Link to `/reset-password.html` from your login page: without a link from an email, it asks for the address.

People can log in before they have confirmed their address, and `emailVerifiedAt` of the user says whether they have. For routes that need it:

```js
const { requireVerifiedEmail } = require('../accounts/require-verified-email');

router.use(auth.requireLogin, requireVerifiedEmail);
```

The texts are in `src/modules/accounts/accounts.emails.js`. To use pages of your own, change the addresses there.

## Admins

List their addresses in `ADMIN_EMAILS`, and add `requireAdmin` to the routes that only they can use. They have to confirm their address first.

```js
const { requireAdmin } = require('../accounts/require-admin');

router.use(auth.requireLogin, requireAdmin(config));
```

## Login with Google and GitHub

Put their keys into `.env`, and the buttons appear at `/login.html`. `.env.example` says where to get the keys, and which address to enter there.

If the email has an account already, people log in as before and then connect the new login, on the same page. Only an address of gmail.com or Google Workspace that was confirmed here is connected at once. [Why, and all the routes](https://github.com/KimmyLps/rapidfy-js/blob/main/docs/project-structure.md#login-with-google-and-github)

`public/login.js` keeps the tokens in the tab, where every script of the page can read them. Before you load scripts of others, [keep the refresh token in a cookie](https://github.com/KimmyLps/rapidfy-js/blob/main/docs/login.md#refresh-tokens-and-logout).

## Two-step login

Users with a confirmed email address can turn it on at `/login.html`. Their logins then also need a code from an app such as Google Authenticator, or a recovery code. [How it works, and how to help someone who has lost both](https://github.com/KimmyLps/rapidfy-js/blob/main/docs/project-structure.md#two-step-login)

Keep a copy of `TWO_FACTOR_SECRET` in a safe place: without it, the codes of all apps are wrong. Another way to log in has to end with `logIn(userId)`, as in `accounts.routes.js`, and not with `auth.login()`, which skips the code.

## Uploaded files

`POST /api/files` takes a form with a `file`, and only its owner can open it again. With `isPublic=true`, everyone can open it at its `publicUrl`, and still only the owner can change or delete it. Pictures that several admins manage, such as those of products, [belong to the product](https://github.com/KimmyLps/rapidfy-js/blob/main/docs/shared-pictures.md) and not to a user. Without settings, the files are in the folder `.files`. For several servers, or a host that empties its disk, keep them in a bucket of Amazon S3, Cloudflare R2 or another service with the same API: set the `S3_` variables in `.env`. `npm test` always uses a folder. [Where to get the keys, and large files](https://github.com/KimmyLps/rapidfy-js/blob/main/docs/project-structure.md#uploaded-files)

## Organizations

People who work together create an organization at `POST /api/organizations` and invite others. It has files, keys, webhooks and an audit log of its own, which stay when somebody leaves. The roles are owner, admin and member, and every organization can make others. The application itself has the same at `/api/admin`, for the people in `ADMIN_EMAILS`. [All routes, and how to add data or owners of your own](https://github.com/KimmyLps/rapidfy-js/blob/main/docs/organizations.md)

## API keys and webhooks

Users create keys at `POST /api/api-keys`, and other systems send them in the header `X-API-Key`. A key opens the routes that have `access.user()` with the name of a module, such as those for notes, and nothing else. To change a key without an interruption, [replace it](https://github.com/KimmyLps/rapidfy-js/blob/main/docs/project-structure.md#api-keys-and-webhooks).

With `POST /api/webhooks`, users add an address that hears about events. Each request has a signature, and is sent again if the receiver fails. Your modules tell them with `webhooks.emit()`. [How to use both in a module, and all routes](https://github.com/KimmyLps/rapidfy-js/blob/main/docs/project-structure.md#api-keys-and-webhooks)

Keep `WEBHOOK_SECRET`: after a change, every receiver needs a new secret. To receive webhooks, such as those of a payment service, [check their signature](https://github.com/KimmyLps/rapidfy-js/blob/main/docs/webhooks.md#receive-webhooks).

## Go to production

`.env.example` explains every setting. Set `NODE_ENV=production`, `DATABASE_URL`, `JWT_SECRET`, `TWO_FACTOR_SECRET`, `WEBHOOK_SECRET` and, unless logins may end with every restart, `REDIS_URL`. For uploaded files, set the `S3_` variables. To send emails, set `SMTP_URL`, `MAIL_FROM` and `APP_URL`; every email service shows its SMTP settings. Then run `npm ci --omit=dev` and `npm start`.

Or start everything with Docker. It takes the secrets from `.env`:

```bash
docker compose up --build
```

- Put a proxy with HTTPS in front, such as nginx, and set `TRUST_PROXY=1`. [An example for nginx](https://github.com/KimmyLps/rapidfy-js/blob/main/docs/production.md)
- Never use the `.env` of your computer on a server: create new secrets there.
- Back up the database, and the uploaded files if they are in a folder. Nothing here does that for you.
- `.github/workflows/ci.yml` tests every pull request with a real PostgreSQL.

## Next

[Roles](https://github.com/KimmyLps/rapidfy-js/blob/main/docs/login.md) · [Background jobs](https://github.com/KimmyLps/rapidfy-js/blob/main/docs/background-jobs.md) · [Metrics and traces](https://github.com/KimmyLps/rapidfy-js/blob/main/docs/observability.md) · [Typed client for web pages](https://github.com/KimmyLps/rapidfy-js/blob/main/docs/typed-client.md) · [All guides](https://github.com/KimmyLps/rapidfy-js/blob/main/docs/README.md)
