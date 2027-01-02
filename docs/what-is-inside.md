# What is inside

RapidfyJS has four dependencies. Each one reads a format that is easy to get wrong. The rest is code of this package on top of Node.js itself, mostly `node:http` and `node:crypto`.

| Part | Built on |
| --- | --- |
| File uploads | [`busboy`](https://www.npmjs.com/package/busboy) reads the form |
| Files on Amazon S3 and Cloudflare R2 | Own code with `node:https`, which signs each request with AWS Signature Version 4. CI tests it against a real server |
| WebSocket | [`ws`](https://www.npmjs.com/package/ws) does the handshake and reads the messages |
| XML bodies | [`fast-xml-parser`](https://www.npmjs.com/package/fast-xml-parser) |
| YAML files for the documentation | [`yaml`](https://www.npmjs.com/package/yaml) |
| JWT, refresh tokens, signed cookies | Own code with HMAC SHA-256 from `node:crypto`. Signatures are compared with `timingSafeEqual` |
| Login with Google and GitHub | Own code with `fetch()`: the authorization code flow of OAuth 2.0 with PKCE |
| Two-step login | Own code for the codes (TOTP, RFC 6238) and the QR code. The keys are encrypted with AES-256-GCM from `node:crypto` |
| API keys and webhooks | Own code with SHA-256 and HMAC from `node:crypto`. Sent webhooks follow [Standard Webhooks](https://www.standardwebhooks.com) |
| Passwords | scrypt from `node:crypto`, with settings that OWASP recommends |
| Routing, validation, CORS, rate limits, static files, cache, jobs, idempotency | Own code |
| Traces and metrics | Own code. It sends the OTLP and Prometheus formats, without the OpenTelemetry SDK |
| Databases and Redis | The driver that you install: `pg`, `mysql2`, `mongodb`, `redis` or `ioredis` |

## Protections that are on by default

| Against | What happens |
| --- | --- |
| Tokens with `alg: none` or another algorithm | Only HS256 is accepted, whatever the token asks for |
| Stolen refresh tokens | Each one works once. If an old one comes back later than 10 seconds after its use, the session ends |
| Links that log a visitor in to the account of someone else, through Google or GitHub | `oauth()` accepts an answer only in the browser where the login started |
| Paths such as `../secret.txt`, also when encoded | `static()` never leaves its folder, and skips names that start with a dot. `res.sendFile()` does the same when you pass `root` |
| Webhooks that somebody else sends, or sends again later | `receiveWebhook()` checks the signature, and refuses what is older than 5 minutes |
| Addresses for webhooks that lead into your network | `webhooks()` only connects to public addresses, checks them for every request, and follows no redirects |
| Very large bodies | Body parsers stop at 1 MB, also counted after unpacking |
| Very large uploads | `formData()` accepts one file of up to 5 MB, and stores it under a random name |
| Uploaded pages with scripts | `send()` of [`diskFiles()` and `s3Files()`](file-uploads.md#keep-the-files) makes files a download, and shows only types that cannot contain scripts |
| `__proto__` in JSON, forms and query strings | The key is dropped |
| XML that grows when it is read | A document with a DOCTYPE is refused |
| Other websites that open WebSockets with a visitor's cookies | Only pages of the same host may connect, unless you set `origin` |
| Cookies that scripts can read | `res.cookie()` sets `HttpOnly` and `SameSite=Lax` |
| Any website with a visitor's cookies in CORS | `cors()` refuses `credentials` without an explicit `origin` |

## What you have to turn on

* `secureHeaders()` and `rateLimit()`, as in [Going to production](production.md).
* `secure: true` for cookies, when your site uses HTTPS.
* `loadUser` or `sessions` in [`auth()`](login.md), if a deleted user must be locked out at once.
* A check of the content of uploads. The type comes from the sender.

Found a problem? Report it privately, as the [security policy](../SECURITY.md) describes.

---

[All guides](README.md)
