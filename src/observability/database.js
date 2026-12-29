'use strict';

const context = require('./context');
const { errorType } = require('./Span');

const OPERATIONS = new Set(['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'REPLACE', 'MERGE', 'WITH', 'CALL', 'CREATE', 'ALTER', 'DROP', 'TRUNCATE', 'START', 'BEGIN', 'COMMIT', 'ROLLBACK', 'SAVEPOINT', 'RELEASE', 'SET', 'SHOW', 'EXPLAIN', 'LOCK', 'COPY']);
const COMMENTS = '\\/\\*[\\s\\S]*?(?:\\*\\/|$)|--[^\\n]*';
const NUMBERS = '(?<![\\w$.])\\d[\\w.]*';
// Values are replaced and names are kept. The two databases quote them differently.
const TOKENS = {
    postgresql: new RegExp(`${COMMENTS}|("(?:[^"]|"")*(?:"|$)|\\$\\d+)|\\be'(?:[^'\\\\]|\\\\[\\s\\S]|'')*(?:'|$)|'(?:[^']|'')*(?:'|$)|\\$(\\w*)\\$[\\s\\S]*?(?:\\$\\2\\$|$)|${NUMBERS}`, 'gi'),
    mysql: new RegExp(`${COMMENTS}|#[^\\n]*|(\`(?:[^\`]|\`\`)*(?:\`|$))|'(?:[^'\\\\]|\\\\[\\s\\S]|'')*(?:'|$)|"(?:[^"\\\\]|\\\\[\\s\\S]|"")*(?:"|$)|${NUMBERS}`, 'gi'),
};

/** Removes the values from a query, because they can be personal data. */
function hideValues(type, sql) {
    return sql.replace(TOKENS[type], (token, name) => {
        if (name !== undefined) return token;
        return /^(\/\*|--|#)/.test(token) ? ' ' : '?';
    }).replace(/\s+/g, ' ').trim();
}

/** @returns {{ text: string, operation?: string, table?: string }} */
function describeSql(type, sql) {
    const text = hideValues(type, sql);
    const word = (/^\(*\s*([a-z]+)/i.exec(text) || ['', ''])[1].toUpperCase();
    const operation = OPERATIONS.has(word) ? word : undefined;
    const tables = [...text.matchAll(/(?:\b(?:from|into|join)|^update)\s+((?:[\w$]+|"[^"]+"|`[^`]+`)(?:\.(?:[\w$]+|"[^"]+"|`[^`]+`))*)/gi)].map((match) => match[1].replace(/["`]/g, ''));
    const table = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'REPLACE'].includes(operation) && new Set(tables).size === 1 ? tables[0] : undefined;
    return { text, operation, table };
}

function start(parent, name, attributes) {
    const span = parent.observer.startSpan(name, { parent, kind: 'client' });
    span.set(attributes);
    return span;
}

function end(span, system, operation, err) {
    if (err) {
        span.fail(err);
        if (err.code !== undefined) span.set('db.response.status_code', String(err.code));
    }
    span.observer.databaseDuration.record(span.end(), {
        db_system_name: system,
        db_operation_name: operation,
        error_type: err ? errorType(err) : undefined,
    });
}

/** Runs an SQL query as a step of the running request. Without one it only runs the query. */
function traceQuery({ type, system = type }, sql, execute) {
    const parent = context.current();
    if (!parent) return execute();
    const { text, operation, table } = describeSql(type, String(sql));
    const summary = [operation, table].filter(Boolean).join(' ') || undefined;
    const span = start(parent, summary || system, {
        'db.system.name': system,
        'db.operation.name': operation,
        'db.collection.name': table,
        'db.query.text': text,
    });
    let result;
    try {
        result = execute();
    } catch (err) {
        end(span, system, operation, err);
        throw err;
    }
    // A cursor or a callback does not tell when the query is done, so there is nothing to measure.
    if (!result || typeof result.then !== 'function') return result;
    return result.then((value) => {
        end(span, system, operation);
        return value;
    }, (err) => {
        end(span, system, operation, err);
        throw err;
    });
}

/**
 * Reports the queries that a transaction sends with the client of the driver.
 * @returns {() => void} Restores the client, which goes back to the pool.
 */
function traceClient(connection, client) {
    if (!context.current()) return () => {};
    const methods = ['query', 'execute'].filter((name) => typeof client[name] === 'function');
    const originals = methods.map((name) => Object.getOwnPropertyDescriptor(client, name));
    for (const name of methods) {
        const original = client[name];
        client[name] = function traced(query, ...rest) {
            const sql = query && typeof query === 'object' ? query.sql || query.text || '' : query;
            return traceQuery(connection, sql, () => original.call(this, query, ...rest));
        };
    }
    return () => methods.forEach((name, i) => {
        if (originals[i]) Object.defineProperty(client, name, originals[i]);
        else delete client[name];
    });
}

/** Reports the commands of a MongoDB client that was created with monitorCommands. */
function traceMongo(client) {
    const running = new Map();
    client.on('commandStarted', (event) => {
        const parent = context.current();
        if (!parent) return;
        const { commandName: operation, command, databaseName, requestId } = event;
        const target = command && (typeof command[operation] === 'string' ? command[operation] : command.collection);
        const collection = typeof target === 'string' ? target : undefined;
        running.set(requestId, start(parent, collection ? `${operation} ${collection}` : operation, {
            'db.system.name': 'mongodb',
            'db.operation.name': operation,
            'db.collection.name': collection,
            'db.namespace': databaseName,
        }));
    });
    const finish = ({ requestId, commandName, failure }) => {
        const span = running.get(requestId);
        if (!span) return;
        running.delete(requestId);
        end(span, 'mongodb', commandName, failure);
    };
    client.on('commandSucceeded', finish);
    client.on('commandFailed', finish);
}

module.exports = { traceQuery, traceClient, traceMongo, describeSql };
