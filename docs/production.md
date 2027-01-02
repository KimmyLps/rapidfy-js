# Going to production

A project from `npx rapidfy-js new` has all of this already, with Docker and health checks: [Project structure](project-structure.md).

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

If people upload files, raise the limit of nginx too, which is 1 MB: `client_max_body_size 11m;`. Several servers need a place for the files that all of them see: [Keep the files](file-uploads.md#keep-the-files).

## Redis Cluster

Everything that takes a Redis client also takes one for a [Redis Cluster](https://redis.io/docs/latest/operate/oss_and_stack/management/scaling/): `redisStore`, `redisSessions`, `redisCache`, `redisIdempotency`, `redisJobs` and `redisBroker`.

```javascript
const nodes = [{ host: '10.0.0.1', port: 6379 }, { host: '10.0.0.2', port: 6379 }, { host: '10.0.0.3', port: 6379 }];

// The redis package
const redis = require('redis').createCluster({ rootNodes: nodes.map(({ host, port }) => ({ url: `redis://${host}:${port}` })) });
redis.on('error', (err) => console.error('Redis:', err.message));
await redis.connect();
```

With ioredis:

```javascript
const { Cluster } = require('ioredis');
const redis = new Cluster(nodes);
```

Give every node a replica. When a node fails, requests that need its keys can get status 503 for some seconds until the replica takes over, the same as when a single Redis does not answer. After that, everything goes on by itself.

---

[All guides](README.md)
