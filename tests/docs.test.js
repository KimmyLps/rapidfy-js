'use strict';

const path = require('path');
const rapidfyJs = require('..');
const { readAnnotations } = require('../src/docs/annotations');
const { rulesToSchema } = require('../src/docs/openapi');
const { start, stopAll } = require('./helpers');

afterEach(stopAll);
const ok = (req, res) => res.json(null);

test('routes become an OpenAPI document', async () => {
    const app = rapidfyJs({ logErrors: false });
    const router = rapidfyJs.Router({ prefix: '/v1', tags: ['Orders'] });
    router.post('/orders/:id(\\d+)', {
        summary: 'Change an order',
        schema: {
            params: { id: 'required|integer' },
            query: { notify: 'boolean' },
            body: { 'items.*.sku': 'required|string|size:8', 'items.*.qty': 'integer|between:1,9', note: 'nullable|string', kind: 'in:a,b' },
        },
        responses: { 201: { description: 'Changed', schema: { id: 'required|integer' } } },
    }, ok);
    router.post('/photo', { schema: { body: { photo: 'required|file|mimes:image/png|max:2mb' } } }, ok);
    router.get('/hidden', { hidden: true }, ok);
    app.use(router);
    app.docs({ info: { title: '<Shop>' }, apis: [path.join(__dirname, 'fixtures/**/*.js')], definition: { servers: [{ url: 'https://api.example.com/v1' }] } });
    const { json, fetch: request } = await start(app);

    const { body: spec } = await json('/openapi.json');
    expect(spec.openapi).toBe('3.1.0');
    expect(Object.keys(spec.paths).sort()).toEqual(['/pets', '/v1/orders/{id}', '/v1/photo']);
    const operation = spec.paths['/v1/orders/{id}'].post;
    expect(operation.tags).toEqual(['Orders']);
    expect(operation.parameters).toEqual([
        { name: 'id', in: 'path', required: true, schema: { type: 'integer' } },
        { name: 'notify', in: 'query', schema: { type: 'boolean' } },
    ]);
    expect(operation.requestBody.content['application/json'].schema).toEqual({
        type: 'object',
        properties: {
            note: { type: ['string', 'null'] },
            kind: { type: 'string', enum: ['a', 'b'] },
            items: {
                type: 'array',
                items: {
                    type: 'object',
                    properties: { sku: { type: 'string', minLength: 8, maxLength: 8 }, qty: { type: 'integer', minimum: 1, maximum: 9 } },
                    required: ['sku'],
                },
            },
        },
    });
    expect(Object.keys(operation.responses)).toEqual(['201', '400']);
    expect(spec.paths['/v1/photo'].post.requestBody.content['multipart/form-data'].schema.properties.photo).toEqual({ type: 'string', format: 'binary', description: 'Accepts image/png, up to 2 MB' });
    expect(spec.components.schemas.Pet).toEqual({ type: 'object' });

    const redirect = await request('/docs');
    expect([redirect.status, redirect.headers.get('location')]).toEqual([302, 'docs/']);
    const page = await request('/docs/');
    expect(page.headers.get('content-security-policy')).toContain("connect-src 'self' https://api.example.com;");
    expect(await page.text()).not.toContain('<Shop>');
    expect((await request('/docs/app.js')).status).toBe(200);
    expect((await request('/docs/..%2Findex.js')).status).toBe(404);
});

test('the Swagger UI option and a guard', async () => {
    const app = rapidfyJs({ logErrors: false });
    app.docs({ path: '/internal/api', ui: 'swagger', guard: (req, res, next) => (req.query.key === '1' ? next() : res.sendStatus(401)) });
    const { fetch: request } = await start(app);
    expect((await request('/internal/api/')).status).toBe(401);
    expect((await request('/openapi.json')).status).toBe(401);
    expect(await (await request('/internal/api/?key=1')).text()).toContain('data-spec="../../openapi.json"');
    expect((await request('/internal/api/swagger-ui.js?key=1')).status).toBe(200);
});

