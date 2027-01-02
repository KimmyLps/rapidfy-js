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
    storage.js       Keeps uploaded files in a bucket, or in a folder
    health.js        /health/live and /health/ready
    modules/
      accounts/      Register, log in, log out, confirm the email address, reset the password
      social-login/  Log in with Google and GitHub
      two-factor/    Two-step login with codes from an app
      files/         Uploads, private or public
      api-keys/      Keys for other systems that call the API
      webhooks/      Tells other systems what has happened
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
| `migrations/010_orders.sql` | The table, with the next free number |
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

## Admins

Some routes are only for the people who run the application. List their addresses in `ADMIN_EMAILS`, and add `requireAdmin` to these routes:

```bash
ADMIN_EMAILS=kim@example.com,ann@example.com
```

```javascript
const { requireAdmin } = require('../accounts/require-admin');

router.use(auth.requireLogin, requireAdmin(config)); // `config` comes from createApp() in src/app.js
```

They have to confirm their address first, so nobody becomes an admin by registering with the address of someone else. A change counts after a restart of the server, also for people who are logged in. For more roles than this one, store them in the table `users` and use [`auth.requireRole()`](login.md).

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

## Uploaded files

| Route | |
| --- | --- |
| `POST /api/files` | Uploads the `file` of a form, up to 10 MB. With `isPublic=true`, everyone can open it |
| `GET /api/files` | Lists the files of the user |
| `GET /api/files/:id` | Shows the name, type and size |
| `PATCH /api/files/:id` | Makes it public or private with `isPublic` |
| `GET /api/files/:id/content` | Opens the file. What could contain a script, such as HTML, is a download |
| `GET /api/public-files/:id` | Opens a public file, without a login. Each file has this address as `publicUrl` |
| `DELETE /api/files/:id` | Deletes it |

Files are private until their owner makes them public. Then everyone who has the address can open them, and still only the owner can change or delete them. [Organizations](organizations.md) and the application itself have the same routes, at `/api/organizations/:organizationId/files` and `/api/admin/files`.

Without settings, the files are in the folder `.files`, which is enough during development and for one server. With Docker, they are in a volume. For several servers, or a host that empties its disk with every new version, use a bucket:

