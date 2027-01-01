'use strict';

/*
 * Follows docs/tutorial in an empty folder, as a reader does: saves the files, runs the commands and
 * compares the answers with those in the text. Needs bash, curl and the ports 3000, 5432 and 5433.
 *
 *     npm run test:tutorial
 */
const assert = require('assert/strict');
const { execFileSync, spawn } = require('child_process');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { setTimeout: sleep } = require('timers/promises');

const ROOT = path.join(__dirname, '..');
const GUIDES = path.join(ROOT, 'docs');
const LONG_RUNNING = /^(node --watch .*|npm run dev)$/m;

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'tutorial-'));
const project = path.join(work, 'departures');
const variables = path.join(work, 'variables'); // What one command sets, the next ones can use.
fs.writeFileSync(variables, '');
fs.writeFileSync(path.join(work, '.curlrc'), 'silent\nshow-error\n');

let server = null;
let serverOutput = '';

/** The pages in the order of the list in docs/README.md. */
function tutorialPages() {
    const list = fs.readFileSync(path.join(GUIDES, 'README.md'), 'utf8');
    return [...list.matchAll(/\]\((tutorial\/[\w-]+\.md)\)/g)].map((match) => match[1]);
}

function codeBlocks(markdown) {
    return [...markdown.matchAll(/^```(\w+)([^\n]*)\n(.*?)^```$/gms)].map(([, language, info, code]) => {
        const options = Object.fromEntries([...info.matchAll(/(\w+)=(?:"([^"]*)"|(\S+))/g)].map(([, name, quoted, plain]) => [name, quoted ?? plain]));
        return { language, code, ...options };
    });
}

const bash = (script) => execFileSync('bash', ['-c', `export CURL_HOME='${work}'; set -a; . '${variables}'; set -e\n${script}\ndeclare -p TOKEN 2>/dev/null > '${variables}' || true`], {
    cwd: fs.existsSync(project) ? project : work,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
});

const isOpen = (port) => new Promise((resolve) => {
    const socket = net.connect(port, 'localhost');
    socket.on('connect', () => { socket.destroy(); resolve(true); });
    socket.on('error', () => resolve(false));
});

async function until(check, what) {
    for (const end = Date.now() + 30_000; Date.now() < end; await sleep(100)) if (await check()) return;
    throw new Error(`Waited 30 seconds for ${what}. Output of the server:\n${serverOutput}`);
}

async function stopServer() {
    if (!server) return;
    const stopping = server;
    const exited = new Promise((resolve) => { stopping.child.once('exit', resolve); });
    // Ctrl+C reaches every process in the terminal.
    process.kill(-stopping.child.pid, 'SIGINT');
    await exited;
    await until(async () => !(await isOpen(3000)) && !(await isOpen(5432)), 'the server to stop');
    server = null;
}

async function startServer(command) {
    await stopServer();
    serverOutput = '';
    const child = spawn(command, { shell: 'bash', cwd: project, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (data) => { serverOutput += data; });
    server = { child, command };
    await until(() => isOpen(3000), `"${command}" to listen on port 3000`);
}

function save({ title, edit, code }) {
    const file = path.join(project, edit || title);
    if (edit) {
        // Replaces everything from the first line of the block to its last one.
        const lines = code.trimEnd().split('\n');
        const before = fs.readFileSync(file, 'utf8');
        const start = before.indexOf(lines[0].slice(0, lines[0].indexOf('(')));
        const end = before.indexOf(lines.at(-1), start) + lines.at(-1).length;
        assert(start >= 0 && end > start, `${edit} has no such lines`);
        code = before.slice(0, start) + code.trimEnd() + before.slice(end);
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, code);
}

/** Without title, a block shows what the command before it prints. */
function compare({ language, code }, output) {
    if (language === 'json') {
        const actual = output.trim().split('\n').at(-1);
        assert.deepEqual(JSON.parse(actual), JSON.parse(code), `The text shows another answer. This came back:\n${actual}`);
    } else {
        for (const line of code.trim().split('\n')) assert(output.includes(line.replace(/^ℹ /, '')), `"${line}" is not in:\n${output}`);
    }
}

async function follow(page, tarball) {
    let output = '';
    let changed = false;
    for (const block of codeBlocks(fs.readFileSync(path.join(GUIDES, page), 'utf8'))) {
        const { language, title, code } = block;
        if (title === 'On the server' || /^npx rapidfy-js new/.test(code)) continue;
        if (title === 'Output of the server') {
            await until(() => code.trim().split('\n').every((line) => serverOutput.includes(line)), `"${code.trim()}"`);
        } else if (title) {
            save(block);
            changed = true;
        } else if (language !== 'bash') {
            compare(block, output);
        } else if (LONG_RUNNING.test(code)) {
            await startServer(code.trim());
            changed = false;
        } else {
            if (changed && server && code.includes('curl')) await startServer(server.command);
            changed = changed && !code.includes('curl');
            output = bash(code.replace('npm install rapidfy-js', `npm install '${tarball}'`));
        }
    }
}

async function main() {
    const [{ filename }] = JSON.parse(execFileSync('npm', ['pack', '--json', '--pack-destination', work], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }));
    try {
        for (const page of tutorialPages()) {
            await follow(page, path.join(work, filename));
            console.log(`✓ ${page}`);
        }
        // The changes of the last page must not break what the tests cover.
        await startServer('npm run dev');
        assert.equal((await fetch('http://localhost:3000/')).status, 200);
        bash('npm test');
        console.log('✓ the finished application');
    } finally {
        await stopServer();
        fs.rmSync(work, { recursive: true, force: true });
    }
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
