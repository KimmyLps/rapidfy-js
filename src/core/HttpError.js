'use strict';

const { STATUS_CODES } = require('http');

/**
 * An error that carries an HTTP status. Messages of 4xx errors are always shown to the client;
 * messages of 5xx errors are hidden in production unless `expose` is set.
 */
class HttpError extends Error {
    /**
     * @param {number} status - HTTP status code (400-599).
     * @param {string} [message] - Defaults to the standard reason phrase.
     * @param {object} [options]
     * @param {*} [options.details] - Extra data returned to the client as `errors`.
     * @param {object} [options.headers] - Response headers to send with the error.
     * @param {boolean} [options.expose] - Show the message to the client.
     * @param {Error} [options.cause]
     */
    constructor(status, message, options = {}) {
        super(message || STATUS_CODES[status] || 'Error', options.cause ? { cause: options.cause } : undefined);
        this.name = 'HttpError';
        this.status = status;
        this.expose = options.expose !== undefined ? options.expose : status < 500;
        if (options.details !== undefined) this.details = options.details;
        if (options.headers) this.headers = options.headers;
    }
}

module.exports = HttpError;
