'use strict';

const { createHash } = require('crypto');

/** Each connection of the pool keeps this many statements at most, so that they cannot fill the memory of the server. */
const MAX_STATEMENTS = 500;

/**
 * Prepared statements of PostgreSQL. The server plans a query once and only gets its values afterwards.
 * MySQL needs none of this: execute() always prepares.
 */
class Statements {
    constructor() {
        this.names = new Map();
        this.isOn = true;
    }

    /**
     * The name comes from the text: behind a connection pooler, other processes may use the same session,
     * and must never find a different query under a name.
     */
    _name(text, version) {
        return `rapidfy_${createHash('sha256').update(text).digest('hex').slice(0, 40)}${version ? `_${version}` : ''}`;
    }

    /** @returns {{ name: string, version: number } | undefined} Undefined if the query is not worth preparing. */
    _find({ text, values, isFixed }, inTransaction) {
        // Without values it could be several statements in one, or a command that runs only once.
        if (!this.isOn || !isFixed || values.length === 0) return undefined;
        // After a new column, "SELECT *" fails once. A transaction cannot repeat it.
        if (inTransaction && text.includes('*')) return undefined;
        let entry = this.names.get(text);
        if (entry === undefined && this.names.size < MAX_STATEMENTS) {
            entry = { name: this._name(text, 0), version: 0 };
            this.names.set(text, entry);
        }
        return entry;
    }

    /**
     * Sends a query, prepared if possible.
     * @param {{ query: Function }} target - The pool or a connection.
     * @param {{ text: string, values: any[], isFixed?: boolean }} query
     */
    query(target, query, inTransaction) {
        const { text, values } = query;
        const entry = this._find(query, inTransaction);
        if (!entry) return target.query(text, values);
        return target.query({ name: entry.name, text, values }).catch((err) => {
            if (!this._recover(err, text, entry) || inTransaction) throw err;
            // The server refused before it ran anything, so this does not run twice.
            const { name } = this.isOn ? this.names.get(text) : {};
            return target.query({ name, text, values });
        });
    }

    /** @returns {boolean} Whether the query works in another form. */
    _recover(err, text, entry) {
        if (err.code === '0A000' && err.routine === 'RevalidateCachedQuery') {
            // The table has changed. Other connections may report the same at this moment.
            if (this.names.get(text) === entry) {
                const version = entry.version + 1;
                this.names.set(text, { name: this._name(text, version), version });
            }
            return true;
        }
        if (err.code === '26000' || err.code === '42P05') { // Does not exist, or exists already.
            if (this.isOn) {
                console.warn('[RapidfyJS DB] Something between the application and PostgreSQL, such as PgBouncer before 1.21, does not support prepared statements. They are off now. Pass prepare: false to connectDB() to start without them.');
            }
            this.isOn = false;
            return true;
        }
        return false;
    }
}

module.exports = { Statements };
