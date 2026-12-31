'use strict';

/**
 * Runs against real servers: npm run test:databases
 * CI starts them; .github/workflows/ci-package.yml shows the images, ports and passwords.
 * It uses Node's test runner, because the MongoDB driver cannot connect from inside Jest.
 */
const assert = require('node:assert/strict');
const { after, afterEach, before, describe, test } = require('node:test');
const http = require('node:http');
const { setTimeout: sleep } = require('node:timers/promises');
const IORedis = require('ioredis');
const { createClient, createCluster } = require('redis');
const { WebSocket } = require('ws');
const rapidfyJs = require('..');
const { DatabaseManager } = require('../src/core/DatabaseManager');
const { start, stopAll } = require('./helpers');

const host = process.env.DB_HOST || '127.0.0.1';
const sql = { host, user: 'root', password: 'secret', database: 'rapidfy' };
const SERVERS = {
    mysql: { ...sql, port: 3306, connectionLimit: 3, allowPublicKeyRetrieval: true },
    mariadb: { ...sql, port: 3307, connectionLimit: 3 },
    postgres: { ...sql, user: 'postgres', port: 5432, max: 3 },
    mongodb: { uri: `mongodb://${host}:27017/rapidfy`, options: { serverSelectionTimeoutMS: 2000 } },
};

let db;
/** A server may still be starting. */
async function connect(type) {
    db = new DatabaseManager();
    for (let attempt = 1; ; attempt++) {
        try {
            return await db.connect('default', type, SERVERS[type]);
        } catch (err) {
            if (attempt === 45) throw err;
            await new Promise((resolve) => setTimeout(resolve, 1000));
        }
    }
}

for (const type of ['mysql', 'mariadb']) describe(type, () => {
    before(async () => {
        await connect(type);
        await db.query('DROP TABLE IF EXISTS people');
        await db.query('CREATE TABLE people (id INT PRIMARY KEY AUTO_INCREMENT, name VARCHAR(50) CHARACTER SET utf8mb4 UNIQUE, tags JSON, visits INT DEFAULT 0)');
        await db.query('INSERT INTO people (name, tags) VALUES (?, ?), (?, ?), (?, ?)', ['สมชาย 🎉', ['a', 'b'], 'Ann', null, 'What?', null]);
    });
    after(() => db.disconnectAll());

    const names = async (text, values) => (await db.query(`SELECT name FROM people WHERE ${text} ORDER BY id`, values)).map((row) => row.name);

    test('values keep their type', async () => {
        const [row] = await db.query('SELECT * FROM people WHERE id = ?', [1]);
        assert.deepEqual(row, { id: 1, name: 'สมชาย 🎉', tags: ['a', 'b'], visits: 0 });
        assert.deepEqual(await db.query('SELECT id FROM people ORDER BY id LIMIT ? OFFSET ?', [1, 1]), [{ id: 2 }]);
    });

    test('IN takes a list', async () => {
        assert.deepEqual(await names('id IN (?)', [[1, 2]]), ['สมชาย 🎉', 'Ann']);
        assert.deepEqual(await names('id NOT IN ( ? ) AND visits = ?', [[1, 2], 0]), ['What?']);
        assert.deepEqual(await names("name <> 'What?' /* ? */ AND id IN (?)", [[2, 3]]), ['Ann']);
        assert.deepEqual(await names('id IN (?)', [[]]), []);
        assert.deepEqual(await names('id NOT IN (?)', [[]]), []);
        assert.deepEqual(await names('id IN (?)', [2]), ['Ann']);
    });

    test('transactions commit, roll back and wait for each other', async () => {
        await assert.rejects(db.transaction(async (client) => {
            await client.query('DELETE FROM people');
            throw new Error('stop');
        }), /stop/);
        await Promise.all(Array.from({ length: 10 }, () => db.transaction((client) => client.query('UPDATE people SET visits = visits + 1 WHERE id = 2'))));
        assert.deepEqual(await db.query('SELECT visits FROM people WHERE id = 2'), [{ visits: 10 }]);
    });

    test('a connection that the server closes is replaced', async () => {
        await assert.rejects(db.transaction(async (client) => {
            const [[{ id }]] = await client.query('SELECT CONNECTION_ID() AS id');
            await db.connections.default.pool.query(`KILL ${id}`);
            await client.query('SELECT 1');
        }));
        assert.deepEqual(await Promise.all([1, 2, 3, 4].map(() => db.query('SELECT 1 AS ok'))), Array(4).fill([{ ok: 1 }]));
        assert.deepEqual(await db.health(), { default: true });
    });

    test('a wrong password is reported', async () => {
        await assert.rejects(db.connect('other', type, { ...SERVERS[type], password: 'wrong' }), /Access denied/);
    });
});

describe('postgres', () => {
    before(() => connect('postgres'));
    after(() => db.disconnectAll());

    test('queries and transactions', async () => {
        await db.pgQuery('DROP TABLE IF EXISTS people');
        await db.pgQuery('CREATE TABLE people (id SERIAL PRIMARY KEY, name TEXT)');
        await db.transaction((client) => client.query('INSERT INTO people (name) VALUES ($1)', ['สมชาย']));
        await assert.rejects(db.transaction(async (client) => {
            await client.query('DELETE FROM people');
            throw new Error('stop');
        }), /stop/);
        assert.deepEqual(await db.pgQuery('SELECT * FROM people WHERE id = ANY($1)', [[1, 2]]), [{ id: 1, name: 'สมชาย' }]);
        assert.deepEqual(await db.health(), { default: true });
    });
});

