'use strict';

const TARGETS = ['app', 'request', 'response'];
// Set anew for every request, so an addition with one of these names would be lost.
const PER_REQUEST = ['params', 'body', 'valid', 'files', 'route', 'pathname', 'mountDepth', 'rawBody', 'res', 'req', '_observation'];

/**
 * Installs a plugin on an application.
 * @param {import('./Application')} app
 * @param {Function|{ name?: string, requires?: string[], register: Function }} plugin
 * @param {object} options
 */
function installPlugin(app, plugin, options) {
    // An ES module that was loaded with require() has its plugin in "default".
    const definition = plugin && typeof plugin !== 'function' && !plugin.register && plugin.default ? plugin.default : plugin;
    const isFunction = typeof definition === 'function';
    const register = isFunction ? definition : definition && definition.register;
    if (typeof register !== 'function') {
        throw new TypeError('register() needs a plugin: a function (app, options), or an object with a register function');
    }
    // Function names are set by accident, so only an object names a plugin.
    const { name, requires = [] } = isFunction ? {} : definition;
    if (name !== undefined && (typeof name !== 'string' || !name)) throw new TypeError('The name of a plugin must be a text');
    const label = name ? `Plugin '${name}'` : 'The plugin';

    if (name && app.hasPlugin(name)) throw new Error(`${label} is already registered`);
    const missing = [].concat(requires).filter((item) => !app.hasPlugin(item));
    if (missing.length > 0) throw new Error(`${label} needs ${missing.map((item) => `'${item}'`).join(', ')}; register it first`);

    const result = isFunction ? register(app, options) : register.call(definition, app, options);
    if (result && typeof result.then === 'function' && result !== app) {
        result.then(undefined, () => {}); // The error below is the one to look at.
        throw new TypeError(`${label} is asynchronous. Its routes and middleware would be added in a random order, so put the slow part in app.onStart()`);
    }
    if (name) app._plugins.add(name);
}

/** Adds methods and getters to one application, and to its requests and responses. */
function extendApplication(app, additions) {
    const targets = { app, request: app._Request.prototype, response: app._Response.prototype };
    const pending = [];
    for (const [target, members] of Object.entries(additions || {})) {
        if (!TARGETS.includes(target)) throw new TypeError(`extend(): unknown target '${target}', expected ${TARGETS.join(', ')}`);
        for (const [name, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(members))) {
            const where = `extend(): ${target}.${name}`;
            if (name in targets[target] || (target !== 'app' && PER_REQUEST.includes(name))) throw new Error(`${where} already exists`);
            if (target !== 'app' && descriptor.value !== null && typeof descriptor.value === 'object') {
                throw new TypeError(`${where} would be shared by every visitor. Use a getter, or set it in middleware`);
            }
            pending.push([targets[target], name, descriptor]);
        }
    }
    // Nothing is added when one of the names is refused.
    for (const [target, name, descriptor] of pending) Object.defineProperty(target, name, { ...descriptor, configurable: true });
}

module.exports = { installPlugin, extendApplication };
