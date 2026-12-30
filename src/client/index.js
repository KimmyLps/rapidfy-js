'use strict';

const fs = require('fs');
const path = require('path');

const METHODS = ['get', 'post', 'put', 'patch', 'delete'];
const OUTPUT = /\.(m?)js$/;

const runtime = (name) => fs.readFileSync(path.join(__dirname, name), 'utf8');
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const quote = (text) => `'${JSON.stringify(String(text)).slice(1, -1).replace(/\\"/g, '"').replace(/'/g, "\\'")}'`;
const toKey = (name) => (/^[A-Za-z_$][\w$]*$/.test(name) ? name : quote(name));
const toLiteral = (value) => (typeof value === 'string' ? quote(value) : JSON.stringify(value));
const indent = (text) => text.replace(/\n/g, '\n    ');

function comment(...texts) {
    const lines = texts.filter((text) => typeof text === 'string' && text.trim()).flatMap((text) => text.trim().replace(/\*\//g, '* /').split(/\s*\r?\n/));
    if (lines.length === 0) return '';
    return lines.length === 1 ? `/** ${lines[0]} */\n` : `/**\n${lines.map((line) => ` * ${line}`.trimEnd()).join('\n')}\n */\n`;
}

/** The part of the document that a "$ref" names. References to other files are not read. */
function resolve(spec, value) {
    const seen = new Set();
    while (isObject(value) && typeof value.$ref === 'string') {
        if (!value.$ref.startsWith('#/') || seen.has(value.$ref)) return {};
        seen.add(value.$ref);
        value = value.$ref.slice(2).split('/')
            .map((part) => decodeURIComponent(part).replace(/~1/g, '/').replace(/~0/g, '~'))
            .reduce((node, key) => (isObject(node) && Object.hasOwn(node, key) ? node[key] : undefined), spec);
    }
    return value;
}

function objectType(fields) {
    if (fields.length === 0) return '{}';
    const lines = fields.map(({ name, required, type, note }) => `${note || ''}${toKey(name)}${required ? '' : '?'}: ${type};`);
    return `{\n    ${lines.map(indent).join('\n    ')}\n}`;
}

const union = (types) => {
    const parts = [...new Set(types)];
    return parts.includes('any') ? 'any' : parts.join(' | ') || 'never';
};
const group = (type) => (/^[\w.$]+(\[[^[\]]*\])*$|^\{[^]*\}$/.test(type) && !/^\{[^]*\} [|&] /.test(type) ? type : `(${type})`);

/** Translates JSON Schema into a TypeScript type. */
function toType(schema) {
    if (!isObject(schema)) return schema === false ? 'never' : 'any';
    if (typeof schema.$ref === 'string') {
        const [, name] = /^#\/components\/schemas\/([^/]+)$/.exec(schema.$ref) || [];
        return name ? `Schemas[${quote(decodeURIComponent(name).replace(/~1/g, '/').replace(/~0/g, '~'))}]` : 'any';
    }
    const types = [].concat(schema.type || []);
    const isNullable = schema.nullable === true || types.includes('null'); // `nullable` is how OpenAPI 3.0 writes it.
    const orNull = (type) => (isNullable ? union([type, 'null']) : type);

    if (Array.isArray(schema.enum)) return orNull(union(schema.enum.map(toLiteral)));
    if (schema.const !== undefined) return orNull(toLiteral(schema.const));
    const alternatives = schema.oneOf || schema.anyOf;
    if (Array.isArray(alternatives) || Array.isArray(schema.allOf)) {
        const { oneOf, anyOf, allOf, nullable, ...own } = schema;
        const parts = (allOf || []).map(toType);
        if (alternatives) parts.push(union(alternatives.map(toType)));
        if (own.properties) parts.push(toType({ ...own, type: 'object' }));
        const known = parts.filter((part) => part !== 'any');
        return orNull(known.length === 0 ? 'any' : known.length === 1 ? known[0] : known.map(group).join(' & '));
    }

    const names = types.filter((type) => type !== 'null');
    if (names.length === 0 && schema.properties) names.push('object');
    if (names.length === 0 && schema.items) names.push('array');
    if (names.length === 0) return types.length > 0 ? 'null' : 'any';
    return orNull(union(names.map((type) => {
        switch (type) {
            case 'integer':
            case 'number': return 'number';
            case 'boolean': return 'boolean';
            case 'string': return schema.format === 'binary' ? 'Blob' : 'string';
            case 'array': return `Array<${toType(schema.items)}>`;
            case 'object': return toObjectType(schema);
            default: return 'any';
        }
    })));
}

function toObjectType(schema) {
    const extra = isObject(schema.additionalProperties) ? toType(schema.additionalProperties) : 'any';
    if (!isObject(schema.properties) || Object.keys(schema.properties).length === 0) return `Record<string, ${extra}>`;
    const required = Array.isArray(schema.required) ? schema.required : [];
    const type = objectType(Object.entries(schema.properties).map(([name, property]) => ({
        name, required: required.includes(name), type: toType(property), note: comment(isObject(property) && property.description),
    })));
    return schema.additionalProperties ? `${type} & Record<string, any>` : type;
}

/** The part of `content` to use: JSON if there is any. */
function pickMedia(content) {
    if (!isObject(content)) return null;
    const names = Object.keys(content);
    const name = names.find((type) => /^application\/([\w.-]+\+)?json\b/i.test(type)) || names[0];
    return name ? { name: name.split(';')[0].trim().toLowerCase(), schema: isObject(content[name]) ? content[name].schema : undefined } : null;
}

function toInput(spec, item, operation, template) {
    const parameters = new Map();
    for (const reference of [].concat(item.parameters || [], operation.parameters || [])) {
        const parameter = resolve(spec, reference);
        if (isObject(parameter)) parameters.set(`${parameter.in} ${parameter.name}`, parameter);
    }
    for (const [, name] of template.matchAll(/\{([^{}]+)\}/g)) {
        if (!parameters.has(`path ${name}`)) parameters.set(`path ${name}`, { name, in: 'path', schema: { type: 'string' } });
    }
    const section = (place) => {
        const own = [...parameters.values()].filter((parameter) => parameter.in === place);
        return own.map((parameter) => {
            const type = toType(parameter.schema);
            return {
                name: parameter.name,
                required: place === 'path' || parameter.required === true,
                // Everything in a path is text, so a number is fine where the rules do not ask for one.
                type: place === 'path' && type === 'string' ? 'string | number' : type,
                note: comment(parameter.description || (isObject(parameter.schema) && parameter.schema.description)),
            };
        });
    };
    const fields = [];
    // Other headers are often the same for every call, so they belong to createClient(). This one never is.
    const key = [...parameters.values()].find(({ in: place, name, required }) => place === 'header' && required === true && /^idempotency-key$/i.test(name));
    if (key) fields.push({ name: 'headers', required: true, type: 'IdempotencyHeaders', note: comment(key.description) });
    for (const [name, place] of [['params', 'path'], ['query', 'query']]) {
        const own = section(place);
        if (own.length > 0) fields.push({ name, required: own.some((field) => field.required), type: objectType(own) });
    }

    const requestBody = resolve(spec, operation.requestBody);
    const media = isObject(requestBody) ? pickMedia(requestBody.content) : null;
    if (media) {
        const isForm = media.name === 'multipart/form-data' || media.name === 'application/x-www-form-urlencoded';
        const type = toType(media.schema);
        fields.push({ name: 'body', required: requestBody.required === true, type: isForm ? union([type, 'FormData']) : type });
    }
    return { type: objectType(fields), bodyType: media && media.name !== 'application/json' ? media.name : null };
}

function toOutput(spec, operation) {
    const types = [];
    for (const [code, reference] of Object.entries(operation.responses || {})) {
        if (!/^2(\d\d|XX)$/i.test(code)) continue;
        const response = resolve(spec, reference);
        const media = isObject(response) ? pickMedia(response.content) : null;
        if (code === '204' || code === '205') types.push('undefined');
        else if (!media || !media.schema) types.push('any');
        else types.push(toType(media.schema));
    }
    return types.length > 0 ? union(types) : 'any';
}

/**
 * Writes the source of a client for an API.
 * @param {object} spec - An OpenAPI 3 document.
 * @returns {{ code: string, types: string }} A JavaScript module and its TypeScript declarations.
 */
function createClientFiles(spec) {
    if (!isObject(spec) || !/^3\./.test(spec.openapi) || (spec.paths !== undefined && !isObject(spec.paths))) {
        throw new TypeError('A client needs an OpenAPI 3 document');
    }
    const routes = Object.fromEntries(METHODS.map((method) => [method, []]));
    const bodyTypes = {};
    for (const [template, reference] of Object.entries(spec.paths || {})) {
        const item = resolve(spec, reference);
        if (!isObject(item)) continue;
        // The client spells paths like the routes on the server do, which cannot express "{user-id}" or "/a:b".
        if (/:|\{[^{}]*[^\w{}][^{}]*\}/.test(template)) continue;
        const route = template.replace(/\{(\w+)\}/g, ':$1');
        for (const method of METHODS) {
            const operation = item[method];
            if (!isObject(operation)) continue;
            const { type, bodyType } = toInput(spec, item, operation, template);
            if (bodyType) bodyTypes[`${method} ${route}`] = bodyType;
            routes[method].push({
                name: route,
                required: true,
                note: comment(operation.summary, operation.description, operation.deprecated === true && '@deprecated'),
                type: objectType([{ name: 'input', required: true, type }, { name: 'output', required: true, type: toOutput(spec, operation) }]),
            });
        }
    }
    const schemas = Object.entries((spec.components && spec.components.schemas) || {})
        .map(([name, schema]) => ({ name, required: true, type: toType(schema), note: comment(isObject(schema) && schema.description) }));

    const title = String((spec.info && spec.info.title) || 'API').replace(/\s+/g, ' ');
    const header = `// Client for ${title}, written by rapidfy-js. Changes to this file get lost.\n\n`;
    return {
        code: `${header}/** Requests that do not send JSON. */\nconst BODY_TYPES = ${JSON.stringify(bodyTypes, null, 4)};\n\n${runtime('runtime.js')}`,
        types: `${header}/** Schemas that the documentation names. */\nexport interface Schemas ${objectType(schemas)}\n\n`
            + `export interface Api ${objectType(METHODS.map((method) => ({ name: method, required: true, type: objectType(routes[method]) })))}\n\n${runtime('runtime.d.ts')}`,
    };
}

function writeIfChanged(file, content) {
    if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === content) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
}

/** 'web/api.js' -> 'web/api.d.ts' */
function typesFile(file) {
    if (typeof file !== 'string' || !OUTPUT.test(file)) throw new TypeError("The file of a client has to end in '.js' or '.mjs', e.g. 'public/api.js'");
    return file.replace(OUTPUT, '.d.$1ts');
}

/** Writes both files, and leaves them alone when nothing changed, so that tools that watch them stay quiet. */
function writeClient(spec, file) {
    const declarations = typesFile(file);
    const { code, types } = createClientFiles(spec);
    writeIfChanged(file, code);
    writeIfChanged(declarations, types);
    return [file, declarations];
}

module.exports = { createClientFiles, writeClient, typesFile };
