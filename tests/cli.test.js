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
    const secrets = ['one', 'two'].flatMap((name) => read(name, '.env').match(/^(?:JWT_SECRET|TWO_FACTOR_SECRET|WEBHOOK_SECRET|POSTGRES_PASSWORD)=[0-9a-f]{64}$/gm));
    expect(new Set(secrets).size).toBe(8);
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

describe('add', () => {
    const add = (project, ...args) => spawnSync(process.execPath, [cli, 'add', ...args], { cwd: path.join(folder, project), encoding: 'utf8' });
    const filesOf = (project) => fs.readdirSync(path.join(folder, project), { recursive: true }).filter((file) => !file.includes('node_modules')).sort();
    beforeAll(() => {
        run('new', 'shop');
        linkPackage(path.join(folder, 'shop'));
        // For the days of a date column.
        fs.symlinkSync(path.join(__dirname, '../node_modules/pg'), path.join(folder, 'shop/node_modules/pg'), 'junction');
    });

    test('creates a module that loads, and one after the other', () => {
        const { status, stdout } = add('shop', 'orderItems', 'title:string', 'due-date:date:optional', 'order:integer');
        expect([status, stdout]).toEqual([0, expect.stringContaining('src/modules/order-items/order-items.routes.js')]);
        expect(add('shop', 'categories').status).toBe(0);

        const table = read('shop', 'migrations/010_order_items.sql');
        expect(table).toContain('    title text NOT NULL,\n    due_date date,\n    "order" integer NOT NULL,\n');
        expect(read('shop', 'migrations/011_categories.sql')).toContain('    name text NOT NULL,\n');
        const check = `
            const { createApp } = require('./src/app');
            const { readConfig } = require('./src/config');
            const app = createApp({ config: readConfig({ JWT_SECRET: 'x'.repeat(32), TWO_FACTOR_SECRET: 'y'.repeat(32), WEBHOOK_SECRET: 'z'.repeat(32), DATABASE_URL: 'postgres://localhost/test' }) });
            console.log(app.routes().map((route) => route.method + ' ' + route.path).join());`;
        const loaded = spawnSync(process.execPath, ['-e', check], { cwd: path.join(folder, 'shop'), encoding: 'utf8' });
        expect(loaded.stderr).toBe('');
        expect(loaded.stdout).toContain('PATCH /api/order-items/:id');
        expect(loaded.stdout).toContain('DELETE /api/categories/:id');
        for (const name of ['order-items', 'categories']) {
            expect(spawnSync(process.execPath, ['--check', `tests/${name}.test.js`], { cwd: path.join(folder, 'shop'), encoding: 'utf8' }).stderr).toBe('');
        }
    });

    test.each([
        [['notes'], 'already has a table notes, from migrations/001_users_and_notes.sql'],
        [['note'], 'already has noteRoutes'],
        [['migrations'], 'already has a table migrations'],
        [['../evil'], 'cannot be the name of a module'],
        [['สินค้า'], 'cannot be the name of a module'],
        [['things', 'price:money'], 'with one of these types: string, text'],
        [['things', 'price:toString'], 'is not a field'],
        [['things', 'a b;c'], 'cannot be the name of a field'],
        [['things', 'userId:uuid'], "'userId' is there already"],
        [['things', 'dueDate:date', 'due_date:date'], "'dueDate' is there twice"],
        [['things', '--force'], "Unknown option '--force'"],
        [[], 'Name the module'],
    ])('%j changes nothing and says why', (args, message) => {
        const before = [filesOf('shop'), read('shop', 'src/app.js')];
        const { status, stderr } = add('shop', ...args);
        expect([status, stderr]).toEqual([1, expect.stringContaining(message)]);
        expect([filesOf('shop'), read('shop', 'src/app.js')]).toEqual(before);
    });

    test('never overwrites a file', () => {
        fs.writeFileSync(path.join(folder, 'shop/tests/things.test.js'), '// Mine');
        expect(add('shop', 'things').stderr).toContain('tests/things.test.js already exists');
        expect(read('shop', 'tests/things.test.js')).toBe('// Mine');
        expect(fs.existsSync(path.join(folder, 'shop/src/modules/things'))).toBe(false);
    });

    test('needs a project with modules', () => {
        run('new', 'tiny', '--minimal');
        expect(add('tiny', 'orders').stderr).toContain('Projects with --minimal have no modules');
    });

    test('works with files that were changed by hand', () => {
        run('new', 'other');
        const app = path.join(folder, 'other/src/app.js');
        fs.writeFileSync(app, read('other', 'src/app.js').replaceAll('\n', '\r\n'));
        add('other', 'orders');
        expect(read('other', 'src/app.js')).toContain("    app.use('/api', orderRoutes({ auth }));\r\n");
        expect(read('other', 'src/app.js')).not.toMatch(/[^\r]\n/);

        fs.writeFileSync(path.join(folder, 'other/migrations/020_mine.sql'), 'create table if not exists public."Parcels" (id int);');
        expect(add('other', 'parcels').stderr).toContain('from migrations/020_mine.sql');

        fs.writeFileSync(app, '// My own way');
        const { status, stdout } = add('other', 'invoices');
        expect([status, stdout]).toEqual([0, expect.stringContaining("app.use('/api', invoiceRoutes({ auth }));")]);
        expect(read('other', 'src/app.js')).toBe('// My own way');
        expect(fs.existsSync(path.join(folder, 'other/src/modules/invoices/invoices.store.js'))).toBe(true);
    });
});
