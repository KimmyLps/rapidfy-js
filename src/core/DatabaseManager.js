'use strict';

const context = require('../observability/context');
const { traceQuery, traceClient, traceMongo } = require('../observability/database');
const { createSql } = require('../database/sql');
const { Statements } = require('../database/statements');
const { Table } = require('../database/table');

const TYPES = {
    mysql: 'mysql', mariadb: 'mysql',
    postgresql: 'postgresql', postgres: 'postgresql', pg: 'postgresql',
    mongodb: 'mongodb', mongo: 'mongodb',
};
const DRIVERS = { mysql: 'mysql2', postgresql: 'pg', mongodb: 'mongodb' };

/** Drivers are optional and only loaded when they are used, which keeps start-up fast. */
function loadDriver(type) {
    try {
        switch (type) {
            case 'mysql': return require('mysql2/promise');
            case 'postgresql': return require('pg');
            default: return require('mongodb');
        }
    } catch (err) {
        if (err.code !== 'MODULE_NOT_FOUND') throw err;
        throw new Error(`[RapidfyJS DB] The driver for ${type} is not installed. Run: npm install ${DRIVERS[type]}`, { cause: err });
    }
}

/**
 * A prepared statement sends an array as JSON text, so `IN (?)` would silently match nothing and
 * `NOT IN (?)` everything. Gives every item of such an array its own placeholder.
 */
function expandLists(sql, values) {
    if (!Array.isArray(values) || !values.some(Array.isArray)) return [sql, values];
    const expanded = [];
    let index = 0;
    // Strings, quoted names and comments come first, because a ? inside them is not a placeholder.
    const tokens = /'(?:[^'\\]|\\.|'')*'|"(?:[^"\\]|\\.|"")*"|`(?:[^`]|``)*`|\/\*[\s\S]*?\*\/|--\s[^\n]*|#[^\n]*|(\bIN\s*\(\s*)\?(?=\s*\))|\?/gi;
    const text = sql.replace(tokens, (token, list) => {
        if (list === undefined && token !== '?') return token;
        const value = values[index++];
        if (list === undefined || !Array.isArray(value)) {
            expanded.push(value);
            return token;
        }
        expanded.push(...value);
        return list + (value.length ? value.map(() => '?').join(', ') : 'NULL'); // NULL matches no row.
    });
    return [text, [...expanded, ...values.slice(index)]];
}

/** Drivers describe results in different ways. @returns {{ rows: any[], count: number, insertId?: number }} */
function readResult(type, result) {
    if (type === 'postgresql') {
        const last = Array.isArray(result) ? result.at(-1) : result; // Several statements in one query.
        return { rows: last.rows, count: last.rowCount ?? 0 };
    }
    let [rows] = result;
    if (Array.isArray(rows) && Array.isArray(rows[0])) [rows] = rows; // CALL: the rows of the procedure, and a summary.
    return Array.isArray(rows) ? { rows, count: rows.length } : { rows: [], count: rows.affectedRows, insertId: rows.insertId };
}

/** Sends a query of sql or table() to a pool or a connection. @returns {Promise<any>} The result of the driver. */
function send(conn, target, query, inTransaction) {
    const { text, values } = query;
    if (conn.type === 'postgresql') return conn.statements ? conn.statements.query(target, query, inTransaction) : target.query(text, values);
    if (values.length > 0) return target.execute(text, values);
    return target.execute(text, values).catch((err) => {
        // MySQL cannot prepare every kind of statement, but it runs all of them.
        if (err.code !== 'ER_UNSUPPORTED_PS') throw err;
        return target.query(text);
    });
}

class DatabaseManager {
    constructor(load = loadDriver) {
        this.connections = {};
        this.pending = new Map();
        this.load = load;
    }

