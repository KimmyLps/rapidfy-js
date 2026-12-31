# Databases

Install the driver for your database: `npm install pg`, `mysql2` or `mongodb`. Connect before the application starts:

```javascript
await rapidfyJs.connectDB('default', 'postgres', { host: 'localhost', user: 'app', password: '...', database: 'shop' });
```

For PostgreSQL, MySQL and MariaDB there are two ways to ask it something, which work the same for all three:

* [`table()`](#common-queries-with-table) for the everyday queries, without writing SQL
* [`` sql`...` ``](#any-sql-with-sql) for everything else: joins, reports, functions of the database

## Common queries with table()

```javascript
const { table, sql } = rapidfyJs;
const orders = table('orders');

await orders.find({ where: { status: 'open' }, orderBy: { created_at: 'desc' }, limit: 10 });
await orders.first({ id: 7 });                             // The row, or undefined
await orders.count({ status: 'open' });
await orders.paginate({ where: { status: 'open' }, page: 2, limit: 20 }); // { rows, total, page, limit }

await orders.insert({ customer: 'Ann', price: 90 });       // The new row, with its id
await orders.insertMany([{ customer: 'Ann' }, { customer: 'Bob' }]);      // How many
await orders.updateOne({ id: 7 }, { status: 'paid' });     // The changed row, or undefined
await orders.update({ status: 'open' }, { status: 'late' }); // How many
await orders.delete({ id: 7 });                            // How many
```

A condition compares columns with values. `null` finds empty columns, and a list any of its values. For other comparisons, add SQL:

```javascript
where: { status: ['open', 'paid'], deleted_at: null }
where: [{ status: 'open' }, sql`price > ${min}`]           // Both have to be true
```

Values can be SQL too, such as `{ visits: sql`visits + 1` }`. Fields that are `undefined` are left out, so you can pass the optional fields of a request.

| Option of `table(name, options)` | |
| --- | --- |
| `columns` | The columns to return, e.g. without the password. By default all. `find()`, `first()` and `paginate()` also take `columns` |
| `camelCase` | Write `createdAt` in JavaScript for `created_at` in the database |
| `key` | The column that identifies a row; `'id'` by default |
| `connection` | The name in `connectDB()`; `'default'` by default |

In TypeScript, `table<Order>('orders')` checks the names and types of the columns.

* `update()`, `updateOne()` and `delete()` need a condition, and a value in it must not be `undefined`, so that a mistake does not change every row. To mean all rows, pass `` sql`true` ``.
* Pass `req.valid.body` and not `req.body`. Otherwise clients can set any column, such as `role`.
* MySQL and MariaDB cannot return a new row at once, so `insert()` and `updateOne()` read it with a second query. Use `insertMany()` or `update()` if you do not need the row. If the key of a table is not an `AUTO_INCREMENT` number, pass it to `insert()`.

## Any SQL with sql

```javascript
const rows = await sql`
  SELECT c.name, sum(o.price) AS total
  FROM orders o JOIN customers c ON c.id = o.customer_id
  WHERE o.created_at >= ${since} AND o.status IN (${['open', 'paid']})
  GROUP BY c.name HAVING sum(o.price) > ${min}
  ORDER BY total DESC`;
```

The values in `${}` go to the database apart from the SQL, so they cannot change the query, whatever a client sends. Do not put quotes around them. The result is a list of rows, and `rows.count` says how many rows an `UPDATE` or `DELETE` changed.

Everything that your database understands works: `WITH`, window functions, `ON CONFLICT`, `CREATE TABLE`, `EXPLAIN`, `CALL` and so on.

| | |
| --- | --- |
| `` sql`... ${sql`price > ${min}`}` `` | A query inside another one is a part of it, for conditions that are not always there |
| `IN (${list})` | Takes a list. An empty one finds nothing; with `NOT IN` it is an error |
| `sql.name(column)` | The name of a table or column from a variable |
| `sql.join(parts, ' AND ')` | Puts a list of parts or values together; with `', '` by default |
| `sql.raw(text)` | SQL from a text, such as a file. It is not protected, so never pass one from a client |
| `` sql.on('reports')`...` `` | Uses another connection than `'default'` |

```javascript
const filters = [sql`status = ${status}`];
if (min) filters.push(sql`price >= ${min}`);
await sql`SELECT * FROM orders WHERE ${sql.join(filters, ' AND ')}`;
```

A query runs when you `await` it. Without `await`, it does nothing.

Results come at once, also large ones. To read millions of rows one after the other, use a cursor of the driver: `rapidfyJs.db.getConnection('default').pool` is its pool.

## Speed

With PostgreSQL, `sql` and `table()` find one row about 15% faster than the same query with the driver alone, because they use prepared statements: the server plans a query once, and only gets new values after that. With MySQL and MariaDB, where the driver prepares every query already, they add 1 to 4 microseconds to a query that takes about 30 on the same computer. For 1,000 rows, all of them take about as long as the driver.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/query-speed-dark.svg">
  <img src="images/query-speed-light.svg" alt="Time per query in microseconds, driver alone / sql / table(). PostgreSQL: 37.8 / 30.9 / 31.6 for one row, 465 / 473 / 470 for 1,000 rows. MySQL: 30.8 / 33.5 / 33.5 for one row, 191 / 202 / 190 for 1,000 rows">
</picture>

`camelCase` without `columns` has to rename every row, which adds about 0.1 microseconds per row; with `columns`, the database does it. [`benchmark/queries.js`](../benchmark/queries.js) repeats the measurement.

About the prepared statements of PostgreSQL:

* When a table changes while the application runs, they are prepared again by themselves.
* PgBouncer supports them from version 1.21. With an older one in transaction mode, RapidfyJS notices it, prints a warning and goes on without them.
* `connectDB('default', 'postgres', { prepare: false, ... })` turns them off. Try it if a query is slow only for some values: PostgreSQL may use one plan for all values.
* Queries with a list in `IN`, `sql.join()` or `sql.raw()` are not prepared, because their text changes. `= ANY(${list})` keeps the text the same.

## Queries in the form of the driver

```javascript
await rapidfyJs.pgQuery('SELECT * FROM users WHERE id = $1', [1]);

await rapidfyJs.connectDB('main', 'mysql', { host: 'localhost', user: 'app', database: 'shop' });
await rapidfyJs.query('SELECT * FROM orders WHERE id IN (?)', [[1, 2]], 'main');

await rapidfyJs.connectDB('logs', 'mongodb', { uri: 'mongodb://localhost:27017/logs' });
const events = await rapidfyJs.mongoDB('logs', 'logs').collection('events').find().toArray();
```

MySQL 8 checks passwords with `caching_sha2_password`, so `mysql2` refuses a connection without TLS. Pass `ssl: {}` with your provider's certificate, or `allowPublicKeyRetrieval: true` for a database on your own machine.

## Transactions

`transaction()` commits when the function finishes and rolls back when it throws (PostgreSQL, MySQL and MariaDB):

```javascript
await rapidfyJs.transaction(async (client, tx) => {
  await tx.table(accounts).update({ id: 1 }, { balance: sql`balance - 10` });
  await tx.sql`UPDATE accounts SET balance = balance + 10 WHERE id = 2`;
});
```

Use `tx.sql` and `tx.table()` inside of it. A normal `` sql`...` `` or `table()` runs on another connection, so it does not belong to the transaction. `tx.table()` takes a name, or a table that you have already.

The first argument is the connection of the driver itself. With MySQL and MariaDB, `client.query()` returns `[rows, fields]`. For a list, use `client.query('... IN (?)', [[1, 2]])`: with `client.execute()` it finds nothing.

MongoDB has [transactions of its own](https://www.mongodb.com/docs/drivers/node/current/crud/transactions/), which need a replica set:

```javascript
const { client } = rapidfyJs.db.getConnection('logs');
await client.withSession((session) => session.withTransaction(async () => {
  await client.db().collection('accounts').updateOne({ name: 'Ann' }, { $inc: { balance: -10 } }, { session });
  await client.db().collection('accounts').updateOne({ name: 'Bob' }, { $inc: { balance: 10 } }, { session });
}));
```

An `_id` of MongoDB is an object. Turn it into text for a login, a room or a job: `auth.login({ sub: String(user._id) })`, `auth.logoutAll(String(user._id))`, `socket.join(String(room._id))`. If `loadUser` returns a document without `id`, pass `user: (req) => String(req.user._id)` to `cache.route()` and `idempotency()`.

`rapidfyJs.db.health()` tells you which connections answer.

---

[All guides](README.md)
