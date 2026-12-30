# WebSocket

`app.ws()` opens connections that stay open, for chats, games and live pages. Try `node examples/chat`.

```javascript
app.ws('/chat/:room', auth.requireLogin, (socket, req) => {
  const { room } = req.params;
  socket.join(room);
  socket.onMessage((text) => socket.broadcast(room, { from: req.user.sub, text })); // Everyone else in the room
  socket.onClose(() => app.sockets.broadcast(room, { left: req.user.sub }));
});

app.post('/news', auth.requireRole('admin'), (req, res) => {
  res.json({ receivers: app.sockets.broadcast('news', req.body) }); // From anywhere in the application
});
```

In the browser: `new WebSocket('wss://example.com/chat/1')`. Middleware runs before the connection opens, also that of the application and the router, and can refuse it with a normal answer such as 401.

| Socket | |
| --- | --- |
| `socket.send(data)` | Text and buffers are sent as they are, everything else as JSON |
| `socket.onMessage((data, { isBinary }) => ...)` | Text arrives as a string, bytes as a buffer |
| `socket.onClose((code, reason) => ...)`, `socket.close(code, reason)` | Use codes from 4000 to 4999 for your own reasons |
| `socket.join(room)`, `socket.leave(room)`, `socket.broadcast(room, data)` | Rooms, named by a text or a number; a closed connection leaves them by itself |
| `app.sockets.broadcast(room, data)`, `app.sockets.in(room)`, `app.sockets.size` | All open connections; `broadcast` returns the number of receivers |
| `app.sockets.closeRoom(room, code, reason)` | Closes the connections of everyone in a room and returns how many |
| `app.sockets.count(room)` | Number of connections in a room. Someone with two open tabs counts twice |
| `app.sockets.onCount((room, count) => ...)` | Runs shortly after that number changed |

| Option, as in `app.ws(path, { json: true }, handler)` | |
| --- | --- |
| `json` | Parse every text message, and close the connection when it is not JSON |
| `schema` | Rules for `params` and `query`. Check messages yourself |
| `origin` | Other websites that may connect, like in `cors()`. By default only pages of the same host can |
| `maxPayload`, `maxBuffer` | Largest message from a client (`'1mb'`); data that may wait for a slow client before it is cut off (`'16mb'`) |
| `heartbeat` | Milliseconds between checks that the client is still there (`30000`) |
| `protocols` | Subprotocols, best first |

Browsers cannot send an `Authorization` header with a WebSocket. Put the token in a cookie and read it with `getToken: (req) => req.bearerToken() || req.cookies.token`. Login is only checked when the connection opens. With [`sessions`](login.md#refresh-tokens-and-logout) the connection closes when the user logs out. Without them, close it when the token ends, and with `socket.close()` when the user loses access:

```javascript
app.ws('/chat/:room', auth.requireLogin, (socket, req) => {
  auth.closeOnExpiry(socket); // Code 4001, "Token expired"
  // ...
});
```

When a room is deleted, close it for everyone. This does not lock the room, so delete it first and check in the handler of `app.ws()` that it exists:

```javascript
app.delete('/rooms/:id', auth.requireRole('admin'), async (req, res) => {
  await deleteRoom(req.params.id);
  app.sockets.closeRoom(req.params.id, 4004, 'Room deleted');
  res.sendStatus(204);
});
```

An error in a callback closes that connection only. For a server of your own, such as HTTPS, add `server.on('upgrade', app.handleUpgrade)`, and call `await app.ready()` first.

## Several processes or servers

Rooms live in the memory of one process. If you run several, let broadcasts reach all of them through Redis, with a client of the [`redis`](https://www.npmjs.com/package/redis) or [`ioredis`](https://www.npmjs.com/package/ioredis) package:

```javascript
const redis = require('redis').createClient({ url: process.env.REDIS_URL });
redis.on('error', (err) => console.error('Redis:', err.message));
await redis.connect();

app.sockets.use(rapidfyJs.redisBroker(redis)); // Before app.listen()
```

`socket.broadcast()`, `app.sockets.broadcast()` and `app.sockets.closeRoom()` stay the same, and `app.sockets.count(room)` counts the connections of all processes. The numbers that `broadcast()` and `closeRoom()` return, `app.sockets.in(room)` and `app.sockets.size` only count connections of the same process.

To show how many people are online, let every process tell its own clients:

```javascript
app.sockets.onCount((room, people) => {
  for (const socket of app.sockets.in(room)) socket.send({ people });
});
```

* `listen()` waits until Redis answers. If it does not within `timeout` (`5000` ms), the server reports an `error` and does not start.
* Changes in other processes reach `count()` a moment later. A process that crashed is still counted for up to 20 seconds. While Redis is down, only the connections of the same process remain in the count.
* If Redis fails later, broadcasts and `closeRoom()` still reach the clients of the same process, and the error is logged. What the other processes miss in that time is not sent again, so keep messages that must not get lost in a database.
* With a [Redis Cluster](production.md#redis-cluster), listening moves to another node when a node fails.
* Applications that share a Redis server need different names: `redisBroker(redis, { channel: 'shop' })`. The database number does not separate them.
* Anyone who can publish on that Redis server can write to your clients, so do not leave it open to others.

To use something other than Redis, pass an object with `publish(message)` and `subscribe(onMessage, onError)`. `subscribe` may be `async` and returns a function that ends it.

---

[All guides](README.md)
