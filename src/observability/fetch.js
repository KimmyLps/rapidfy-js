'use strict';

const { subscribe } = require('diagnostics_channel');
const context = require('./context');
const { errorType } = require('./Span');

const running = new WeakMap();
let isInstalled = false;

function hasHeader(headers, name) {
    if (typeof headers === 'string') return headers.toLowerCase().includes(`${name}:`);
    return Array.isArray(headers) && headers.some((item, i) => i % 2 === 0 && String(item).toLowerCase() === name);
}

function onCreate({ request }) {
    const parent = context.current();
    if (!parent || !parent.observer.isTracing) return;
    const { method } = request;
    const url = new URL(request.path, request.origin);
    const span = parent.observer.startSpan(method, { parent, kind: 'client' });
    const address = { host: url.hostname, port: Number(url.port) || (url.protocol === 'https:' ? 443 : 80) };
    span.set({
        'http.request.method': method,
        'server.address': address.host,
        'server.port': address.port,
        'url.full': `${url.origin}${url.pathname}`, // The query can contain keys.
    });
    if (!hasHeader(request.headers, 'traceparent')) {
        request.addHeader('traceparent', span.traceparent);
        if (span.state && !hasHeader(request.headers, 'tracestate')) request.addHeader('tracestate', span.state);
    }
    running.set(request, { span, method, address });
}

function finish(request, status, err) {
    const entry = running.get(request);
    if (!entry) return;
    running.delete(request);
    const { span, method, address } = entry;
    let error;
    if (err) {
        error = errorType(err);
        span.fail(err);
    } else {
        span.set('http.response.status_code', status);
        if (status >= 400) {
            error = String(status);
            span.set('error.type', error);
            if (span.recording) span.failure = `Status ${status}`;
        }
    }
    span.observer.clientDuration.record(span.end(), {
        http_request_method: method,
        server_address: address.host,
        server_port: address.port,
        http_response_status_code: status,
        error_type: error,
    });
}

/** Reports what fetch() does, and passes the trace on to the other service. Node.js announces every request on these channels. */
function traceFetch() {
    if (isInstalled) return;
    isInstalled = true;
    // Nothing thrown here reaches the caller of fetch(), but Node.js would treat it as an uncaught exception.
    const safely = (handler) => (message) => {
        try {
            handler(message);
        } catch {
            // The request itself matters more than its measurement.
        }
    };
    subscribe('undici:request:create', safely(onCreate));
    // The end of the body is not always announced, so the time is counted until the answer starts.
    subscribe('undici:request:headers', safely(({ request, response }) => {
        if (response.statusCode >= 200) finish(request, response.statusCode); // 103 and the like come before the answer.
    }));
    subscribe('undici:request:error', safely(({ request, error }) => finish(request, undefined, error)));
}

module.exports = traceFetch;
