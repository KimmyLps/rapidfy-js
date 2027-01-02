'use strict';

const { STATUS_CODES } = require('http');
const { compileRules } = require('../core/Validator');
const parseBytes = require('../utils/bytes');
const { matchPrefix } = require('../core/path-pattern');

const DOCUMENTED = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);

const listOf = (param) => param.split(',').map((item) => item.trim());
const DATE_FORMATS = { 'YYYY-MM-DD': 'date' };

/** Translates the validation rules of one field into JSON Schema. */
function fieldSchema(entry) {
    const schema = {};
    const names = new Set(entry.rules.map((rule) => rule.name));
    if (names.has('integer')) schema.type = 'integer';
    else if (names.has('numeric')) schema.type = 'number';
    else if (names.has('boolean')) schema.type = 'boolean';
    else if (names.has('array')) schema.type = 'array';
    else if (names.has('object')) schema.type = 'object';
    else schema.type = 'string';
    if (entry.isFile && schema.type === 'array') schema.items = { type: 'string', format: 'binary' };
    else if (entry.isFile) schema.format = 'binary';

    const isNumber = schema.type === 'integer' || schema.type === 'number';
    const suffix = { string: 'Length', array: 'Items' }[schema.type];
    const setLimit = (bound, value) => {
        if (entry.isFile || schema.type === 'object' || schema.type === 'boolean') return;
        const key = isNumber ? `${bound}imum` : `${bound}${suffix}`;
        const tightest = bound === 'min' ? Math.max : Math.min;
        schema[key] = key in schema ? tightest(schema[key], Number(value)) : Number(value);
    };
    const toValue = (text) => (isNumber ? Number(text) : text);

    for (const { name, param, regex } of entry.rules) {
        switch (name) {
            case 'email': schema.format = 'email'; break;
            case 'url': schema.format = 'uri'; break;
            case 'uuid': schema.format = 'uuid'; break;
            case 'ip': schema.format = 'ip'; break;
            case 'date': schema.format = 'date'; break;
            case 'date_format':
                if (DATE_FORMATS[param]) schema.format = DATE_FORMATS[param];
                else schema.description = `Format: ${param}`;
                break;
            case 'regex': schema.pattern = regex.source; break;
            case 'in':
                if (schema.type === 'array') schema.items = { type: 'string', enum: listOf(param) };
                else schema.enum = listOf(param).map(toValue);
                break;
            case 'min': setLimit('min', param); break;
            case 'max': setLimit('max', param); break;
            case 'size': setLimit('min', param); setLimit('max', param); break;
            case 'between': {
                const [low, high] = param.split(',');
                setLimit('min', low);
                setLimit('max', high);
                break;
            }
            case 'mimes': schema.description = `Accepts ${listOf(param).join(', ')}`; break;
            default:
        }
    }
    const limit = entry.isFile && entry.rules.find((rule) => rule.name === 'max');
    if (limit) {
        const text = `up to ${(parseBytes(limit.param) / 1024 / 1024).toFixed(1).replace(/\.0$/, '')} MB`;
        schema.description = schema.description ? `${schema.description}, ${text}` : `File ${text}`;
    }
    for (const { other, options } of entry.conditions) {
        const text = `Required if ${other.field} is ${[...options].join(' or ')}`;
        schema.description = schema.description ? `${schema.description}. ${text}` : text;
    }
    if (schema.type === 'array' && !schema.items) schema.items = {};
    if (entry.nullable) schema.type = [schema.type, 'null'];
    return schema;
}

