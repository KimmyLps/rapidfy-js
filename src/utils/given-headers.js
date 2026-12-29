'use strict';

function toEntries(headers) {
    if (!Array.isArray(headers)) return Object.entries(headers);
    if (Array.isArray(headers[0])) return headers;
    return headers.flatMap((name, i) => (i % 2 ? [] : [[name, headers[i + 1]]]));
}

/**
 * The headers given to writeHead(): an object, a list of pairs, or a flat list.
 * @param {Array} args - Everything after the status.
 * @returns {Map<string, *>} By lower-case name; repeated ones are a list.
 */
function givenHeaders(args) {
    const headers = args.find((arg) => arg && typeof arg === 'object');
    const result = new Map();
    for (const [name, value] of headers ? toEntries(headers) : []) {
        const key = String(name).toLowerCase();
        result.set(key, result.has(key) ? [].concat(result.get(key), value) : value);
    }
    return result;
}

module.exports = givenHeaders;