describe('prepared statements of postgres', () => {
    let sql;
    const prepared = async () => (await db.connections.default.pool.query("SELECT count(*)::int AS n FROM pg_prepared_statements WHERE name LIKE 'rapidfy%'")).rows[0].n;
    before(async () => {
        db = new DatabaseManager();
        await connect('postgres');
        await db.disconnectAll();
        await db.connect('default', 'postgres', { ...SERVERS.postgres, max: 1 }); // One connection, so that its statements can be counted.
        sql = db.sql();
        await sql`DROP TABLE IF EXISTS plans`;
        await sql`CREATE TABLE plans (id INT PRIMARY KEY, name TEXT)`;
        await sql`INSERT INTO plans VALUES (1, 'a'), (2, 'b')`;
    });
    after(() => db.disconnectAll());

    test('repeated queries are prepared once, and changing ones never', async () => {
        const start = await prepared();
        for (const id of [1, 2, 1]) await sql`SELECT name FROM plans WHERE id = ${id}`;
        for (const page of [1, 2]) await db.table('plans').find({ where: { name: 'a' }, limit: 1, offset: page });
        assert.equal(await prepared(), start + 2);
        for (const list of [[1], [1, 2], [1, 2, 3]]) await sql`SELECT name FROM plans WHERE id IN (${list})`;
        assert.equal(await prepared(), start + 2);
    });

    test('a changed table does not break them', async () => {
        const read = () => sql`SELECT * FROM plans WHERE id = ${1}`;
        const inTransaction = () => db.transaction((client, tx) => tx.table('plans').first({ id: 1 }));
        await read();
        await inTransaction();
        await sql`ALTER TABLE plans ADD COLUMN size INT DEFAULT 5`;
        assert.deepEqual(await inTransaction(), { id: 1, name: 'a', size: 5 });
        assert.deepEqual([...await read()], [{ id: 1, name: 'a', size: 5 }]);
        const add = (id) => db.table('plans').insert({ id });
        await add(10);
        await sql`ALTER TABLE plans DROP COLUMN size`;
        assert.deepEqual(await add(11), { id: 11, name: null });
        assert.equal(await db.table('plans').count(sql`id >= 10`), 2); // Nothing ran twice.
    });

    test('they turn off when the server does not know them any more', async () => {
        const read = () => sql`SELECT name FROM plans WHERE id = ${2}`;
        await read();
        await sql`DISCARD ALL`; // What a pooler without support looks like.
        assert.deepEqual([...await read()], [{ name: 'b' }]);
        assert.equal(await prepared(), 0);
    });
});

const PEOPLE = {
    postgres: 'id SERIAL PRIMARY KEY, full_name TEXT UNIQUE, visits INT NOT NULL DEFAULT 0, details JSONB, seen_at TIMESTAMPTZ',
    mysql: 'id INT PRIMARY KEY AUTO_INCREMENT, full_name VARCHAR(50) CHARACTER SET utf8mb4 UNIQUE, visits INT NOT NULL DEFAULT 0, details JSON, seen_at DATETIME',
};
PEOPLE.mariadb = PEOPLE.mysql;

for (const type of Object.keys(PEOPLE)) describe(`sql and table() with ${type}`, () => {
    let sql;
    let people;
    before(async () => {
        await connect(type);
        sql = db.sql();
        people = db.table('people2', { camelCase: true });
        await sql`DROP TABLE IF EXISTS people2`;
        await db.connections.default.pool.query(`CREATE TABLE people2 (${PEOPLE[type]})`);
        await people.insertMany([{ fullName: 'Ann' }, { fullName: 'สมชาย 🎉', visits: 2 }, { fullName: "O'Neil; --", visits: 5 }]);
    });
    after(() => db.disconnectAll());
    const names = (rows) => rows.map((row) => row.fullName);

    test('sql keeps values apart, takes lists and parts, and counts', async () => {
        const evil = "x' OR '1'='1";
        assert.deepEqual([...await sql`SELECT id FROM people2 WHERE full_name = ${evil}`], []);
        const active = sql`visits > ${1}`;
        const rows = await sql`SELECT ${sql.name('people2.id')} FROM people2 WHERE ${active} AND id IN (${[1, 2, 3]}) AND full_name <> 'a?$1' ORDER BY id LIMIT ${5}`;
        assert.deepEqual([...rows], [{ id: 2 }, { id: 3 }]);
        assert.equal(rows.count, 2);
        assert.deepEqual([...await sql`SELECT id FROM people2 WHERE id IN (${[]})`], []);
        assert.equal((await sql`UPDATE people2 SET visits = visits WHERE id = ${1}`).count, 1);
    });

    test('table() reads', async () => {
        assert.deepEqual(names(await people.find({ where: [{ id: [1, 2, 3] }, sql`visits >= ${2}`], orderBy: { visits: 'desc' }, limit: 1 })), ["O'Neil; --"]);
        assert.equal((await people.first({ fullName: 'สมชาย 🎉' })).visits, 2);
        assert.equal(await people.first({ id: 99 }), undefined);
        assert.equal(await people.count({ seenAt: null }), 3);
        const page = await people.paginate({ page: 2, limit: 2, columns: ['fullName'] });
        assert.deepEqual(page, { rows: [{ fullName: "O'Neil; --" }], total: 3, page: 2, limit: 2 });
    });

    test('table() writes and returns rows', async () => {
        const row = await people.insert({ fullName: 'Bob', details: { a: [1] }, visits: undefined });
        assert.deepEqual({ ...row, id: 0 }, { id: 0, fullName: 'Bob', visits: 0, details: { a: [1] }, seenAt: null });
        const changed = await people.updateOne({ id: row.id }, { visits: sql`visits + ${3}`, fullName: 'Bobby' });
        assert.deepEqual([changed.fullName, changed.visits], ['Bobby', 3]);
        assert.equal(await people.updateOne({ id: 99 }, { visits: 1 }), undefined);
        assert.equal((await people.updateOne({ id: row.id }, {})).visits, 3);
        assert.equal(await people.update(sql`visits >= ${2}`, { seenAt: new Date() }), 3);
        assert.equal(await people.update({ id: row.id }, { visits: 3 }), 1); // Counts rows that already had the value.
        assert.equal(await people.delete({ id: [row.id, 99] }), 1);
        await assert.rejects(people.insert({ fullName: 'Ann' }), (err) => ['23505', 'ER_DUP_ENTRY'].includes(err.code));
    });

    test('sql runs every kind of statement', async () => {
        const [top] = await sql`WITH ranked AS (SELECT full_name, visits, RANK() OVER (ORDER BY visits DESC) AS place FROM people2)
            SELECT a.full_name, b.place FROM people2 a JOIN ranked b ON a.full_name = b.full_name WHERE b.place = ${1}`;
        assert.equal(Number(top.place), 1);
        const union = await sql`SELECT id FROM people2 WHERE id = ${1} UNION ALL SELECT max(id) FROM people2 GROUP BY visits HAVING count(*) > ${100}`;
        assert.deepEqual([...union], [{ id: 1 }]);
        const upsert = type === 'postgres' ? sql`ON CONFLICT (full_name) DO UPDATE SET visits = ${0}` : sql`ON DUPLICATE KEY UPDATE visits = ${0}`;
        await sql`INSERT INTO people2 (full_name) VALUES (${'Ann'}) ${upsert}`;
        await sql`CREATE INDEX people2_visits ON people2 (visits)`;
        await sql`ALTER TABLE people2 ADD COLUMN extra INT`;
        assert.ok((await sql`EXPLAIN SELECT * FROM people2 WHERE id = ${1}`).length > 0);
        if (type === 'postgres') {
            await sql.raw('CREATE OR REPLACE FUNCTION twice(n INT) RETURNS INT LANGUAGE sql AS $$ SELECT n * 2 $$');
            assert.equal((await sql`SELECT twice(${4}) AS n`)[0].n, 8);
            assert.equal((await sql`SELECT id FROM people2 WHERE id = ANY(${[1, 2]})`).count, 2);
            assert.deepEqual([...await sql.raw('SELECT 1 AS a; SELECT 2 AS a')], [{ a: 2 }]);
            await sql`VACUUM people2`;
            return;
        }
        const procedure = sql.name(`twice_${Date.now()}`);
        await sql`CREATE PROCEDURE ${procedure}(n INT) SELECT n * 2 AS n`;
        assert.deepEqual([...await sql`CALL ${procedure}(${4})`], [{ n: 8 }]);
        assert.ok((await sql`SHOW TABLES`).length > 0);
        await db.transaction(async (client, tx) => {
            await tx.sql`SAVEPOINT here`; // MySQL cannot prepare this one.
            await tx.sql`ROLLBACK TO SAVEPOINT here`;
        });
    });

    test('a transaction rolls back what tx did, and does not work afterwards', async () => {
        let late;
        await assert.rejects(db.transaction(async (client, tx) => {
            late = tx.table(people);
            await late.updateOne({ id: 1 }, { visits: 100 });
            assert.equal((await tx.sql`SELECT visits FROM people2 WHERE id = 1`)[0].visits, 100);
            assert.equal((await late.paginate({ where: { visits: 100 } })).total, 1);
            throw new Error('stop');
        }), /stop/);
        assert.equal((await people.first({ id: 1 })).visits, 0);
        await assert.rejects(late.find(), /transaction is over/);
    });

    test('updates at the same moment do not get lost', async () => {
        await Promise.all(Array.from({ length: 12 }, () => people.updateOne({ id: 1 }, { visits: sql`visits + 1` })));
        assert.equal((await people.first({ id: 1 })).visits, 12);
    });
});

