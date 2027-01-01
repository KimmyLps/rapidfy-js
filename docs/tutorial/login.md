# Let the staff log in

At the moment every passenger can move trains to another platform. After this step, everyone can read the board, but only the staff can change it.

## Create a secret

The server signs tokens with a secret that nobody else knows. Add one to `.env`:

```bash
echo "JWT_SECRET=$(node -p "crypto.randomBytes(32).toString('hex')")" >> .env
```

Keep `.env` out of Git, together with the data and the packages:

```bash title=.gitignore
.env
data
node_modules
```

## Add a table for the staff

Change `database.js`:

```javascript title=database.js
const rapidfyJs = require('rapidfy-js');

const { sql, table } = rapidfyJs;
const departures = table('departures');
const staff = table('staff');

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
  // The first account, so that somebody can log in.
  const { FIRST_EMAIL, FIRST_PASSWORD } = process.env;
  if (FIRST_EMAIL && await staff.count() === 0) {
    await staff.insert({ email: FIRST_EMAIL, password_hash: await rapidfyJs.hashPassword(FIRST_PASSWORD) });
  }
}

module.exports = { connect, departures, staff };
```

The database never sees the password itself, only its hash. Choose the first account in `.env`:

```bash
echo "FIRST_EMAIL=anna@example.com" >> .env
echo "FIRST_PASSWORD=correct horse battery" >> .env
```

## Protect the routes

Put the login into a file of its own:

```javascript title=auth.js
const rapidfyJs = require('rapidfy-js');
const { staff } = require('./database');

const auth = rapidfyJs.auth({ secret: process.env.JWT_SECRET, expiresIn: '8h' });
const router = rapidfyJs.Router();

router.post('/login', {
  summary: 'Log in',
  schema: { body: { email: 'required|email', password: 'required|string' } },
}, rapidfyJs.rateLimit({ max: 10 }), async (req, res) => {
  const { email, password } = req.valid.body;
  const person = await staff.first({ email });
  // Also runs when nobody has this email, so that the time it takes gives nothing away.
  if (!await rapidfyJs.verifyPassword(password, person?.password_hash)) {
    throw new rapidfyJs.HttpError(401, 'Wrong email or password');
  }
  res.json({ token: auth.sign({ sub: person.id }) });
});

module.exports = { auth, router };
```

The rate limit allows 10 attempts per minute, so that nobody can try out thousands of passwords.

In `app.js`, add the router, and `auth.requireLogin` to the two routes that change something:

```javascript title=app.js
const rapidfyJs = require('rapidfy-js');
const { auth, router: loginRoutes } = require('./auth');
const { departures } = require('./database');

const app = rapidfyJs();
app.use(rapidfyJs.json());
app.use(loginRoutes);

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
}, auth.requireLogin, async (req, res) => {
  res.status(201).json({ data: await departures.insert(req.valid.body) });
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
  res.json({ data: departure });
});

app.docs({ info: { title: 'Departures', version: '1.0.0' } });

module.exports = app;
```

## Try it

Start the server again, because it reads `.env` only once:

```bash
npm run dev
```

Without a token, a change is refused:

```bash
curl -X PATCH http://localhost:3000/departures/1 \
  -H 'Content-Type: application/json' \
  -d '{ "platform": 5 }'
```

```json
{ "status": "error", "code": 401, "message": "Login required", "data": null, "metadata": null }
```

Log in, and keep the token in a variable:

```bash
TOKEN=$(curl -s -X POST http://localhost:3000/login \
  -H 'Content-Type: application/json' \
  -d '{ "email": "anna@example.com", "password": "correct horse battery" }' \
  | node -p "JSON.parse(require('fs').readFileSync(0)).token")
```

Now it works:

```bash
curl -X PATCH http://localhost:3000/departures/1 \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{ "platform": 5 }'
```

```json
{ "data": { "id": 1, "time": "18:10", "destination": "Chiang Mai", "platform": 5, "delay": 0 } }
```

In http://localhost:3000/docs, the two routes have a lock. The page has a field for the token, so you can try them there too.

---

Next: [Update the board live](live-board.md)

More about this: [Login and roles](../login.md), also with refresh tokens and logout
