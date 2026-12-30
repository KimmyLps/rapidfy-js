# Databases

Install the driver for your database: `npm install pg`, `mysql2` or `mongodb`.

```javascript
await rapidfyJs.connectDB('default', 'postgres', { host: 'localhost', user: 'app', password: '...', database: 'shop' });
const users = await rapidfyJs.pgQuery('SELECT * FROM users WHERE id = $1', [1]);

await rapidfyJs.connectDB('main', 'mysql', { host: 'localhost', user: 'app', database: 'shop' });
const orders = await rapidfyJs.query('SELECT * FROM orders WHERE id IN (?)', [[1, 2]], 'main');

await rapidfyJs.connectDB('logs', 'mongodb', { uri: 'mongodb://localhost:27017/logs' });
const events = await rapidfyJs.mongoDB('logs', 'logs').collection('events').find().toArray();
```

MySQL 8 checks passwords with `caching_sha2_password`, so `mysql2` refuses a connection without TLS. Pass `ssl: {}` with your provider's certificate, or `allowPublicKeyRetrieval: true` for a database on your own machine.

`transaction()` commits when the function finishes and rolls back when it throws (PostgreSQL, MySQL and MariaDB):

```javascript
await rapidfyJs.transaction(async (client) => {
  await client.query('UPDATE accounts SET balance = balance - 10 WHERE id = 1');
  await client.query('UPDATE accounts SET balance = balance + 10 WHERE id = 2');
});
```

`rapidfyJs.db.health()` tells you which connections answer.

---

[All guides](README.md)
