'use strict';

const { resolveStatus } = require('../core/ErrorHandler');
const context = require('./context');
const { Span, readParent, errorType } = require('./Span');
const TraceExporter = require('./TraceExporter');
const Metrics = require('./Metrics');
const RequestMetrics = require('./request-metrics');
const { Log } = require('./Log');
const addProcessMetrics = require('./process-metrics');
const traceFetch = require('./fetch');
const readSettings = require('./settings');
const { version } = require('../../package.json');

const METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'CONNECT', 'OPTIONS', 'TRACE', 'PATCH', 'QUERY']);
const DATABASE_BUCKETS = [0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];

/** Follows one request from its arrival to the end of the answer. */
class Observation {
    constructor(observer, req, res) {
        const { settings } = observer;
        const remote = settings.traces.trustHeader ? readParent(req.headers) : undefined;
        this.observer = observer;
        this.req = req;
        this.res = res;
        this.method = METHODS.has(req.method) ? req.method : '_OTHER';
        this.scheme = req.protocol;
        this.ip = req.ip; // The address is gone once the connection closes.
        this.isSkipped = this._isSkipped(settings.skip);
        this.error = undefined;
        this.isErrorLogged = false;
        this.span = observer.startSpan(this.method, { remote, kind: 'server', isSkipped: this.isSkipped });
        this._log = undefined;
        observer.running++;
        this.group = observer.requests.begin(this.method, this.scheme);
        res.once('close', () => this._end());
    }

    _isSkipped(skip) {
        try {
            return Boolean(skip && skip(this.req));
        } catch (err) {
            // Runs before the error handling of the request, so it must not throw.
            this.observer.log.error("The 'skip' option of observe() failed", { err });
            return false;
        }
    }

    get log() {
        if (!this._log) this._log = this.observer.createLog(this.req);
        return this._log;
    }

    /** Runs a handler as part of this request, also when it is called from an event that knows nothing of it. */
    run(fn) {
        const active = context.current();
        return active && active.root === this.span ? fn() : context.run(this.span, fn);
    }

    /** Logs an error that the framework reports. @returns {boolean} false when logging is off. */
    logError(err, message = `${this.req.method} ${this.req.pathname} failed`) {
        if (!this.observer.settings.logs.enabled) return false;
        this.isErrorLogged = true;
        this.log.error(message, { err });
        return true;
    }

    _end() {
        const { observer } = this;
        this._report();
        observer.running--;
        if (observer.running === 0 && observer.onIdle) observer.onIdle();
    }

    _report() {
        const { observer, req, res, span } = this;
        const { route } = req;
        const path = route ? String(route.path) : undefined;
        // 101: the connection is a WebSocket now.
        const isAborted = !res.writableFinished && res.statusCode !== 101;
        const status = isAborted && !res.headersSent ? undefined : res.statusCode;
        // A visitor who does not wait for a 404 is no failure of the server.
        const isFailed = status >= 500 || (isAborted && this.error !== undefined && resolveStatus(this.error) >= 500);
        let type;
        if (isFailed) type = this.error !== undefined ? errorType(this.error) : String(status);
        else if (isAborted) type = 'aborted'; // The client left.

        if (span.recording) this._describe(path, status, isFailed, type);
        const seconds = span.end();
        span.request = { id: req.id }; // Steps that wait for the export must not keep the whole request in memory.
        observer.requests.end(this.group, seconds, path, status, type);
        if (this.isSkipped || !observer.settings.logs.requests) return;

        const isUnlogged = isFailed && this.error !== undefined && !this.isErrorLogged && req.settings.logErrors !== false;
        const level = isFailed ? 'error' : status >= 400 ? 'warn' : 'info';
        this.log[level](`${req.method} ${req.pathname} ${status === undefined ? 'aborted' : status}`, {
            method: req.method,
            path: req.pathname, // Without the query, which can contain keys and personal data.
            route: path,
            status,
            duration_ms: Number((seconds * 1000).toFixed(3)),
            ip: this.ip,
            user_agent: req.headers['user-agent'],
            aborted: isAborted || undefined,
            err: isUnlogged ? this.error : undefined,
        });
    }

    /** Fills the span of a request that is exported. */
    _describe(path, status, isFailed, type) {
        const { req, span, method } = this;
        const verb = method === '_OTHER' ? 'HTTP' : method;
        span.name = path ? `${verb} ${path}` : verb;
        const host = splitHost(req.headers.host);
        span.set({
            'http.request.method': method,
            'http.request.method_original': method === req.method ? undefined : req.method,
            'http.route': path,
            'http.response.status_code': status,
            'url.path': req.pathname,
            'url.scheme': this.scheme,
            'client.address': this.ip,
            'server.address': host.name,
            'server.port': host.port,
            'network.protocol.version': req.httpVersion,
            'user_agent.original': req.headers['user-agent'],
        });
        if (isFailed) {
            if (this.error !== undefined) span.fail(this.error);
            else span.failure = `Status ${status}`;
        }
        span.set('error.type', type);
    }
}

function splitHost(host) {
    const match = /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/.exec(host || '');
    return match ? { name: match[1], port: match[2] && Number(match[2]) } : {};
}