/** Builds one object schema from rules, including nested fields such as "items.*.price". */
function rulesToSchema(rules) {
    const root = { type: 'object', properties: {} };
    const declared = compileRules(rules);
    // The "confirmed" rule needs a second field, which has to be sent although it has no rules of its own.
    const confirmations = declared
        .filter((entry) => entry.rules.some((rule) => rule.name === 'confirmed'))
        .map((entry) => ({ ...entry, keys: [...entry.keys.slice(0, -1), `${entry.keys.at(-1)}_confirmation`] }))
        .filter((entry) => !declared.some((other) => other.keys.join('.') === entry.keys.join('.')));
    const entries = [...declared, ...confirmations].sort((a, b) => a.keys.length - b.keys.length);
    for (const entry of entries) {
        let node = root;
        entry.keys.forEach((key, i) => {
            const isLast = i === entry.keys.length - 1;
            const nextIsList = entry.keys[i + 1] === '*';
            const fresh = isLast ? fieldSchema(entry) : { type: nextIsList ? 'array' : 'object' };
            if (key === '*') {
                const hasItems = node.items && Object.keys(node.items).length > 0;
                node.items = hasItems ? node.items : fresh;
                node = node.items;
                return;
            }
            // The parent may have been declared without a type, or not at all.
            if (![].concat(node.type).includes('object')) node.type = 'object';
            node.properties = node.properties || {};
            node.properties[key] = node.properties[key] || fresh;
            // An object with a required field is required itself, but a list may be left out or empty.
            if (entry.required && !entry.keys.includes('*', i) && !(node.required || []).includes(key)) node.required = [...(node.required || []), key];
            node = node.properties[key];
        });
    }
    return root;
}

/** '/users/:id(\\d+)' -> '/users/{id}'; null when the path cannot be written as a template. */
function toTemplate(path) {
    if (typeof path !== 'string') return null;
    const template = path.replace(/:(\w+)(\((?:[^()\\]|\\.)*\))?\??/g, '{$1}').replace(/\*/g, '{path}');
    return /[()[\]|^$+\\?]/.test(template) ? null : template;
}

function toParameters(path, schema = {}) {
    const parameters = [];
    const pathRules = schema.params ? rulesToSchema(schema.params).properties : {};
    for (const [, name] of path.matchAll(/\{(\w+)\}/g)) {
        parameters.push({ name, in: 'path', required: true, schema: pathRules[name] || { type: 'string' } });
    }
    if (schema.query) {
        const { properties, required = [] } = rulesToSchema(schema.query);
        for (const [name, property] of Object.entries(properties)) {
            parameters.push({ name, in: 'query', ...(required.includes(name) ? { required: true } : {}), schema: property });
        }
    }
    return parameters;
}

const isRules = (schema) => Object.values(schema).every((value) => typeof value === 'string' || Array.isArray(value)) && typeof schema.$ref !== 'string'
    && !(typeof schema.type === 'string' && ['object', 'array', 'string', 'number', 'integer', 'boolean'].includes(schema.type));

function toResponses(options) {
    const responses = {};
    for (const [code, value] of Object.entries(options.responses || { 200: {} })) {
        const { schema, example, ...rest } = typeof value === 'string' ? { description: value } : value;
        const response = { description: STATUS_CODES[code] || 'Response', ...rest };
        if (schema || example !== undefined) {
            const media = {};
            if (schema) media.schema = isRules(schema) ? rulesToSchema(schema) : schema;
            if (example !== undefined) media.example = example;
            response.content = { 'application/json': media };
        }
        responses[code] = response;
    }
    if (options.schema && !responses[400]) {
        responses[400] = { description: 'Validation failed', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } };
    }
    return responses;
}

function toOperation(route, template) {
    const { schema, summary, description, tags, deprecated, security, operationId, requestBody } = route.options;
    const operation = {};
    Object.entries({ summary, description, tags, deprecated, security, operationId }).forEach(([key, value]) => {
        if (value !== undefined) operation[key] = value;
    });
    const parameters = toParameters(template, schema);
    for (const parameter of route.parameters || []) {
        if (!parameters.some((other) => other.name === parameter.name && other.in === parameter.in)) parameters.push(parameter);
    }
    if (parameters.length > 0) operation.parameters = parameters;
    if (requestBody) {
        operation.requestBody = requestBody;
    } else if (schema && schema.body) {
        const body = rulesToSchema(schema.body);
        const hasFiles = compileRules(schema.body).some((entry) => entry.isFile);
        operation.requestBody = {
            required: Boolean(body.required),
            content: { [hasFiles ? 'multipart/form-data' : 'application/json']: { schema: body } },
        };
    }
    operation.responses = toResponses(route.options);
    return operation;
}

