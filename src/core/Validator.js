'use strict';

const net = require('net');
const parseBytes = require('../utils/bytes');
const messages = require('./validation-messages');

const isFile = (value) => value !== null && typeof value === 'object' && typeof value.mimetype === 'string' && typeof value.size === 'number';

/** What a size rule measures: text length, numeric value, list length or file size. */
function measure(value) {
    if (typeof value === 'string') return { kind: 'string', size: value.length };
    if (typeof value === 'number') return { kind: 'number', size: value };
    if (Array.isArray(value)) return { kind: 'array', size: value.length };
    if (isFile(value)) return { kind: 'file', size: value.size };
    return null;
}

function compareSize(value, param, compare) {
    const measured = measure(value);
    if (!measured) return true;
    return compare(measured.size, measured.kind === 'file' ? parseBytes(param) : Number(param));
}

const isListed = (value, param) => (value === null || typeof value !== 'object') && param.split(',').some((option) => option.trim() === String(value));

const DATE_PARTS = { YYYY: 4, YY: 2, MM: 2, DD: 2, HH: 2, mm: 2, ss: 2 };

function matchesDateFormat(value, format) {
    if (typeof value !== 'string') return false;
    const names = [];
    const source = format
        .replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&')
        .replace(/YYYY|YY|MM|DD|HH|mm|ss/g, (name) => {
            names.push(name);
            return `(\\d{${DATE_PARTS[name]}})`;
        });
    const match = new RegExp(`^${source}$`).exec(value);
    if (!match) return false;

    const part = (name, fallback) => (names.includes(name) ? Number(match[names.indexOf(name) + 1]) : fallback);
    const year = part('YYYY', names.includes('YY') ? 2000 + part('YY') : 2000);
    const month = part('MM', 1);
    const day = part('DD', 1);
    // Day 0 of the next month is the last day of this one, which also covers leap years.
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
    return month >= 1 && month <= 12 && day >= 1 && day <= lastDay
        && part('HH', 0) <= 23 && part('mm', 0) <= 59 && part('ss', 0) <= 59;
}

function isHttpUrl(value) {
    if (typeof value !== 'string') return false;
    try {
        return ['http:', 'https:'].includes(new URL(value).protocol);
    } catch {
        return false;
    }
}

/** Rule name -> (value, param, context) => boolean. */
const rules = {
    required: (value) => {
        if (value === null || value === undefined) return false;
        if (typeof value === 'string') return value.trim() !== '';
        if (typeof value === 'number') return !Number.isNaN(value);
        if (Array.isArray(value)) return value.length > 0;
        if (typeof value === 'object') return Object.keys(value).length > 0;
        return true;
    },
    nullable: () => true,
    string: (value) => typeof value === 'string',
    numeric: (value) => typeof value === 'number' && Number.isFinite(value),
    integer: (value) => Number.isInteger(value),
    boolean: (value) => typeof value === 'boolean',
    array: (value) => Array.isArray(value),
    object: (value) => value !== null && typeof value === 'object' && !Array.isArray(value),
    email: (value) => typeof value === 'string' && value.length <= 254 && /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(value),
    url: isHttpUrl,
    uuid: (value) => typeof value === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value),
    ip: (value) => typeof value === 'string' && net.isIP(value) !== 0,
    alpha: (value) => typeof value === 'string' && /^[\p{L}\p{M}]+$/u.test(value),
    alpha_num: (value) => typeof value === 'string' && /^[\p{L}\p{M}\p{N}]+$/u.test(value),
    date: (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value)
        && matchesDateFormat(value.slice(0, 10), 'YYYY-MM-DD') && !Number.isNaN(Date.parse(value)),
    date_format: matchesDateFormat,
    regex: (value, param, { regex }) => {
        regex.lastIndex = 0;
        return typeof value === 'string' && regex.test(value);
    },
    // A list needs the "array" rule as well, so that "in:open,paid" always gives one of the two.
    in: (value, param, { isList }) => (isList && Array.isArray(value) ? value : [value]).every((item) => isListed(item, param)),
    not_in: (value, param) => (Array.isArray(value) ? value : [value]).every((item) => !isListed(item, param)),
    same: (value, param, { data }) => value === readPath(data, param),
    confirmed: (value, param, { data, field }) => value === readPath(data, `${field}_confirmation`),
    min: (value, param) => compareSize(value, param, (size, limit) => size >= limit),
    max: (value, param) => compareSize(value, param, (size, limit) => size <= limit),
    size: (value, param) => compareSize(value, param, (size, limit) => size === limit),
    between: (value, param) => {
        const [low, high] = param.split(',');
        return compareSize(value, low, (size, limit) => size >= limit) && compareSize(value, high, (size, limit) => size <= limit);
    },
    file: (value) => (Array.isArray(value) ? value : [value]).every(isFile),
    mimes: (value, param) => (Array.isArray(value) ? value : [value]).every((file) => isFile(file)
        && param.split(',').some((type) => (type.trim().endsWith('/*')
            ? file.mimetype.startsWith(type.trim().slice(0, -1))
            : file.mimetype === type.trim()))),
};