1. Create a private bucket, and a key that can read and write only this bucket: [an API token of Cloudflare R2](https://developers.cloudflare.com/r2/api/tokens/) with "Object Read & Write", or [an access key of Amazon S3](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_credentials_access-keys.html) for a user that may use `s3:GetObject`, `s3:PutObject`, `s3:DeleteObject` and `s3:ListBucket`. Without the last one, S3 does not say that a file is missing, and the log shows AccessDenied.
2. Put them into the settings of the server:

```bash
S3_BUCKET=my-app-files
S3_ENDPOINT=https://<account id>.r2.cloudflarestorage.com   # Cloudflare R2
#S3_REGION=eu-central-1                                     # Amazon S3, in place of the endpoint
S3_ACCESS_KEY_ID=...
S3_SECRET_ACCESS_KEY=...
```

Files that were in the folder before do not move by themselves. Copy them into the bucket under the same names, for example with [rclone](https://rclone.org/s3/).

* Browsers and proxies can keep a public file for an hour, also after it became private.
* Every user can make files public. If only some may, check that in the `POST` and `PATCH` routes, such as with `requireAdmin`.
* A user can have 512 MB, an organization 5 GB, and the application itself 50 GB. Change that in `src/limits.js`. Everybody can upload 30 files per minute.
* The proxy in front of the server has a limit for uploads too. In nginx, it is 1 MB until you set `client_max_body_size 11m;`.
* For large files and videos, give out links of the bucket, so that they do not pass through your server: [File uploads](file-uploads.md#keep-the-files).
* When an account or an organization is deleted in the database, a job removes the content of its files within about 10 minutes.

To add this to a project from before, create a new one next to it and copy `src/storage.js` and what belongs to [API keys and webhooks](#api-keys-and-webhooks), because they share their owners. Compare `app.js`, `config.js`, `server.js`, `compose.yaml`, `Dockerfile`, `.gitignore`, `.dockerignore` and `tests/helpers.js`.

Use public files for what belongs to one user, such as a profile picture: `<img src="/api/public-files/<id>">`. What belongs to the whole application should not depend on who uploaded it. [Products with several admins](shared-pictures.md) shows how every admin can replace and delete the picture of a product.

## API keys and webhooks

Other systems can call your API with a key, and hear about events without asking again and again. Users manage both themselves:

| Route | |
| --- | --- |
| `GET /api/api-keys` | Lists the keys of the user, and when each was last used |
| `POST /api/api-keys` | Creates one with a `name`, `scopes` and, if it should end, `expiresInDays`. Only this answer has the key |
| `POST /api/api-keys/:id/replace` | Creates a new key in its place. The old one works for another 24 hours, or as many `hours` as you say |
| `DELETE /api/api-keys/:id` | Stops it at once |
| `GET`, `POST /api/webhooks` | Lists webhooks, or adds one with a `url` and `events`. Only the answer to `POST` has the secret for the signature |
| `PATCH`, `DELETE /api/webhooks/:id` | Changes one, turns it off and on with `isActive`, or deletes it |
| `POST /api/webhooks/:id/secret` | Replaces the secret. The old one also signs for another 24 hours, or as many `hours` as you say |
| `POST /api/webhooks/:id/test` | Sends a test |
| `GET /api/webhooks/:id/deliveries` | What was sent in the last 30 days, with the answer of the receiver |
| `POST /api/webhooks/:id/deliveries/:deliveryId/repeat` | Sends it again |
| `GET /api/audit-log` | Who created, changed or deleted what |

The notes show how a module uses them. In the routes, `access.user()` takes the place of `auth.requireLogin`, and `emit()` tells the webhooks of the owner:

```javascript
router.use(access.user('notes'));   // A login, or a key with notes:read for GET and notes:write for the rest

const note = await notes.create(req.owner.id, req.valid.body);
await webhooks.emit(req.owner, 'note.created', note);
```

Add the scopes of your module to `SCOPES` in `src/permissions.js`, its events to `EVENTS` in `src/modules/webhooks/webhooks.sender.js`, and pass `access` and `webhooks` to its routes in `src/app.js`.

* A webhook that fails is sent again after 1 minute, then after 5 and 30 minutes, 2, 5, 12 and 24 hours. If nothing has arrived until then, the webhook is turned off. The owner gets an email, if the address is confirmed.
* What has to be sent is in the database, so it survives a restart, also without Redis. If a server stops in the middle, another one sends the webhook after about two minutes. So it can arrive twice, with the same id.
* If an event must not get lost, save it together with the change: `emit(owner, type, data, { tx })` in a [`transaction()`](databases.md). [An example](organizations.md#data-of-an-organization)
* In production, webhooks only go to public addresses with HTTPS. During development, they also go to `http://localhost`.
* The secrets come from `WEBHOOK_SECRET`, and are not in the database. If you change it, every receiver needs a new one.
* A new password does not stop the keys of the user.
* To receive webhooks of a payment service, add a route with [`receiveWebhook()`](webhooks.md#receive-webhooks). `src/app.js` already keeps the body that it needs.

Keys and webhooks can also belong to an organization, to the application itself, or to something of your own, such as a project: [Organizations, roles and owners](organizations.md). Webhooks of the application itself, at `/api/admin/webhooks`, hear about the events of everybody. Each event says whose it is in `owner`.

To add this to a project from before, create a new one next to it and copy `access.js`, `limits.js`, `owner.js` and `permissions.js` from `src`, the modules `api-keys`, `audit-log`, `files`, `organizations` and `webhooks`, `src/modules/accounts/require-admin.js`, their tests, and the migrations from `005_organizations.sql` to `009_audit_log.sql`, with the next free numbers. Add a `WEBHOOK_SECRET` to `.env`, and compare `app.js`, `config.js`, `compose.yaml`, `notes.routes.js` and `tests/helpers.js`.

## Before the first users

* Create new values for `JWT_SECRET`, `TWO_FACTOR_SECRET`, `WEBHOOK_SECRET` and the database password on the server. `.env.example` explains every setting.
* Set `SMTP_URL`, `MAIL_FROM` and `APP_URL`. Without a mail server, the server sends no emails and says so when it starts.
* Set `REDIS_URL`. Without it, logins end when the server restarts, and several servers do not share them.
* Put a proxy with HTTPS in front, and set `TRUST_PROXY=1`, so that rate limits see the address of the visitor: [Going to production](production.md).
* Set the `S3_` variables if there are several servers, or if the host empties its disk.
* Back up the database, and the folder with the uploaded files if there is no bucket.
* `/docs` is off when `NODE_ENV=production`. Set `DOCS=true` for a public API.

## A small project

`npx rapidfy-js new my-app --minimal` creates one file for the server and one for the routes, without a database.

---

[All guides](README.md)
