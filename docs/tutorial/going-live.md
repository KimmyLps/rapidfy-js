# Get ready for real passengers

The board works on your computer. On the internet it also has to deal with attackers, slow networks, and updates while people are using it.

## Protect it

Change the beginning of `app.js`, up to the routes:

```javascript title="app.js, the beginning" edit=app.js
const app = rapidfyJs({
  trustProxy: 1,       // One proxy, such as nginx, is in front of the application
  timeout: 30_000,     // Nobody waits longer than 30 seconds
});
app.use(rapidfyJs.logger());
app.use(rapidfyJs.secureHeaders());
app.use(rapidfyJs.compress());
app.use(rapidfyJs.static(path.join(__dirname, 'public')));
app.use(rapidfyJs.rateLimit({ max: 300 }));
app.use(rapidfyJs.json());
app.use(loginRoutes);
app.register(jobs);
```

* `secureHeaders()` tells browsers to load scripts only from your own site, among other things.
* `rateLimit()` allows every visitor 300 requests per minute. Files of the page do not count, because `static()` comes before it.
* `trustProxy` is the number of proxies in front. Leave it out if there is none, or a visitor could pretend to have another address.

And `server.js` finishes what it is doing before it stops:

```javascript title=server.js
const rapidfyJs = require('rapidfy-js');
const app = require('./app');
const { connect } = require('./database');

app.onStart(connect);
app.onClose(() => rapidfyJs.disconnectDB());
app.enableGracefulShutdown();

const port = process.env.PORT || 3000;
app.listen(port, () => console.log(`Listening on port ${port}`));
```

## Start it on a server

On the server, the settings come from its environment and not from `.env`. Leave out `DATABASE_PREPARE`, because a real PostgreSQL does not need it:

```bash title="On the server"
export NODE_ENV=production
export DATABASE_URL=postgres://board:password@db.example.com/board
export JWT_SECRET=...          # A new one, not that of your computer
export FIRST_EMAIL=... FIRST_PASSWORD=...
npm ci --omit=dev
node server.js
```

With `NODE_ENV=production`, error messages no longer show what went wrong inside. Put a proxy with HTTPS in front, because passwords and tokens must not travel unprotected. [Going to production](../production.md) has the settings for nginx.

## Where to go from here

You have built a complete application, and you know what each part is for. For the next one you do not have to start from nothing:

```bash
npx rapidfy-js new my-app
```

That project has all of this tutorial, and more: migrations that change tables step by step, refresh tokens, emails to confirm an address or reset a password, health checks, Docker and CI. One command adds a module to it, with routes, a table and tests. [Project structure](../project-structure.md) shows you around.

Ideas for the board:

* Let passengers see only their platform, with a room for each: [WebSocket](../websocket.md)
* Keep the list in a cache, and clear it when a train changes: [Cache](../cache.md)
* Call the API from the page with functions that know every route: [Typed client](../typed-client.md)
* See which requests are slow: [Traces, metrics and logs](../observability.md)
