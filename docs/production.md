# Going to production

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

---

[All guides](README.md)
