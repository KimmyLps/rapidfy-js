# Login and roles

`auth()` creates and checks JSON Web Tokens (JWT), without extra packages. The secret needs at least 32 bytes: `node -p "crypto.randomBytes(32).toString('hex')"`.

```javascript
const auth = rapidfyJs.auth({ secret: process.env.JWT_SECRET, expiresIn: '1h' });

app.post('/login', {
  schema: { body: { email: 'required|email', password: 'required|string' } },
}, rapidfyJs.rateLimit({ max: 10 }), async (req, res) => {
  const { email, password } = req.valid.body;
  const user = await findUser(email);
  // Also call this for an unknown user, so that the time it takes does not reveal who has an account.
  if (!await rapidfyJs.verifyPassword(password, user?.passwordHash)) {
    throw new rapidfyJs.HttpError(401, 'Wrong email or password');
  }
  res.json({ token: auth.sign({ sub: user.id, roles: user.roles }) });
});

app.get('/me', auth.requireLogin, (req, res) => res.json(req.user));
app.delete('/users/:id', auth.requireRole('admin'), removeUser);
app.group('/reports', auth.requireRole('admin', 'editor'), (reports) => { /* ... */ });
```

Clients send the token as `Authorization: Bearer <token>`. Store passwords with `await rapidfyJs.hashPassword(password)`, never as plain text. Anyone can read what is inside a token, so do not put secrets in it.

| | |
| --- | --- |
| `auth.requireLogin` | Sets `req.user` to the claims of the token, or answers 401 |
| `auth.requireRole('admin', 'editor')` | Also answers 403 unless the user has one of the roles, in `user.roles` or `user.role` |
| `auth.optionalLogin` | Lets visitors in with `req.user = null`; a wrong or expired token still gets 401 |
| `auth.closeOnExpiry(socket, code, reason)` | Closes a [WebSocket](websocket.md) when its token expires |
| `auth.sign(claims, { expiresIn })`, `auth.verify(token)` | Create and check a token yourself |

