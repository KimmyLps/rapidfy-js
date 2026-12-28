'use strict';

const UNITS = { s: 1, m: 60, h: 3600, d: 86400 };

/** Converts "30s", "15m", "12h", "7d" or a plain number to whole seconds. */
function parseDuration(value, name) {
    const match = /^(\d+)(s|m|h|d)$/.exec(value);
    const seconds = match ? Number(match[1]) * UNITS[match[2]] : value;
    if (!Number.isSafeInteger(seconds) || seconds <= 0) {
        throw new TypeError(`${name} must be a number of seconds or a text such as '15m' or '7d', received ${value}`);
    }
    return seconds;
}

module.exports = parseDuration;
