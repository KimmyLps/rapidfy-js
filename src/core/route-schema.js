'use strict';

const HttpError = require('./HttpError');
const { compileRules, runRules, refusal } = require('./Validator');

const SOURCES = ['params', 'query', 'body'];

/** Compiles `{ params, query, body }` rules once, at registration, so typos fail at start-up. */
function compileSchema(schema, where) {
    const compiled = {};
    for (const source of Object.keys(schema)) {
        if (!SOURCES.includes(source)) {
            throw new TypeError(`${where}: unknown schema section '${source}', expected ${SOURCES.join(', ')}`);
        }
        try {
            compiled[source] = compileRules(schema[source]);
        } catch (err) {
            throw new TypeError(`${where}: ${err.message}`);
        }
    }
    return compiled;
}

/** Middleware that validates the request and stores the clean data in `req.valid`. */
function createSchemaValidator(compiled) {
    const sources = SOURCES.filter((source) => compiled[source]);
    return function validateSchema(req, res, next) {
        const valid = {};
        const errors = {};
        const { locale } = req.settings;
        for (const source of sources) {
            const result = runRules(req, [source], compiled[source], { locale });
            if (result.error) Object.assign(errors, result.errors);
            else valid[source] = result.validated;
        }
        if (Object.keys(errors).length > 0) {
            throw new HttpError(400, refusal(locale), { details: errors });
        }
        req.valid = valid;
        next();
    };
}

module.exports = { compileSchema, createSchemaValidator };