describe('mongodb', () => {
    before(() => connect('mongodb'));
    after(() => db.disconnectAll());

    test('reads and writes the database of the connection string', async () => {
        assert.deepEqual(db.getMongoDb().databaseName, 'rapidfy');
        const people = db.getMongoDb().collection('people');
        await people.deleteMany({});
        await people.insertMany([{ name: 'สมชาย' }, { name: 'Ann' }]);
        await people.updateOne({ name: 'Ann' }, { $inc: { visits: 1 } });
        assert.deepEqual(await people.find({}, { projection: { _id: 0 } }).toArray(), [{ name: 'สมชาย' }, { name: 'Ann', visits: 1 }]);
        assert.deepEqual(await db.health(), { default: true });
        await assert.rejects(db.transaction(async () => {}), /only supported for SQL/);
    });

    test('a missing address or server is reported', async () => {
        await assert.rejects(db.connect('other', 'mongodb', {}), /needs a connection string/);
        await assert.rejects(db.connect('other', 'mongodb', { uri: `mongodb://${host}:1`, options: { serverSelectionTimeoutMS: 300 } }), /ECONNREFUSED/);
    });
});

const redisUrl = `redis://${host}:${process.env.REDIS_PORT || 6379}`;
const clusterPorts = (process.env.REDIS_CLUSTER_PORTS || '7000,7001,7002').split(',').map(Number);
const REDIS = {
    redis: async () => {
        const client = createClient({ url: redisUrl });
        await client.connect();
        return { client, admin: (...command) => client.sendCommand(command), close: () => client.close() };
    },
    ioredis: async () => {
        const client = new IORedis(redisUrl);
        return { client, admin: (...command) => client.call(...command), close: () => client.quit() };
    },
    'a redis cluster': async () => {
        const client = createCluster({ rootNodes: clusterPorts.map((port) => ({ url: `redis://${host}:${port}` })) });
        await client.connect();
        return withNodes(client, () => client.close());
    },
    'an ioredis cluster': async () => {
        const client = new IORedis.Cluster(clusterPorts.map((port) => ({ host, port })));
        return withNodes(client, () => client.quit());
    },
};

/** Runs admin commands on every node of the cluster, and puts the answers together as if they came from one server. */
function withNodes(client, close) {
    const nodes = clusterPorts.map((port) => new IORedis({ host, port }));
    async function admin(...command) {
        const results = await Promise.allSettled(nodes.map((node) => node.call(...command)));
        const failed = results.find(({ reason }) => reason && !reason.message.startsWith('MOVED')); // Another node has the key.
        if (failed) throw failed.reason;
        const answers = results.filter(({ status }) => status === 'fulfilled').map(({ value }) => value);
        if (command.includes('NUMSUB')) return [answers[0][0], answers.reduce((sum, [, count]) => sum + Number(count), 0)];
        if (Array.isArray(answers[0])) return answers.flat();
        return typeof answers[0] === 'number' ? answers.reduce((sum, value) => sum + value, 0) : answers[0];
    }
    return { client, admin, isCluster: true, close: () => Promise.all([close(), ...nodes.map((node) => node.quit())]) };
}

