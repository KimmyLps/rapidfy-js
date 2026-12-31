'use strict';

const { DatabaseManager } = require('../src/core/DatabaseManager');
const rapidfyJs = require('..');

/** Remembers the queries, and answers each with the next of `answers`. */
async function connect(type, answers = []) {
    const log = [];
    const run = async (query, list) => {
        const { text, values } = typeof query === 'object' ? query : { text: query, values: list };
        if (text !== 'SELECT 1') log.push([text, values]);
        const answer = answers.shift() || [];
        return type === 'mysql' ? [answer, []] : { rows: answer, rowCount: answer.length };
    };
    const client = { query: run, execute: run, release() {} };
    const pool = { ...client, on() {}, end() {}, connect: async () => client, getConnection: async () => client };
    const db = new DatabaseManager(() => ({ createPool: () => pool, Pool: function Pool() { return pool; } }));
    await db.connect('default', type, {});
    return { db, log, sql: db.sql(), table: (...args) => db.table(...args) };
}

describe('sql`...`', () => {
    test('sends values apart, in the form of each database', async () => {
        for (const [type, text] of [['postgres', 'SELECT * FROM "a""b"."c" WHERE x = $1 AND y > $2 AND z IN ($3, $4)'], ['mysql', 'SELECT * FROM `a"b`.`c` WHERE x = ? AND y > ? AND z IN (?, ?)']]) {
            const { sql, log } = await connect(type);
            const part = sql`y > ${2}`;
            await sql`SELECT * FROM ${sql.name('a"b.c')} WHERE x = ${"'; DROP"} AND ${part} AND z IN (${[3, 4]})`;
            expect(log).toEqual([[text, ["'; DROP", 2, 3, 4]]]);
        }
    });

    test('runs only when awaited, and once', async () => {
        const { sql, log } = await connect('postgres');
        const query = sql`SELECT 2`;
        await new Promise(setImmediate);
        expect(log).toEqual([]);
        await query;
        await query;
        expect(log).toHaveLength(1);
    });

    test('refuses what would be unsafe or silently wrong', async () => {
        const { sql } = await connect('postgres');
        expect(() => sql('SELECT 1')).toThrow('backticks');
        expect(() => sql(['SELECT 1'])).toThrow('backticks');
        expect(() => sql`SELECT ${undefined}`).toThrow('undefined');
        await expect(sql`SELECT 1 WHERE id NOT IN (${[]})`).rejects.toThrow('NOT IN is empty');
        await expect(sql`SELECT 1 WHERE id IN (${[undefined]})`).rejects.toThrow('undefined');
    });

    test('raw and join build any SQL', async () => {
        const { sql, log } = await connect('postgres');
        await sql`INSERT INTO a VALUES ${sql.join([sql`(${1}, ${2})`, sql`(${3}, ${4})`])} ${sql.raw('ON CONFLICT DO NOTHING')}`;
        await sql.raw('VACUUM');
        expect(log).toEqual([['INSERT INTO a VALUES ($1, $2), ($3, $4) ON CONFLICT DO NOTHING', [1, 2, 3, 4]], ['VACUUM', []]]);
        expect(() => sql.join([])).toThrow('not empty');
    });

    test('an array outside of IN stays one value', async () => {
        const { sql, log } = await connect('postgres');
        await sql`SELECT 1 WHERE id = ANY(${[1, 2]})`;
        expect(log[0][1]).toEqual([[1, 2]]);
    });
});