    /**
     * Opens a connection and checks that the server answers.
     * @param {string} name - Connection name (e.g., 'default', 'reports').
     * @param {string} type - 'mysql', 'mariadb', 'postgres', 'postgresql' or 'mongodb'.
     * @param {object} config - Driver options; for MongoDB { uri, options }. For PostgreSQL also `prepare`:
     *   false turns off the prepared statements of sql and table().
     * @returns {Promise<void>}
     */
    async connect(name, type, config) {
        const kind = Object.prototype.hasOwnProperty.call(TYPES, type) ? TYPES[type] : null;
        if (!kind) throw new Error(`[RapidfyJS DB] Unsupported database type: ${type}`);
        if (this.connections[name]) {
            console.warn(`[RapidfyJS DB] Connection '${name}' already exists. Skipping.`);
            return;
        }
        // Two connects for one name at the same time share a single pool.
        if (!this.pending.has(name)) {
            this.pending.set(name, this._open(kind, config, type).finally(() => this.pending.delete(name)));
        }
        this.connections[name] = await this.pending.get(name);
    }

    async _open(type, config, name) {
        const driver = this.load(type);
        if (type === 'mongodb') {
            if (!config || !config.uri) throw new Error('[RapidfyJS DB] MongoDB needs a connection string: { uri: \'mongodb://localhost:27017/shop\' }');
            const client = new driver.MongoClient(config.uri, context.isObserving ? { ...config.options, monitorCommands: true } : config.options);
            if (context.isObserving) traceMongo(client);
            try {
                await client.connect();
            } catch (err) {
                await client.close().catch(() => {});
                throw err;
            }
            return { type, client };
        }

        const { prepare = true, ...options } = config || {};
        const pool = type === 'mysql' ? driver.createPool(options) : new driver.Pool(options);
        if (type === 'postgresql') {
            // Without a listener, a connection that drops while idle would end the process.
            pool.on('error', (err) => console.error('[RapidfyJS DB] Idle PostgreSQL connection failed:', err.message));
        }
        try {
            await pool.query('SELECT 1');
        } catch (err) {
            await pool.end().catch(() => {});
            throw err;
        }
        return { type, system: name === 'mariadb' ? name : type, pool, statements: type === 'postgresql' && prepare ? new Statements() : null };
    }

    /**
     * Retrieves a connection object.
     * @param {string} name - Connection name.
     * @returns {object} { type, pool } or, for MongoDB, { type, client }.
     */
    getConnection(name) {
        const conn = this.connections[name];
        if (!conn) throw new Error(`[RapidfyJS DB] Connection '${name}' not found. Please connect first.`);
        return conn;
    }

    _require(name, type, method) {
        const conn = this.getConnection(name);
        if (conn.type !== type) throw new Error(`[RapidfyJS DB] ${method}() needs a ${type} connection, but '${name}' is ${conn.type}.`);
        return conn;
    }

    /** Closes one connection. */
    async disconnect(name) {
        const conn = this.getConnection(name);
        delete this.connections[name];
        await (conn.type === 'mongodb' ? conn.client.close() : conn.pool.end());
    }

    /** Closes every connection; use it with app.onClose(). */
    async disconnectAll() {
        await Promise.all(Object.keys(this.connections).map((name) => this.disconnect(name)));
    }

    /** Asks every database for a sign of life. @returns {Promise<Record<string, boolean>>} */
    async health() {
        const entries = Object.entries(this.connections).map(async ([name, conn]) => {
            try {
                await (conn.type === 'mongodb' ? conn.client.db().command({ ping: 1 }) : conn.pool.query('SELECT 1'));
                return [name, true];
            } catch {
                return [name, false];
            }
        });
        return Object.fromEntries(await Promise.all(entries));
    }

    /**
     * Runs a callback inside a transaction (SQL databases only). Commits when it succeeds and
     * rolls back when it throws.
     * @param {Function} callback - Async function that takes the connection of the driver, and { sql, table }
     *   that use this connection.
     * @param {string} [name='default'] - Connection name.
     * @returns {Promise<any>} The result of the callback.
     */
    async transaction(callback, name = 'default') {
        const conn = this.getConnection(name);
        const span = context.current();
        const run = () => this._transaction(conn, callback);
        if (conn.type === 'mongodb') {
            throw new Error('[RapidfyJS DB] Transaction method only supported for SQL databases (MySQL/MariaDB, PostgreSQL).');
        }
        // As a step of its own, a transaction also shows the time it waited for a free connection.
        return span ? span.observer.trace(span, 'transaction', { 'db.system.name': conn.system }, run) : run();
    }

