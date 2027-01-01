# Test it

You have tried every step by hand. A test does the same in a second, and again whenever you change something. Node.js has a test runner, so you need no more packages.

## Write the tests

A test starts the real application on a free port and sends it real requests:

```javascript title=tests/departures.test.js
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { after, before, test } = require('node:test');

// Settings for the tests. They have to be there before the application loads.
process.env.JWT_SECRET = 'only-for-tests-only-for-tests-only';
process.env.FIRST_EMAIL = 'test@example.com';
process.env.FIRST_PASSWORD = 'a password for tests';
process.env.DATABASE_PREPARE = 'false';

const rapidfyJs = require('rapidfy-js');
const app = require('../app');
const { connect } = require('../database');

let address;

before(async () => {
  await connect();
  const server = app.listen(0); // 0 picks a free port
  await once(server, 'listening');
  address = `http://localhost:${server.address().port}`;
});

after(async () => {
  await app.close();
  await rapidfyJs.disconnectDB();
});

async function send(method, path, body, token) {
  const response = await fetch(address + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

const train = { time: '18:10', destination: 'Chiang Mai', platform: 3 };

test('the staff can add a departure, and everyone can see it', async () => {
  const login = await send('POST', '/login', { email: 'test@example.com', password: 'a password for tests' });
  const added = await send('POST', '/departures', train, login.body.token);
  assert.equal(added.status, 201);

  const seen = await send('GET', `/departures/${added.body.data.id}`);
  assert.deepEqual(seen.body.data, { id: added.body.data.id, ...train, delay: 0 });
});

test('a visitor cannot add a departure', async () => {
  const { status } = await send('POST', '/departures', train);
  assert.equal(status, 401);
});

test('a platform that does not exist is refused', async () => {
  const { status } = await send('GET', '/departures?platform=99');
  assert.equal(status, 400);
});
```

The tests load `app.js` and not `server.js`. That is why the two are separate.

## Run them

```bash
npm pkg set scripts.test='pglite-server --port=5433 --max-connections=20 --include-database-url --exit-after-run --run="node --test"'
npm test
```

```text
ℹ pass 3
ℹ fail 0
```

The command gives the tests an empty database in memory, and removes it at the end. It uses port 5433, so your server can go on running.

When you find a bug, write a test that shows it before you fix it. Then it cannot come back unnoticed.

---

Next: [Get ready for real passengers](going-live.md)

More about this: [What a new project brings along](../project-structure.md)