for (const [driver, open] of Object.entries(REDIS)) describe(`rate limit with ${driver}`, () => {
    let first;
    let second;
    before(async () => {
        [first, second] = [await open(), await open()];
        await first.admin('FLUSHDB');
    });
    after(() => Promise.all([first.close(), second.close()]));

    test('two servers share one limit', async () => {
        const apps = [first, second].map(({ client }) => {
            const app = rapidfyJs({ logErrors: false });
            app.use(rapidfyJs.rateLimit({ max: 5, windowMs: 60000, store: rapidfyJs.redisStore(client) }));
            app.get('/', (req, res) => res.json(null));
            return app;
        });
        try {
            const servers = await Promise.all(apps.map(start));
            const responses = await Promise.all(Array.from({ length: 12 }, (_, i) => servers[i % 2].fetch('/')));
            assert.deepEqual(responses.map(({ status }) => status).sort(), [...Array(5).fill(200), ...Array(7).fill(429)]);
            const seconds = Number(responses[0].headers.get('ratelimit-reset'));
            assert.ok(seconds > 50 && seconds <= 60, `reset in ${seconds} s`);
        } finally {
            await stopAll();
        }
    });

    test('a window starts at the first request, ends, and leaves nothing behind', async () => {
        const store = rapidfyJs.redisStore(first.client, { prefix: 'short:' });
        assert.equal((await store.increment('a', 150.5)).count, 1);
        await sleep(100);
        assert.equal((await store.increment('a', 150.5)).count, 2);
        assert.equal((await store.increment('b', 150.5)).count, 1);
        await sleep(100);
        assert.equal(await first.admin('EXISTS', 'short:a'), 0);
        assert.equal((await store.increment('a', 150.5)).count, 1);
    });

    test('a counter without an end gets one', async () => {
        const store = rapidfyJs.redisStore(first.client, { prefix: 'stuck:' });
        await first.admin('SET', 'stuck:a', '99');
        const { count, resetAt } = await store.increment('a', 5000);
        assert.equal(count, 100);
        assert.ok(resetAt > Date.now() + 4000);
        assert.ok(await first.admin('PTTL', 'stuck:a') > 0);
    });
});

for (const [driver, open] of Object.entries(REDIS)) describe(`idempotency with ${driver}`, () => {
    let first;
    let second;
    before(async () => {
        [first, second] = [await open(), await open()];
        await first.admin('FLUSHDB');
    });
    after(() => Promise.all([first.close(), second.close()]));

    test('two servers run a request once and share its answer', async () => {
        let runs = 0;
        const apps = [first, second].map(({ client }) => {
            const app = rapidfyJs({ logErrors: false });
            app.post('/', rapidfyJs.idempotency({ store: rapidfyJs.redisIdempotency(client) }), async (req, res) => {
                runs++;
                await sleep(50);
                res.status(201).cookie('a', '1').json('จ่ายแล้ว');
            });
            return app;
        });
        try {
            const servers = await Promise.all(apps.map(start));
            const send = (i, key = 'k') => servers[i % 2].fetch('/', { method: 'POST', headers: { 'idempotency-key': key } });
            const statuses = (await Promise.all(Array.from({ length: 10 }, (_, i) => send(i)))).map(({ status }) => status).sort();
            assert.deepEqual(statuses, [201, ...Array(9).fill(409)]);
            for (const i of [0, 1]) {
                const response = await send(i);
                assert.deepEqual([response.status, await response.json(), response.headers.get('idempotency-replayed')], [201, 'จ่ายแล้ว', 'true']);
                assert.match(response.headers.get('set-cookie'), /^a=1/);
            }
            assert.equal(runs, 1);
        } finally {
            await stopAll();
        }
    });

    test('locks run out, and only their owner can change them', async () => {
        const store = rapidfyJs.redisIdempotency(first.client, { prefix: 'own:' });
        const a = { token: 'a', fingerprint: 'f' };
        const b = { token: 'b', fingerprint: 'f' };
        const ttl = async () => Number(await first.admin('PTTL', 'own:x'));

        assert.equal(await store.start('x', a, 100), null);
        assert.deepEqual(await store.start('x', b, 100), { fingerprint: 'f', answer: undefined });
        await store.renew('x', 'b', 90000);
        assert.ok(await ttl() <= 100);
        await store.renew('x', 'a', 150);
        await sleep(200);
        assert.equal(await store.start('x', b, 5000), null); // The first server was gone for too long.
        await store.release('x', 'a');
        await store.save('x', { ...a, answer: { body: 'old' } }, 5000);
        assert.deepEqual(await store.start('x', a, 100), { fingerprint: 'f', answer: undefined });
        await store.save('x', { ...b, answer: { body: 'new' } }, 90000);
        assert.deepEqual(await store.start('x', a, 100), { fingerprint: 'f', answer: { body: 'new' } });
        assert.ok(await ttl() > 80000);
        await store.release('x', 'b');
        assert.equal(await first.admin('EXISTS', 'own:x'), 0);
    });
});

