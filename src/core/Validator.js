'use strict';

const messages = require('./validation-messages');
const { builtInRules, isPresent, kindOf } = require('./validation-rules');
const { readKey, readKeys, writePath, openKeys, openKey } = require('./nested-fields');

const NEEDS_PARAM = new Set(['required_if', 'date_format', 'regex', 'in', 'not_in', 'same', 'min', 'max', 'size', 'between', 'mimes']);
/** Limits of 'integer:16', which fits a SMALLINT column, 'integer:32' (INTEGER) and 'integer:64' (BIGINT). */
const INTEGER_LIMITS = {
    16: '-32768,32767',
    32: '-2147483648,2147483647',
    // JSON.parse() rounds larger numbers, so they would arrive as another number.
    64: `${Number.MIN_SAFE_INTEGER},${Number.MAX_SAFE_INTEGER}`,
};
const customRules = new Map();
const customMessages = new Map();
const settings = { locale: 'en' };
/** More than anybody reads, and it keeps the answer short. */
const MAX_ERRORS = 100;

/** What a custom rule can know about the field it checks. */
class Context {
    constructor(run, regex) {
        this.data = run.data;
        this.keys = run.path.map(String);
        this.req = run.req;
        this.isList = run.entry.isList;
        this.regex = regex;
    }

    get field() {
        return this.keys.join('.');
    }
}

// ----------------------------------------------------
// Compiling and running
// ----------------------------------------------------

/** Rules run at once. The promise of an async rule would count as "passed", whatever its answer is. */
const asyncRuleError = (what) => new TypeError(`${what} cannot be async. Do checks that have to wait, such as a database query, in a handler`);
const isAsync = (check) => check.constructor.name === 'AsyncFunction';

const isBuiltIn = (name) => Object.prototype.hasOwnProperty.call(builtInRules, name);

function parseRule(field, rule) {
    if (rule instanceof RegExp) return { name: 'regex', param: String(rule), regex: rule };
    if (typeof rule === 'function') {
        if (isAsync(rule)) throw asyncRuleError(`The rule function for '${field}'`);
        return { name: 'custom', check: rule };
    }
    if (typeof rule !== 'string') throw new TypeError(`Invalid rule for '${field}'`);

    const colon = rule.indexOf(':');
    const name = (colon === -1 ? rule : rule.slice(0, colon)).trim();
    const param = colon === -1 ? undefined : rule.slice(colon + 1);
    if (!isBuiltIn(name) && !customRules.has(name)) throw new TypeError(`Unknown validation rule '${name}' for '${field}'`);
    if (NEEDS_PARAM.has(name) && !param) throw new TypeError(`Validation rule '${name}' for '${field}' needs a value, e.g. '${name}:...'`);

    const parsed = { name, param };
    if (name === 'regex') {
        const literal = /^\/(.*)\/([a-z]*)$/.exec(param);
        parsed.regex = literal ? new RegExp(literal[1], literal[2]) : new RegExp(param);
    }
    return parsed;
}

/** 'integer:32' stands for two rules, so that each has its own message. */
function expandRule(field, rule) {
    if (rule.name !== 'integer' || rule.param === undefined) return [rule];
    const limits = INTEGER_LIMITS[rule.param.trim()];
    if (!limits) throw new TypeError(`Validation rule 'integer:${rule.param}' for '${field}' is unknown, expected integer:16, integer:32 or integer:64`);
    return [{ name: 'integer' }, { name: 'between', param: limits }];
}

/** A function can return a promise without being declared as async, which only shows when it runs. */
function refusePromise(outcome, what) {
    if (outcome === null || typeof outcome !== 'object' || typeof outcome.then !== 'function') return outcome;
    Promise.resolve(outcome).catch(() => {}); // Its own failure must not end the process.
    throw asyncRuleError(what);
}

/** The function that runs a rule. Rules of addRule() are looked up each time, because they can be replaced later. */
function createCheck(rule, isList) {
    const { name, param, regex } = rule;
    if (isBuiltIn(name)) return builtInRules[name](param, { regex, isList });
    return (value, run) => refusePromise(customRules.get(name)(value, param, new Context(run, regex)), `Rule '${name}'`);
}

/** Splits 'orders.*.items.*.sku' into the keys between the lists: [['orders'], ['items'], ['sku']]. */
function splitAtLists(keys) {
    const parts = [[]];
    for (const key of keys) {
        if (key === '*') parts.push([]);
        else parts.at(-1).push(key);
    }
    return parts;
}