const NEEDS_PARAM = new Set(['date_format', 'regex', 'in', 'not_in', 'same', 'min', 'max', 'size', 'between', 'mimes']);
const customMessages = new Map();
const settings = { locale: 'en' };
/** More than anybody reads, and it keeps the answer short. */
const MAX_ERRORS = 100;

// ----------------------------------------------------
// Reading and writing nested fields ("address.city", "items.*.price")
// ----------------------------------------------------

const hasOwn = (object, key) => object !== null && typeof object === 'object' && Object.prototype.hasOwnProperty.call(object, key);

const readPath = (data, path) => readKeys(data, path.split('.'));

function readKeys(data, keys) {
    let current = data;
    for (const key of keys) {
        if (!hasOwn(current, key)) return undefined;
        current = current[key];
    }
    return current;
}

function writePath(target, keys, value, source) {
    let from = source;
    let to = target;
    for (let i = 0; i < keys.length - 1; i++) {
        from = from[keys[i]];
        if (!hasOwn(to, keys[i])) to[keys[i]] = Array.isArray(from) ? [] : {};
        to = to[keys[i]];
    }
    to[keys[keys.length - 1]] = value;
}

/** Creates the objects and lists around a field, as far as the data has them. An entry of a list is never left out. */
function writeParents(target, keys, source) {
    let from = source;
    let to = target;
    for (const key of keys.slice(0, -1)) {
        from = hasOwn(from, key) ? from[key] : undefined;
        if (!hasOwn(to, key)) {
            if (from !== null && typeof from === 'object') to[key] = Array.isArray(from) ? [] : {};
            else if (Array.isArray(to)) to[key] = {};
            else return;
        }
        to = to[key];
        if (to === null || typeof to !== 'object') return;
    }
}

/** Replaces each "*" with the indexes that exist in the data. */
function expandPath(data, keys) {
    let paths = [[]];
    for (const key of keys) {
        if (key !== '*') {
            paths.forEach((path) => path.push(key));
            continue;
        }
        paths = paths.flatMap((path) => {
            const list = readKeys(data, path);
            return Array.isArray(list) ? list.map((_, i) => [...path, String(i)]) : [];
        });
    }
    return paths;
}

/** What a rule can know about the field it checks. The name is only put together when something asks for it. */
class Context {
    constructor(data, keys, req, isList) {
        this.data = data;
        this.keys = keys;
        this.req = req;
        this.isList = isList;
        this.regex = undefined;
    }

    get field() {
        return this.keys.join('.');
    }
}

// ----------------------------------------------------
// Compiling and running
// ----------------------------------------------------

function parseRule(field, rule) {
    if (rule instanceof RegExp) return { name: 'regex', param: String(rule), regex: rule };
    if (typeof rule === 'function') return { name: 'custom', check: rule };
    if (typeof rule !== 'string') throw new TypeError(`Invalid rule for '${field}'`);

    const colon = rule.indexOf(':');
    const name = (colon === -1 ? rule : rule.slice(0, colon)).trim();
    const param = colon === -1 ? undefined : rule.slice(colon + 1);
    if (!Object.prototype.hasOwnProperty.call(rules, name)) throw new TypeError(`Unknown validation rule '${name}' for '${field}'`);
    if (NEEDS_PARAM.has(name) && !param) throw new TypeError(`Validation rule '${name}' for '${field}' needs a value, e.g. '${name}:...'`);

    const parsed = { name, param };
    if (name === 'regex') {
        const literal = /^\/(.*)\/([a-z]*)$/.exec(param);
        parsed.regex = literal ? new RegExp(literal[1], literal[2]) : new RegExp(param);
    }
    return parsed;
}

