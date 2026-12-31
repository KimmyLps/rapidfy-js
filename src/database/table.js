'use strict';

const { Query, Joined, Name } = require('./sql');

const toSnake = (name) => name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
const toCamel = (name) => name.replace(/(?<!^)_([a-z])/g, (_, letter) => letter.toUpperCase());

/** Joins parts with a text between them, such as ', ' or ' AND '. */
function join(parts, separator) {
    if (parts.length === 0) return new Query([''], []);
    return new Query(['', ...Array(parts.length - 1).fill(separator), ''], parts);
}
const sql = (strings, ...values) => new Query(strings, values);
const text = (string) => new Query([string], []);

function checkOptions(options, known) {
    for (const name of Object.keys(options)) {
        if (!known.includes(name)) throw new TypeError(`Unknown option '${name}', expected ${known.join(', ')}`);
    }
}

/** A number that is safe to write into the query. */
function wholeNumber(name, value, min) {
    if (!Number.isSafeInteger(value) || value < min) throw new TypeError(`${name} must be a whole number from ${min}, not ${value}`);
    return value;
}

/** Queries that differ only in their values share one text. Names could come from a client, so there is a limit. */
const MAX_TEXTS = 500;

/** The common queries for one table. Everything else is a job for sql`...`. */
class Table {
    /** @param {Map<string, string>} [texts] - From the same table with another executor. */
    constructor(executor, name, options = {}, texts = new Map()) {
        checkOptions(options, ['key', 'columns', 'camelCase']);
        this.name = name;
        this.options = options;
        this.key = options.key || 'id';
        this._executor = executor;
        this._texts = texts;
        this._table = new Name(name);
    }

    /** All rows that match. */
    async find(options = {}) {
        checkOptions(options, ['where', 'columns', 'orderBy', 'limit', 'offset']);
        const { rows } = await this._run(this._knownSelect(options) || this._select(options));
        return this._rows(rows);
    }

    /** The first row that matches, or undefined. */
    async first(where, options = {}) {
        checkOptions(options, ['columns', 'orderBy']);
        requireWhere('first', where);
        // The key finds one row at most, and without a limit the database has less to plan.
        const limit = isPlainObject(where) && isOneValue(where[this.key]) ? undefined : 1;
        return (await this.find({ where, limit, columns: options.columns, orderBy: options.orderBy }))[0];
    }

    async count(where) {
        const { rows } = await this._run(sql`SELECT count(*) AS total FROM ${this._table}${this._where(where)}`);
        return Number(rows[0].total);
    }

    /** One page of rows, with the number of all rows that match. */
    async paginate({ page = 1, limit = 20, orderBy = {}, ...options } = {}) {
        checkOptions(options, ['where', 'columns']);
        wholeNumber('page', page, 1);
        wholeNumber('limit', limit, 1);
        // Rows with the same value could change places between two pages, so the key decides.
        const order = this.key in orderBy ? orderBy : { ...orderBy, [this.key]: 'asc' };
        const load = () => this.find({ ...options, orderBy: order, limit, offset: (page - 1) * limit });
        if (!this._executor.isTransaction) {
            const [rows, total] = await Promise.all([load(), this.count(options.where)]);
            return { rows, total, page, limit };
        }
        const rows = await load(); // A transaction has one connection, which runs one query at a time.
        return { rows, total: await this.count(options.where), page, limit };
    }

    /** Adds a row and returns it, with the values that the database filled in. */
    async insert(values) {
        const entries = this._entries(values);
        const insert = this._insert(entries.map(([name]) => name), [entries.map(([, value]) => value)]);
        if (this._executor.type() === 'postgresql') {
            const { rows } = await this._run(sql`${insert} RETURNING ${this._columns()}`);
            return this._rows(rows)[0];
        }
        const { insertId } = await this._run(insert);
        const id = isOneValue(values[this.key]) ? values[this.key] : insertId;
        return id ? this.first({ [this.key]: id }) : undefined;
    }

    /** Adds many rows with one query and returns how many. */
    async insertMany(list) {
        if (!Array.isArray(list)) throw new TypeError('insertMany() needs a list');
        if (list.length === 0) return 0;
        const names = [...new Set(list.flatMap((values) => this._entries(values).map(([name]) => name)))];
        const rows = list.map((values) => names.map((name) => (values[name] === undefined ? text('DEFAULT') : values[name])));
        return (await this._run(this._insert(names, rows))).count;
    }

