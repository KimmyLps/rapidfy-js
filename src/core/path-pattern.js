'use strict';

const HttpError = require('./HttpError');

const PARAM = /^:(\w+)$/;
// "/:name", ":name(regex)", ":name?" - with the slash in front, so an optional parameter takes it along.
const PARAM_TOKEN = /(\/)?:(\w+)(\((?:[^()\\]|\\.)*\))?(\?)?/g;
const REGEX_SYNTAX = /[()[\]{}|^$+?\\]/;

/** Joins path pieces with exactly one slash between them and none at the end. */
function joinPaths(...parts) {
    const joined = parts.filter(Boolean).join('/').replace(/\/{2,}/g, '/');
    const path = joined.startsWith('/') ? joined : `/${joined}`;
    return path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;
}

function safeDecode(segment) {
    try {
        return decodeURIComponent(segment);
    } catch {
        return segment;
    }
}

/**
 * Splits a request path into decoded segments. Routes and path middleware are both matched on this
 * result, so an encoded path such as "/%61dmin" can never match one and slip past the other.
 */
function splitPath(pathname) {
    const end = pathname.length > 1 && pathname.endsWith('/') ? pathname.length - 1 : pathname.length;
    const segments = pathname.slice(1, end).split('/');
    if (segments.length === 1 && segments[0] === '') return [];
    if (!pathname.includes('%')) return segments;
    try {
        return segments.map(decodeURIComponent);
    } catch {
        throw new HttpError(400, 'Malformed URL encoding');
    }
}

/** Canonical string for regular expression patterns; a "/" inside a segment stays encoded. */
function toComparable(segments) {
    return `/${segments.map((s) => s.replace(/\//g, '%2F')).join('/')}`;
}

const escapeText = (text) => text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');

/**
 * The part of a pattern that reads one parameter or "*".
 *
 * With several of them in a row, as in "/:year-:month-:day", the first one takes as much as it can. The ones after it
 * need to contain the text in between only at their ends, which leaves few ways to divide an address.
 * @param {string} name
 * @param {{ name: string, text: string }} [previous] - The one in front, if it takes any text, and the text in between.
 */
function anyText(name, previous) {
    const isWildcard = name === '*';
    const char = isWildcard ? '.' : '[^/]';
    const canMove = previous && !REGEX_SYNTAX.test(previous.text)
        && (previous.name === '*' || (!isWildcard && !previous.text.includes('/')));
    if (!canMove) return isWildcard ? '.*' : '[^/]+';
    if (previous.text === '') return isWildcard ? '' : '[^/]';
    const between = escapeText(previous.text);
    const rest = `(?:(?!${between})${char})*(?:${between})?`; // It can still end with that text, as in "a-b-".
    return isWildcard ? rest : `${char}${rest}`;
}

function toRegex(path, prefixOnly) {
    const names = [];
    const plain = path.replace(PARAM_TOKEN, '');
    // Paths that already contain regular expression syntax, e.g. "/files/(.*)", are used as written.
    const isRegex = REGEX_SYNTAX.test(plain);
    const tokens = isRegex ? PARAM_TOKEN : new RegExp(`${PARAM_TOKEN.source}|\\*`, 'g');

    let source = '';
    let last = 0;
    let previous;
    for (const match of path.matchAll(tokens)) {
        const [token, slash = '', name = '*', constraint, optional] = match;
        const text = path.slice(last, match.index);
        source += isRegex ? text : escapeText(text);
        const content = constraint ? constraint.slice(1, -1) : anyText(name, previous && { name: previous, text: text + slash });
        const group = `(?<p${names.length}>${content})`;
        names.push(name);
        source += optional ? `(?:${slash}${group})?` : slash + group;
        last = match.index + token.length;
        previous = constraint ? undefined : name;
    }
    source += isRegex ? path.slice(last) : escapeText(path.slice(last));

    // With "s", a "." also stands for a line break, which a request can contain as "%0A".
    return { regex: new RegExp(`^${source}${prefixOnly ? '(?=/|$)' : '$'}`, 's'), names };
}

function decodeGroup(value) {
    return value === undefined ? undefined : value.replace(/%2F/g, '/');
}

/**
 * Compiles a path into either plain segments (fast) or a regular expression.
 * @param {string|RegExp} path
 * @param {boolean} [prefixOnly] - Match the start of the request path, for middleware.
 */
function compilePath(path, prefixOnly = false) {
    if (path instanceof RegExp) return { path, names: [], regex: path };

    const normalized = joinPaths(path);
    const raw = normalized === '/' ? [] : normalized.slice(1).split('/');
    const names = [];
    const segments = [];

    for (let i = 0; i < raw.length; i++) {
        const param = PARAM.exec(raw[i]);
        if (param) {
            names.push(param[1]);
            segments.push({ type: 'param' });
        } else if (raw[i] === '*' && i === raw.length - 1) {
            names.push('*');
            segments.push({ type: 'wildcard' });
        } else if (/[:*]/.test(raw[i]) || REGEX_SYNTAX.test(raw[i])) {
            return { path: normalized, ...toRegex(normalized, prefixOnly) };
        } else {
            segments.push({ type: 'static', value: safeDecode(raw[i]) });
        }
    }
    return { path: normalized, names, segments };
}

/** Reads the parameters of a request that is already known to match `pattern`. */
function readParams(pattern, segments) {
    const params = {};
    if (pattern.regex) {
        pattern.regex.lastIndex = 0;
        const match = pattern.regex.exec(toComparable(segments));
        if (!match) return params;
        if (pattern.path instanceof RegExp) {
            match.slice(1).forEach((value, i) => { params[i] = decodeGroup(value); });
            for (const [name, value] of Object.entries(match.groups || {})) params[name] = decodeGroup(value);
            return params;
        }
        pattern.names.forEach((name, i) => {
            const value = decodeGroup(match.groups[`p${i}`]);
            if (value !== undefined) params[name] = value;
        });
        return params;
    }

    let next = 0;
    for (let i = 0; i < pattern.segments.length; i++) {
        const { type } = pattern.segments[i];
        if (type === 'param') params[pattern.names[next++]] = segments[i];
        else if (type === 'wildcard') params[pattern.names[next++]] = segments.slice(i).join('/');
    }
    return params;
}

/**
 * Checks whether a middleware path covers a request path. Repeated slashes count as one, as they do for files.
 * @returns {number} Number of request segments covered, or -1.
 */
function matchPrefix(pattern, segments) {
    if (!segments.includes('')) return countCovered(pattern, segments);
    const covered = countCovered(pattern, segments.filter((segment) => segment !== ''));
    if (covered < 1) return covered;
    let index = 0;
    for (let found = 0; found < covered; index++) if (segments[index] !== '') found++;
    return index;
}

function countCovered(pattern, segments) {
    if (pattern.regex) {
        pattern.regex.lastIndex = 0;
        const match = pattern.regex.exec(toComparable(segments));
        return match ? match[0].split('/').filter(Boolean).length : -1;
    }
    const parts = pattern.segments;
    for (let i = 0; i < parts.length; i++) {
        if (parts[i].type === 'wildcard') return i;
        if (i >= segments.length) return -1;
        if (parts[i].type === 'static' && parts[i].value !== segments[i]) return -1;
    }
    return parts.length;
}

module.exports = { joinPaths, splitPath, toComparable, compilePath, readParams, matchPrefix };