| Option | |
| --- | --- |
| `secret` | A list replaces a secret without logging everyone out: the first one signs, all of them verify |
| `expiresIn` | Seconds, or `'30s'`, `'15m'`, `'12h'`, `'7d'`; one hour by default |
| `loadUser` | `async (claims, req) => user`, the value for `req.user`. Return nothing to refuse the token |
| `getToken` | Where the token is, e.g. `(req) => req.cookies.token` |
| `getRoles` | Where the roles are, e.g. `(user) => user.permissions` |
| `issuer`, `audience` | Added to new tokens and required in received ones |
| `sessions` | Turns on [refresh tokens and logout](#refresh-tokens-and-logout) |

A token from `sign()` stays valid until it expires, even if the user is deleted or loses a role. Use `loadUser` to look the user up on every request when that has to take effect at once.

## Refresh tokens and logout

With `sessions`, users stay logged in without a token that is valid for weeks: the access token is short, and a refresh token gets the next one.

```javascript
const auth = rapidfyJs.auth({
  secret: process.env.JWT_SECRET,
  expiresIn: '15m',
  sessions: { expiresIn: '30d', store: rapidfyJs.redisSessions(redis) },
});

app.post('/login', async (req, res) => {
  const user = await checkPassword(req.body);                       // As above
  res.json(await auth.login({ sub: user.id, roles: user.roles }));  // { token, refreshToken, expiresIn, refreshExpiresIn }
});

app.post('/refresh', async (req, res) => {
  res.json(await auth.refresh(req.body.refreshToken, async ({ sub }) => {
    const user = await findUserById(sub);
    return user && { roles: user.roles };                           // Up-to-date roles; nothing ends the session
  }));
});

app.post('/logout', async (req, res) => {
  await auth.logout(req.body.refreshToken);
  res.sendStatus(204);
});
```

| | |
| --- | --- |
| `auth.login(claims)` | Starts a session. `sub` must be the id of the user |
| `auth.refresh(refreshToken, renewClaims)` | Gives new tokens, or fails with 401. Without `renewClaims` the claims stay the same |
| `auth.logout(refreshToken)` | Ends this session. A wrong token is ignored |
| `auth.logoutAll(userId)` | Ends all sessions of a user, e.g. after a new password |

| Option of `sessions` | |
| --- | --- |
| `store` | `redisSessions(client, { prefix, timeout })`. By default, sessions are in the memory of one process and end when it stops |
| `expiresIn` | How long a login lasts without a refresh; `'30d'` by default. Every refresh starts it again |
| `instantLogout` | Looks the session up on every request, so a logout also stops the access token. With `false` that saves a query, but the access token works until it expires |
| `reuseWindow` | Seconds in which the previous refresh token still works (`10`), for two tabs that refresh together or an answer that got lost |

A refresh token works once, so the client must store the new one each time. If an old one comes back after the `reuseWindow`, somebody has a copy: the session ends, and the user has to log in again. While the store does not answer, requests with a session get status 503.

In a browser, keep the refresh token away from scripts, in a cookie: `res.cookie('refresh', refreshToken, { maxAge: refreshExpiresIn, secure: true, sameSite: 'strict' })`.

When a session ends, its [WebSockets](websocket.md) are closed with code 4002 and the reason "Session ended", also on other servers that use the same Redis. They stay open while the session lasts, so they do not need `closeOnExpiry()`. If a server misses the message, e.g. because Redis was away, it notices within a minute.

For another database, pass a `store` with the methods `create`, `get`, `replace`, `delete` and `deleteUser`; the TypeScript type `SessionStore` describes them. `publish` and `subscribe` are optional: without them, other servers close the WebSockets within a minute instead of at once.

## Login with Google and GitHub

A project from `npx rapidfy-js new` has this already, with accounts in PostgreSQL and a login page: [how to turn it on](project-structure.md#login-with-google-and-github). In an application of your own, `oauth()` does the part between your application and the provider, without extra packages:

```javascript
const google = rapidfyJs.oauth({
  provider: 'google',                                       // Or 'github'
  clientId: process.env.GOOGLE_CLIENT_ID,
  clientSecret: process.env.GOOGLE_CLIENT_SECRET,
  callbackUrl: 'https://www.example.com/login/google/callback',
  secret: process.env.JWT_SECRET,
});

app.get('/login/google', (req, res) => google.start(req, res));

app.get('/login/google/callback', async (req, res) => {
  const profile = await google.finish(req, res);            // { provider, id, email, emailVerified, name, ... }
  const user = await findOrCreateUser(profile);
  const { refreshToken, refreshExpiresIn } = await auth.login({ sub: user.id });
  res.cookie('refresh', refreshToken, { maxAge: refreshExpiresIn, secure: true, sameSite: 'strict' });
  res.redirect('/');
});
```

Register your application with the [clients of Google](https://console.cloud.google.com/auth/clients) or the [OAuth apps of GitHub](https://github.com/settings/developers). You get the two keys there, and enter the `callbackUrl`. It has to be the same to the letter.

| `finish()` returns | |
| --- | --- |
| `provider`, `id` | Who it is. The id never changes, so store it to find the user the next time |
| `email`, `emailVerified` | The main address, and whether the provider has checked it. Can be `null` |
| `emailAuthoritative` | Whether the address certainly belongs to this person today, because Google itself hands it out: gmail.com and Google Workspace. Always `false` for GitHub |
| `name`, `picture` | Can be `null` |
| `raw` | Everything the provider said, such as `hd`, the domain of a company with Google Workspace |
| `data` | What you passed to `start(req, res, { data })`, such as the page to return to. The user can read it, but not change it |

If the login was cancelled, took more than 10 minutes or began in another browser, `finish()` throws an `HttpError` with status 400. If the provider fails, the status is 502, and the log has the reason.

**An email that has an account already:** do not log people in because the `email` is the same. A provider checked an address once, and it can have a new owner since. Ask for the password first, and connect the login to the account after that. Only with `emailAuthoritative`, and if your application has confirmed the address too, the login can be connected at once.

`start()` keeps a signed cookie in the browser, which `finish()` needs. So a link from someone else cannot log anyone in, and a stolen code is worth nothing in another browser. Both use PKCE. Open your application at the address of `callbackUrl`: a login that starts at `127.0.0.1` and returns to `localhost` has no cookie.

| Option | |
| --- | --- |
| `secret` | Signs the cookie, at least 32 bytes. A list works as for `auth()` |
| `params` | More for the page of the provider, e.g. `{ prompt: 'select_account' }` to ask for the account every time |
| `provider` | Also an object, for any other service with OAuth 2.0 and a client secret |

```javascript
const gitlab = {
  name: 'gitlab',
  label: 'GitLab',                                          // For messages
  authorizeUrl: 'https://gitlab.com/oauth/authorize',
  tokenUrl: 'https://gitlab.com/oauth/token',
  scope: 'read_user',
  async getProfile({ get, tokens }) {                       // get() sends the access token along
    const user = await get('https://gitlab.com/api/v4/user');
    return { id: user.id, name: user.name, email: user.email, emailVerified: Boolean(user.confirmed_at) };
  },
};
```

If the page that people return to sends `code`, `state` and `error` to your API itself, pass them as the third argument: `finish(req, res, req.valid.body)`. The `state` begins with the name of the provider.

## Two-step login

After the password, the user enters a code from an app such as Google Authenticator. A project from `npx rapidfy-js new` has this already, with tables, routes and a page: [how it works there](project-structure.md#two-step-login). In an application of your own, `twoFactor()` creates and checks the codes, without extra packages. You store four things for a user: the encrypted key, whether it is on, the last step, and the hashes of the recovery codes.

```javascript
const twoFactor = rapidfyJs.twoFactor({ issuer: 'My App', secret: process.env.TWO_FACTOR_SECRET });

// 1. The user scans the QR code. Show it once, and store only the encryptedKey.
const { key, encryptedKey, qrCode, uri } = twoFactor.create(user.email);

// 2. The first code shows that it worked. Turn it on now, and show the recovery codes once.
if (twoFactor.verify(code, encryptedKey) === null) throw new rapidfyJs.HttpError(400, 'Wrong code');
const { codes, hashes } = twoFactor.createRecoveryCodes();
```

A login has two requests then. The answer to the password is a challenge instead of tokens:

```javascript
app.post('/login', async (req, res) => {
  const user = await checkPassword(req.body);                      // As above
  if (user.twoFactorEnabled) return res.json({ challenge: twoFactor.createChallenge({ userId: user.id }) });
  return res.json(await auth.login({ sub: user.id }));
});

app.post('/login/code', {
  schema: { body: { challenge: 'required|string', code: 'required|string|max:50' } },
}, rapidfyJs.rateLimit({
  max: 5,
  windowMs: 15 * 60_000,
  key: (req) => twoFactor.readChallenge(req.valid.body.challenge).userId,   // For the account, not the address
}), async (req, res) => {
  const { challenge, code } = req.valid.body;
  const { userId } = twoFactor.readChallenge(challenge);           // 401 after 5 minutes
  const user = await findUserById(userId);
  const step = twoFactor.verify(code, user.encryptedKey);
  // Each code works once: the query changes a row only if the step is a later one.
  const { count } = step === null ? { count: 0 } : await rapidfyJs.sql`
    UPDATE users SET last_step = ${step} WHERE id = ${userId} AND last_step < ${step}`;
  if (count === 0) throw new rapidfyJs.HttpError(400, 'Wrong code');
  res.json(await auth.login({ sub: userId }));
});
```

| | |
| --- | --- |
| `create(account)` | `qrCode` for the `src` of an image, `uri` for a link that opens the app on a phone, `key` for people who type it, and `encryptedKey` to store |
| `verify(code, encryptedKey)` | The step of the code, which is the number of its 30 seconds, or `null` if it is wrong. The codes right before and after the current one work too, because clocks differ |
| `createChallenge(data)` | A signed token that says that the password was right. It opens no route. The user can read the data, but not change it |
| `readChallenge(challenge)` | The data, or an `HttpError` with status 401 |
| `createRecoveryCodes(count)` | 10 `codes` to show once, and their `hashes` to store |
| `hashRecoveryCode(code)` | The hash to look for. Delete it in the same query, so that the code works once. Upper and lower case, spaces and hyphens make no difference |

| Option | |
| --- | --- |
| `issuer` | The name of your application, which the app shows |
| `secret` | Encrypts the keys with AES-256-GCM, at least 32 bytes. In a list, the first one encrypts and all of them decrypt |
| `challengeExpiresIn` | Time to enter the code; `'5m'` by default |

* **Do not use `auth.sign()` for the challenge.** That is a token like any other, so it would open every route without the code.
* **Limit the codes of each account**, as above. Six digits can be guessed, and the guesses can come from many addresses. With several servers, give the limit a [`redisStore()`](middleware.md).
* **Keep the secret.** Without it, no code from an app is right any more; only recovery codes work. So use another one than for `auth()`, and keep a copy. To replace it, put the new one first and leave the old one in the list for as long as keys from it exist.
* **Draw the QR code yourself**, as `qrCode` does. A website that draws it would see the key.

---

[All guides](README.md)