    /** Changes all rows that match and returns how many. */
    async update(where, values) {
        requireWhere('update', where);
        const set = this._set(values);
        if (!set) return this.count(where);
        return (await this._run(sql`UPDATE ${this._table} SET ${set}${this._where(where)}`)).count;
    }

    /** Changes one row that matches and returns it, or undefined if there is none. */
    async updateOne(where, values) {
        requireWhere('updateOne', where);
        const set = this._set(values);
        if (!set) return this.first(where);
        const key = this._column(this.key);
        const isPostgres = this._executor.type() === 'postgresql';
        if (isPlainObject(where) && isOneValue(where[this.key])) {
            // The key finds at most one row, so this needs no lock.
            const update = sql`UPDATE ${this._table} SET ${set}${this._where(where)}`;
            if (isPostgres) return this._rows((await this._run(sql`${update} RETURNING ${this._columns()}`)).rows)[0];
            const id = isOneValue(values[this.key]) ? values[this.key] : where[this.key];
            return (await this._run(update)).count > 0 ? this.first({ [this.key]: id }) : undefined;
        }
        if (isPostgres) {
            const { rows } = await this._run(sql`UPDATE ${this._table} SET ${set} WHERE ${key} = (SELECT ${key} FROM ${this._table}${this._where(where)} LIMIT 1 FOR UPDATE) RETURNING ${this._columns()}`);
            return this._rows(rows)[0];
        }
        // MySQL cannot return the row, so lock it first and read it again afterwards.
        return this._executor.atomic(async (executor) => {
            const { rows: [found] } = await executor.run(sql`SELECT ${key} AS id FROM ${this._table}${this._where(where)} LIMIT 1 FOR UPDATE`);
            if (!found) return undefined;
            await executor.run(sql`UPDATE ${this._table} SET ${set} WHERE ${key} = ${found.id}`);
            const id = isOneValue(values[this.key]) ? values[this.key] : found.id;
            const { rows } = await executor.run(sql`SELECT ${this._columns()} FROM ${this._table} WHERE ${key} = ${id}`);
            return this._rows(rows)[0];
        });
    }

    /** Deletes all rows that match and returns how many. */
    async delete(where) {
        requireWhere('delete', where);
        return (await this._run(sql`DELETE FROM ${this._table}${this._where(where)}`)).count;
    }

    // ------------------------------------------------------------ Parts of queries

    _run(query) {
        return this._executor.run(query);
    }

    _rows(rows) {
        if (!this.options.camelCase || rows.length === 0) return rows;
        // All rows have the same columns. With a list of columns, the database has renamed them already.
        const names = Object.keys(rows[0]);
        const renamed = names.map(toCamel);
        if (names.every((name, i) => name === renamed[i])) return rows;
        return rows.map((row) => {
            const copy = {};
            for (let i = 0; i < names.length; i++) copy[renamed[i]] = row[names[i]];
            return copy;
        });
    }

    _column(name) {
        // One name, also when it has a dot.
        return new ColumnName(this.options.camelCase ? toSnake(name) : name);
    }

    _columns(columns = this.options.columns) {
        if (!columns) return text('*');
        if (!Array.isArray(columns) || columns.length === 0) throw new TypeError('columns must be a list of names');
        return join(columns.map((name) => {
            const column = this._column(name);
            return column.name === name ? column : sql`${column} AS ${new ColumnName(name)}`;
        }), ', ');
    }

    /** The usual SELECT, whose text is the same each time. Undefined for conditions that are not plain values. */
    _knownSelect({ where, columns, orderBy, limit, offset }) {
        const values = [];
        let shape = `${columns ? JSON.stringify(columns) : ''}|${orderBy ? JSON.stringify(orderBy) : ''}|`;
        if (where !== undefined) {
            if (!isPlainObject(where)) return undefined;
            for (const name of Object.keys(where)) {
                const value = where[name];
                if (value === undefined || value === null || (typeof value === 'object' && !(value instanceof Date))) return undefined;
                values.push(value);
                shape += `${JSON.stringify(name)},`;
            }
        }
        const type = this._executor.type();
        let base = this._texts.get(shape);
        if (base === undefined) {
            base = this._select({ where, columns, orderBy }).compile(type).text;
            if (this._texts.size < MAX_TEXTS) this._texts.set(shape, base);
        }
        // As values, so that the text stays the same for every page.
        this._range(limit, offset);
        let text = base;
        for (const [word, value] of [['LIMIT', limit], ['OFFSET', offset]]) {
            if (value === undefined) continue;
            values.push(value);
            text += ` ${word} ${type === 'mysql' ? '?' : `$${values.length}`}`;
        }
        return { compile: () => ({ text, values, isFixed: true }) };
    }

