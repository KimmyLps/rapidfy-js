'use strict';

const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const cli = path.join(__dirname, '../bin/rapidfy.js');
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'rapidfy-cli-'));
const run = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd: folder, encoding: 'utf8' });

afterAll(() => fs.rmSync(folder, { recursive: true, force: true }));

test('creates a project that loads, and never overwrites one', () => {
    const { status, stdout } = run('new', 'My App');
    expect([status, stdout]).toEqual([0, expect.stringContaining('Created my-app')]);
    const target = path.join(folder, 'My App');
    expect(JSON.parse(fs.readFileSync(path.join(target, 'package.json'), 'utf8')).name).toBe('my-app');
    expect(fs.existsSync(path.join(target, '.gitignore'))).toBe(true);
    expect(fs.readFileSync(path.join(target, 'index.js'), 'utf8')).not.toContain('{{');

    fs.mkdirSync(path.join(target, 'node_modules'));
    fs.symlinkSync(path.join(__dirname, '..'), path.join(target, 'node_modules/rapidfy-js'), 'junction');
    const check = "const r = require('./routes/notes'); const a = require('rapidfy-js')(); a.use('/api', r); console.log(a.routes().map((x) => x.method + x.path).join())";
    const loaded = spawnSync(process.execPath, ['-e', check], { cwd: target, encoding: 'utf8' });
    expect(loaded.stdout.trim()).toBe('GET/api/notes,POST/api/notes,DELETE/api/notes/:id');

    const again = run('new', 'My App');
    expect([again.status, again.stderr]).toEqual([1, expect.stringContaining('not empty')]);
});

test('unknown commands explain the usage', () => {
    const { status, stderr } = run('nwe');
    expect([status, stderr]).toEqual([1, expect.stringContaining('rapidfy-js new')]);
});
