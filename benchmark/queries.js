'use strict';

/*
 * Compares sql`...` and table() with calling the driver directly, on the same pool.
 *
 *   DATABASE=postgres node benchmark/queries.js   (or mysql; with DB_PORT, DB_USER, DB_PASSWORD and DB_NAME)
 *
 * It creates the table bench_notes and fills it with 1,000 rows.
 */
const rapidfyJs = require('..');

const type = process.env.DATABASE || 'postgres';
const isPostgres = type === 'postgres';
const ROUNDS = Number(process.env.ROUNDS) || 9;
const CONCURRENT = 10;

async function main() {
    await rapidfyJs.connectDB('default', type, {
        host: '127.0.0.1',
        port: Number(process.env.DB_PORT) || (isPostgres ? 5432 : 3306),
        user: process.env.DB_USER || (isPostgres ? 'postgres' : 'root'),
        password: process.env.DB_PASSWORD || 'secret',
        database: process.env.DB_NAME || 'rapidfy',
        ...(isPostgres ? { max: CONCURRENT } : { connectionLimit: CONCURRENT, allowPublicKeyRetrieval: true }),
    });
    const { sql, table } = rapidfyJs;
    const { pool } = rapidfyJs.db.getConnection('default');
    const notes = table('bench_notes');
    const camel = table('bench_notes', { camelCase: true });
    const named = table('bench_notes', { camelCase: true, columns: ['id', 'userId', 'textValue'] });

    await sql`CREATE TABLE IF NOT EXISTS bench_notes (id INT PRIMARY KEY, user_id INT NOT NULL, text_value VARCHAR(100) NOT NULL)`;
    if (await notes.count() === 0) {
        await notes.insertMany(Array.from({ length: 1000 }, (_, i) => ({ id: i + 1, user_id: i % 10, text_value: `Note ${i}` })));
    }

    const direct = isPostgres
        ? async (text, values) => (await pool.query(text, values)).rows
        : async (text, values) => (await pool.execute(text, values))[0];
    const mark = isPostgres ? '$1' : '?';
    const one = `SELECT * FROM bench_notes WHERE id = ${mark}`;
    const cases = {
        'one row': [3000, {
            driver: (id) => direct(one, [id]),
            'sql`...`': (id) => sql`SELECT * FROM bench_notes WHERE id = ${id}`,
            'table().first()': (id) => notes.first({ id }),
            camelCase: (id) => camel.first({ id }),
            'camelCase, columns': (id) => named.first({ id }),
        }],
        '1,000 rows': [150, {
            driver: () => direct('SELECT * FROM bench_notes', []),
            'sql`...`': () => sql`SELECT * FROM bench_notes`,
            'table().find()': () => notes.find(),
            camelCase: () => camel.find(),
            'camelCase, columns': () => named.find(),
        }],
    };

    for (const [name, [count, variants]] of Object.entries(cases)) {
        const times = Object.fromEntries(Object.keys(variants).map((variant) => [variant, []]));
        // Round by round, so that a slow moment of the computer hits all of them. The first round only warms up.
        for (let round = 0; round <= ROUNDS; round++) {
            const order = Object.entries(variants);
            order.push(...order.splice(0, round % order.length));
            for (const [variant, run] of order) {
                let next = 0;
                const start = process.hrtime.bigint();
                await Promise.all(Array.from({ length: CONCURRENT }, async () => {
                    while (next < count) await run((next++ % 1000) + 1);
                }));
                if (round > 0) times[variant].push(Number(process.hrtime.bigint() - start) / 1e3 / count);
            }
        }
        console.log(`\n${type}, ${name}: microseconds per query, median of ${ROUNDS} rounds`);
        const median = (list) => list.toSorted((a, b) => a - b)[Math.floor(list.length / 2)];
        const base = median(times.driver);
        for (const [variant, list] of Object.entries(times)) {
            const value = median(list);
            console.log(`  ${variant.padEnd(20)}${value.toFixed(1).padStart(8)}  ${((value / base - 1) * 100).toFixed(1).padStart(6)}%`);
        }
    }

    // What the code itself costs, without a database.
    const { Query } = require('../src/database/sql');
    const executor = { type: () => (isPostgres ? 'postgresql' : 'mysql'), run: async (query) => { query.compile(executor.type()); return { rows: [], count: 0 }; } };
    const { Table } = require('../src/database/table');
    const offline = new Table(executor, 'bench_notes');
    const measure = async (run) => {
        for (let i = 0; i < 20000; i++) await run(i);
        const start = process.hrtime.bigint();
        for (let i = 0; i < 100000; i++) await run(i);
        return (Number(process.hrtime.bigint() - start) / 1e3 / 100000).toFixed(2);
    };
    const strings = ((parts) => parts)`SELECT * FROM bench_notes WHERE id = ${0}`;
    console.log(`\nWithout a database: sql ${await measure((id) => new Query(strings, [id], executor))} and table().first() ${await measure((id) => offline.first({ id }))} microseconds`);
    await rapidfyJs.disconnectDB();
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
