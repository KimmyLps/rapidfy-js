'use strict';

const { LEVELS } = require('./Log');

const OPTIONS = {
    observe: ['service', 'traces', 'metrics', 'logs', 'skip'],
    traces: ['endpoint', 'headers', 'sampleRate', 'trustHeader'],
    metrics: ['path', 'guard'],
    logs: ['level', 'format', 'stream', 'requests'],
};

/** Accepts true, false and an object, and reports typing mistakes. */
function section(name, value) {
    const options = value === undefined || value === true || value === false ? {} : value;
    if (options === null || typeof options !== 'object') throw new TypeError(`observe(): '${name}' must be an object, true or false`);
    for (const key of Object.keys(options)) {
        if (!OPTIONS[name].includes(key)) throw new TypeError(`observe(): unknown option '${name === 'observe' ? '' : `${name}.`}${key}', expected ${OPTIONS[name].join(', ')}`);
    }
    return options;
}

/** Reads "a=1,b=2", the form of lists in OpenTelemetry variables. */
function readPairs(text) {
    const pairs = {};
    for (const item of (text || '').split(',')) {
        const mark = item.indexOf('=');
        if (mark < 1) continue;
        const value = item.slice(mark + 1).trim();
        try {
            pairs[item.slice(0, mark).trim()] = decodeURIComponent(value);
        } catch {
            pairs[item.slice(0, mark).trim()] = value;
        }
    }
    return pairs;
}

function readUrl(endpoint, isComplete) {
    let url;
    try {
        url = new URL(endpoint);
    } catch (err) {
        throw new TypeError(`observe(): '${endpoint}' is not a URL. Use one such as http://localhost:4318`, { cause: err });
    }
    if (!['http:', 'https:'].includes(url.protocol)) throw new TypeError(`observe(): the collector needs an http or https URL, received '${endpoint}'`);
    if (!isComplete && !/\/v1\/traces\/?$/.test(url.pathname)) url.pathname = `${url.pathname.replace(/\/+$/, '')}/v1/traces`;
    return url.href;
}

/** Combines the options with the environment variables that every OpenTelemetry tool uses. Options win. */
function readSettings(options = {}, env = process.env) {
    section('observe', options);
    const traces = section('traces', options.traces);
    const metrics = section('metrics', options.metrics);
    const logs = section('logs', options.logs);
    if (options.skip !== undefined && typeof options.skip !== 'function') throw new TypeError("observe(): 'skip' must be a function");

    const { sampleRate = 1, trustHeader = true } = traces;
    if (typeof sampleRate !== 'number' || !(sampleRate >= 0 && sampleRate <= 1)) throw new TypeError("observe(): 'traces.sampleRate' must be a number from 0 to 1");
    const { stream = process.stdout, level = 'info', requests = true } = logs;
    const { format = stream.isTTY ? 'text' : 'json' } = logs;
    if (!Object.keys(LEVELS).includes(level)) throw new TypeError(`observe(): unknown log level '${level}', expected ${Object.keys(LEVELS).join(', ')}`);
    if (!['json', 'text'].includes(format)) throw new TypeError(`observe(): unknown log format '${format}', expected json or text`);

    let url = null;
    if (options.traces !== false) {
        if (traces.endpoint) url = readUrl(traces.endpoint, false);
        else if (env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT) url = readUrl(env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT, true);
        else if (env.OTEL_EXPORTER_OTLP_ENDPOINT) url = readUrl(env.OTEL_EXPORTER_OTLP_ENDPOINT, false);
    }
    const resource = readPairs(env.OTEL_RESOURCE_ATTRIBUTES);
    const service = options.service || env.OTEL_SERVICE_NAME || resource['service.name'] || 'unknown_service:node';
    return {
        service,
        resource: { ...resource, 'service.name': service },
        skip: options.skip,
        traces: {
            enabled: options.traces !== false,
            url,
            headers: { ...readPairs(env.OTEL_EXPORTER_OTLP_HEADERS), ...readPairs(env.OTEL_EXPORTER_OTLP_TRACES_HEADERS), ...traces.headers },
            sampleRate,
            trustHeader,
        },
        metrics: options.metrics ? { path: metrics.path || '/metrics', guard: metrics.guard } : null,
        logs: { enabled: options.logs !== false, level: options.logs === false ? 'silent' : level, format, stream, requests: requests && options.logs !== false, service },
    };
}

module.exports = readSettings;