for (const [driver, open] of Object.entries(REDIS)) describe(`WebSocket rooms with ${driver}`, () => {
    let redis;
    let clients;
    before(async () => { redis = [await open(), await open()]; });
    after(() => Promise.all(redis.map(({ close }) => close())));

    /** Starts one application per Redis client, each with one member in the room. */
    async function startRooms(options) {
        const apps = redis.map(({ client }) => {
            const app = rapidfyJs({ logErrors: false });
            app.sockets.use(rapidfyJs.redisBroker(client, options));
            app.ws('/:room', (socket, req) => { socket.join(req.params.room).send('ready'); });
            return app;
        });
        const servers = await Promise.all(apps.map(start));
        clients = await Promise.all(servers.map(async ({ port }) => {
            const client = new WebSocket(`ws://127.0.0.1:${port}/1`);
            client.received = [];
            client.on('message', (data, isBinary) => client.received.push(isBinary ? data : data.toString()));
            while (client.received.length === 0) await sleep(5);
            client.received.length = 0;
            return client;
        }));
        return apps;
    }

    async function until(check) {
        for (let i = 0; i < 300; i++) {
            if (await check()) return;
            await sleep(10);
        }
        assert.fail(`Never became true: ${check}`);
    }

    test('text and bytes arrive once, in order, on every server', async () => {
        try {
            const apps = await startRooms();
            const expected = ['สวัสดี 🎉', Buffer.from([0, 10, 255]), '{"n":1}', ...Array.from({ length: 200 }, (_, i) => `m${i}`)];
            for (const data of ['สวัสดี 🎉', Buffer.from([0, 10, 255]), { n: 1 }, ...expected.slice(3)]) assert.equal(apps[0].sockets.broadcast(1, data), 1);
            await until(() => clients[1].received.length >= expected.length);
            await sleep(50);
            for (const { received } of clients) assert.deepEqual(received, expected);
            await until(() => apps.every((app) => app.sockets.count(1) === 2));
            clients[1].close();
            await until(() => apps.every((app) => app.sockets.count(1) === 1));
        } finally {
            await stopAll();
        }
        await until(async () => Number((await redis[0].admin('PUBSUB', 'NUMSUB', 'rapidfy:sockets'))[1]) === 0);
    });

    test('closeRoom() closes the room on every server, after the messages before it', async () => {
        try {
            const apps = await startRooms();
            const closed = clients.map((client) => new Promise((resolve) => { client.on('close', (code, reason) => resolve([code, String(reason), client.received])); }));
            apps[0].sockets.broadcast(1, 'bye');
            assert.equal(apps[0].sockets.closeRoom(1, 4004, 'ลบห้องแล้ว'), 1);
            assert.deepEqual(await Promise.all(closed), Array(2).fill([4004, 'ลบห้องแล้ว', ['bye']]));
            await until(() => apps.every((app) => app.sockets.count(1) === 0));
        } finally {
            await stopAll();
        }
    });

    test('listens again after the connection was lost', async () => {
        try {
            const [app] = await startRooms({ channel: 'other' });
            await redis[0].admin('CLIENT', 'KILL', 'TYPE', 'pubsub');
            await until(async () => {
                app.sockets.broadcast(1, 'back');
                return clients[1].received.includes('back');
            });
        } finally {
            await stopAll();
        }
    });
});

test('without Redis the application does not start', async () => {
    const lost = createClient({ url: `redis://${host}:1` });
    const lostIO = new IORedis({ host, port: 1, lazyConnect: true });
    for (const client of [lost, lostIO]) {
        client.on('error', () => {});
        const app = rapidfyJs({ logErrors: false });
        app.sockets.use(rapidfyJs.redisBroker(client, { timeout: 300 }));
        await assert.rejects(app.ready(), /could not connect to Redis: .*ECONNREFUSED/);
        await app.close();
    }
    const app = rapidfyJs();
    app.sockets.use(rapidfyJs.redisBroker(createClient({ url: redisUrl })));
    await assert.rejects(app.ready(), /could not connect to Redis: The client is closed/);
    await app.close();
});

