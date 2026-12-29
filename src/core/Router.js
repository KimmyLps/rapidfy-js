'use strict';

const { compilePath, joinPaths } = require('./path-pattern');
const { compileSchema, createSchemaValidator } = require('./route-schema');
const { assertTimeout } = require('./cancellation');
const createSocketLayers = require('../websocket/route');

const METHODS = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS'];

// Bumped whenever any router changes, so that applications know when to recompile their routes.
const changes = { count: 0 };

const isPath = (value) => typeof value === 'string' || value instanceof RegExp;
const isOptions = (value) => value !== null && typeof value === 'object' && !Array.isArray(value) && !(value instanceof RouterClass);

function assertHandlers(handlers, where) {
    const flat = handlers.flat(Infinity);
    if (flat.length === 0) throw new TypeError(`${where} needs at least one handler function`);
    for (const handler of flat) {
        if (typeof handler !== 'function') {
            throw new TypeError(`${where} expects handler functions but received ${handler === null ? 'null' : typeof handler}`);
        }
    }
    return flat;
}

class RouterClass {
    /**
     * Create a new Router instance.
     * @param {object} [options] - Router options.
     * @param {string} [options.prefix] - A path prefix for all routes in this router.
     * @param {string[]} [options.tags] - Default API documentation tags for its routes.
     */
    constructor(options = {}) {
        this.prefix = options.prefix || null;
        this.tags = options.tags || null;
        this.stack = [];
    }

    _push(entry) {
        this.stack.push(entry);
        changes.count++;
        return this;
    }

    _addRoute(method, path, args) {
        if (!isPath(path)) throw new TypeError(`Route path must be a string or RegExp, received ${typeof path}`);
        const where = `${method} ${path}`;
        const handlers = [...args];
        const options = isOptions(handlers[0]) ? handlers.shift() : {};
        assertTimeout(options.timeout, where);
        const schema = options.schema ? compileSchema(options.schema, where) : null;
        const functions = assertHandlers(handlers, where);
        if (schema) functions.unshift(createSchemaValidator(schema));
        return this._push({ type: 'route', method, path, handlers: functions, options });
    }

    /** Register a handler for every HTTP method. */
    all(path, ...handlers) { return this._addRoute('ALL', path, handlers); }

    /**
     * Registers a WebSocket route. Middleware of the application, the router and the route runs first
     * and can refuse the connection like any other request.
     * @example app.ws('/chat/:room', requireLogin, (socket, req) => { socket.onMessage((text) => ...); });
     * @param {string|RegExp} path
     * @param {...*} args - [options], middleware, and the handler (socket, req) as the last one. Options:
     *   { schema, origin, protocols, json, maxPayload, maxBuffer, heartbeat }
     */
    ws(path, ...args) {
        if (!isPath(path)) throw new TypeError(`Route path must be a string or RegExp, received ${typeof path}`);
        const where = `WebSocket ${path}`;
        const rest = [...args];
        const options = isOptions(rest[0]) ? rest.shift() : {};
        const functions = assertHandlers(rest, where);
        const { first, last } = createSocketLayers(where, options, functions.pop());
        const checks = options.schema ? [createSchemaValidator(compileSchema(options.schema, where))] : [];
        return this._push({ type: 'route', method: 'WS', path, handlers: [first, ...checks, ...functions, last], options });
    }

    /**
     * Mounts middleware or routers. Middleware runs before every route of this router,
     * whatever the order they were registered in.
     *
     * use(middleware) | use([a, b]) | use(router)
     * use('/path', middleware) | use('/path', guard, router)
     */
    use(path, ...rest) {
        const hasPath = isPath(path);
        const mountPath = hasPath ? path : '/';
        const items = (hasPath ? rest : [path, ...rest]).flat(Infinity);
        if (items.length === 0) throw new TypeError('use() needs a middleware function or a router');

        const guards = [];
        for (const item of items) {
            if (item instanceof RouterClass) {
                if (mountPath instanceof RegExp) throw new TypeError('A router cannot be mounted on a RegExp path');
                // Functions given in front of a router guard that router only.
                this._push({ type: 'router', path: mountPath, router: item, guards: [...guards] });
            } else {
                guards.push(...assertHandlers([item], 'use()'));
            }
        }
        if (!items.some((item) => item instanceof RouterClass)) {
            this._push({ type: 'middleware', path: mountPath, handlers: guards });
        }
        return this;
    }

    /**
     * Groups routes under a shared prefix and middleware.
     * @example app.group('/admin', requireAdmin, (admin) => { admin.get('/stats', handler); });
     */
    group(prefix, ...args) {
        const define = args.pop();
        if (typeof define !== 'function') throw new TypeError('group() needs a callback as its last argument');
        const router = new RouterClass();
        define(router);
        return this.use(prefix, ...args, router);
    }

    /** Chain several methods on one path: router.route('/users').get(list).post(create) */
    route(path) {
        const chain = {};
        for (const method of [...METHODS, 'ALL']) {
            chain[method.toLowerCase()] = (...handlers) => {
                this._addRoute(method, path, handlers);
                return chain;
            };
        }
        return chain;
    }
}

for (const method of METHODS) {
    RouterClass.prototype[method.toLowerCase()] = function addRoute(path, ...handlers) {
        return this._addRoute(method, path, handlers);
    };
}

/** One function in a request's pipeline. Functions with four parameters handle errors. */
function createLayer(fn, pattern = null) {
    return { fn, pattern, isError: fn.length === 4 };
}

function createLayers(handlers, prefix, path) {
    const full = path instanceof RegExp ? path : joinPaths(prefix, path);
    const pattern = full === '/' ? null : compilePath(full, true);
    return handlers.map((fn) => createLayer(fn, pattern));
}

/**
 * Flattens a router and everything mounted on it into a list of routes, each with its full pipeline.
 */
function flattenRoutes(router, prefix = '/', inherited = { before: [], after: [], tags: null }, seen = []) {
    if (seen.includes(router)) throw new Error('A router cannot be mounted on itself');

    const own = [];
    for (const entry of router.stack) {
        if (entry.type === 'middleware') own.push(...createLayers(entry.handlers, prefix, entry.path));
    }
    const before = [...inherited.before, ...own.filter((layer) => !layer.isError)];
    // The error handlers closest to the route get the first chance.
    const after = [...own.filter((layer) => layer.isError), ...inherited.after];
    const tags = router.tags || inherited.tags;

    const routes = [];
    for (const entry of router.stack) {
        if (entry.type === 'route') {
            const path = entry.path instanceof RegExp ? entry.path : joinPaths(prefix, entry.path);
            routes.push({
                method: entry.method,
                path,
                pattern: compilePath(path),
                layers: [...before, ...entry.handlers.map((fn) => createLayer(fn)), ...after],
                options: tags && !entry.options.tags ? { ...entry.options, tags } : entry.options,
            });
        } else if (entry.type === 'router') {
            const nested = joinPaths(prefix, entry.path, entry.router.prefix);
            const guards = entry.guards.map((fn) => createLayer(fn));
            routes.push(...flattenRoutes(entry.router, nested, {
                before: [...before, ...guards.filter((layer) => !layer.isError)],
                after: [...guards.filter((layer) => layer.isError), ...after],
                tags,
            }, [...seen, router]));
        }
    }
    return routes;
}

/**
 * Factory function for creating new Router instances.
 * @param {object} [options] - Router options (e.g., { prefix: '/api/v1' }).
 */
function createRouter(options = {}) {
    return new RouterClass(options);
}

module.exports = { Router: createRouter, RouterClass, METHODS, changes, createLayers, flattenRoutes };
