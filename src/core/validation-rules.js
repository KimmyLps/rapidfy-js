'use strict';

const net = require('net');
const parseBytes = require('../utils/bytes');
const { readKeys } = require('./nested-fields');

const isFile = (value) => value !== null && typeof value === 'object' && typeof value.mimetype === 'string' && typeof value.size === 'number';

/** What a size rule measures: 'string' (its length), 'number' (its value), 'array' (its length) or 'file' (its bytes). */
function kindOf(value) {
    if (typeof value === 'string') return 'string';
    if (typeof value === 'number') return 'number';
    if (Array.isArray(value)) return 'array';
    return isFile(value) ? 'file' : null;
}

/** A check for the size of a value. Values without a size always pass. */
function sizeCheck(param, compare) {
    const limit = Number(param);
    return (value) => {
        if (typeof value === 'number') return compare(value, limit);
        if (typeof value === 'string' || Array.isArray(value)) return compare(value.length, limit);
        return isFile(value) ? compare(value.size, parseBytes(param)) : true;
    };
}

const atLeast = (size, limit) => size >= limit;
const atMost = (size, limit) => size <= limit;
const equals = (size, limit) => size === limit;

const DATE_PARTS = { YYYY: 4, YY: 2, MM: 2, DD: 2, HH: 2, mm: 2, ss: 2 };

function dateFormatCheck(format) {
    const names = [];
    const source = format
        .replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&')
        .replace(/YYYY|YY|MM|DD|HH|mm|ss/g, (name) => {
            names.push(name);
            return `(\\d{${DATE_PARTS[name]}})`;
        });
    const pattern = new RegExp(`^${source}$`);

    return (value) => {
        const match = typeof value === 'string' ? pattern.exec(value) : null;
        if (!match) return false;
        const part = (name, fallback) => (names.includes(name) ? Number(match[names.indexOf(name) + 1]) : fallback);
        const year = part('YYYY', names.includes('YY') ? 2000 + part('YY') : 2000);
        const month = part('MM', 1);
        const day = part('DD', 1);
        // Day 0 of the next month is the last day of this one, which also covers leap years.
        const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
        return month >= 1 && month <= 12 && day >= 1 && day <= lastDay
            && part('HH', 0) <= 23 && part('mm', 0) <= 59 && part('ss', 0) <= 59;
    };
}

const isIsoDay = dateFormatCheck('YYYY-MM-DD');

function isHttpUrl(value) {
    if (typeof value !== 'string') return false;
    try {
        return ['http:', 'https:'].includes(new URL(value).protocol);
    } catch {
        return false;
    }
}

/** A check whether a value is one of the options in "a,b,c". */
function optionCheck(param) {
    const options = new Set(param.split(',').map((option) => option.trim()));
    return (value) => (value === null || typeof value !== 'object') && options.has(String(value));
}

function mimeCheck(param) {
    const types = param.split(',').map((type) => type.trim());
    return (file) => isFile(file)
        && types.some((type) => (type.endsWith('/*') ? file.mimetype.startsWith(type.slice(0, -1)) : file.mimetype === type));
}

/** Whether a value counts as filled in. */
function isPresent(value) {
    if (value === null || value === undefined) return false;
    if (typeof value === 'string') return value.trim() !== '';
    if (typeof value === 'number') return !Number.isNaN(value);
    if (Array.isArray(value)) return value.length > 0;
    if (typeof value === 'object') return Object.keys(value).length > 0;
    return true;
}

/** A rule without a text after ":" does not depend on anything but the value. */
const plain = (check) => () => check;

/**
 * Rule name -> (param, { regex, isList }) => (value, run) => boolean.
 * The outer function runs once, when the rules are compiled, so it does the work that is the same for every value.
 */
const builtInRules = {
    required: plain(isPresent),
    nullable: plain(() => true),
    filled: plain(() => true), // Decided by the validator, like required, because the other rules skip an empty text.
    required_if: plain(() => true), // Decided by the validator, because it also counts for a missing value.
    string: plain((value) => typeof value === 'string'),
    numeric: plain((value) => typeof value === 'number' && Number.isFinite(value)),
    integer: plain((value) => Number.isInteger(value)),
    boolean: plain((value) => typeof value === 'boolean'),
    array: plain((value) => Array.isArray(value)),
    object: plain((value) => value !== null && typeof value === 'object' && !Array.isArray(value)),
    email: plain((value) => typeof value === 'string' && value.length <= 254 && /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(value)),
    url: plain(isHttpUrl),
    uuid: plain((value) => typeof value === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)),
    ip: plain((value) => typeof value === 'string' && net.isIP(value) !== 0),
    alpha: plain((value) => typeof value === 'string' && /^[\p{L}\p{M}]+$/u.test(value)),
    alpha_num: plain((value) => typeof value === 'string' && /^[\p{L}\p{M}\p{N}]+$/u.test(value)),
    date: plain((value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value)
        && isIsoDay(value.slice(0, 10)) && !Number.isNaN(Date.parse(value))),
    date_format: dateFormatCheck,
    regex: (param, { regex }) => (value) => {
        regex.lastIndex = 0;
        return typeof value === 'string' && regex.test(value);
    },
    // A list needs the "array" rule as well, so that "in:open,paid" always gives one of the two.
    in: (param, { isList }) => {
        const isOption = optionCheck(param);
        return (value) => (isList && Array.isArray(value) ? value.every(isOption) : isOption(value));
    },
    not_in: (param) => {
        const isOption = optionCheck(param);
        return (value) => !(Array.isArray(value) ? value.some(isOption) : isOption(value));
    },
    same: (param) => {
        const keys = param.split('.');
        return (value, run) => value === readKeys(run.data, keys);
    },
    confirmed: () => (value, run) => value === readKeys(run.data, `${run.path.join('.')}_confirmation`.split('.')),
    min: (param) => sizeCheck(param, atLeast),
    max: (param) => sizeCheck(param, atMost),
    size: (param) => sizeCheck(param, equals),
    between: (param) => {
        const [low, high] = param.split(',');
        const [isAtLeast, isAtMost] = [sizeCheck(low, atLeast), sizeCheck(high, atMost)];
        return (value) => isAtLeast(value) && isAtMost(value);
    },
    // Only what came as an upload.
    file: plain((value, run) => run.isUpload && (Array.isArray(value) ? value.every(isFile) : isFile(value))),
    mimes: (param) => {
        const isAccepted = mimeCheck(param);
        return (value, run) => run.isUpload && (Array.isArray(value) ? value.every(isAccepted) : isAccepted(value));
    },
};

module.exports = { builtInRules, isPresent, kindOf };