for (const [driver, open] of Object.entries(REDIS)) describe(`sessions with ${driver}`, () => {
    const secret = 's'.repeat(32);
    let first;
    let second;
    before(async () => {
        [first, second] = [await open(), await open()];
        await first.admin('FLUSHDB');
    });
    after(() => Promise.all([first.close(), second.close()]));

    const create = ({ client }, options, expiresIn = '15m') => rapidfyJs.auth({ secret, expiresIn, sessions: { store: rapidfyJs.redisSessions(client), ...options } });
    const isRefused = { status: 401, message: 'Invalid refresh token' };

    test('a login on one server can be refreshed and ended on another', async () => {
        const [a, b] = [create(first), create(second)];
        const app = rapidfyJs({ logErrors: false });
        app.get('/', b.requireLogin, (req, res) => res.json(req.user.name));
        try {
            const { json } = await start(app);
            const get = ({ token }) => json('/', { headers: { authorization: `Bearer ${token}` } });
            const tokens = await a.login({ sub: 7, name: 'สมชาย' });
            const renewed = await b.refresh(tokens.refreshToken);
            assert.equal((await get(renewed)).body, 'สมชาย');
            await a.logout(renewed.refreshToken);
            assert.equal((await get(renewed)).status, 401);
            await assert.rejects(b.refresh(renewed.refreshToken), isRefused);
        } finally {
            await stopAll();
        }
    });

    test('of many refreshes at once on two servers exactly one counts', async () => {
        const servers = [create(first), create(second)];
        const { refreshToken } = await servers[0].login({ sub: 7 });
        const results = await Promise.all(Array.from({ length: 20 }, (_, i) => servers[i % 2].refresh(refreshToken)));
        assert.equal(new Set(results.map((tokens) => tokens.refreshToken)).size, 1);
        assert.equal(results[0].refreshToken.split('.')[1], '2');
    });

    test('a used refresh token ends the session', async () => {
        const auth = create(first, { reuseWindow: 0 });
        const { refreshToken } = await auth.login({ sub: 7 });
        const next = await auth.refresh(refreshToken);
        await assert.rejects(auth.refresh(refreshToken), isRefused);
        await assert.rejects(auth.refresh(next.refreshToken), isRefused);
    });

    test('logoutAll ends all sessions of a user, also those that were refreshed', async () => {
        const auth = create(first);
        const mine = await Promise.all([1, 2, 3].map(() => auth.login({ sub: 'kim' })));
        mine[0] = await auth.refresh(mine[0].refreshToken);
        const other = await auth.login({ sub: 'ann' });
        await auth.logoutAll('kim');
        for (const { refreshToken } of mine) await assert.rejects(auth.refresh(refreshToken), isRefused);
        await auth.refresh(other.refreshToken);
        assert.equal(await first.admin('EXISTS', 'session:user:kim'), 0);
        await auth.logoutAll('nobody');
    });

    test('logoutAll during a login leaves no session that the next logoutAll cannot find', async () => {
        const other = rapidfyJs.redisSessions(second.client);
        let isFirst = true;
        const client = {
            call: first.client.call && (() => {}),
            publish() {},
            duplicate() {},
            async eval(...args) {
                const result = await first.client.eval(...args);
                if (isFirst) await other.deleteUser('9');
                isFirst = false;
                return result;
            },
        };
        const session = { user: '9', claims: { sub: 9 }, count: 1, refreshedAt: Date.now(), expiresAt: Date.now() + 60000 };
        await rapidfyJs.redisSessions(client).create('race', session);
        await other.deleteUser('9');
        assert.equal(await other.get('race'), undefined);
    });

    test('logout and logoutAll close the WebSockets on another server', async () => {
        const [a, b] = [create(first), create(second)];
        const app = rapidfyJs({ logErrors: false });
        app.ws('/', b.requireLogin, (socket) => { socket.send('ready'); });
        try {
            const { port } = await start(app);
            const connect = ({ token }) => new Promise((resolve, reject) => {
                const socket = new WebSocket(`ws://127.0.0.1:${port}/`, { headers: { authorization: `Bearer ${token}` } });
                socket.closed = new Promise((done) => { socket.on('close', done); });
                socket.on('message', () => resolve(socket));
                socket.on('error', reject);
            });
            const logins = await Promise.all([1, 1, 1, 2].map((sub) => a.login({ sub })));
            const sockets = await Promise.all(logins.map(connect));
            const within = (promise) => Promise.race([promise, sleep(2000, 'still open')]);
            await a.logout(logins[0].refreshToken);
            assert.equal(await within(sockets[0].closed), 4002);
            assert.equal(sockets[1].readyState, WebSocket.OPEN);
            await a.logoutAll(1);
            assert.deepEqual(await Promise.all([within(sockets[1].closed), within(sockets[2].closed)]), [4002, 4002]);
            assert.equal(sockets[3].readyState, WebSocket.OPEN);
        } finally {
            await stopAll();
        }
        // The connection that listened is gone, or the process could not end.
        const countListeners = async () => Number((await first.admin('PUBSUB', 'NUMSUB', 'session:ended'))[1]);
        for (let i = 0; i < 100 && await countListeners() > 0; i++) await sleep(10); // Redis notices a little later.
        assert.equal(await countListeners(), 0);
    });

    test('nothing stays behind when a login ends by itself', async () => {
        await first.admin('FLUSHDB');
        const auth = create(first, { expiresIn: 2 }, 1);
        const { refreshToken } = await auth.login({ sub: 7 });
        assert.equal(await first.admin('DBSIZE'), 2);
        await sleep(2100);
        await assert.rejects(auth.refresh(refreshToken), isRefused);
        // Not DBSIZE: it also counts keys that have ended but that Redis has not cleaned up yet.
        assert.deepEqual(await first.admin('KEYS', '*'), []);
    });

    test('a connection that is gone gives 503 in time', async () => {
        const client = { call: first.client.call && (() => {}), eval: () => new Promise(() => {}), publish() {}, duplicate() {} };
        const auth = rapidfyJs.auth({ secret, sessions: { store: rapidfyJs.redisSessions(client, { timeout: 50 }) } });
        await assert.rejects(auth.login({ sub: 7 }), { status: 503 });
    });
});