/** Finds the fields that 'required_if:type,company' refers to, so that a typo fails at start-up. */
function linkConditions(entries) {
    for (const entry of entries) {
        entry.conditions = entry.rules.filter((rule) => rule.name === 'required_if').map(({ param }) => {
            const [name, ...options] = param.split(',').map((text) => text.trim());
            const rule = `Validation rule 'required_if:${param}' for '${entry.field}'`;
            if (options.length === 0) throw new TypeError(`${rule} needs a field and its values, e.g. 'required_if:type,company'`);
            const other = entries.find(({ field }) => field === name);
            if (!other) throw new TypeError(`${rule} refers to '${name}', which has no rules here`);
            const shared = other.keys.lastIndexOf('*') + 1;
            if (other.keys.slice(0, shared).some((key, i) => key !== entry.keys[i])) {
                throw new TypeError(`${rule} refers to '${name}', which is in another list`);
            }
            return { other, shared, options: new Set(options) };
        });
    }
    return entries;
}

/** Whether a 'required_if' of the field applies to this request. */
function meetsCondition(run) {
    const { entry, path, data, text } = run;
    return entry.conditions.some(({ other, shared, options }) => {
        const keys = shared === 0 ? other.keys : [...path.slice(0, shared), ...other.keys.slice(shared)];
        const raw = readKeys(data, keys);
        // The value that the handler gets counts, so "1" in a query is the "true" of a boolean.
        const value = text[keys[0]] && other.coerceTo !== null ? coerce(raw, other.coerceTo) : raw;
        return [].concat(value).some((item) => item !== undefined && item !== null && typeof item !== 'object' && options.has(String(item)));
    });
}

/**
 * Turns `{ name: 'required|string|max:255' }` into a list of checks.
 * Use an array instead of a string when a rule itself contains "|".
 */
