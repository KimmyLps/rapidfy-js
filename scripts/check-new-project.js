'use strict';

/*
 * Does what a new user does, on any operating system: packs rapidfy-js as for npm, creates both kinds of
 * project with the command line tool, installs them, runs their tests and opens them with "npm run dev".
 *
 *   npm run test:new-project
 */
const assert = require('assert/strict');
const { spawn, spawnSync } = require('child_process');
const { once } = require('events');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { setTimeout: sleep } = require('timers/promises');

const isWindows = process.platform === 'win32';
// npm is a script of another kind on Windows, so node runs its JavaScript directly.
const npmCli = process.env.npm_execpath;
if (!npmCli) throw new Error('Start this with npm: npm run test:new-project');

/** Starts npm and collects what it prints. */
function npm(cwd, args, env = {}) {
    const child = spawn(process.execPath, [npmCli, ...args], {
        cwd, env: { ...process.env, ...env }, detached: !isWindows, stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { child.output += chunk; });
    return child;
}

async function run(cwd, args) {
    const child = npm(cwd, args);
    const [code] = await once(child, 'close');
    if (code !== 0) throw new Error(`npm ${args.join(' ')} ended with ${code} in ${cwd}:\n${child.output}`);
    return child.output;
}

/** Like Ctrl+C, which reaches every process. Windows can only end them all at once from a script. */
async function stop(child) {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const closed = once(child, 'close');
    if (isWindows) spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F']);
    else process.kill(-child.pid, 'SIGINT');
    await closed;
}

async function freePort() {
    const server = net.createServer().listen(0);
    await once(server, 'listening');
    const { port } = server.address();
    server.close();
    await once(server, 'close');
    return port;
}

/** Runs "npm run dev" while work(call, child) sends requests. */
async function develop(folder, readyPath, work) {
    const port = await freePort();
    const child = npm(folder, ['run', 'dev'], { PORT: String(port) });
    const call = async (method, url, { body, token } = {}) => {
        const isForm = body instanceof FormData;
        const response = await fetch(`http://localhost:${port}${url}`, {
            method,
            headers: { ...(body && !isForm && { 'Content-Type': 'application/json' }), ...(token && { Authorization: `Bearer ${token}` }) },
            body: body && !isForm ? JSON.stringify(body) : body,
        });
        const text = await response.text();
        return { status: response.status, text, json: () => JSON.parse(text) };
    };
    const waitUntil = async (what, check) => {
        for (const end = Date.now() + 60000; Date.now() < end; await sleep(200)) {
            if (child.exitCode !== null) break;
            if (await check().catch(() => false)) return;
        }
        throw new Error(`Not ${what}`);
    };
    const isReady = async () => (await call('GET', readyPath)).status === 200;
    try {
        await waitUntil('ready', isReady);
        await work({ call, waitUntil, printed: (pattern) => child.output.match(pattern)?.[1] });
    } catch (err) {
        err.message += `\nOutput of npm run dev:\n${child.output}`;
        throw err;
    } finally {
        await stop(child);
    }
}

async function checkPages(call) {
    for (const [url, text] of [['/', '<html'], ['/style.css', '{'], ['/docs/', '<html'], ['/openapi.json', '"openapi"']]) {
        const page = await call('GET', url);
        assert.equal(page.status, 200, url);
        assert.ok(page.text.includes(text), url);
    }
}

/** Changes a file, as an editor does, and waits until the page shows it. */
async function checkRestart(file, { call, waitUntil }) {
    const source = fs.readFileSync(file, 'utf8');
    const changed = source.replace(/title: '[^']*'/, "title: 'Changed title'");
    assert.notEqual(changed, source);
    fs.writeFileSync(file, changed);
    await waitUntil('restarted after a change', async () => (await call('GET', '/openapi.json')).text.includes('Changed title'));
}

/** Does what a guide in docs says: saves its files, and adds its lines to src/app.js and to the lists of other modules. */
function followGuide(folder, name, number) {
    const guide = fs.readFileSync(path.join(__dirname, '../docs', name), 'utf8').replaceAll('\r\n', '\n');
    const change = (file, edit) => {
        const source = fs.readFileSync(path.join(folder, file), 'utf8');
        const changed = edit(source);
        assert.notEqual(changed, source, file);
        fs.writeFileSync(path.join(folder, file), changed);
    };
    const files = [...guide.matchAll(/^```\w+ title="([^"]+)"\n([^]*?)^```$/gm)];
    assert.ok(files.length >= 4);
    for (const [, file, code] of files) {
        const target = path.join(folder, file.replace(/\/\d+_/, `/${number}_`)); // The order module has taken the next number.
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, code);
    }
    for (const [, file, list, lines] of guide.matchAll(/^\/\/ (\S+), in (\w+)\n((?: {4}.+\n)+)/gm)) {
        change(file, (source) => source.replace(new RegExp(`^const ${list} = [[{]`, 'm'), (start) => `${start}\n${lines}`));
    }
    const [, load, use] = guide.match(/next to the others[^`]*\n\n```javascript\n([^]+?)\n\n([^]+?)\n```/);
    change('src/app.js', (source) => source.replace('const { createLimiter }', (line) => `${load}\n${line}`)
        .replace('    if (config.docs)', (line) => `${use.replace(/^/gm, '    ')}\n\n${line}`));
}

async function checkApp(folder) {
    await run(folder, ['exec', '--', 'rapidfy-js', 'add', 'order-items', 'title:string', 'price:integer', 'paid:boolean', 'dueDate:date', 'note:text:optional']);
    followGuide(folder, 'shared-pictures.md', 900);
    followGuide(folder, 'organizations.md', 901);
    await run(folder, ['test']);
    const account = { name: 'Kim', email: 'kim@example.com', password: 'correct horse' };
    const newPassword = 'another horse';
    const logIn = async (call) => (await call('POST', '/api/auth/login', { body: account })).json().data.token;
    const readNotes = async (call) => (await call('GET', '/api/notes', { token: await logIn(call) })).json().data.map((note) => note.text);

    let fileId;

    await develop(folder, '/health/ready', async ({ call, waitUntil, printed }) => {
        await checkPages(call);
        assert.ok((await call('GET', '/openapi.json')).text.includes('/api/order-items/{id}'));
        assert.equal((await call('POST', '/api/auth/register', { body: account })).status, 201);
        assert.equal((await call('POST', '/api/notes', { body: { text: 'สวัสดี' }, token: await logIn(call) })).status, 201);
        // Without a mail server, the emails are in the output.
        const openLink = async (page, body) => {
            const link = new RegExp(`/${page}\\.html#([\\w-]{43})`);
            await waitUntil(`sent the link to ${page}`, async () => printed(link));
            assert.equal((await call('GET', `/${page}.html`)).status, 200);
            assert.equal((await call('POST', `/api/auth/${page}`, { body: { token: printed(link), ...body } })).status, 204);
        };
        await openLink('verify-email');
        assert.equal((await call('POST', '/api/auth/forgot-password', { body: { email: account.email } })).status, 202);
        await openLink('reset-password', { password: newPassword });
        account.password = newPassword;
        assert.ok((await call('GET', '/login.html')).text.includes('Continue with Google'));
        assert.deepEqual((await call('GET', '/api/auth/social')).json().data, []); // No keys, no buttons.
        const form = new FormData();
        form.append('file', new Blob(['สวัสดี']), 'บันทึก.txt');
        const upload = await call('POST', '/api/files', { body: form, token: await logIn(call) });
        assert.equal(upload.status, 201, upload.text);
        assert.equal((await call('GET', `/api/files/${upload.json().data.id}/content`)).status, 401); // Private, unless the owner says so.
        assert.equal((await call('GET', `/api/public-files/${upload.json().data.id}`)).status, 404);
        fileId = upload.json().data.id;
        await checkRestart(path.join(folder, 'src/app.js'), { call, waitUntil });
        assert.deepEqual(await readNotes(call), ['สวัสดี']);
    });
    // The database in .data and the files in .files are still there the next time.
    await develop(folder, '/health/ready', async ({ call }) => {
        assert.deepEqual(await readNotes(call), ['สวัสดี']);
        assert.equal((await call('GET', `/api/files/${fileId}/content`, { token: await logIn(call) })).text, 'สวัสดี');
    });
}