/**
 * Turns `{ name: 'required|string|max:255' }` into a list of checks.
 * Use an array instead of a string when a rule itself contains "|".
 */
function compileRules(definition) {
    const fields = Object.keys(definition);
    return Object.entries(definition).map(([field, value]) => {
        const list = (Array.isArray(value) ? value : typeof value === 'string' ? value.split('|') : [value])
            .filter((rule) => rule !== '')
            .map((rule) => parseRule(field, rule));
        const names = list.map((rule) => rule.name);
        return {
            field,
            keys: field.split('.'),
            rules: list,
            hasChildren: fields.some((other) => other.startsWith(`${field}.`)),
            required: names.includes('required'),
            nullable: names.includes('nullable'),
            isFile: names.includes('file') || names.includes('mimes'),
            isList: names.includes('array'),
            // "" cannot be a value of these fields, so it means that the field was left empty.
            skipsEmptyText: ['integer', 'numeric', 'boolean', 'object', 'file', 'mimes', 'in'].some((name) => names.includes(name)),
            coerceTo: ['integer', 'numeric', 'boolean', 'array'].find((name) => names.includes(name)) || null,
        };
    });
}

/** Query strings, URL parameters and HTML forms only carry text, so typed rules convert it first. */
function coerce(value, type) {
    if (type === 'array') return value === undefined || Array.isArray(value) ? value : [value];
    if (typeof value !== 'string') return value;
    if (type === 'boolean') {
        if (value === 'true' || value === '1') return true;
        if (value === 'false' || value === '0') return false;
        return value;
    }
    return /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(value.trim()) ? Number(value) : value;
}

function isTextSource(req, source) {
    if (source !== 'body') return true;
    return /^(application\/x-www-form-urlencoded|multipart\/form-data)/i.test((req.headers && req.headers['content-type']) || '');
}

/** 'shipping_detail' and 'shippingDetail' both become 'Shipping detail'. */
function formatFieldName(field) {
    const words = field.replace(/[-_.]/g, ' ').replace(/([a-z\d])([A-Z])/g, '$1 $2').trim().replace(/\s+/g, ' ').toLowerCase();
    return words.charAt(0).toUpperCase() + words.slice(1);
}

function buildMessage(field, pattern, rule, value, options) {
    const custom = options.messages || {};
    const locale = messages[options.locale || settings.locale] || messages.en;
    const measured = measure(value);
    const template = custom[`${pattern}.${rule.name}`] || custom[pattern] || customMessages.get(rule.name)
        || locale[rule.name] || (measured && locale[`${rule.name}.${measured.kind}`]) || locale.default;
    const label = (options.labels && options.labels[pattern]) || formatFieldName(field);
    const param = rule.name === 'between' ? rule.param.replace(',', ' - ') : rule.param;
    return template.replace(/\{field\}/g, () => label).replace(/\{param\}/g, () => param);
}