test('Swagger UI reaches every client, also one without Brotli', async () => {
    const app = rapidfyJs({ logErrors: false });
    app.use(rapidfyJs.compress());
    app.docs({ ui: 'swagger' });
    const { fetch: request } = await start(app);
    const get = (file, encoding, headers) => request(`/docs/${file}`, { headers: { 'accept-encoding': encoding, ...headers } });

    const page = await (await request('/docs/')).text();
    const files = [...page.matchAll(/(?:href|src)="([\w-]+\.\w+)"/g)].map((match) => match[1]);
    expect(files).toEqual(expect.arrayContaining(['swagger-ui.js', 'swagger-ui.css', 'swagger-ui-initializer.js']));
    for (const file of files) expect([file, (await get(file, 'br')).status]).toEqual([file, 200]);

    for (const [file, type] of [['swagger-ui.js', 'text/javascript; charset=utf-8'], ['swagger-ui.css', 'text/css; charset=utf-8']]) {
        const texts = [];
        for (const encoding of ['gzip, deflate, br', 'gzip', 'identity', 'br;q=0']) {
            const response = await get(file, encoding);
            const sent = { 'gzip, deflate, br': 'br', gzip: 'gzip' }[encoding] || null;
            expect([response.status, response.headers.get('content-encoding'), response.headers.get('content-type')]).toEqual([200, sent, type]);
            expect([response.headers.get('vary'), response.headers.get('cache-control')]).toEqual(['Accept-Encoding', 'public, max-age=3600']);
            texts.push(await response.text());
            expect((await get(file, encoding, { 'if-none-match': response.headers.get('etag') })).status).toBe(304);
        }
        expect(new Set(texts).size).toBe(1);
        expect(texts[0].length).toBeGreaterThan(100000);
    }
    expect((await request('/docs/swagger-ui.js.br')).status).toBe(404);
});

test('broken annotations name the file', () => {
    expect(() => readAnnotations([path.join(__dirname, 'fixtures/broken.yaml')])).toThrow('broken.yaml');
});

test('every file the page and its stylesheet name is served', async () => {
    const app = rapidfyJs({ logErrors: false });
    app.docs({ info: { title: 'Shop' } });
    const { fetch: request } = await start(app);

    const page = await (await request('/docs/')).text();
    const css = await (await request('/docs/style.css')).text();
    const files = [
        ...[...page.matchAll(/(?:href|src)="([\w-]+\.\w+)"/g)].map((match) => match[1]),
        ...[...css.matchAll(/url\(([^)]+)\)/g)].map((match) => match[1]),
    ];
    expect(files).toEqual(expect.arrayContaining(['app.js', 'style.css', 'icon.svg', 'anuphan-thai.woff2', 'jetbrains-mono.woff2']));
    for (const file of files) expect([file, (await request(`/docs/${file}`)).status]).toEqual([file, 200]);
    expect(page).not.toMatch(/ style=|<style/); // The content security policy blocks inline styles.
});

test('required_if is described, because the field is not always required', () => {
    const { properties, required } = rulesToSchema({ type: 'required|in:a,b,c', note: 'required_if:type,a,b|string' });
    expect([required, properties.note]).toEqual([['type'], { type: 'string', description: 'Required if type is a or b' }]);
});

test('a confirmed field documents the confirmation it needs', () => {
    const { properties, required } = rulesToSchema({ 'user.password': 'required|string|min:8|confirmed', pin: 'confirmed' });
    const password = { type: 'string', minLength: 8 };
    expect(properties.user).toEqual({ type: 'object', properties: { password, password_confirmation: password }, required: ['password', 'password_confirmation'] });
    expect([Object.keys(properties).sort(), required]).toEqual([['pin', 'pin_confirmation', 'user'], ['user']]);
    const own = rulesToSchema({ pin_confirmation: 'required|string|size:4', pin: 'required|confirmed' });
    expect(own.properties.pin_confirmation).toEqual({ type: 'string', minLength: 4, maxLength: 4 });
    expect(own.required.sort()).toEqual(['pin', 'pin_confirmation']);
});

