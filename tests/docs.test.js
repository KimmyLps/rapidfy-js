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
    expect((await request('/internal/api/swagger-ui-bundle.js?key=1')).status).toBe(200);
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

test('a confirmed field documents the confirmation it needs', () => {
    const { properties, required } = rulesToSchema({ 'user.password': 'required|string|min:8|confirmed', pin: 'confirmed' });
    const password = { type: 'string', minLength: 8 };
    expect(properties.user).toEqual({ type: 'object', properties: { password, password_confirmation: password }, required: ['password', 'password_confirmation'] });
    expect([Object.keys(properties).sort(), required]).toEqual([['pin', 'pin_confirmation', 'user'], undefined]);
    const own = rulesToSchema({ pin_confirmation: 'required|string|size:4', pin: 'required|confirmed' });
    expect(own.properties.pin_confirmation).toEqual({ type: 'string', minLength: 4, maxLength: 4 });
    expect(own.required.sort()).toEqual(['pin', 'pin_confirmation']);
});