function runRules(req, sources, compiled, options = {}) {
    const data = {};
    const text = {};
    for (const source of sources) {
        const values = req[source];
        if (!values || typeof values !== 'object') continue;
        const isText = isTextSource(req, source);
        for (const key of Object.keys(values)) {
            if (key === '__proto__') continue;
            data[key] = values[key];
            text[key] = isText;
        }
    }

    const errors = {};
    const validated = {};
    let errorCount = 0;
    // Fields of the same list share its entries, so a long list is only walked through once.
    const prepared = new Set();
    const expanded = new Map();
    const expand = (keys) => {
        const path = keys.join('.');
        if (!expanded.has(path)) {
            const last = keys.lastIndexOf('*');
            const rest = keys.slice(last + 1);
            if (last === -1) expanded.set(path, [keys]);
            else if (rest.length === 0) expanded.set(path, expandPath(data, keys));
            else expanded.set(path, expand(keys.slice(0, last + 1)).map((parent) => [...parent, ...rest]));
        }
        return expanded.get(path);
    };

    checks: for (const entry of compiled) {
        const inList = entry.keys.at(-1) === '*';
        entry.keys.forEach((key, i) => {
            if (key !== '*' || i === entry.keys.length - 1) return;
            const list = entry.keys.slice(0, i + 1);
            if (prepared.has(list.join('.'))) return;
            prepared.add(list.join('.'));
            for (const parent of expand(list)) writeParents(validated, [...parent, ''], data);
        });
        for (const keys of expand(entry.keys)) {
            let value = readKeys(data, keys);
            if (entry.isFile && value === undefined && req.files) {
                value = readKeys(req.files, keys);
                if (entry.isList) value = coerce(value, 'array');
            }
            if (entry.coerceTo && text[keys[0]]) value = coerce(value, entry.coerceTo);

            if (value === null && entry.nullable) {
                writePath(validated, keys, null, data);
                continue;
            }

            const present = rules.required(value);
            const isEmpty = value === null || (!present && typeof value === 'string' && entry.skipsEmptyText);
            let failure = null;
            if (!present && entry.required) {
                failure = buildMessage(keys.join('.'), entry.field, { name: 'required' }, value, options);
            } else if (present || (value !== null && typeof value === 'object') || (isEmpty && inList)) {
                // Empty strings count as "not filled in", but [] and {} still have to follow the rules.
                const context = new Context(data, keys, req, entry.isList);
                for (const rule of entry.rules) {
                    context.regex = rule.regex;
                    if (rule.name === 'custom') {
                        // A custom function returns true, or a message explaining the problem.
                        const outcome = rule.check(value, context);
                        if (outcome !== true) failure = typeof outcome === 'string' ? outcome : buildMessage(keys.join('.'), entry.field, rule, value, options);
                    } else if (!rules[rule.name](value, rule.param, context)) {
                        failure = buildMessage(keys.join('.'), entry.field, rule, value, options);
                    }
                    if (failure) break; // Report one problem per field at a time.
                }
            }

            if (failure) {
                errors[keys.join('.')] = [failure];
                errorCount++;
                if (errorCount === MAX_ERRORS) break checks;
            } else if (value === undefined || (isEmpty && !inList)) writeParents(validated, keys, data);
            else {
                // When nested fields have rules of their own, only those fields are copied. Copying the
                // whole object would let undeclared keys through.
                const container = entry.hasChildren && typeof value === 'object' && value !== null;
                if (!container) writePath(validated, keys, value, data);
                else if (readKeys(validated, keys) === undefined) writePath(validated, keys, Array.isArray(value) ? [] : {}, data);
            }
        }
    }

    if (errorCount > 0) {
        const locale = messages[options.locale || settings.locale] || messages.en;
        return { error: true, errors, message: locale.summary };
    }
    return { error: false, validated };
}

/**
 * Validates request data against string rules.
 * @param {object} req
 * @param {string|string[]} sources - Any of 'body', 'params', 'query'.
 * @param {object} definition - e.g. { email: 'required|email', 'items.*.qty': 'integer|min:1' }
 * @param {object} [options] - { messages, labels, locale }
 * @returns {{ error: boolean, errors?: object, validated?: object, message?: string }}
 */
function validateRequest(req, sources, definition, options) {
    return runRules(req, [].concat(sources), compileRules(definition), options);
}

/** Adds a reusable rule: addRule('slug', (value) => /^[a-z-]+$/.test(value), '{field} must be a slug.') */
function addRule(name, check, message) {
    if (!/^\w+$/.test(name)) throw new TypeError('Rule names may only contain letters, digits and "_"');
    if (typeof check !== 'function') throw new TypeError(`Rule '${name}' needs a function`);
    if (Object.prototype.hasOwnProperty.call(rules, name) && !customMessages.has(name)) throw new Error(`Rule '${name}' is built in`);
    rules[name] = check;
    customMessages.set(name, message || messages.en.default);
}

/** The message of an answer that refuses a request. */
const refusal = (locale) => (messages[locale || settings.locale] || messages.en).refused;

/** Sets the language of error messages: 'en' or 'th'. Pass texts to add a new language. */
function setLocale(locale, texts) {
    if (texts) messages[locale] = { ...messages.en, ...messages[locale], ...texts };
    if (!messages[locale]) throw new Error(`Unknown locale '${locale}'`);
    settings.locale = locale;
}

module.exports = Object.assign(validateRequest, { compileRules, runRules, refusal, addRule, setLocale });