const isPath = (url, path) => url.startsWith(path) && (url.length === path.length || url[path.length] === '?');

/** Traces, metrics and logs of one application. */
class Observer {
    constructor(app, options) {
        this.app = app;
        this.settings = readSettings(options);
        const { traces } = this.settings;
        this.running = 0;
        this.onIdle = null;
        this.isTracing = traces.enabled;
        this.isExporting = Boolean(traces.url);
        this.log = this.createLog();
        this.exporter = this.isExporting ? new TraceExporter({
            url: traces.url,
            headers: traces.headers,
            resource: {
                'telemetry.sdk.name': 'rapidfy-js', 'telemetry.sdk.language': 'nodejs', 'telemetry.sdk.version': version, 'process.pid': process.pid, ...this.settings.resource,
            },
            scope: { name: 'rapidfy-js', version },
            report: (message, err) => {
                if (this.settings.logs.enabled) this.log.warn(message, err ? { reason: err.message } : undefined);
                else console.error(`[RapidfyJS] ${message}`);
            },
        }) : null;

        this.metrics = new Metrics();
        this.requests = new RequestMetrics(this.metrics);
        this.clientDuration = this.metrics.histogram('http_client_request_duration_seconds', { help: 'Time until other services answered a fetch().' });
        this.databaseDuration = this.metrics.histogram('db_client_operation_duration_seconds', { help: 'Duration of database queries.', buckets: DATABASE_BUCKETS });
        addProcessMetrics(this.metrics, app);
    }

    startSpan(name, { parent, remote, kind, isSkipped = false }) {
        const origin = parent || remote;
        const sampled = !isSkipped && (origin ? origin.sampled : Math.random() < this.settings.traces.sampleRate);
        return new Span(name, { observer: this, parent, remote, kind, sampled });
    }

    /** @param {object} [req] - Without a request, the log uses the one that is running. */
    createLog(req) {
        return new Log(this.settings.logs, () => {
            const active = context.current();
            const root = req ? req._observation.span : active && active.observer === this && active.root;
            if (!root) return {};
            const span = active && active.root === root ? active : root;
            return { trace_id: span.traceId, span_id: span.spanId, request_id: req ? req.id : root.request && root.request.id };
        });
    }

    /** Called for every request. */
    begin(req, res) {
        const observation = new Observation(this, req, res);
        observation.span.request = req;
        req._observation = observation;
    }

    /** Finishes the log and the traces when the application closes. */
    async close() {
        if (this.running > 0) {
            // A connection that was just cut reports its end a moment after the server has closed.
            await new Promise((resolve) => {
                const timer = setTimeout(resolve, 200);
                this.onIdle = () => { clearTimeout(timer); resolve(); };
            });
            this.onIdle = null;
        }
        if (this.exporter) await this.exporter.close();
    }

    /** Runs a function as a step with a name. */
    trace(parent, name, attributes, fn) {
        const hasAttributes = typeof attributes !== 'function';
        const work = hasAttributes ? fn : attributes;
        if (typeof name !== 'string' || !name) throw new TypeError('trace() needs a name');
        if (typeof work !== 'function') throw new TypeError('trace() needs a function');
        const span = this.startSpan(name, { parent });
        if (hasAttributes && attributes) span.set(attributes);
        const fail = (err) => {
            span.fail(err);
            span.end();
            throw err;
        };
        let result;
        try {
            result = context.run(span, () => work(span));
        } catch (err) {
            return fail(err);
        }
        if (result && typeof result.then === 'function') {
            return result.then((value) => {
                span.end();
                return value;
            }, fail);
        }
        span.end();
        return result;
    }

    /** The span to continue: the active one if it belongs to this application (and to this request). */
    activeSpan(root) {
        const active = context.current();
        if (root) return active && active.root === root ? active : root;
        return active && active.observer === this ? active : undefined;
    }
}

/** Turns on traces, metrics and logs for an application. */
function observe(app, options) {
    const observer = new Observer(app, options);
    app.extend({
        app: {
            log: observer.log,
            metrics: observer.metrics,
            trace: (...args) => observer.trace(observer.activeSpan(), ...args),
        },
        request: {
            // The setter keeps middleware such as pino-http working, which assigns a log of its own.
            get log() { return this._observation.log; },
            set log(value) { Object.defineProperty(this, 'log', { value, writable: true, configurable: true, enumerable: true }); },
            get traceId() { return this._observation.span.traceId; },
            trace(...args) { return observer.trace(observer.activeSpan(this._observation.span), ...args); },
        },
    });
    context.isObserving = true;
    if (observer.isTracing) traceFetch();
    app.onClose(() => observer.close());

    const { metrics, skip } = observer.settings;
    if (metrics) {
        const guards = [].concat(metrics.guard || []);
        app.get(metrics.path, { hidden: true }, ...guards, async (req, res) => {
            res.set('Cache-Control', 'no-store').type('text/plain; version=0.0.4; charset=utf-8').send(await observer.metrics.text());
        });
        // Prometheus asks every few seconds, which would bury the requests of the visitors.
        observer.settings.skip = (req) => isPath(req.url, metrics.path) || Boolean(skip && skip(req));
    }
    return observer;
}

module.exports = observe;