for (const [driver, open] of Object.entries(REDIS)) describe(`jobs with ${driver}`, () => {
    let redis;
    const opened = [];
    before(async () => {
        redis = [await open(), await open()];
        await redis[0].admin('FLUSHDB');
    });
    after(() => Promise.all(redis.map(({ close }) => close())));
    afterEach(() => Promise.all(opened.splice(0).map((jobs) => jobs.stop({ timeout: 0 }))));

    const create = ({ client }, options) => {
        const jobs = rapidfyJs.jobs({ store: rapidfyJs.redisJobs(client), onError: () => {}, ...options });
        opened.push(jobs);
        return jobs;
    };
    const until = async (check) => {
        for (let i = 0; !await check(); i++) {
            assert.ok(i < 300, 'It never happened');
            await sleep(10);
        }
    };
    const isEmpty = (type) => async () => Object.values(await type.counts()).every((count) => count === 0);

    test('two servers share the jobs, and nothing stays behind', async () => {
        const seen = [];
        const types = redis.map((server, i) => {
            const jobs = create(server);
            return [jobs, jobs.define('mail', { concurrency: 4 }, async (data) => { seen.push([data.text, i]); await sleep(2); })];
        });
        await Promise.all(types.map(([jobs]) => jobs.start()));
        await Promise.all(Array.from({ length: 200 }, (_, n) => types[n % 2][1].add({ text: `ส่ง 🎉 ${n}` })));
        await until(isEmpty(types[0][1]));
        assert.deepEqual(seen.map(([text]) => text).sort(), Array.from({ length: 200 }, (_, n) => `ส่ง 🎉 ${n}`).sort());
        assert.equal(new Set(seen.map(([, server]) => server)).size, 2);
        assert.deepEqual(await redis[0].admin('KEYS', '*'), []);
    });

    test('a job added elsewhere starts at once, and a later one on time', async () => {
        const worker = create(redis[0]);
        worker._poll = 60000;
        const seen = [];
        worker.define('alert', (data) => { seen.push([data, Date.now()]); });
        await worker.start();
        await sleep(20);
        const alert = create(redis[1]).define('alert', () => {});
        const added = Date.now();
        await alert.add('later', { at: new Date(added + 200) });
        await alert.add('now');
        await until(() => seen.length === 2);
        assert.deepEqual(seen.map(([data]) => data), ['now', 'later']);
        assert.ok(seen[0][1] - added < 150, `${seen[0][1] - added} ms`);
        assert.ok(seen[1][1] - added >= 195 && seen[1][1] - added < 400, `${seen[1][1] - added} ms`);
    });

    test('failed jobs run again, are kept, and can be repeated and removed', async () => {
        const jobs = create(redis[0]);
        const attempts = [];
        let isBroken = true;
        const type = jobs.define('broken', { attempts: 2, backoff: () => 0.01 }, (data, { attempt }) => {
            attempts.push(attempt);
            if (isBroken) throw new Error('ไม่มีกระดาษ');
        });
        await jobs.start();
        await type.add([], { id: 1 });
        assert.equal((await type.add([], { id: 1 })).added, false);
        await type.add({ a: null }, { id: 2 });
        await until(async () => (await type.counts()).failed === 2);
        const failed = await type.failed();
        assert.deepEqual(failed.map(({ id, data, attempt, error }) => [id, data, attempt, error.message]).sort(), [['1', [], 2, 'ไม่มีกระดาษ'], ['2', { a: null }, 2, 'ไม่มีกระดาษ']]);
        assert.ok(Math.abs(failed[0].failedAt - Date.now()) < 5000);
        isBroken = false;
        assert.equal(await type.retry(1), true);
        assert.equal((await type.add([], { id: 2 })).added, true); // Replaces the failed one.
        await until(isEmpty(type));
        assert.deepEqual(attempts.slice(-2), [1, 1]);
        assert.deepEqual([await type.retry(1), await type.remove(2)], [false, false]);
        assert.deepEqual(await redis[0].admin('KEYS', '*'), []);
    });

    test('only the latest failed jobs are kept', async () => {
        const store = rapidfyJs.redisJobs(redis[0].client, { prefix: 'keep:' });
        for (const id of ['a', 'b', 'c']) {
            await store.add('x', id, '{}', 0);
            await store.claim('x', 'token', { limit: 1, lock: 1000, attempts: 1, error: '', keep: 2 });
            await store.fail('x', id, 'token', '{}', 2);
            await sleep(3);
        }
        assert.deepEqual((await store.failed('x', 10)).map(({ id }) => id), ['c', 'b']);
        assert.equal(Number(await redis[0].admin('HLEN', '{keep:}data:x')), 2);
        assert.equal(await store.remove('x', 'c') && await store.remove('x', 'b'), true);
        assert.deepEqual(await redis[0].admin('KEYS', '*'), []);
    });

    test('jobs of a server that disappeared are taken over, and its answers no longer count', async () => {
        const store = rapidfyJs.redisJobs(redis[0].client);
        const options = { limit: 5, lock: 30, attempts: 2, error: '{"message":"gone"}', keep: 10 };
        await store.add('orphan', 'a', '{"data":1}', 0);
        assert.deepEqual((await store.claim('orphan', 'first', options)).jobs, [{ id: 'a', payload: '{"data":1}', attempt: 1 }]);
        assert.equal(await store.renew('orphan', 'a', 'first', 60), true);
        await sleep(40);
        assert.deepEqual((await store.claim('orphan', 'second', options)).jobs, []);
        await sleep(40);
        assert.equal((await store.claim('orphan', 'second', options)).jobs[0].attempt, 2);
        assert.equal(await store.renew('orphan', 'a', 'first', 60), false);
        await store.complete('orphan', 'a', 'first');
        assert.deepEqual(await store.counts('orphan'), { waiting: 0, delayed: 0, running: 1, failed: 0 });
        await sleep(40);
        const { jobs, lost } = await store.claim('orphan', 'third', options);
        assert.deepEqual([jobs, lost], [[], [{ id: 'a', payload: '{"data":1}', attempt: 2 }]]);
        assert.equal((await store.failed('orphan', 1))[0].error, '{"message":"gone"}');
        await store.remove('orphan', 'a');
    });

    test('a stopping server gives its jobs back', async () => {
        const jobs = create(redis[0]);
        const type = jobs.define('long', { attempts: 1 }, (data, { signal }) => new Promise((resolve, reject) => { signal.addEventListener('abort', () => reject(signal.reason)); }));
        await jobs.start();
        const { id } = await type.add();
        await until(async () => (await type.counts()).running === 1);
        await jobs.stop({ timeout: 10 });
        assert.deepEqual(await type.counts(), { waiting: 1, delayed: 0, running: 0, failed: 0 });
        assert.equal(await type.remove(id), true);
    });

    test('several servers run each time of a schedule once, and make up for missed ones once', async () => {
        const seen = [];
        const servers = [0, 1, 0, 1].map((i) => create(redis[i]));
        const hour = 3600000;
        await rapidfyJs.redisJobs(redis[0].client).lastRun('hourly', '1h', Date.now() - 5 * hour);
        for (const jobs of servers) {
            jobs.define('tick', { schedule: '1s' }, (data, job) => { seen.push(job.scheduledFor.getTime()); });
            jobs.define('hourly', { schedule: '1h' }, () => { seen.push('missed'); });
        }
        await Promise.all(servers.map((jobs) => jobs.start()));
        await sleep(2150);
        const ticks = seen.filter((time) => time !== 'missed');
        assert.equal(seen.length - ticks.length, 1);
        assert.ok(ticks.length === 2 || ticks.length === 3, `${ticks.length} runs`);
        assert.deepEqual(ticks, ticks.map((time, i) => ticks[0] + i * 1000));
    });

    test('jobs go on after Redis has cut the connections', async () => {
        const own = await open();
        own.client.on('error', () => {});
        const jobs = create(own);
        jobs._poll = 100; // The message about the job can get lost.
        const seen = [];
        const type = jobs.define('steady', (data) => { seen.push(data); });
        await jobs.start();
        if (own.isCluster) await own.admin('CLIENT', 'KILL', 'TYPE', 'normal', 'SKIPME', 'yes');
        else await redis[0].admin('CLIENT', 'KILL', 'ID', String(await own.admin('CLIENT', 'ID')));
        await redis[0].admin('CLIENT', 'KILL', 'TYPE', 'pubsub');
        await until(() => type.add('after').then(() => true, () => false));
        await until(() => seen.length > 0);
        await jobs.stop();
        await own.close();
    });

    test('a job that Redis hands out too late is given back', async () => {
        const jobs = create(redis[0], { store: rapidfyJs.redisJobs(redis[0].client, { timeout: 100 }) });
        jobs._poll = 50;
        const seen = [];
        const type = jobs.define('late', { attempts: 1 }, (data, { attempt }) => { seen.push(attempt); });
        await create(redis[1]).define('late', () => {}).add();
        await jobs.start();
        await until(() => seen.length === 1);
        await redis[1].admin('CLIENT', 'PAUSE', '400', 'ALL');
        await create(redis[1]).define('late', () => {}).add();
        await until(() => seen.length === 2);
        assert.deepEqual(seen, [1, 1]);
        await until(isEmpty(type));
    });
});

