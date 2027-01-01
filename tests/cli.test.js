'use strict';

const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const cli = path.join(__dirname, '../bin/rapidfy.js');
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'rapidfy-cli-'));
const run = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd: folder, encoding: 'utf8' });

afterAll(() => fs.rmSync(folder, { recursive: true, force: true }));

/** Lets a project use this checkout as its rapidfy-js. */
function linkPackage(target) {
    fs.mkdirSync(path.join(target, 'node_modules'));
    fs.symlinkSync(path.join(__dirname, '..'), path.join(target, 'node_modules/rapidfy-js'), 'junction');
}
const read = (...names) => fs.readFileSync(path.join(folder, ...names), 'utf8');

test('creates a project that loads, and never overwrites one', () => {
    const { status, stdout } = run('new', 'My App');
    expect([status, stdout]).toEqual([0, expect.stringContaining('Created my-app')]);
    expect(stdout).toContain('cd "My App"\n');
    const target = path.join(folder, 'My App');
    expect(JSON.parse(read('My App', 'package.json')).name).toBe('my-app');
    expect(read('My App', '.gitignore')).toContain('.env\n');
    const files = fs.readdirSync(target, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
    for (const file of files) expect(fs.readFileSync(path.join(file.parentPath || file.path, file.name), 'utf8')).not.toContain('{{');

    linkPackage(target);
    const check = `
        const { createApp } = require('./src/app');
        const { readConfig } = require('./src/config');
        process.loadEnvFile('.env');
        const app = createApp({ config: readConfig({ ...process.env, DATABASE_URL: 'postgres://localhost/test' }) });
        console.log(app.routes().map((route) => route.method + ' ' + route.path).join());`;
    const loaded = spawnSync(process.execPath, ['-e', check], { cwd: target, encoding: 'utf8' });
    expect(loaded.stderr).toBe('');
    expect(loaded.stdout).toContain('POST /api/auth/login');
    expect(loaded.stdout).toContain('PATCH /api/notes/:id');

    const again = run('new', 'My App');
    expect([again.status, again.stderr]).toEqual([1, expect.stringContaining('not empty')]);
});

test('every project gets secrets of its own', () => {
    run('new', 'one');
    run('new', 'two');
    const secrets = ['one', 'two'].flatMap((name) => read(name, '.env').match(/^(?:JWT_SECRET|POSTGRES_PASSWORD)=[0-9a-f]{64}$/gm));
    expect(new Set(secrets).size).toBe(4);
    expect(read('one', '.env.example')).toMatch(/^JWT_SECRET=$/m);
});

test('--minimal creates a small project without a database', () => {
    expect(run('new', '--minimal', 'small').status).toBe(0);
    const target = path.join(folder, 'small');
    expect(fs.existsSync(path.join(target, '.env'))).toBe(false);
    expect(read('small', 'index.js')).not.toContain('{{');
    linkPackage(target);
    const check = "const r = require('./routes/notes'); const a = require('rapidfy-js')(); a.use('/api', r); console.log(a.routes().map((x) => x.method + x.path).join())";
    const loaded = spawnSync(process.execPath, ['-e', check], { cwd: target, encoding: 'utf8' });
    expect(loaded.stdout.trim()).toBe('GET/api/notes,POST/api/notes,DELETE/api/notes/:id');

    const typo = run('new', 'other', '--minimum');
    expect([typo.status, typo.stderr]).toEqual([1, expect.stringContaining("Unknown option '--minimum'")]);
    expect(fs.existsSync(path.join(folder, 'other'))).toBe(false);
});

test('unknown commands explain the usage', () => {
    const { status, stderr } = run('nwe');
    expect([status, stderr]).toEqual([1, expect.stringContaining('rapidfy-js new')]);
});