describe('table()', () => {
    test('writes the queries', async () => {
        const { table, log, sql } = await connect('postgres');
        const notes = table('notes', { columns: ['id', 'createdAt'], camelCase: true });
        await notes.find({ where: [{ userId: 1, doneAt: null }, undefined, sql`a = 1 OR b = 2`], orderBy: { createdAt: 'desc' }, limit: 5, offset: 10 });
        await notes.updateOne({ id: 1 }, { userId: 2, text: undefined });
        await notes.updateOne({ userId: 1 }, { userId: 2 });
        await notes.delete({ id: [1, 2] });
        await notes.insert({});
        expect(log.map(([text]) => text)).toEqual([
            'SELECT "id", "created_at" AS "createdAt" FROM "notes" WHERE "user_id" = $1 AND "done_at" IS NULL AND (a = 1 OR b = 2) ORDER BY "created_at" DESC LIMIT 5 OFFSET 10',
            'UPDATE "notes" SET "user_id" = $1 WHERE "id" = $2 RETURNING "id", "created_at" AS "createdAt"',
            'UPDATE "notes" SET "user_id" = $1 WHERE "id" = (SELECT "id" FROM "notes" WHERE "user_id" = $2 LIMIT 1 FOR UPDATE) RETURNING "id", "created_at" AS "createdAt"',
            'DELETE FROM "notes" WHERE "id" IN ($1, $2)',
            'INSERT INTO "notes" DEFAULT VALUES RETURNING "id", "created_at" AS "createdAt"',
        ]);
    });

    test('queries with the same columns share a text, and keep their own values', async () => {
        const { table, log } = await connect('postgres');
        const notes = table('notes');
        await notes.find({ where: { a: 1, b: 2 }, limit: 5 });
        await notes.find({ where: { a: 3, b: 4 }, limit: 6 });
        await notes.find({ where: { a: 5, 'b",': 6 }, orderBy: { a: 'asc' } });
        await notes.first({ a: null });
        expect(log).toEqual([
            ['SELECT * FROM "notes" WHERE "a" = $1 AND "b" = $2 LIMIT $3', [1, 2, 5]],
            ['SELECT * FROM "notes" WHERE "a" = $1 AND "b" = $2 LIMIT $3', [3, 4, 6]],
            ['SELECT * FROM "notes" WHERE "a" = $1 AND "b""," = $2 ORDER BY "a" ASC', [5, 6]],
            ['SELECT * FROM "notes" WHERE "a" IS NULL LIMIT 1', []],
        ]);
    });

    test('camelCase gives back the name that it got', async () => {
        const { db } = await connect('postgres');
        db.connections.default.pool.query = async () => ({ rows: [{ created_at: 1, line_1: 2, _id: 3 }], rowCount: 1 });
        expect(await db.table('a', { camelCase: true }).find()).toEqual([{ createdAt: 1, line_1: 2, _id: 3 }]);
    });

    test('never changes or deletes every row by mistake', async () => {
        const { table, log, sql } = await connect('postgres');
        const notes = table('notes');
        await expect(notes.delete()).rejects.toThrow('needs a condition');
        await expect(notes.delete({})).rejects.toThrow('needs a condition');
        await expect(notes.update([undefined], { a: 1 })).rejects.toThrow('needs a condition');
        await expect(notes.delete({ id: undefined })).rejects.toThrow('id is undefined');
        await expect(notes.first({ email: { $ne: null } })).rejects.toThrow('is an object');
        expect(log).toEqual([]);
        await notes.delete(sql`true`);
        expect(log[0][0]).toBe('DELETE FROM "notes" WHERE (true)');
    });

    test('names wrong options', async () => {
        const { table } = await connect('postgres');
        const notes = table('notes');
        await expect(notes.find({ limit: '1; DROP' })).rejects.toThrow('limit must be');
        await expect(notes.find({ orderBy: { id: 'desc; DROP' } })).rejects.toThrow("'asc' or 'desc'");
        await expect(notes.find({ order: {} })).rejects.toThrow("Unknown option 'order'");
        await expect(notes.paginate({ page: 0 })).rejects.toThrow('page must be');
        expect(() => table('notes', { colums: [] })).toThrow("Unknown option 'colums'");
    });
});

test('explains a missing connection and MongoDB', async () => {
    await expect(rapidfyJs.sql`SELECT 1`).rejects.toThrow("'default' not found");
    await expect(rapidfyJs.sql.on('other')`SELECT 1`).rejects.toThrow("'other' not found");
    const db = new DatabaseManager();
    db.connections.default = { type: 'mongodb' };
    await expect(db.table('notes').find()).rejects.toThrow('Use mongoDB()');
});
