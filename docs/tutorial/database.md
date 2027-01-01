# Keep data in a database

The new train to Hua Hin is gone when the server starts again, because the list is only in memory. This step moves it to PostgreSQL.

## Get a database

You do not have to install PostgreSQL to follow along. [PGlite](https://pglite.dev) is a small PostgreSQL that runs in Node.js and keeps its data in a folder:

```bash
npm install pg
npm install --save-dev @electric-sql/pglite @electric-sql/pglite-socket
npm pkg set scripts.dev='pglite-server --db=data --max-connections=20 --include-database-url --run="node --env-file=.env --watch server.js"'
```

The last line adds a command that starts the database first and then your server, which gets the address of the database in `DATABASE_URL`. Settings for your computer go into a file named `.env`:

```bash title=.env
DATABASE_PREPARE=false
```

PGlite cannot handle prepared statements from several connections, so this turns them off. With a real PostgreSQL you leave the line out.

## Split the program

Three files are easier to read than one that does everything. `database.js` connects and creates the table:

```javascript title=database.js
const rapidfyJs = require('rapidfy-js');

const { sql, table } = rapidfyJs;
const departures = table('departures');

async function connect() {
  await rapidfyJs.connectDB('default', 'postgres', {
    connectionString: process.env.DATABASE_URL,
    prepare: process.env.DATABASE_PREPARE !== 'false',
  });
  await sql`
    CREATE TABLE IF NOT EXISTS departures (
      id serial PRIMARY KEY,
      time text NOT NULL,
      destination text NOT NULL,
      platform integer NOT NULL,
      delay integer NOT NULL DEFAULT 0
    )`;
}

module.exports = { connect, departures };
```

`app.js` has the routes. Its handlers are `async` now, because they wait for the database:

```javascript title=app.js
const rapidfyJs = require('rapidfy-js');
const { departures } = require('./database');

const app = rapidfyJs();
app.use(rapidfyJs.json());

const id = 'required|integer:32';

app.get('/departures', {
  summary: 'List departures',
  schema: { query: { platform: 'integer|between:1,12' } },
}, async (req, res) => {
  res.json({ data: await departures.find({ where: req.valid.query, orderBy: { time: 'asc' } }) });
});

app.get('/departures/:id', {
  summary: 'Get a departure',
  schema: { params: { id } },
}, async (req, res) => {
  const departure = await departures.first({ id: req.valid.params.id });
  if (!departure) throw new rapidfyJs.HttpError(404, 'No such departure');
  res.json({ data: departure });
});

app.post('/departures', {
  summary: 'Add a departure',
  schema: {
    body: {
      time: 'required|date_format:HH:mm',
      destination: 'required|string|max:100',
      platform: 'required|integer|between:1,12',
    },
  },
}, async (req, res) => {
  res.status(201).json({ data: await departures.insert(req.valid.body) });
});

app.patch('/departures/:id', {
  summary: 'Change a departure',
  schema: {
    params: { id },
    body: { platform: 'integer|between:1,12', delay: 'integer|between:0,600' },
  },
}, async (req, res) => {
  const departure = await departures.updateOne({ id: req.valid.params.id }, req.valid.body);
  if (!departure) throw new rapidfyJs.HttpError(404, 'No such departure');
  res.json({ data: departure });
});

app.docs({ info: { title: 'Departures', version: '1.0.0' } });

module.exports = app;
```

`server.js` only starts everything. `onStart()` connects before the first request can come in:

```javascript title=server.js
const rapidfyJs = require('rapidfy-js');
const app = require('./app');
const { connect } = require('./database');

app.onStart(connect);
app.onClose(() => rapidfyJs.disconnectDB());

app.listen(3000, () => console.log('Open http://localhost:3000/docs'));
```

## Try it

Stop the old server with Ctrl+C, and start the new one:

```bash
npm run dev
```

Add two trains. The second one is late:

```bash
curl -X POST http://localhost:3000/departures \
  -H 'Content-Type: application/json' \
  -d '{ "time": "18:10", "destination": "Chiang Mai", "platform": 3 }'
curl -X POST http://localhost:3000/departures \
  -H 'Content-Type: application/json' \
  -d '{ "time": "18:45", "destination": "Nong Khai", "platform": 1 }'
curl -X PATCH http://localhost:3000/departures/2 \
  -H 'Content-Type: application/json' \
  -d '{ "delay": 15 }'
```

Stop the server and start it again. The trains are still there:

```bash
curl http://localhost:3000/departures
```

```json
{
  "data": [
    { "id": 1, "time": "18:10", "destination": "Chiang Mai", "platform": 3, "delay": 0 },
    { "id": 2, "time": "18:45", "destination": "Nong Khai", "platform": 1, "delay": 15 }
  ]
}
```

You have not written any SQL for the routes. When `table()` is not enough, `` sql`...` `` runs any query, and values in `${}` are always sent apart from it, so nobody can slip SQL into them.

`req.valid` leaves out what the client did not send. So `?platform=1` becomes the condition `{ platform: 1 }`, no query means all departures, and a change can have only the `delay`, or only the `platform`.

---

Next: [Let the staff log in](login.md)

More about this: [Databases](../databases.md), which also covers MySQL, MariaDB and MongoDB
