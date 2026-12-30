'use strict';

// Measures every scenario and prints a table: node run.js [--rounds 5] [--seconds 3] [scenario ...]
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseArgs } = require('util');
const { file } = require('./data');

const SCENARIOS = {
    json: ['Short JSON answer', '/json'],
    param: ['Parameter and query', '/users/42?q=abc'],
    middleware: ['10 middleware functions', '/json'],
    routes: ['300 routes', '/api/resource59/42'],
    post: ['JSON body', '/users', 'POST'],
    validate: ['JSON body with validation (Express with zod)', '/users', 'POST'],
    longlist: ['JSON body with a list of 1,000 entries, validated (Express with zod)', '/list', 'POST'],
    large: ['Large JSON answer, 500 entries', '/list'],
    file: ['File of 10 KB', '/assets/app.js'],
    upload: ['Upload of 1 MB (Express with multer)', '/upload', 'POST'],
};

const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { rounds: { type: 'string', default: '5' }, seconds: { type: 'string', default: '3' } },
});
const chosen = positionals.length > 0 ? positionals : Object.keys(SCENARIOS);
const unknown = chosen.find((name) => !(name in SCENARIOS));
if (unknown) throw new Error(`Unknown scenario '${unknown}', expected ${Object.keys(SCENARIOS).join(', ')}`);

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'benchmark-'));
fs.writeFileSync(path.join(folder, 'app.js'), file);

async function waitForServer(server) {
    for (let i = 0; i < 100; i++) {
        if (server.exitCode !== null) throw new Error('The server stopped. Is port 3000 free?');
        try {
            await (await fetch('http://127.0.0.1:3000/')).arrayBuffer();
            return;
        } catch {
            await new Promise((resolve) => { setTimeout(resolve, 50); });
        }
    }
    throw new Error('The server did not start');
}

async function measure(framework, scenario) {
    const [, url, method] = SCENARIOS[scenario];
    // The server has a core of its own, so that wrk does not take time away from it.
    const server = spawn('taskset', ['-c', '0', process.execPath, path.join(__dirname, `${framework}.js`), scenario, folder], {
        env: { ...process.env, NODE_ENV: 'production' }, stdio: ['ignore', 'ignore', 'inherit'],
    });
    const wrk = (seconds) => execFileSync('taskset', [
        '-c', '2,3', 'wrk', '-t2', `-c${scenario === 'upload' ? 8 : 64}`, `-d${seconds}s`,
        ...(method === 'POST' ? ['-s', path.join(__dirname, 'post.lua')] : []), `http://127.0.0.1:3000${url}`, '--', scenario,
    ], { encoding: 'utf-8' });
    try {
        await waitForServer(server);
        wrk(1); // Warm up.
        const output = wrk(values.seconds);
        if (/Non-2xx|Socket errors/.test(output)) throw new Error(`${framework} ${scenario} answered with errors:\n${output}`);
        return Number(/Requests\/sec:\s+([\d.]+)/.exec(output)[1]);
    } finally {
        const closed = new Promise((resolve) => { server.once('close', resolve); });
        server.kill();
        await closed;
    }
}

function median(numbers) {
    const sorted = [...numbers].sort((a, b) => a - b);
    return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.ceil((sorted.length - 1) / 2)]) / 2;
}

const format = (number) => Math.round(number).toLocaleString('en');

async function main() {
    const results = {};
    for (let round = 0; round < Number(values.rounds); round++) {
        for (const scenario of chosen) {
            const frameworks = scenario === 'json' ? ['node', 'rapidfy', 'express'] : ['rapidfy', 'express'];
            if (round % 2 === 1) frameworks.reverse(); // Neither always goes first.
            for (const framework of frameworks) {
                const rate = await measure(framework, scenario);
                ((results[scenario] ||= {})[framework] ||= []).push(rate);
                console.error(`round ${round + 1}  ${scenario}  ${framework}  ${format(rate)}`);
            }
        }
    }

    console.log('| Requests per second | RapidfyJS | Express | Times | Lowest and highest round |\n| --- | ---: | ---: | ---: | --- |');
    const range = (rates) => `${format(Math.min(...rates))} to ${format(Math.max(...rates))}`;
    for (const [scenario, { rapidfy, express }] of Object.entries(results)) {
        const times = (median(rapidfy) / median(express)).toFixed(1);
        console.log(`| ${SCENARIOS[scenario][0]} | ${format(median(rapidfy))} | ${format(median(express))} | ${times} | ${range(rapidfy)}, ${range(express)} |`);
    }
    if (results.json) console.log(`\nNode.js without a framework, short JSON answer: ${format(median(results.json.node))}`);
}

main()
    .catch((err) => {
        console.error(err.message);
        process.exitCode = 1;
    })
    .finally(() => fs.rmSync(folder, { recursive: true, force: true }));
