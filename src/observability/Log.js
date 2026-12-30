'use strict';

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };
const COLORS = { debug: 90, info: 32, warn: 33, error: 31 };
const RESERVED = ['time', 'level', 'message', 'service', 'trace_id', 'span_id', 'request_id'];

function describeError(err, depth = 0) {
    const { name, message, stack, code, cause } = err;
    return {
        type: name,
        message,
        ...(code !== undefined ? { code } : {}),
        stack,
        ...(cause instanceof Error || (cause && cause.stack) ? { cause: depth < 3 ? describeError(cause, depth + 1) : String(cause) } : {}),
    };
}

const isError = (value) => value instanceof Error || Object.prototype.toString.call(value) === '[object Error]';

/** Whether an entry holds only text, numbers and the like, which JSON.stringify can write without help. */
function isFlat(value) {
    if (value === null || typeof value !== 'object') return false;
    for (const name of Object.keys(value)) {
        const item = value[name];
        if (typeof item === 'bigint' || (typeof item === 'object' && item !== null)) return false;
    }
    return true;
}

/** JSON.stringify that copes with errors, big numbers and objects that contain themselves: a log line must never fail. */
function toJson(value) {
    const ancestors = [];
    try {
        if (isFlat(value)) return JSON.stringify(value);
        return JSON.stringify(value, function replace(key, item) {
            if (typeof item === 'bigint') return String(item);
            if (isError(item)) return describeError(item);
            if (item === null || typeof item !== 'object') return item;
            while (ancestors.length > 0 && ancestors[ancestors.length - 1] !== this) ancestors.pop();
            if (ancestors.includes(item)) return '[Circular]';
            ancestors.push(item);
            return item;
        });
    } catch (err) {
        return JSON.stringify({ ...Object.fromEntries(RESERVED.map((name) => [name, value[name]])), log_error: err.message });
    }
}

// Text from a visitor must not be able to start a new line or change the terminal.
// eslint-disable-next-line no-control-regex
const printable = (text) => text.replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]/g, (char) => JSON.stringify(char).slice(1, -1).replace(/^[\x7f-\x9f\u2028\u2029]$/, '?'));

function toText(entry, useColor) {
    const { time, level, message, ...rest } = entry;
    delete rest.service; // The person who reads the terminal started it.
    delete rest.span_id;
    const paint = (code, text) => (useColor ? `\x1b[${code}m${text}\x1b[0m` : text);
    let stacks = '';
    const fields = [];
    for (const [name, value] of Object.entries(rest)) {
        if (value === undefined) continue;
        if (isError(value)) {
            stacks += `\n${String(value.stack || value).split('\n').map((line) => `    ${printable(line)}`).join('\n')}`;
        } else {
            const text = typeof value === 'string' && /^[^\s"=]+$/.test(value) ? value : toJson(value);
            fields.push(`${printable(name)}=${printable(String(text))}`);
        }
    }
    return `${time.slice(11, 23)} ${paint(COLORS[level], level.toUpperCase().padEnd(5))} ${printable(message)}${fields.length > 0 ? ` ${paint(90, fields.join(' '))}` : ''}${stacks}`;
}

/** Writes log lines, as JSON or as text for people. */
class Log {
    /**
     * @param {object} settings - { level, format, stream, service }
     * @param {() => object} getContext - Fields of the running request.
     */
    constructor(settings, getContext) {
        this._settings = settings;
        this._getContext = getContext;
    }

    debug(message, fields) { this._write('debug', message, fields); }

    info(message, fields) { this._write('info', message, fields); }

    warn(message, fields) { this._write('warn', message, fields); }

    error(message, fields) { this._write('error', message, fields); }

    _write(level, message, fields) {
        const { level: lowest, format, stream, service } = this._settings;
        if (LEVELS[level] < LEVELS[lowest]) return;
        let text = message;
        let extra = fields;
        if (isError(message)) {
            text = message.message;
            extra = { err: message, ...fields };
        } else if (isError(fields)) {
            extra = { err: fields };
        } else if (fields !== undefined && (fields === null || typeof fields !== 'object')) {
            extra = { value: fields };
        }
        const entry = { time: new Date().toISOString(), level, message: String(text), service, ...this._getContext() };
        for (const [name, value] of Object.entries(extra || {})) {
            if (!RESERVED.includes(name)) entry[name] = value;
        }
        stream.write(`${format === 'text' ? toText(entry, stream.isTTY) : toJson(entry)}\n`);
    }
}

module.exports = { Log, LEVELS };