/** A compiled route with what the middleware in front of its handler says about itself. */
function describeRoute({ method, path, options, pipeline }) {
    const route = { method, path, options, parameters: [], login: null };
    if (typeof path !== 'string') return route;
    const segments = path.split('/').filter(Boolean);
    for (const { fn, pattern } of pipeline) {
        const { methods, parameters = [], login } = fn.documentation || {};
        if (!fn.documentation || (methods && !methods.includes(method)) || (pattern && matchPrefix(pattern, segments) === -1)) continue;
        route.parameters.push(...parameters);
        route.login = route.login || login || null;
    }
    return route;
}

/**
 * Chooses the scheme that describes a way in.
 * @param {object} schemes - What the application has declared.
 * @param {'bearer'|'custom'|{ header: string }} login - 'custom' if the option `getToken` of auth() reads the token from
 *   another place, and an object for a key in a header.
 * @returns {[string, object]} The name, and the scheme to declare if there is none with this name.
 */
function findLoginScheme(schemes, login) {
    const names = Object.keys(schemes);
    if (login.header) {
        const isSame = (name) => schemes[name].type === 'apiKey' && schemes[name].in === 'header' && String(schemes[name].name).toLowerCase() === login.header.toLowerCase();
        return [names.find(isSame) || 'apiKeyAuth', { type: 'apiKey', in: 'header', name: login.header }];
    }
    const bearer = names.find((name) => schemes[name].type === 'http' && String(schemes[name].scheme).toLowerCase() === 'bearer');
    const only = login === 'custom' && names.length === 1 ? names[0] : null;
    return [bearer || only || 'bearerAuth', { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' }];
}

/** Adds `security` to the routes behind a login, unless the application describes it itself. */
function addLogins(spec, logins) {
    if (Array.isArray(spec.security) && spec.security.length > 0) return;
    const { components } = spec;
    const declared = components.securitySchemes || {}; // Not those that were added for another route.
    for (const { template, method, login } of logins) {
        const operation = spec.paths[template] && spec.paths[template][method];
        if (!operation || operation.security !== undefined) continue;
        operation.security = [].concat(login).map((way) => {
            const [name, scheme] = findLoginScheme(declared, way);
            const known = components.securitySchemes || {};
            if (!known[name]) components.securitySchemes = { ...known, [name]: scheme };
            return { [name]: [] };
        });
    }
}

const ERROR_SCHEMA = {
    type: 'object',
    properties: {
        status: { type: 'string', enum: ['error'] },
        code: { type: 'integer' },
        message: { type: 'string' },
        errors: { type: 'object', additionalProperties: { type: 'array', items: { type: 'string' } } },
    },
};

/** Merges two documents; values from `extra` win. */
function merge(base, extra) {
    const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
    const result = { ...base };
    for (const [key, value] of Object.entries(extra || {})) {
        if (key === '__proto__') continue;
        result[key] = isObject(result[key]) && isObject(value) ? merge(result[key], value) : value;
    }
    return result;
}

/**
 * Creates an OpenAPI 3.1 document.
 * @param {Array} routes - Of describeRoute().
 * @param {object} options - { info, servers, security, securitySchemes, definition }
 * @param {object[]} [fragments] - Partial documents, e.g. from @openapi comments.
 */
function createOpenApi(routes, options, fragments = []) {
    const { info = {}, servers, security, securitySchemes, definition = {} } = options;
    const paths = {};
    const logins = [];
    for (const route of routes) {
        const template = toTemplate(route.path);
        if (!template || !DOCUMENTED.has(route.method) || route.options.hidden) continue;
        paths[template] = paths[template] || {};
        const method = route.method.toLowerCase();
        if (paths[template][method]) continue;
        paths[template][method] = toOperation(route, template);
        if (route.login) logins.push({ template, method, login: route.login });
    }

    let spec = {
        openapi: '3.1.0',
        info: { title: 'API', version: '1.0.0', ...info },
        ...(servers ? { servers } : {}),
        ...(security ? { security } : {}),
        paths,
        components: { schemas: { Error: ERROR_SCHEMA }, ...(securitySchemes ? { securitySchemes } : {}) },
    };
    for (const fragment of [...fragments, definition]) spec = merge(spec, fragment);
    addLogins(spec, logins);
    return spec;
}

module.exports = { createOpenApi, describeRoute, rulesToSchema };
