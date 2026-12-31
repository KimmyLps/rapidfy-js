'use strict';

/** The name of a table or column, which cannot be sent as a value. */
class Name {
    constructor(name) {
        if (typeof name !== 'string' || !name) throw new TypeError('The name of a table or column must be a text');
        this.name = name;
    }

    quote(type) {
        const mark = type === 'mysql' ? '`' : '"';
        return this.name.split('.').map((part) => mark + part.replaceAll(mark, mark + mark) + mark).join('.');
    }
}

/** SQL that was not checked by anybody. */
class Raw {
    constructor(text) {
        if (typeof text !== 'string') throw new TypeError('sql.raw() needs a text');
        this.text = text;
    }
}

/** The text of a template does not change, so each database needs it only once. */
const texts = { mysql: new WeakMap(), postgresql: new WeakMap() };
function plainText(type, strings) {
    let text = texts[type].get(strings);
    if (text === undefined) {
        text = strings.reduce((all, string, i) => `${all}${type === 'mysql' ? '?' : `$${i}`}${string}`);
        texts[type].set(strings, text);
    }
    return text;
}
const isPart = (value) => value !== null && typeof value === 'object' && (value instanceof Query || value instanceof Name || value instanceof Raw || Array.isArray(value));

/**
 * SQL text with its values kept apart. It runs when it is awaited; inside another query it is a part of that one.
 */
class Query {
    /**
     * @param {readonly string[]} strings - One more than there are values.
     * @param {any[]} values - Values, names and other queries.
     * @param {object} [executor] - Where to run it.
     */
    constructor(strings, values, executor) {
        values.forEach((value) => {
            if (value === undefined) throw new TypeError(`A value of the query is undefined: ${strings.join('…').trim()}. Use null for an empty column.`);
        });
        this.strings = strings;
        this.values = values;
        this.executor = executor;
    }

    /**
     * @returns {{ text: string, values: any[], isFixed: boolean }} The query in the form that the driver takes.
     *   `isFixed` tells whether the same text will probably come again.
     */
    compile(type) {
        if (!this.values.some(isPart)) return { text: plainText(type, this.strings), values: this.values, isFixed: true };
        const state = { type, text: '', values: [], isFixed: true };
        this._write(state);
        return { text: state.text, values: state.values, isFixed: state.isFixed };
    }

    _write(state) {
        const add = (value) => {
            state.values.push(value);
            state.text += state.type === 'mysql' ? '?' : `$${state.values.length}`;
        };
        this.strings.forEach((string, i) => {
            state.text += string;
            if (i >= this.values.length) return;
            const value = this.values[i];
            if (value instanceof Raw || value instanceof Joined) state.isFixed = false;
            const list = Array.isArray(value) && /^\s*\)/.test(this.strings[i + 1]) && /\b(NOT\s+)?IN\s*\(\s*$/i.exec(state.text);
            if (value instanceof Query) value._write(state);
            else if (value instanceof Name) state.text += value.quote(state.type);
            else if (value instanceof Raw) state.text += value.text;
            else if (!list) add(value);
            else if (value.length > 0) {
                state.isFixed = false; // The length of the list changes the text.
                value.forEach((item, position) => {
                    if (item === undefined) throw new TypeError('A value in the list of IN is undefined');
                    if (position > 0) state.text += ', ';
                    add(item);
                });
            } else if (list[1]) throw new Error('The list of NOT IN is empty. SQL would find nothing then, so leave this condition out.');
            else state.text += 'NULL'; // Equal to nothing, so no row matches.
        });
    }

    _run() {
        if (!this._result) {
            this._result = this.executor.run(this).then(({ rows, count, insertId }) => {
                Object.defineProperty(rows, 'count', { value: count });
                if (insertId) Object.defineProperty(rows, 'insertId', { value: insertId });
                return rows;
            });
        }
        return this._result;
    }

    then(resolve, reject) {
        return this._run().then(resolve, reject);
    }

    catch(reject) {
        return this._run().catch(reject);
    }

    finally(callback) {
        return this._run().finally(callback);
    }
}

/** Parts whose number can change each time. */
class Joined extends Query {}

/** Creates the `sql` tag for one connection or transaction. */
function createSql(executor) {
    const sql = (strings, ...values) => {
        // A normal call would put its text into the query without any protection.
        if (!Array.isArray(strings) || !Array.isArray(strings.raw)) {
            throw new TypeError('Write sql`...` with backticks and without parentheses, so that values stay apart from the SQL');
        }
        return new Query(strings, values, executor);
    };
    // Every function has a fixed property `name`, so it has to be defined.
    Object.defineProperty(sql, 'name', { value: (name) => new Name(name) });
    sql.raw = (text) => new Query(['', ''], [new Raw(text)], executor);
    sql.join = (parts, separator = ', ') => {
        if (!Array.isArray(parts) || parts.length === 0) throw new TypeError('sql.join() needs a list that is not empty');
        return new Joined(['', ...Array(parts.length - 1).fill(separator), ''], parts, executor);
    };
    return sql;
}

module.exports = { Query, Joined, Name, createSql };
