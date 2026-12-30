'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const rapidfyJs = require('..');
const createApp = require('./fixtures/client-app');
const { createClientFiles } = require('../src/client');
const { start, stopAll } = require('./helpers');

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'rapidfy-client-'));
afterEach(stopAll);
afterAll(() => fs.rmSync(folder, { recursive: true, force: true }));

/** Jest cannot import ES modules without a flag. */
const load = (code) => new Function(`${code.replace(/^export /gm, '')}\nreturn { createClient, ApiError };`)();
const fixture = (name) => fs.readFileSync(path.join(__dirname, 'types/client', name), 'utf8').replace(/\r\n/g, '\n');

async function connect(options) {
    const { base, json } = await start(createApp());
    const { body: spec } = await json('/openapi.json');
    const files = createClientFiles(spec);
    const { createClient, ApiError } = load(files.code);
    return { files, base, ApiError, api: createClient({ baseUrl: `${base}/`, ...options }) };
}

test('the client that the type tests use is up to date', async () => {
    const { files } = await connect();
    // After a change on purpose: node tests/fixtures/client-app.js
    expect(files).toEqual({ code: fixture('api.js'), types: fixture('api.d.ts') });
});

test('sends parameters, queries and JSON, and returns the data', async () => {
    let calls = 0;
    const { api } = await connect({ headers: async () => ({ 'x-token': `t${++calls}` }) });
    expect((await api.get('/orders', { query: { status: 'open', page: 2, tags: ['a', 'b'] } })).valid).toEqual({ status: 'open', page: 2, tags: ['a', 'b'] });
    expect((await api.get('/orders')).valid).toEqual({});
    const body = { customer: { email: 'a@b.co' }, items: [{ sku: 'กา' }] };
    expect(await api.post('/orders', { body })).toEqual({ id: 7, valid: body });
    expect(await api.delete('/orders/:id', { params: { id: 3 } })).toBeUndefined();
    const name = 'a/b ?&:x';
    expect(await api.get('/files/:name', { params: { name } })).toMatchObject({ params: { name }, token: 't5' });
    expect((await api.get('/files/:name', { params: { name: 1 }, headers: { 'X-Token': 'own' } })).token).toBe('own');
    expect((await api.get('/tree/:path', { params: { path: 'a/b' } })).params).toEqual({ '*': 'a/b' });
    await expect(api.get('/files/:name', { params: { name: '' } })).rejects.toThrow("needs a value for 'name'");
    await expect(api.get('/orders', { query: { page: {} } })).rejects.toThrow("'page' cannot be sent as text");
});

test('sends forms with files and text, and reads other types', async () => {
    const { api } = await connect();
    const file = new File(['x'], 'a.png', { type: 'image/png' });
    expect(await api.put('/photos/:id', { params: { id: 1 }, body: { title: 'a', files: [file], count: 2 } })).toEqual({ title: 'a', count: 2, names: ['a.png'] });
    const form = new FormData();
    form.append('title', 'b');
    form.append('files', file);
    form.append('files', file);
    expect(await api.put('/photos/:id', { params: { id: 1 }, body: form })).toEqual({ title: 'b', names: ['a.png', 'a.png'] });
    expect(await api.patch('/text', { body: 'a' })).toBe('a!');
    expect((await api.get('/picture')).size).toBe(3);
});

test('a route with idempotency() asks for its header, also without app.docs()', async () => {
    const { api, files } = await connect();
    expect(await api.post('/payments', { body: { amount: 5 }, headers: { 'Idempotency-Key': 'k1' } })).toEqual({ key: 'k1' });
    expect(files.types).toMatch(/'\/payments': \{\n +input: \{\n +\/\*\* [^\n]*\*\/\n +headers: IdempotencyHeaders;/);
    expect(files.types.match(/headers: IdempotencyHeaders;/g)).toHaveLength(1);

    const file = path.join(folder, 'pay/api.js');
    await rapidfyJs().post('/pay', rapidfyJs.idempotency(), (req, res) => res.json(1)).client(file).ready();
    expect(fs.readFileSync(file.replace('.js', '.d.ts'), 'utf8')).toContain('headers: IdempotencyHeaders;');
});

test('answers with an error status become an ApiError', async () => {
    const { api, ApiError } = await connect();
    const err = await api.post('/orders', { body: { items: [] } }).catch((thrown) => thrown);
    expect(err).toBeInstanceOf(ApiError);
    expect([err.status, Object.keys(err.errors), err.body.code]).toEqual([400, ['customer.email', 'items'], 400]);
    await expect(api.get('/lost')).rejects.toMatchObject({ status: 404, errors: {}, message: expect.any(String) });
    const aborted = new AbortController();
    aborted.abort();
    await expect(api.get('/orders', { signal: aborted.signal })).rejects.toThrow(/abort/i);
});

test('app.client() writes the files at the start, only when they change and never in production', async () => {
    const file = path.join(folder, 'web/api.mjs');
    const build = () => rapidfyJs().get('/a', { schema: { query: { q: 'required' } } }, (req, res) => res.json(1)).client(file);
    expect(() => rapidfyJs().client('api.ts')).toThrow("has to end in '.js'");

    const { NODE_ENV } = process.env;
    process.env.NODE_ENV = 'production';
    try {
        await build().ready();
    } finally {
        process.env.NODE_ENV = NODE_ENV;
    }
    expect(fs.existsSync(file)).toBe(false);

    await build().ready();
    expect(fs.readFileSync(file.replace('.mjs', '.d.mts'), 'utf8')).toContain("'/a'");
    const old = new Date(0);
    fs.utimesSync(file, old, old);
    await build().ready();
    expect(fs.statSync(file).mtimeMs).toBe(0);
});

test('the command line writes a client from an address or a file', async () => {
    const { base, json } = await start(createApp());
    // Not spawnSync(), which would keep the server of this process from answering.
    const run = (...args) => new Promise((resolve) => {
        const child = spawn(process.execPath, [path.join(__dirname, '../bin/rapidfy.js'), 'client', ...args], { cwd: folder });
        let output = '';
        for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { output += chunk; });
        child.on('close', (code) => resolve([code, output]));
    });
    fs.writeFileSync(path.join(folder, 'spec.json'), JSON.stringify((await json('/openapi.json')).body));
    fs.writeFileSync(path.join(folder, 'other.json'), '{"swagger":"2.0"}');
    const results = await Promise.all([
        run(`${base}/openapi.json`, 'a/api.js'), run('spec.json', 'b.js'), run(`${base}/nothing`, 'c.js'), run('other.json', 'd.js'), run('spec.json', 'e.ts'), run(),
    ]);
    expect(results.map(([code]) => code)).toEqual([0, 0, 1, 1, 1, 1]);
    expect(results.map(([, output]) => output).join('')).toMatch(/Wrote a\/api\.js and a\/api\.d\.ts[^]*status 404[^]*OpenAPI 3[^]*'\.js'[^]*Name the OpenAPI document/);
    expect(fs.readFileSync(path.join(folder, 'a/api.d.ts'), 'utf8')).toBe(fixture('api.d.ts'));
    expect(fs.readFileSync(path.join(folder, 'b.js'), 'utf8')).toBe(fixture('api.js'));
});
