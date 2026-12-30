# Use with other libraries

You do not have to use everything that is included. A part that you do not call does nothing, so you can keep the libraries you know.

| Instead of | You can use, for example |
| --- | --- |
| `connectDB()` | Drizzle, Prisma (tried with version 7) or a driver |
| `jobs()` | BullMQ |
| `app.ws()` | Socket.IO, also next to `app.ws()` |
| `schema` | zod |
| `secureHeaders()` | helmet, and other middleware with `(req, res, next)` that only uses what Node.js offers |

Middleware that needs methods of Express itself, such as `req.app.get()` or `res.render()`, does not work.

## Databases

Create the client yourself, and close it with the application:

```javascript
const { drizzle } = require('drizzle-orm/node-postgres');
const { Pool } = require('pg');

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const db = drizzle({ client: pool });
app.onClose(() => pool.end());

app.post('/users', { schema: { body: { name: 'required|string' } } }, async (req, res) => {
  const [user] = await db.insert(users).values(req.valid.body).returning();
  res.status(201).json(user);
});
```

## Background jobs with BullMQ

```javascript
const { Queue } = require('bullmq');

const mails = new Queue('mails', { connection: { host: 'localhost' } });
app.onClose(() => mails.close());

app.post('/invitations', async (req, res) => {
  await mails.add('invite', { email: req.body.email });
  res.sendStatus(202);
});
```

## Socket.IO

`app.listen()` returns the server of Node.js:

```javascript
const { Server } = require('socket.io');

const server = app.listen(3000);
const io = new Server(server);
io.on('connection', (socket) => socket.on('hello', (name, answer) => answer(`Hello ${name}`)));
```

Routes of `app.ws()` go on working on the same server.

## zod

For a body whose fields depend on each other in many ways, check it with zod in a middleware. `requestBody` puts it into the documentation:

```javascript
const { z } = require('zod');

const Payment = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('card'), number: z.string() }),
  z.object({ kind: z.literal('transfer'), iban: z.string() }),
]);

const check = (schema) => async (req, res, next) => {
  const result = await schema.safeParseAsync(req.body);
  if (!result.success) throw new rapidfyJs.HttpError(400, 'Validation failed', { details: z.flattenError(result.error).fieldErrors });
  req.data = result.data;
  return next();
};

app.post('/payments', {
  requestBody: { content: { 'application/json': { schema: z.toJSONSchema(Payment) } } },
}, check(Payment), (req, res) => res.json(req.data));
```

`req.valid` and the [typed client](typed-client.md) only know the rules of `schema`.

---

[All guides](README.md)