function compileRules(definition) {
    const fields = Object.keys(definition);
    return linkConditions(Object.entries(definition).map(([field, value]) => {
        const list = (Array.isArray(value) ? value : typeof value === 'string' ? value.split('|') : [value])
            .filter((rule) => rule !== '')
            .flatMap((rule) => expandRule(field, parseRule(field, rule)));
        const names = list.map((rule) => rule.name);
        const keys = field.split('.');
        const parts = splitAtLists(keys);
        const isList = names.includes('array');
        return {
            field,
            keys,
            rules: list,
            // These are decided before the other rules run.
            checks: list.filter((rule) => !['required', 'required_if', 'filled', 'nullable'].includes(rule.name))
                .map((rule) => ({ rule, run: rule.check ? null : createCheck(rule, isList) })),
            lists: parts.slice(0, -1),
            listPositions: keys.flatMap((key, i) => (key === '*' ? [i] : [])),
            parents: parts.at(-1).slice(0, -1),
            lastKey: keys.at(-1),
            hasChildren: fields.some((other) => other.startsWith(`${field}.`)),
            required: names.includes('required'),
            filled: names.includes('filled'),
            nullable: names.includes('nullable'),
            isFile: names.includes('file') || names.includes('mimes'),
            isList,
            // "" cannot be a value of these fields, so it means that the field was left empty.
            skipsEmptyText: ['integer', 'numeric', 'boolean', 'object', 'file', 'mimes', 'in'].some((name) => names.includes(name)),
            coerceTo: ['integer', 'numeric', 'boolean', 'array'].find((name) => names.includes(name)) || null,
        };
    }));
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

const LISTS = new Set(['in', 'not_in', 'mimes']);

/** The text after ":" for people: '1,12' becomes '1 - 12' for between, and 'admin,member' becomes 'admin, member'. */
function readableParam({ name, param }) {
    if (name === 'between') return param.replace(',', ' - ');
    return LISTS.has(name) ? param.split(',').map((option) => option.trim()).join(', ') : param;
}

function buildMessage(field, pattern, rule, value, options) {
    const custom = options.messages || {};
    const locale = messages[options.locale || settings.locale] || messages.en;
    const kind = kindOf(value);
    const template = custom[`${pattern}.${rule.name}`] || custom[pattern] || customMessages.get(rule.name)
        || locale[rule.name] || (kind && locale[`${rule.name}.${kind}`]) || locale.default;
    const label = (options.labels && options.labels[pattern]) || formatFieldName(field);
    const param = readableParam(rule);
    return template.replace(/\{field\}/g, () => label).replace(/\{param\}/g, () => param);
}

/** Runs the rules of a field on one value. Returns the message of the first rule that fails, or null. */
function findFailure(run, value) {
    const { entry, options } = run;
    for (const { rule, run: check } of entry.checks) {
        if (check === null) {
            // A custom function returns true, or a message explaining the problem.
            const outcome = refusePromise(rule.check(value, new Context(run)), `The rule function for '${entry.field}'`);
            if (outcome === true) continue;
            if (typeof outcome !== 'string') return buildMessage(run.path.join('.'), entry.field, rule, value, options);
            if (outcome) return outcome;
        } else if (!check(value, run)) return buildMessage(run.path.join('.'), entry.field, rule, value, options);
    }
    return null;
}

function writeValue(run, target, key, value, isUpload) {
    // The data has nothing at the place of an upload, so there may be no target yet.
    if (isUpload) writePath(run.validated, run.path, value, run.data);
    else target[key] = value;
}

/**
 * Checks one value and copies it to the result.
 * @param {object} run
 * @param {*} source - The object or list in the data that holds the value.
 * @param {*} target - Its copy in the result, or undefined if the result cannot have one.
 * @param {string|number} key
 */
function checkValue(run, source, target, key) {
    const { entry, path } = run;
    const inList = entry.lastKey === '*';
    let value = readKey(source, key);
    let isUpload = false;
    if (entry.isFile && value === undefined && run.req.files) {
        value = readKeys(run.req.files, path);
        if (entry.isList) value = coerce(value, 'array');
        isUpload = value !== undefined;
    }
    if (run.coerceTo !== null) value = coerce(value, run.coerceTo);

    if (value === null && entry.nullable) {
        writeValue(run, target, key, null, isUpload);
        return;
    }

    run.isUpload = isUpload;
    const present = isPresent(value);
    const isEmpty = value === null || (!present && typeof value === 'string' && entry.skipsEmptyText);
    let failure = null;
    if (!present && (entry.required || (entry.filled && value !== undefined) || meetsCondition(run))) {
        failure = buildMessage(path.join('.'), entry.field, { name: 'required' }, value, run.options);
    } else if (present || (value !== null && typeof value === 'object') || (isEmpty && inList)) {
        // Empty strings count as "not filled in", but [] and {} still have to follow the rules.
        failure = findFailure(run, value);
    }

    if (failure) {
        run.errors[path.join('.')] = [failure];
        run.errorCount++;
    } else if (value !== undefined && (!isEmpty || inList)) {
        // When nested fields have rules of their own, only those fields are copied. Copying the
        // whole object would let undeclared keys through.
        const container = entry.hasChildren && typeof value === 'object' && value !== null;
        if (!container) writeValue(run, target, key, value, isUpload);
        else if ((isUpload ? readKeys(run.validated, path) : readKey(target, key)) === undefined) {
            writeValue(run, target, key, Array.isArray(value) ? [] : {}, isUpload);
        }
    }
}

/**
 * Walks through the data and the result side by side, so no entry of a list has to be looked up from the top.
 * @param {object} run
 * @param {number} depth - How many lists are around `source`.
 */
function checkField(run, source, target, depth) {
    const { entry } = run;
    if (depth === entry.lists.length) {
        const { parents } = entry;
        if (parents.length === 0) checkValue(run, source, target, entry.lastKey);
        else checkValue(run, readKeys(source, parents), openKeys(target, parents, source), entry.lastKey);
        return;
    }

    const list = readKeys(source, entry.lists[depth]);
    if (!Array.isArray(list) || list.length === 0) return;
    const copy = openKeys(target, entry.lists[depth], source);
    const position = entry.listPositions[depth];
    const holdsValues = position === entry.keys.length - 1;
    for (let i = 0; i < list.length && run.errorCount < MAX_ERRORS; i++) {
        const item = list[i];
        if (item === undefined && !(i in list)) continue;
        run.path[position] = i;
        if (holdsValues) checkValue(run, list, copy, i);
        else checkField(run, item, openKey(copy, i, item), depth + 1);
    }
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

    const run = { req, data, text, options, validated: {}, errors: {}, errorCount: 0, entry: null, path: null, coerceTo: null, isUpload: false };
    for (const entry of compiled) {
        if (run.errorCount === MAX_ERRORS) break;
        run.entry = entry;
        run.path = entry.keys.slice(); // Each "*" is replaced by an index on the way.
        run.coerceTo = text[entry.keys[0]] ? entry.coerceTo : null;
        checkField(run, data, run.validated, 0);
    }

    const { errors, errorCount, validated } = run;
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
    if (isBuiltIn(name)) throw new Error(`Rule '${name}' is built in`);
    if (isAsync(check)) throw asyncRuleError(`Rule '${name}'`);
    customRules.set(name, check);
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
