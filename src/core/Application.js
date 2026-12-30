'use strict';

const http = require('http');
const HttpError = require('./HttpError');
const handleError = require('./ErrorHandler');
const RouteTree = require('./RouteTree');
const { Request } = require('./Request');
const Response = require('./Response');
const { RouterClass, changes, createLayers, flattenRoutes } = require('./Router');
const { splitPath, readParams, matchPrefix } = require('./path-pattern');
const watchQueued = require('./queued-responses');
const { assertTimeout, cancel, isCancellation } = require('./cancellation');
const createDocs = require('../docs');
const observe = require('../observability');
const { createOpenApi, describeRoute } = require('../docs/openapi');
const { writeClient, typesFile } = require('../client');
const { SocketHub } = require('../websocket/SocketHub');
const { isWebSocketRequest, replayWithoutUpgrade } = require('../websocket/upgrade');
const { installPlugin, extendApplication } = require('./plugins');

const DEFAULTS = {
    /** Trust X-Forwarded-* headers: true, or the number of proxies in front of the server. */
    trustProxy: false,
    /** Secret for signed cookies. */
    cookieSecret: null,
    /** Send ETag headers and answer 304 for unchanged JSON and text responses. */
    etag: false,
    /** Language of validation messages: 'en' or 'th'. */
    locale: undefined,
    /** Milliseconds until a request without an answer gets 503; 0 means no limit. Routes can set their own. */
    timeout: 0,
    /** Print errors with status 500 and above to the console. */
    logErrors: true,
    /** Show an HTML error page with source code in browsers. Defaults to true when NODE_ENV=development. */
    devErrors: undefined,
};

