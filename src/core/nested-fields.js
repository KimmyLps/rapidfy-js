'use strict';

// Reading and writing nested fields such as "address.city". `keys` is the name split at the dots.

const isObject = (value) => value !== null && typeof value === 'object';
const hasOwn = (object, key) => isObject(object) && Object.prototype.hasOwnProperty.call(object, key);
const emptyLike = (value) => (Array.isArray(value) ? [] : {});

const readKey = (object, key) => (hasOwn(object, key) ? object[key] : undefined);

function readKeys(data, keys) {
    let current = data;
    for (let i = 0; i < keys.length; i++) {
        if (!hasOwn(current, keys[i])) return undefined;
        current = current[keys[i]];
    }
    return current;
}

function writePath(target, keys, value, source) {
    let from = source;
    let to = target;
    for (let i = 0; i < keys.length - 1; i++) {
        from = from[keys[i]];
        if (!hasOwn(to, keys[i])) to[keys[i]] = emptyLike(from);
        to = to[keys[i]];
    }
    to[keys[keys.length - 1]] = value;
}

/**
 * Follows `keys` in the target, and creates the objects and lists that the source has there.
 * Returns undefined where the source has none. An entry of a list is never left out.
 */
function openKeys(target, keys, source) {
    let from = source;
    let to = target;
    for (let i = 0; i < keys.length && to !== undefined; i++) {
        from = readKey(from, keys[i]);
        to = openKey(to, keys[i], from);
    }
    return to;
}

/** One step of openKeys(): `from` is what the source has under this key. */
function openKey(to, key, from) {
    if (!hasOwn(to, key)) {
        if (isObject(from)) to[key] = emptyLike(from);
        else if (Array.isArray(to)) to[key] = {};
        else return undefined;
    }
    return isObject(to[key]) ? to[key] : undefined;
}

module.exports = { readKey, readKeys, writePath, openKeys, openKey };
