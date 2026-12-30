'use strict';

const net = require('net');

const running = [];

/** Starts an application on a free port and returns helpers to talk to it. */
async function start(app) {
    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    running.push(app);
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}`;
    return {
        port,
        base,
        fetch: (path, options) => fetch(base + path, { redirect: 'manual', ...options }),
        async json(path, options) {
            const response = await fetch(base + path, options);
            return { status: response.status, headers: response.headers, body: await response.json() };
        },
        post: (path, body, headers = { 'content-type': 'application/json' }) => fetch(base + path, {
            method: 'POST', headers, body: typeof body === 'string' || body instanceof FormData || body instanceof Uint8Array ? body : JSON.stringify(body),
        }),
        /** Sends exact bytes, for requests that fetch() would tidy up first. */
        raw: (text) => new Promise((resolve, reject) => {
            const socket = net.connect(port, '127.0.0.1', () => socket.write(text));
            let data = '';
            socket.setTimeout(2000, () => socket.destroy(new Error('No answer from the server')));
            socket.on('data', (chunk) => { data += chunk; });
            socket.on('end', () => resolve(data));
            socket.on('error', reject);
        }),
    };
}

async function stopAll() {
    await Promise.all(running.splice(0).map((app) => app.close({ timeout: 100 })));
}

/** Waits for something that happens a moment later. A test that waits in vain fails with its time limit. */
async function until(check) {
    while (!check()) await new Promise((resolve) => { setTimeout(resolve, 5); });
}

module.exports = { start, stopAll, until };
