'use strict';

const { DatabaseManager } = require('../src/core/DatabaseManager');
const rapidfyJs = require('..');

function fakeDrivers({ failing = false, brokenRollback = false } = {}) {
    const log = [];
    const client = {
        async query(sql) {
            log.push(sql);
            if (sql === 'ROLLBACK' && brokenRollback) throw new Error('gone');
        },
        release: (destroy) => log.push(destroy ? 'release destroyed' : 'release'),
        destroy: () => log.push('destroy'),
    };
    const pool = {
        on() {},
        async query(sql) {
            if (failing) throw new Error('refused');
            log.push(sql);
            return { rows: [{ a: 1 }] };
        },
        execute: async () => [[{ a: 1 }], []],
        end: async () => { log.push('end'); },
    };
    // Each driver offers only the method that the real one has.
    const mysqlPool = { ...pool, getConnection: async () => client };
    const pgPool = { ...pool, connect: async () => client };
    const load = (type) => (type === 'mysql' ? { createPool: () => mysqlPool } : { Pool: function Pool() { return pgPool; } });
    return { log, manager: new DatabaseManager(load) };
}

test('the documented helpers exist on the public API', () => {
    for (const name of ['connectDB', 'disconnectDB', 'query', 'pgQuery', 'mongoDB', 'transaction']) {
        expect([name, typeof rapidfyJs[name]]).toEqual([name, 'function']);
    }
});

test.each(['mysql', 'postgres'])('%s transactions commit, roll back and return the connection', async (type) => {
    const { log, manager } = fakeDrivers();
    await manager.connect('default', type, {});
    log.length = 0;
    await expect(manager.transaction(async () => 'result')).resolves.toBe('result');
    await expect(manager.transaction(async () => { throw new Error('no'); })).rejects.toThrow('no');
    expect(log).toEqual(['START TRANSACTION', 'COMMIT', 'release', 'START TRANSACTION', 'ROLLBACK', 'release']);
});

test.each([['mysql', 'destroy'], ['postgres', 'release destroyed']])('%s drops a connection that cannot roll back', async (type, last) => {
    const { log, manager } = fakeDrivers({ brokenRollback: true });
    await manager.connect('default', type, {});
    await expect(manager.transaction(async () => { throw new Error('original'); })).rejects.toThrow('original');
    expect(log.at(-1)).toBe(last);
});

test('connecting: aliases, failures, duplicates and wrong types', async () => {
    const { log, manager } = fakeDrivers();
    await Promise.all([manager.connect('postgres', 'postgres', {}), manager.connect('postgres', 'postgresql', {})]);
    expect(log).toEqual(['SELECT 1']);
    expect(await manager.pgQuery('SELECT 1')).toEqual([{ a: 1 }]);
    await expect(manager.query('SELECT 1', [], 'postgres')).rejects.toThrow('needs a mysql connection');
    await expect(manager.connect('x', 'oracle', {})).rejects.toThrow('Unsupported database type: oracle');
    expect(await manager.health()).toEqual({ postgres: true });
    await manager.disconnectAll();
    expect(() => manager.getConnection('postgres')).toThrow('not found');

    const failing = fakeDrivers({ failing: true });
    await expect(failing.manager.connect('default', 'mysql', {})).rejects.toThrow('refused');
    expect(failing.log).toEqual(['end']);
    expect(failing.manager.connections).toEqual({});
});

test('IN (?) gives every item of an array its own placeholder', async () => {
    const calls = [];
    const pool = { query: async () => [], execute: async (...args) => { calls.push(args); return [[]]; }, end: async () => {} };
    const manager = new DatabaseManager(() => ({ createPool: () => pool }));
    await manager.connect('default', 'mysql', {});
    await manager.query("SELECT '?' FROM t WHERE a = ? AND b in ( ? ) AND c NOT IN (?) AND d = ? -- IN (?)", [1, [2, 3], [], 4]);
    await manager.query('INSERT INTO t (tags) VALUES (?)', [['a', 'b']]);
    expect(calls).toEqual([
        ["SELECT '?' FROM t WHERE a = ? AND b in ( ?, ? ) AND c NOT IN (NULL) AND d = ? -- IN (?)", [1, 2, 3, 4]],
        ['INSERT INTO t (tags) VALUES (?)', [['a', 'b']]],
    ]);
});