test('jobs do not start without Redis', async () => {
    const lost = createClient({ url: `redis://${host}:1` });
    lost.on('error', () => {});
    lost.connect().catch(() => {});
    const jobs = rapidfyJs.jobs({ store: rapidfyJs.redisJobs(lost, { timeout: 100 }) });
    const type = jobs.define('a', () => {});
    const app = rapidfyJs();
    app.register(jobs);
    await assert.rejects(app.ready(), /could not connect to Redis/);
    await assert.rejects(type.add(), /did not answer within 100 ms/);
    await app.close();
    lost.destroy();
});
for (const type of Object.keys(SERVERS)) describe(`observe() with ${type}`, () => {
    test('queries become steps of the request that made them', async () => {
        const spans = [];
        const collector = http.createServer((req, res) => {
            let body = '';
            req.on('data', (chunk) => { body += chunk; });
            req.on('end', () => {
                spans.push(...JSON.parse(body).resourceSpans[0].scopeSpans[0].spans);
                res.end('{}');
            });
        });
        await new Promise((resolve) => collector.listen(0, '127.0.0.1', resolve));
        const app = rapidfyJs().observe({ logs: false, traces: { endpoint: `http://127.0.0.1:${collector.address().port}` } });
        await connect(type);
        const work = {
            mongodb: async () => {
                await db.getMongoDb().collection('steps').insertOne({ secret: 'value' });
                await db.getMongoDb().collection('steps').find({ secret: 'value' }).toArray();
            },
            postgres: () => db.transaction((client) => client.query("SELECT 'value' AS a, $1::int AS b", [1])),
        }[type] || (() => db.transaction((client) => client.execute("SELECT 'value' AS a, ? AS b", [1])));
        app.get('/:nr', async (req, res) => {
            await work();
            res.send(req.traceId);
        });
        const { fetch: get } = await start(app);
        try {
            // More requests than connections, so that some have to wait for one.
            const ids = await Promise.all(Array.from({ length: 8 }, async (_, nr) => (await get(`/${nr}`)).text()));
            await stopAll();
            for (const id of ids) {
                const own = spans.filter((span) => span.traceId === id);
                const root = own.find((span) => span.name === 'GET /:nr');
                const names = own.filter((span) => span !== root).map((span) => span.name);
                assert.deepEqual(names, type === 'mongodb' ? ['insert steps', 'find steps'] : ['START', 'SELECT', 'COMMIT', 'transaction']);
                assert.ok(own.every((span) => span === root || span.parentSpanId));
            }
            assert.ok(!JSON.stringify(spans).includes('value AS') && !JSON.stringify(spans).includes("'value'"));
            const system = JSON.stringify(spans).match(/"db.system.name","value":\{"stringValue":"(\w+)"/)[1];
            assert.equal(system, type === 'postgres' ? 'postgresql' : type);
        } finally {
            await db.disconnectAll();
            collector.close();
        }
    });
});

for (const [driver, open] of Object.entries(REDIS)) describe(`cache with ${driver}`, () => {
    let first;
    let second;
    before(async () => { [first, second] = [await open(), await open()]; });
    after(() => Promise.all([first.close(), second.close()]));

    /** Two servers with a Redis client each. `get(i)` asks one of them and gives [X-Cache, body]. */
    async function serve(options, prefix) {
        await first.admin('FLUSHDB');
        const caches = [first, second].map(({ client }) => rapidfyJs.cache({ store: rapidfyJs.redisCache(client, { prefix }) }));
        let runs = 0;
        const servers = await Promise.all(caches.map((cache) => {
            const app = rapidfyJs({ logErrors: false });
            app.get('/:id', cache.route(options), (req, res) => res.send(`สวัสดี ${++runs}`));
            return start(app);
        }));
        return {
            caches,
            async get(i, path = '/1') {
                // As behind a proxy, both servers see the same host.
                const answer = await servers[i].raw(`GET ${path} HTTP/1.1\r\nHost: shop.example\r\nConnection: close\r\n\r\n`);
                const result = [/^x-cache: (\w+)/im.exec(answer)[1], answer.split('\r\n\r\n')[1]];
                await sleep(20); // The answer is kept after it was sent.
                return result;
            },
        };
    }

    test('two servers share answers and clear them together', async () => {
        try {
            const { caches, get } = await serve({ groups: (req) => ['items', `item:${req.params.id}`] });
            assert.deepEqual(await get(0), ['MISS', 'สวัสดี 1']);
            assert.deepEqual(await get(1), ['HIT', 'สวัสดี 1']);
            await get(1, '/2');
            await caches[1].clear('item:1');
            assert.deepEqual(await get(0), ['MISS', 'สวัสดี 3']);
            assert.deepEqual(await get(0, '/2'), ['HIT', 'สวัสดี 2']);
            await caches[0].clear('items');
            assert.equal((await get(1))[0], 'MISS');
            await caches[0].clearAll();
            assert.equal((await get(1))[0], 'MISS');
        } finally {
            await stopAll();
        }
    });

    test('answers do not come back when Redis loses a group', async () => {
        try {
            const { get } = await serve({ groups: 'items' }, 'shop:');
            await get(0);
            assert.equal((await get(0))[0], 'HIT');
            assert.equal(await first.admin('DEL', 'shop:group:in:items'), 1);
            assert.equal((await get(0))[0], 'MISS');
        } finally {
            await stopAll();
        }
    });

    test('answers expire, and everything in Redis has an end', async () => {
        try {
            const { get } = await serve({ expiresIn: 1, groups: 'items' });
            await get(0);
            const keys = await first.admin('KEYS', '*');
            assert.equal(keys.length, 3);
            for (const key of keys) assert.ok(await first.admin('PTTL', key) > 0, key);
            await sleep(1000);
            assert.equal((await get(1))[0], 'MISS');
        } finally {
            await stopAll();
        }
    });
});
