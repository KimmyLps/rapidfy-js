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

---

[All guides](README.md)
