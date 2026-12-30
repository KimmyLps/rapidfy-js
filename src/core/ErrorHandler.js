'use strict';

const { STATUS_CODES } = require('http');
const renderErrorPage = require('./error-page');

function resolveStatus(err) {
    const status = Number(err && (err.status || err.statusCode));
    return Number.isInteger(status) && status >= 400 && status <= 599 ? status : 500;
}

/** Prints errors that are the server's fault. */
function logError(req, thrown, settings) {
    if (resolveStatus(thrown) >= 500 && settings.logErrors !== false) {
        if (req._observation && req._observation.logError(thrown)) return;
        // The address is no part of the format: a "%s" in it would swallow the error.
        console.error('[RapidfyJS] %s %s failed:', req.method, req.url, thrown);
    }
}

/**
 * Last stop for every error: turns it into the framework's standard JSON envelope.
 *
 * @param {import('http').IncomingMessage} req
 * @param {import('http').ServerResponse} res
 * @param {*} thrown - Anything that was thrown or passed to next().
 * @param {object} [settings] - Application settings.
 */
function handleError(req, res, thrown, settings = {}) {
    const err = thrown !== null && typeof thrown === 'object' ? thrown : new Error(String(thrown));
    const status = resolveStatus(err);

    const observation = req._observation;
    if (observation && observation.error === undefined) observation.error = thrown;
    logError(req, thrown, settings);

    if (res.writableEnded) return;
    if (res.headersSent) {
        // The response is half-written, so an error body is impossible. Cut the connection
        // instead of leaving the client waiting for the rest.
        res.destroy();
        return;
    }

    const production = process.env.NODE_ENV === 'production';
    const expose = err.expose !== undefined ? err.expose : status < 500 || !production;
    const message = (expose && err.message) || STATUS_CODES[status] || 'Error';

    // Headers that described the abandoned body must not describe the error.
    for (const name of ['Content-Length', 'Content-Encoding', 'Content-Range', 'Content-Disposition', 'ETag', 'Last-Modified', 'Cache-Control']) {
        res.removeHeader(name);
    }
    if (err.headers) {
        for (const [name, value] of Object.entries(err.headers)) res.setHeader(name, value);
    }
    const hasBody = req.headers['transfer-encoding'] !== undefined || Number(req.headers['content-length']) > 0;
    if (hasBody && !req.complete) {
        // The request body was not read to the end, so the connection cannot be reused.
        res.setHeader('Connection', 'close');
        req.resume();
    }

    res.statusCode = status;

    if (settings.devErrors && /\btext\/html\b/.test(req.headers.accept || '')) {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
        res.end(renderErrorPage(req, err, status));
        return;
    }

    const payload = { status: 'error', code: status, message, data: null, metadata: null };
    if (expose && err.details !== undefined) payload.errors = err.details;

    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    const body = JSON.stringify(payload);
    res.setHeader('Content-Length', Buffer.byteLength(body));
    res.end(body);
}

module.exports = Object.assign(handleError, { logError, resolveStatus });
