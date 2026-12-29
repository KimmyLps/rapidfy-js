'use strict';

const fs = require('fs');
const path = require('path');
const HttpError = require('../core/HttpError');
const { joinPaths } = require('../core/path-pattern');
const { createOpenApi } = require('./openapi');
const { readAnnotations } = require('./annotations');

const UIS = {
    rapidfy: { folder: path.join(__dirname, 'ui'), index: 'index.html', style: "'self'" },
    swagger: { folder: path.join(__dirname, 'swagger-ui'), index: 'swagger-ui.html', style: "'self' 'unsafe-inline'" },
};
const ORIGIN = /^https?:\/\/[^/\s;,'"]+/i;

const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

/** A route with what its middleware says about itself. */
const describe = ({ method, path: routePath, options, layers }) => ({
    method, path: routePath, options, parameters: layers.flatMap(({ fn }) => (fn.documentation ? fn.documentation.parameters : [])),
});

/**
 * Adds the documentation routes to an application.
 * @param {import('../core/Application')} app
 * @param {object} options
 * @param {string} [options.path='/docs']
 * @param {string} [options.specPath='/openapi.json']
 * @param {'rapidfy'|'swagger'} [options.ui='rapidfy']
 * @param {object} [options.info] - { title, version, description }
 * @param {object[]} [options.servers]
 * @param {object} [options.securitySchemes]
 * @param {object[]} [options.security]
 * @param {object} [options.definition] - Any other part of an OpenAPI document.
 * @param {string[]} [options.apis] - Files with @openapi comments or YAML documents.
 * @param {Function|Function[]} [options.guard] - Middleware that protects the documentation.
 */
function createDocs(app, options = {}) {
    const docsPath = joinPaths(options.path || '/docs');
    const specPath = joinPaths(options.specPath || '/openapi.json');
    const ui = UIS[options.ui || 'rapidfy'];
    if (!ui) throw new TypeError(`Unknown documentation UI '${options.ui}', expected ${Object.keys(UIS).join(' or ')}`);
    if (docsPath === '/') throw new TypeError("docs() needs a path of its own, e.g. '/docs'");
    if (options.definition && options.definition.swagger) throw new TypeError('docs() writes OpenAPI 3; Swagger 2 definitions are not supported');

    const guards = [].concat(options.guard || []);
    const fragments = options.apis ? readAnnotations(options.apis) : [];
    const page = fs.readFileSync(path.join(ui.folder, ui.index), 'utf8');
    const files = new Set(fs.readdirSync(ui.folder).filter((name) => /\.(css|js|png|svg|woff2)$/.test(name)));

    let cached = { routes: null, spec: null };
    const getSpec = () => {
        // The route list is rebuilt whenever a router changes.
        const { routes } = app._compile();
        if (cached.routes !== routes) cached = { routes, spec: createOpenApi(routes.map(describe), options, fragments) };
        return cached.spec;
    };

    app._getSpec = getSpec;
    app.get(specPath, { hidden: true }, ...guards, (req, res) => res.json(getSpec()));

    app.get(docsPath, { hidden: true }, ...guards, (req, res) => {
        // Relative links keep the page working behind a proxy that adds a path prefix.
        if (!req.pathname.endsWith('/')) return res.redirect(`${path.posix.basename(docsPath)}/`);
        const spec = getSpec();
        const origins = (spec.servers || []).map((server) => ORIGIN.exec(server.url)).filter(Boolean).map(([origin]) => origin);
        res.setHeader('Content-Security-Policy', `default-src 'none'; script-src 'self'; style-src ${ui.style}; font-src 'self' data:; img-src 'self' data:; connect-src ${["'self'", ...origins].join(' ')}; base-uri 'none'; frame-ancestors 'self'`);
        res.setHeader('Cache-Control', 'no-cache');
        return res.type('html').send(page
            .replaceAll('{{title}}', () => escapeHtml(spec.info.title))
            .replaceAll('{{spec}}', () => escapeHtml(path.posix.relative(docsPath, specPath)))
            .replaceAll('{{base}}', () => escapeHtml(path.posix.relative(docsPath, '/'))));
    });

    app.get(joinPaths(docsPath, ':file'), { hidden: true }, ...guards, (req, res) => {
        if (!files.has(req.params.file)) throw new HttpError(404, 'File Not Found');
        return res.sendFile(req.params.file, { root: ui.folder, maxAge: 3600 });
    });
}

module.exports = createDocs;
