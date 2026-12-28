'use strict';

const UNITS = { b: 1, kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3 };

/** Converts "1mb", "500kb" or a plain number to bytes. */
function parseBytes(value) {
    if (typeof value === 'number' && value >= 0) return value;
    const match = /^(\d+(?:\.\d+)?)\s*(b|kb|mb|gb)?$/i.exec(String(value).trim());
    if (!match) throw new TypeError(`Invalid size: ${value}`);
    return Math.floor(Number(match[1]) * UNITS[(match[2] || 'b').toLowerCase()]);
}

module.exports = parseBytes;