    async _transaction(conn, callback) {
        const client = await (conn.type === 'mysql' ? conn.pool.getConnection() : conn.pool.connect());
        const restore = traceClient(conn, client);
        const executor = this._clientExecutor(conn, client);
        let broken = false;
        try {
            await client.query('START TRANSACTION');
            const result = await callback(client, {
                sql: createSql(executor),
                table: (table, options) => (table instanceof Table ? new Table(executor, table.name, table.options, table._texts) : new Table(executor, table, options)),
            });
            executor.isDone = true;
            await client.query('COMMIT');
            return result;
        } catch (error) {
            try {
                await client.query('ROLLBACK');
            } catch {
                broken = true;
            }
            throw error;
        } finally {
            executor.isDone = true;
            restore();
            // A connection that could not roll back must not go back into the pool.
            if (!broken) client.release();
            else if (conn.type === 'mysql') client.destroy();
            else client.release(true);
        }
    }

    _sqlConnection(name) {
        const conn = this.getConnection(name);
        if (conn.type === 'mongodb') throw new Error(`[RapidfyJS DB] sql and table() need an SQL database, but '${name}' is mongodb. Use mongoDB().`);
        return conn;
    }

    /** Runs the queries of sql and table() with any free connection. */
    _poolExecutor(name) {
        return {
            isTransaction: false,
            type: () => this._sqlConnection(name).type,
            run: async (query) => {
                const conn = this._sqlConnection(name);
                const compiled = query.compile(conn.type);
                return readResult(conn.type, await traceQuery(conn, compiled.text, () => send(conn, conn.pool, compiled, false)));
            },
            atomic: (callback) => {
                const conn = this._sqlConnection(name);
                return this.transaction((client) => callback(this._clientExecutor(conn, client)), name);
            },
        };
    }

    /** Runs them with the connection of a transaction. */
    _clientExecutor(conn, client) {
        const { type } = conn;
        const executor = {
            isTransaction: true,
            isDone: false,
            type: () => type,
            run: async (query) => {
                // The connection may already work for somebody else.
                if (executor.isDone) throw new Error('[RapidfyJS DB] The transaction is over. Is an await missing in it?');
                return readResult(type, await send(conn, client, query.compile(type), true));
            },
            atomic: (callback) => callback(executor),
        };
        return executor;
    }

    /** The sql`...` tag for a connection. It finds the connection when a query runs. */
    sql(name = 'default') {
        return createSql(this._poolExecutor(name));
    }

    /** Common queries for a table, without writing SQL. */
    table(table, { connection = 'default', ...options } = {}) {
        return new Table(this._poolExecutor(connection), table, options);
    }

    /**
     * Executes a MySQL/MariaDB query as a prepared statement.
     * @param {string} sql - SQL text with ? placeholders. `IN (?)` takes an array.
     * @param {Array} values
     * @param {string} [name='default'] - Connection name.
     */
    async query(sql, values = [], name = 'default') {
        const conn = this._require(name, 'mysql', 'query');
        const [rows] = await traceQuery(conn, sql, () => conn.pool.execute(...expandLists(sql, values)));
        return rows;
    }

    /**
     * Executes a PostgreSQL query.
     * @param {string} text - SQL text with $1, $2 placeholders.
     * @param {Array} values
     * @param {string} [name] - Connection name; 'postgres' or else 'default'.
     */
    async pgQuery(text, values = [], name = this.connections.postgres ? 'postgres' : 'default') {
        const conn = this._require(name, 'postgresql', 'pgQuery');
        const result = await traceQuery(conn, text, () => conn.pool.query(text, values));
        return result.rows;
    }

    /**
     * Retrieves a MongoDB database instance.
     * @param {string} [dbName] - Defaults to the database in the connection URI.
     * @param {string} [name='default'] - Connection name.
     */
    getMongoDb(dbName, name = 'default') {
        return this._require(name, 'mongodb', 'getMongoDb').client.db(dbName);
    }
}

// Export Singleton Instance
module.exports = new DatabaseManager();
module.exports.DatabaseManager = DatabaseManager;