test('integer:bits documents its limits, and a tighter rule wins in any order', () => {
    const { properties } = rulesToSchema({ id: 'integer:32', page: 'integer:32|min:1|max:50', size: 'max:50|min:1|integer:32' });
    expect(properties.id).toEqual({ type: 'integer', minimum: -2147483648, maximum: 2147483647 });
    expect(properties.page).toEqual({ type: 'integer', minimum: 1, maximum: 50 });
    expect(properties.size).toEqual(properties.page);
});

describe('routes behind a login', () => {
    const secret = 'a'.repeat(32);
    const auth = rapidfyJs.auth({ secret });

    async function read(define, options) {
        const app = rapidfyJs({ logErrors: false });
        define(app);
        app.docs(options);
        const { body } = await (await start(app)).json('/openapi.json');
        const locks = {};
        for (const [path, item] of Object.entries(body.paths)) {
            for (const [method, { security }] of Object.entries(item)) locks[`${method} ${path}`] = security;
        }
        return { locks, schemes: body.components.securitySchemes };
    }

    test('get a lock, wherever the login is added', async () => {
        const { locks, schemes } = await read((app) => {
            app.use('/admin', auth.requireLogin);
            app.get('/admin/users/:id', ok);
            app.get('/administration', ok);
            app.get('/me', auth.requireLogin, ok);
            app.delete('/users/:id', auth.requireRole('admin'), ok);
            app.group('/staff', auth.requireRole('admin', 'editor'), (staff) => { staff.get('/', ok); });
            const router = rapidfyJs.Router({ prefix: '/v1' });
            router.use('/orders', auth.requireLogin);
            router.get('/orders', ok).get('/products', ok);
            app.use(router);
            app.get('/feed', auth.optionalLogin, ok);
            app.get(/^\/x/, auth.requireLogin, ok);
        });
        const lock = [{ bearerAuth: [] }];
        expect(locks).toEqual({
            'get /admin/users/{id}': lock, 'get /administration': undefined, 'get /me': lock, 'delete /users/{id}': lock,
            'get /staff': lock, 'get /v1/orders': lock, 'get /v1/products': undefined, 'get /feed': undefined,
        });
        expect(schemes).toEqual({ bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } });
    });

    test('use the scheme that the application names', async () => {
        const guarded = (app) => app.get('/a', auth.requireLogin, ok);
        const key = { type: 'apiKey', in: 'header', name: 'X-Key' };
        const token = { type: 'http', scheme: 'Bearer' };
        expect(await read(guarded, { securitySchemes: { key, token } })).toEqual({ locks: { 'get /a': [{ token: [] }] }, schemes: { key, token } });
        expect((await read(guarded, { definition: { components: { securitySchemes: { token } } } })).locks).toEqual({ 'get /a': [{ token: [] }] });
        const others = await read(guarded, { securitySchemes: { key } });
        expect([others.locks['get /a'], Object.keys(others.schemes)]).toEqual([[{ bearerAuth: [] }], ['key', 'bearerAuth']]);

        const cookie = { type: 'apiKey', in: 'cookie', name: 'token' };
        const byCookie = rapidfyJs.auth({ secret, getToken: (req) => req.cookies.token });
        expect((await read((app) => app.get('/a', byCookie.requireRole('admin'), ok), { securitySchemes: { cookie } })).locks).toEqual({ 'get /a': [{ cookie: [] }] });
    });

    test('keep what was written by hand', async () => {
        const securitySchemes = { key: { type: 'apiKey', in: 'header', name: 'X-Key' } };
        const byHand = await read((app) => {
            app.get('/a', { security: [{ key: [] }] }, auth.requireLogin, ok);
            app.get('/b', { security: [] }, auth.requireLogin, ok);
            app.get('/c', auth.requireLogin, ok);
        }, { securitySchemes, definition: { paths: { '/c': { get: { security: [{ key: [] }] } } } } });
        expect(byHand).toEqual({ locks: { 'get /a': [{ key: [] }], 'get /b': [], 'get /c': [{ key: [] }] }, schemes: securitySchemes });
        // The document already puts a lock on every route.
        const everywhere = await read((app) => app.get('/a', auth.requireLogin, ok), { securitySchemes, security: [{ key: [] }] });
        expect(everywhere).toEqual({ locks: { 'get /a': undefined }, schemes: securitySchemes });
    });
});