async function checkMinimal(folder) {
    await develop(folder, '/api/notes', async ({ call, waitUntil }) => {
        await checkPages(call);
        assert.equal((await call('POST', '/api/notes', { body: { text: 'สวัสดี' } })).status, 201);
        await checkRestart(path.join(folder, 'index.js'), { call, waitUntil });
    });
}

async function main() {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'rapidfy new project '));
    try {
        await run(path.join(__dirname, '..'), ['pack', '--pack-destination', folder]);
        const archive = path.join(folder, fs.readdirSync(folder).find((name) => name.endsWith('.tgz')));
        // npm downloads the package for the first command and has it for the second.
        for (const [name, ...options] of [['My App'], ['small', '--minimal']]) {
            await run(folder, ['exec', '--yes', `--package=${archive}`, '--', 'rapidfy-js', 'new', name, ...options]);
        }
        const checks = await Promise.allSettled([['My App', checkApp], ['small', checkMinimal]].map(async ([name, check]) => {
            const started = Date.now();
            const target = path.join(folder, name);
            await run(target, ['install', '--no-audit', '--no-fund', archive]);
            await check(target);
            console.log(`${name}: works (${Math.round((Date.now() - started) / 1000)} s)`);
        }));
        const failures = checks.filter(({ status }) => status === 'rejected');
        for (const { reason } of failures) console.error(reason);
        if (failures.length > 0) process.exitCode = 1;
    } finally {
        fs.rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
}

main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
});