/** The path of a request, with "." and ".." resolved the way browsers do. */
function readPathname(url) {
    if (url.startsWith('/')) {
        const end = url.search(/[?#]/);
        const pathname = end === -1 ? url : url.slice(0, end);
        if (!/\/(\.|%2e)/i.test(pathname)) return pathname;
    }
    if (url === '*') return '*'; // OPTIONS * asks about the server as a whole.
    try {
        return new URL(url.startsWith('/') ? `http://localhost${url}` : url).pathname;
    } catch (err) {
        throw new HttpError(400, 'Invalid request URL', { cause: err });
    }
}

class Application extends RouterClass {
    constructor(options = {}) {
        super();
        for (const name of Object.keys(options)) {
            if (!(name in DEFAULTS)) throw new TypeError(`Unknown application option '${name}'`);
        }
        assertTimeout(options.timeout, 'Application options');
        this.settings = { ...DEFAULTS, ...options };
        if (this.settings.devErrors === undefined) this.settings.devErrors = process.env.NODE_ENV === 'development';

        this.server = null;
        /** Shared state, e.g. app.locals.db = pool; available as req.app.locals. */
        this.locals = {};
        /** Open WebSocket connections: app.sockets.broadcast(room, data). */
        this.sockets = new SocketHub(this);
        this.handleRequest = this._handleRequest.bind(this);
        this.handleUpgrade = this._handleUpgrade.bind(this);

        this._notFound = null;
        this._errorHandler = null;
        this._closeHooks = [];
        this._startHooks = [];
        /** Background work: { start(), stop({ timeout }) }. Starts after the onStart hooks and stops before the onClose hooks. */
        this._workers = [];
        this._starting = null;
        this._closing = null;
        this._compiled = null;
        this._observer = null;
        this._plugins = new Set();
        this._getSpec = null;

        const { settings } = this;
        const app = this;
        // Subclasses per application keep the helpers on prototypes, so requests cost no extra set-up.
        this._Request = class extends Request {};
        this._Response = class extends Response {};
        Object.assign(this._Request.prototype, { app, settings });
        Object.assign(this._Response.prototype, { app, settings });
    }

    // ----------------------------------------------------
    // 1. Configuration
    // ----------------------------------------------------

    /** Handles requests that match no route: app.onNotFound((req, res) => ...) */
    onNotFound(handler) {
        if (typeof handler !== 'function') throw new TypeError('onNotFound() needs a function');
        this._notFound = handler;
        return this;
    }

    /** Handles every error that no error middleware dealt with: app.onError((err, req, res) => ...) */
    onError(handler) {
        if (typeof handler !== 'function') throw new TypeError('onError() needs a function');
        this._errorHandler = handler;
        return this;
    }

    /** Runs when the application closes, e.g. to disconnect a database. Last registered runs first. */
    onClose(hook) {
        this._closeHooks.unshift(hook);
        return this;
    }

    /**
     * Runs before the application accepts requests, e.g. to connect a database. listen() waits for it.
     * First registered runs first.
     */
    onStart(hook) {
        if (typeof hook !== 'function') throw new TypeError('onStart() needs a function');
        if (this._starting) throw new Error('onStart() is too late: the application has already started');
        this._startHooks.push(hook);
        return this;
    }

    /** Runs the onStart hooks once. listen() calls it; call it yourself when you use handleRequest without listen(). */
    ready() {
        if (!this._starting) {
            this._starting = (async () => {
                for (const hook of this._startHooks) await hook();
                for (const worker of this._workers) await worker.start();
            })();
        }
        return this._starting;
    }

    /**
     * Installs a plugin: a function (app, options), or { name, requires, register(app, options) }.
     * See docs/plugins.md in the repository.
     */
    register(plugin, options = {}) {
        installPlugin(this, plugin, options);
        return this;
    }

    hasPlugin(name) {
        return this._plugins.has(name);
    }

    /**
     * Adds methods and getters to this application, its requests or its responses.
     * @param {{ app?: object, request?: object, response?: object }} additions
     */
    extend(additions) {
        extendApplication(this, additions);
        return this;
    }

    /**
     * Serves interactive API documentation generated from the registered routes.
     * @param {object} [options] - See docs/api-documentation.md in the repository.
     */
    docs(options = {}) {
        createDocs(this, options);
        return this;
    }

    /**
     * Turns on traces, metrics and logs for every request.
     * @param {object} [options] - { service, traces, metrics, logs, skip }. See docs/observability.md in the repository.
     */
    observe(options = {}) {
        if (this._observer) throw new Error('observe() can only be called once');
        this._observer = observe(this, options);
        return this;
    }

    /**
     * Writes a client for web pages, with TypeScript types, each time the application starts. It does
     * nothing when NODE_ENV=production, where the files should already exist. See docs/typed-client.md in the repository.
     * @param {string} file - e.g. 'public/api.js'. The types go next to it, in 'public/api.d.ts'.
     */
    client(file) {
        typesFile(file); // Report a wrong name now, not when the application starts.
        return this.onStart(() => {
            if (process.env.NODE_ENV === 'production') return;
            writeClient(this._getSpec ? this._getSpec() : createOpenApi(this._compile().routes.map(describeRoute), {}), file);
        });
    }

    /** Every registered route with its full path. */
    routes() {
        return this._compile().routes.map(({ method, path, options }) => ({ method, path, options }));
    }

    // ----------------------------------------------------
    // 2. Server
    // ----------------------------------------------------

    /** Takes the same arguments as server.listen() and returns the http.Server. */
    listen(...args) {
        this._compile(); // Report routing mistakes at start-up, not on the first request.
        this.server = http.createServer(
            {
                IncomingMessage: this._Request,
                ServerResponse: this._Response,
                // Other upgrades, such as h2c, are optional for the client: they get a normal answer.
                shouldUpgradeCallback: (req) => server.listeners('upgrade')
                    .some((listener) => listener !== this.handleUpgrade || isWebSocketRequest(req)),
            },
            this.handleRequest,
        );
        const { server } = this;
        this._acceptUpgrades(this._compiled);
        this._closing = null;
        if (this._startHooks.length === 0 && this._workers.length === 0) return server.listen(...args);

        this.ready().then(() => {
            if (!this._closing) server.listen(...args);
        }).catch((err) => server.emit('error', err)); // Reported like a port that is already in use.
        return server;
    }

    /**
     * Stops accepting connections, lets running requests and jobs finish, closes WebSockets, then runs the onClose hooks.
     * @param {object} [options]
     * @param {number} [options.timeout=10000] - Milliseconds before open connections are cut.
     */
    close({ timeout = 10000 } = {}) {
        if (!this._closing) this._closing = this._shutDown(timeout);
        return this._closing;
    }

    async _shutDown(timeout) {
        const { server } = this;
        if (this._starting) {
            // Whatever is being opened must be there before the hooks below can close it.
            let timer;
            const expired = new Promise((resolve) => { timer = setTimeout(resolve, timeout); });
            await Promise.race([this._starting.catch(() => {}), expired]);
            clearTimeout(timer);
        }
        const socketsClosed = this.sockets._close(timeout);
        // Together with the requests, and before the hooks close the databases that jobs use.
        const workersStopped = Promise.allSettled(this._workers.map((worker) => worker.stop({ timeout })));
        if (server && server.listening) {
            await new Promise((resolve) => {
                const timer = setTimeout(() => server.closeAllConnections(), timeout);
                server.close(() => {
                    clearTimeout(timer);
                    resolve();
                });
                server.closeIdleConnections();
            });
        }
        await socketsClosed;
        const stopped = await workersStopped;
        this._starting = null; // listen() starts everything again.
        const failures = stopped.filter(({ status }) => status === 'rejected').map(({ reason }) => reason);
        for (const hook of this._closeHooks) {
            try {
                await hook();
            } catch (err) {
                failures.push(err);
            }
        }
        if (failures.length > 0) throw failures.length === 1 ? failures[0] : new AggregateError(failures, 'Shutdown hooks failed');
    }

    /** Closes the application on SIGTERM and SIGINT, then ends the process. */
    enableGracefulShutdown({ signals = ['SIGTERM', 'SIGINT'], timeout } = {}) {
        for (const signal of signals) {
            process.once(signal, () => {
                this.close({ timeout }).then(() => process.exit(0), (err) => {
                    console.error('[RapidfyJS] Shutdown failed:', err);
                    process.exit(1);
                });
            });
        }
        return this;
    }

    // ----------------------------------------------------
    // 3. Request Handling Pipeline
    // ----------------------------------------------------

    /** Builds the lookup structures again if any router changed since the last time. */
    _compile() {
        if (this._compiled && this._compiled.version === changes.count) return this._compiled;

        const version = changes.count;
        const layers = this.stack
            .filter((entry) => entry.type === 'middleware')
            .flatMap((entry) => createLayers(entry.handlers, '/', entry.path));
        const before = layers.filter((layer) => !layer.isError);
        const after = layers.filter((layer) => layer.isError);

        // Application middleware runs for unmatched requests too, so it is kept apart from the routes.
        const routerOnly = new RouterClass();
        routerOnly.stack = this.stack.filter((entry) => entry.type !== 'middleware');
        const routes = flattenRoutes(routerOnly);
        const tree = new RouteTree();
        for (const route of routes) {
            route.pipeline = [...before, ...route.layers, ...after];
            tree.add(route);
        }
        this._compiled = { version, before, after, routes, tree };
        this._acceptUpgrades(this._compiled);
        return this._compiled;
    }

    /** Without WebSocket routes the server keeps treating upgrade requests as normal ones. */
    _acceptUpgrades({ routes }) {
        const { server } = this;
        if (!server || !routes.some((route) => route.method === 'WS')) return;
        if (!server.listeners('upgrade').includes(this.handleUpgrade)) server.on('upgrade', this.handleUpgrade);
    }

    _handleUpgrade(req, socket, head) {
        // Socket.IO and similar libraries listen on the same server; their requests are left to them.
        const server = socket.server || this.server;
        const isShared = Boolean(server) && server.listeners('upgrade').some((listener) => listener !== this.handleUpgrade);
        if (!isWebSocketRequest(req)) {
            if (!isShared) replayWithoutUpgrade(req, socket, head, server);
            return;
        }
        if (isShared && !this._hasSocketRoute(req)) return;

        socket.on('error', () => socket.destroy()); // The HTTP server no longer listens for errors here.
        const { _handshakes: handshakes } = this.sockets;
        handshakes.add(socket);
        socket.once('close', () => handshakes.delete(socket));

        // A real response, so that middleware can refuse the connection the way it always does.
        const res = new this._Response(req);
        res.shouldKeepAlive = false;
        res.upgradeHead = head;
        res.assignSocket(socket);
        res.once('finish', () => {
            res.detachSocket(socket);
            socket.destroySoon();
            process.nextTick(() => res.emit('close'));
        });
        req.isWebSocket = true;
        this._handleRequest(req, res);
    }

    _hasSocketRoute(req) {
        try {
            return this._compile().tree.lookup(splitPath(readPathname(req.url))).some((route) => route.method === 'WS');
        } catch {
            return false;
        }
    }

    _handleRequest(req, res) {
        if (!(req instanceof this._Request)) {
            // The handler is running in a server that listen() did not create.
            Object.setPrototypeOf(req, this._Request.prototype);
            Object.setPrototypeOf(res, this._Response.prototype);
        }
        req.res = res;
        res.req = req;
        req.params = {};
        req.body = {};

        const compiled = this._compile();
        let pipeline;
        let segments = [];
        try {
            req.pathname = readPathname(req.url);
            segments = splitPath(req.pathname);
            pipeline = this._selectPipeline(compiled, req, segments);
        } catch (err) {
            req.pathname = req.pathname || '/';
            const fail = () => { throw err; };
            pipeline = [...compiled.before, { fn: fail }, ...compiled.after];
        }
        if (!res.socket && req.socket) watchQueued(req, res);
        if (this._observer) this._observer.begin(req, res);
        this._run(req, res, pipeline, segments);
    }

    _selectPipeline(compiled, req, segments) {
        const { before, after, tree } = compiled;
        const candidates = tree.lookup(segments);
        const method = req.isWebSocket ? 'WS' : req.method;

        let matches = candidates.filter((route) => route.method === method || (route.method === 'ALL' && !req.isWebSocket));
        if (method === 'HEAD' && !matches.some((route) => route.method === 'HEAD')) {
            matches = candidates.filter((route) => route.method === 'GET' || route.method === 'ALL');
        }

        if (matches.length === 1) {
            req.route = matches[0];
            if (matches[0].pattern.names.length > 0 || matches[0].pattern.regex) req.params = readParams(matches[0].pattern, segments);
            return matches[0].pipeline;
        }
        if (matches.length > 1) {
            // Handlers can hand over to the next matching route by calling next().
            [req.route] = matches;
            req.params = readParams(matches[0].pattern, segments);
            const routes = matches.flatMap((route) => [
                {
                    route,
                    fn: (request, res, next) => {
                        request.route = route;
                        request.params = readParams(route.pattern, segments);
                        next();
                    },
                },
                ...route.layers.map((layer) => ({ ...layer, route })),
            ]);
            return [...before, ...routes, ...after];
        }
        return [...before, { fn: this._createFallback(candidates) }, ...after];
    }

    /** Answers requests without a matching route: OPTIONS, 405 or 404. */
    _createFallback(candidates) {
        return (req, res, next) => {
            const allowed = new Set(candidates.map((route) => route.method));
            const hasSocket = allowed.delete('WS');
            if (allowed.size > 0 && !req.isWebSocket) {
                if (allowed.has('GET')) allowed.add('HEAD');
                allowed.add('OPTIONS');
                res.setHeader('Allow', [...allowed].join(', '));
                if (req.method === 'OPTIONS') {
                    res.status(204).end();
                    return undefined;
                }
                throw new HttpError(405, `Method Not Allowed: ${req.method} ${req.pathname}`);
            }
            if (hasSocket) throw new HttpError(426, 'This address only accepts WebSocket connections', { headers: { Upgrade: 'websocket', Connection: 'Upgrade' } });
            if (this._notFound) return this._notFound(req, res, next);
            throw new HttpError(404, `Not Found: ${req.method} ${req.url}`);
        };
    }

    _run(req, res, pipeline, segments) {
        const app = this;
        const { settings } = this;
        const observation = req._observation;
        const call = observation ? (fn) => observation.run(fn) : (fn) => fn();
        const startedAt = performance.now();
        let route = null;
        let timer;
        let position = 0; // The layer that is running.
        let turn = 0; // Goes up at the time limit: what was running before then has no say in the answer any more.
        let isAnswering = false;

        /** Applies the time limit of a route, counted from the start of the request. */
        function limitTime(options = {}) {
            const limit = options.timeout === undefined ? settings.timeout : options.timeout;
            if (!limit && !timer) return;
            if (!timer) res.once('close', () => clearTimeout(timer));
            clearTimeout(timer);
            if (limit) timer = setTimeout(timeOut, Math.max(limit - (performance.now() - startedAt), 0));
        }

        function timeOut() {
            if (res.headersSent || res.writableEnded || res.destroyed) return; // The answer is on its way.
            turn++;
            const err = new HttpError(503, 'The server took too long to answer', { expose: true });
            if (observation && observation.error === undefined) observation.error = err;
            cancel(req, err);
            start(position + 1, true, err);
        }

        /** Errors that change nothing: of work that was cancelled, or that went on after the time limit. */
        function isIgnored(err, ownTurn) {
            if (ownTurn === turn) return turn === 0 && isCancellation(req, err);
            const isLateAnswer = err && err.code === 'ERR_HTTP_HEADERS_SENT';
            if (!isLateAnswer && !isCancellation(req, err)) handleError.logError(req, err, settings);
            return true;
        }

        async function finish(err) {
            if (observation && observation.error === undefined) observation.error = err;
            if (app._errorHandler && !isAnswering && !res.headersSent && !res.writableEnded) {
                isAnswering = true; // If it exceeds the time limit itself, it does not get a second chance.
                try {
                    await call(() => app._errorHandler(err, req, res));
                    return;
                } catch (nested) {
                    handleError(req, res, nested, settings);
                    return;
                }
            }
            handleError(req, res, err, settings);
        }

        /** Runs the pipeline from `index`; `failed` tells an error handler apart from a normal one. */
        async function run(ownTurn, index, failed, error) {
            for (let i = index; i < pipeline.length; i++) {
                if (ownTurn !== turn) return undefined;
                position = i;
                const layer = pipeline[i];
                if (Boolean(layer.isError) !== failed) continue;
                if (res.writableEnded && !failed) return undefined;

                if (layer.route && layer.route !== route) {
                    route = layer.route;
                    limitTime(route.options);
                }
                req.mountDepth = 0;
                if (layer.pattern) {
                    const depth = matchPrefix(layer.pattern, segments);
                    if (depth === -1) continue;
                    req.mountDepth = depth;
                }

                let called = false;
                const next = (err) => {
                    if (called) return undefined;
                    called = true;
                    if (err === 'route') {
                        let target = i + 1;
                        while (target < pipeline.length && pipeline[target].route && pipeline[target].route === layer.route) target++;
                        // Without a further match the remaining layers can only be error handlers.
                        return run(ownTurn, layer.route ? target : pipeline.length, false);
                    }
                    if (err && isIgnored(err, ownTurn)) return undefined;
                    if (err && observation && observation.error === undefined) observation.error = err;
                    return err ? run(ownTurn, i + 1, true, err) : run(ownTurn, i + 1, false);
                };

                try {
                    await call(() => (failed ? layer.fn(error, req, res, next) : layer.fn(req, res, next)));
                } catch (err) {
                    if (called) {
                        if (isIgnored(err, ownTurn)) return undefined;
                        // The rest of the pipeline is already running, so only a final answer is possible.
                        await finish(err);
                        return undefined;
                    }
                    return next(err || new Error('A handler failed without giving a reason'));
                }
                return undefined;
            }

            if (ownTurn !== turn) return undefined;
            if (failed) return finish(error);
            if (!res.headersSent && !res.writableEnded) {
                return finish(new HttpError(404, `Not Found: ${req.method} ${req.url}`));
            }
            return undefined;
        }

        function start(...args) {
            run(turn, ...args).catch((err) => handleError(req, res, err, settings));
        }

        limitTime(req.route && req.route.options);
        start(0, false);
    }
}

module.exports = Application;
