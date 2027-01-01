# Work in the background

Passengers want an email when their train is late. Sending a hundred emails takes time, and the mail server may be down for a moment. Nobody at the station should have to wait for that, so it becomes a job.

## Define the jobs

```javascript title=jobs.js
const rapidfyJs = require('rapidfy-js');
const { departures, watchers } = require('./database');

const { sql } = rapidfyJs;
const jobs = rapidfyJs.jobs();

const sendEmail = jobs.define('send-email', { attempts: 5, backoff: '30s' }, async ({ to, subject }) => {
  console.log(`Email to ${to}: ${subject}`); // Call your mail server here
});

const announceDelay = jobs.define('announce-delay', async ({ id }) => {
  const train = await departures.first({ id });
  const people = await watchers.find({ where: { departure_id: id } });
  for (const { email } of people) {
    await sendEmail.add({ to: email, subject: `${train.time} to ${train.destination} is ${train.delay} min late` });
  }
});

// The timetable is the same every day, so delays end at 3 in the morning.
jobs.define('new-day', { schedule: '0 3 * * *', timezone: 'Asia/Bangkok' }, async () => {
  await departures.update(sql`delay > 0`, { delay: 0 });
});

module.exports = { jobs, announceDelay };
```

* If `send-email` throws an error, it runs again after 30 seconds, then after a minute, and so on, up to 5 times.
* Each email is a job of its own. If one address fails, the others have already been sent, and only that one is tried again.
* `new-day` has a schedule in place of someone who adds it.

## Add the table and the route

```javascript title=database.js
const rapidfyJs = require('rapidfy-js');

const { sql, table } = rapidfyJs;
const departures = table('departures');
const staff = table('staff');
const watchers = table('watchers');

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
  await sql`
    CREATE TABLE IF NOT EXISTS staff (
      id serial PRIMARY KEY,
      email text NOT NULL UNIQUE,
      password_hash text NOT NULL
    )`;
  await sql`
    CREATE TABLE IF NOT EXISTS watchers (
      departure_id integer NOT NULL REFERENCES departures (id),
      email text NOT NULL,
      PRIMARY KEY (departure_id, email)
    )`;
  // The first account, so that somebody can log in.
  const { FIRST_EMAIL, FIRST_PASSWORD } = process.env;
  if (FIRST_EMAIL && await staff.count() === 0) {
    await staff.insert({ email: FIRST_EMAIL, password_hash: await rapidfyJs.hashPassword(FIRST_PASSWORD) });
  }
}

module.exports = { connect, departures, staff, watchers };
```

```javascript title=app.js
const path = require('path');
const rapidfyJs = require('rapidfy-js');
const { auth, router: loginRoutes } = require('./auth');
const { departures } = require('./database');
const { jobs, announceDelay } = require('./jobs');

const { sql } = rapidfyJs;
const app = rapidfyJs();
app.use(rapidfyJs.static(path.join(__dirname, 'public')));
app.use(rapidfyJs.json());
app.use(loginRoutes);
app.register(jobs);

const id = 'required|integer:32';
const tellEveryone = (departure) => app.sockets.broadcast('board', departure);

app.ws('/live', (socket) => socket.join('board'));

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
}, auth.requireLogin, async (req, res) => {
  const departure = await departures.insert(req.valid.body);
  tellEveryone(departure);
  res.status(201).json({ data: departure });
});

app.patch('/departures/:id', {
  summary: 'Change a departure',
  schema: {
    params: { id },
    body: { platform: 'integer|between:1,12', delay: 'integer|between:0,600' },
  },
}, auth.requireLogin, async (req, res) => {
  const departure = await departures.updateOne({ id: req.valid.params.id }, req.valid.body);
  if (!departure) throw new rapidfyJs.HttpError(404, 'No such departure');
  tellEveryone(departure);
  if (req.valid.body.delay > 0) await announceDelay.add({ id: departure.id });
  res.json({ data: departure });
});

app.post('/departures/:id/watchers', {
  summary: 'Get an email when the train is late',
  schema: { params: { id }, body: { email: 'required|email' } },
}, async (req, res) => {
  const { id: departure_id } = req.valid.params;
  if (!await departures.first({ id: departure_id })) throw new rapidfyJs.HttpError(404, 'No such departure');
  await sql`INSERT INTO watchers (departure_id, email) VALUES (${departure_id}, ${req.valid.body.email}) ON CONFLICT DO NOTHING`;
  res.sendStatus(204);
});

app.docs({ info: { title: 'Departures', version: '1.0.0' } });

module.exports = app;
```

`app.register(jobs)` runs the jobs for as long as the application runs. The route only adds `announce-delay`, which takes a moment, and answers.

## Try it

Watch the train to Chiang Mai, and make it late:

```bash
curl -X POST http://localhost:3000/departures/1/watchers \
  -H 'Content-Type: application/json' \
  -d '{ "email": "ben@example.com" }'
curl -X PATCH http://localhost:3000/departures/1 \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{ "delay": 25 }'
```

The terminal of the server shows the email:

```text title="Output of the server"
Email to ben@example.com: 18:10 to Chiang Mai is 25 min late
```

Without a store, the jobs that wait are in memory and are lost when the server stops. `jobs({ store: rapidfyJs.redisJobs(redis) })` keeps them in Redis, and lets several servers share the work.

---

Next: [Test it](testing.md)

More about this: [Background jobs](../background-jobs.md)