    _range(limit, offset) {
        if (limit === undefined) {
            if (offset !== undefined) throw new TypeError('offset needs a limit');
            return '';
        }
        return ` LIMIT ${wholeNumber('limit', limit, 0)}${offset === undefined ? '' : ` OFFSET ${wholeNumber('offset', offset, 0)}`}`;
    }

    _select({ where, columns, orderBy, limit, offset }) {
        const parts = [sql`SELECT ${this._columns(columns)} FROM ${this._table}${this._where(where)}`];
        const order = Object.entries(orderBy || {}).map(([name, direction]) => {
            if (direction !== 'asc' && direction !== 'desc') throw new TypeError(`orderBy needs 'asc' or 'desc' for ${name}, not ${JSON.stringify(direction)}`);
            return sql`${this._column(name)}${text(direction === 'asc' ? ' ASC' : ' DESC')}`;
        });
        if (order.length > 0) parts.push(sql`ORDER BY ${join(order, ', ')}`);
        return sql`${join(parts, ' ')}${text(this._range(limit, offset))}`;
    }

    _insert(names, rows) {
        if (names.length === 0) {
            return this._executor.type() === 'mysql' ? sql`INSERT INTO ${this._table} () VALUES ()` : sql`INSERT INTO ${this._table} DEFAULT VALUES`;
        }
        const lists = rows.map((row) => sql`(${join(row, ', ')})`);
        return sql`INSERT INTO ${this._table} (${join(names.map((name) => this._column(name)), ', ')}) VALUES ${lists.length === 1 ? lists[0] : new Joined(['', ...Array(lists.length - 1).fill(', '), ''], lists)}`;
    }

    _set(values) {
        const entries = this._entries(values);
        return entries.length > 0 && join(entries.map(([name, value]) => sql`${this._column(name)} = ${value}`), ', ');
    }

    /** Fields that were left out of a request are undefined, and stay out of the query. */
    _entries(values) {
        if (!isPlainObject(values)) throw new TypeError(`The values for ${this.name} must be an object with the names of columns`);
        return Object.entries(values).filter(([, value]) => value !== undefined);
    }

    _where(where) {
        const conditions = (Array.isArray(where) ? where : [where]).flatMap((part) => this._conditions(part));
        return conditions.length > 0 ? sql` WHERE ${join(conditions, ' AND ')}` : text('');
    }

    _conditions(part) {
        if (part === undefined) return [];
        if (part instanceof Query) return [sql`(${part})`];
        if (!isPlainObject(part)) throw new TypeError('A condition must be an object such as { id: 1 }, or sql`...`');
        return Object.entries(part).map(([name, value]) => {
            const column = this._column(name);
            // Leaving it out instead would match every row.
            if (value === undefined) throw new TypeError(`The condition for ${name} is undefined`);
            if (value === null) return sql`${column} IS NULL`;
            if (Array.isArray(value)) return sql`${column} IN (${value})`;
            // Usually an unchecked value from a request, or an operator that other libraries know.
            if (isPlainObject(value)) throw new TypeError(`The condition for ${name} is an object. For other comparisons, use sql\`...\``);
            return sql`${column} = ${value}`;
        });
    }
}

class ColumnName extends Name {
    quote(type) {
        const mark = type === 'mysql' ? '`' : '"';
        return mark + this.name.replaceAll(mark, mark + mark) + mark;
    }
}

function isPlainObject(value) {
    if (value === null || typeof value !== 'object' || value instanceof Query) return false;
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}

const isOneValue = (value) => value !== undefined && value !== null && !Array.isArray(value) && !(value instanceof Query);

function requireWhere(method, where) {
    const parts = Array.isArray(where) ? where : [where];
    if (parts.some((part) => part instanceof Query || (isPlainObject(part) && Object.keys(part).length > 0))) return;
    throw new TypeError(`${method}() needs a condition. For all rows, pass sql\`true\``);
}

module.exports = { Table };
