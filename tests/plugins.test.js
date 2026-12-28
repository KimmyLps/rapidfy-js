'use strict';

const rapidfyJs = require('..');
const { start, stopAll } = require('./helpers');

afterEach(stopAll);

const create = (options) => rapidfyJs({ logErrors: false, ...options });
const later = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

describe('register()', () => {
    test('a function gets the application and its options', async () => {
        const app = create();
        app.register((target, { path }) => { target.get(path, (req, res) => res.send('ok')); }, { path: '/health' });
        const server = await start(app);
        expect(await (await server.fetch('/health')).text()).toBe('ok');
    });

    test('an object can have a name and requirements', () => {
        const app = create();
        const sessions = { name: 'sessions', register() { this.used = true; } };
        const cart = { name: 'cart', requires: ['sessions'], register: () => {} };
        expect(() => app.register(cart)).toThrow("Plugin 'cart' needs 'sessions'; register it first");
        expect(app.register(sessions).register(cart).hasPlugin('cart')).toBe(true);
        expect(sessions.used).toBe(true);
        expect(() => app.register(sessions)).toThrow("Plugin 'sessions' is already registered");
        expect(create().hasPlugin('sessions')).toBe(false);
    });

    test('ES modules, returned applications, and plugins that fail', () => {
        const app = create();
        app.register({ default: { name: 'esm', register: (target) => target } });
        expect(app.hasPlugin('esm')).toBe(true);
        expect(() => app.register({ name: 'bad', register() { throw new Error('no key'); } })).toThrow('no key');
        expect(app.hasPlugin('bad')).toBe(false);
        for (const wrong of [undefined, null, {}, 'name']) expect(() => app.register(wrong)).toThrow('needs a plugin');
    });

    test('an asynchronous plugin is refused', () => {
        const app = create();
        expect(() => app.register({ name: 'slow', register: async () => { throw new Error('later'); } })).toThrow('app.onStart()');
    });
});

describe('extend()', () => {
    test('adds to the application, requests and responses of this application only', async () => {
        const app = create();
        app.extend({
            app: { greeting: 'hi' },
            request: { get language() { return this.get('accept-language') || 'en'; } },
            response: { ok(data) { return this.json({ ok: true, data }); } },
        });
        app.get('/', (req, res) => res.status(201).ok(`${app.greeting} ${req.language}`));
        const server = await start(app);
        expect((await server.json('/', { headers: { 'accept-language': 'th' } })).body).toEqual({ ok: true, data: 'hi th' });

        const other = create();
        other.get('/', (req, res) => res.json({ language: typeof req.language, ok: typeof res.ok }));
        expect((await (await start(other)).json('/')).body).toEqual({ language: 'undefined', ok: 'undefined' });
    });

    test('refuses names in use, shared objects and unknown targets, and then adds nothing', () => {
        const app = create();
        expect(() => app.extend({ app: { fresh: 1, listen() {} } })).toThrow('app.listen already exists');
        expect(app.fresh).toBeUndefined();
        expect(() => app.extend({ request: { cookies: 1 } })).toThrow('request.cookies already exists');
        expect(() => app.extend({ request: { body: 1 } })).toThrow('request.body already exists');
        expect(() => app.extend({ request: { cart: [] } })).toThrow('shared by every visitor');
        expect(() => app.extend({ router: {} })).toThrow("unknown target 'router'");
    });
});

describe('onStart()', () => {
    test('listen() waits for the hooks, in order', async () => {
        const app = create();
        const order = [];
        app.onStart(async () => { await later(30); order.push(1); });
        app.onStart(() => { order.push(2); });
        app.get('/', (req, res) => res.json(order));
        const server = app.listen(0, '127.0.0.1', () => order.push('listening'));
        expect(server.listening).toBe(false);
        await new Promise((resolve) => { server.once('listening', resolve); });
        expect(order).toEqual([1, 2, 'listening']);
        expect(() => app.onStart(() => {})).toThrow('too late');
        await app.close();
        const again = app.listen(0, '127.0.0.1');
        await new Promise((resolve) => { again.once('listening', resolve); });
        expect(order).toEqual([1, 2, 'listening', 1, 2]);
        await app.close();
    });

    test('a failure is an error of the server, which never listens', async () => {
        const app = create();
        let closed = false;
        app.onStart(() => { throw new Error('no database'); });
        app.onClose(() => { closed = true; });
        const server = app.listen(0);
        const err = await new Promise((resolve) => { server.once('error', resolve); });
        expect(err.message).toBe('no database');
        expect(server.listening).toBe(false);
        await expect(app.ready()).rejects.toThrow('no database');
        await app.close();
        expect(closed).toBe(true);
    });

    test('close() during the start waits for it, then never listens', async () => {
        const app = create();
        const order = [];
        app.onStart(async () => { await later(30); order.push('open'); });
        app.onClose(() => { order.push('close'); });
        const server = app.listen(0);
        await app.close();
        await later(10);
        expect(order).toEqual(['open', 'close']);
        expect(server.listening).toBe(false);
    });
});
