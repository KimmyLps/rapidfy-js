'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { promisify } = require('util');
const zlib = require('zlib');
const HttpError = require('../core/HttpError');
const { joinPaths } = require('../core/path-pattern');
const { chooseEncoding } = require('../middleware/compress');
const { mimeType } = require('../utils/mime');
const { isFresh } = require('../utils/send-file');
const { createOpenApi, describeRoute } = require('./openapi');
const { readAnnotations } = require('./annotations');

const UIS = {
    rapidfy: { folder: path.join(__dirname, 'ui'), index: 'index.html', style: "'self'" },
    swagger: { folder: path.join(__dirname, 'swagger-ui'), index: 'swagger-ui.html', style: "'self' 'unsafe-inline'" },
};
const FILE = /\.(css|js|png|svg|woff2)(\.br)?$/;
const MAX_AGE = 3600;
const decompress = promisify(zlib.brotliDecompress);
const ORIGIN = /^https?:\/\/[^/\s;,'"]+/i;

const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

/** Sends a file that the package contains only in its Brotli form, which keeps the package small. */
async function sendPacked(req, res, name, root) {
    const packed = `${name}.br`;
    res.vary('Accept-Encoding').type(mimeType(name));
    if (chooseEncoding(req.headers['accept-encoding'] || '') === 'br') {
        return res.sendFile(packed, { root, maxAge: MAX_AGE, headers: { 'Content-Encoding': 'br' } });
    }
    // Browsers accept Brotli only over HTTPS and on localhost.
    const body = await fs.promises.readFile(path.join(root, packed));
    const etag = `W/"${crypto.createHash('sha1').update(body).digest('base64url')}"`;
    res.set({ 'Cache-Control': `public, max-age=${MAX_AGE}`, ETag: etag });
    if (req.headers['if-none-match'] && isFresh(req, etag, 0)) {
        res.removeHeader('Content-Type');
        return res.status(304).end();
    }
    return res.send(await decompress(body));
}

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
    const files = new Set(fs.readdirSync(ui.folder).filter((name) => FILE.test(name)));

    let cached = { routes: null, spec: null };
    const getSpec = () => {
        // The route list is rebuilt whenever a router changes.
        const { routes } = app._compile();
        if (cached.routes !== routes) cached = { routes, spec: createOpenApi(routes.map(describeRoute), options, fragments) };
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
        const { file } = req.params;
        if (files.has(`${file}.br`)) return sendPacked(req, res, file, ui.folder);
        if (!files.has(file) || file.endsWith('.br')) throw new HttpError(404, 'File Not Found');
        return res.sendFile(file, { root: ui.folder, maxAge: MAX_AGE });
    });
}

module.exports = createDocs;
