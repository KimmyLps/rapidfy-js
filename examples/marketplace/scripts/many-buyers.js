'use strict';

/*
 * Many people use the marketplace at the same time, on two servers that share a PostgreSQL and a Redis:
 *
 *   TEST_DATABASE_URL=postgres://... REDIS_URL=redis://... npm run test:load -- --buyers=300
 *
 * Buyers look around, fill their carts, order, pay, cancel, give up and click twice, while the shops change prices and stock,
 * send orders and cancel some. Afterwards every product, order and payment has to add up. Use a database for tests: this
 * adds shops and orders to it.
 */
const assert = require('assert/strict');
const { spawn } = require('child_process');
const { randomBytes, randomUUID } = require('crypto');
const { once } = require('events');
const net = require('net');
const path = require('path');
const { createInterface } = require('readline');
const { setTimeout: sleep } = require('timers/promises');
const rapidfyJs = require('rapidfy-js');

const option = (name, fallback) => Number(process.argv.find((arg) => arg.startsWith(`--${name}=`))?.split('=')[1] ?? fallback);
const BUYERS = option('buyers', 300);
const SHOPS = option('shops', 10);
const SERVERS = option('servers', 2);
const PRODUCTS = 6; // For each shop. The first is rare, and everybody wants it.

const random = (max) => Math.floor(Math.random() * max);
const pick = (list) => list[random(list.length)];

// ----------------------------------------------------
// Servers and requests
// ----------------------------------------------------

async function freePort() {
    const server = net.createServer().listen(0);
    await once(server, 'listening');
    const { port } = server.address();
    server.close();
    await once(server, 'close');
    return port;
}

const secret = () => randomBytes(32).toString('hex');
const JWT_SECRET = secret();

async function startServers() {
    const { TEST_DATABASE_URL, REDIS_URL } = process.env;
    if (!TEST_DATABASE_URL || (SERVERS > 1 && !REDIS_URL)) throw new Error('Set TEST_DATABASE_URL and REDIS_URL');
    const env = {
        ...process.env, NODE_ENV: 'production', SIMULATED_PAYMENTS: 'true', DATABASE_URL: TEST_DATABASE_URL, LOG_LEVEL: 'error',
        JWT_SECRET, TWO_FACTOR_SECRET: secret(), WEBHOOK_SECRET: secret(), RATE_LIMIT: '100000000', LOGIN_RATE_LIMIT: '100000000',
    };
    return Promise.all(Array.from({ length: SERVERS }, async () => {
        const port = await freePort();
        const child = spawn(process.execPath, [path.join(__dirname, '../src/server.js')], { env: { ...env, PORT: String(port) }, stdio: ['ignore', 'pipe', 'inherit'] });
        const url = `http://127.0.0.1:${port}`;
        // There is no mail server, so these errors are no surprise.
        createInterface(child.stdout).on('line', (line) => { if (line.includes('"level":"error"') && !line.includes('SMTP_URL is not set')) console.error(line); });
        for (const end = Date.now() + 20_000; ; await sleep(100)) {
            if (child.exitCode !== null || Date.now() > end) throw new Error('A server did not start');
            if (await fetch(`${url}/health/ready`).then(({ ok }) => ok, () => false)) return { url, stop: () => { child.kill('SIGTERM'); return once(child, 'exit'); } };
        }
    }));
}

const times = new Map(); // By route.
const failures = [];
let servers = [];

/** Sends a request to one of the servers. Returns { status, data, message }. */
async function call(method, address, { token, body, key } = {}) {
    const started = performance.now();
    const response = await fetch(pick(servers).url + address, {
        method,
        headers: { ...(body && { 'Content-Type': 'application/json' }), ...(token && { Authorization: `Bearer ${token}` }), ...(key && { 'Idempotency-Key': key }) },
        body: body && JSON.stringify(body),
    });
    const text = await response.text();
    const route = `${method} ${address.split('?')[0].replace(/[0-9a-f]{8}-[\w-]+|charge_\w+/g, ':id')}`;
    if (!times.has(route)) times.set(route, []);
    times.get(route).push(performance.now() - started);
    const answer = text ? JSON.parse(text) : {};
    if (response.status >= 500) failures.push(`${route}: ${response.status} ${answer.message}`);
    return { status: response.status, data: answer.data, total: answer.total, message: answer.message };
}

async function send(...args) {
    const { status, data, message } = await call(...args);
    assert.ok(status < 300, `${args[0]} ${args[1]}: ${status} ${message}`);
    return data;
}

/**
 * Accounts that are logged in already. A password is slow to check on purpose, a tenth of a second of one processor, so 1,000
 * logins at once would only measure that. Returns their tokens.
 */
async function createUsers(count) {
    const auth = rapidfyJs.auth({ secret: JWT_SECRET, expiresIn: '1h' });
    const { sql } = rapidfyJs;
    await rapidfyJs.connectDB('default', 'postgres', { connectionString: process.env.TEST_DATABASE_URL, max: 1 });
    const users = await sql`
        INSERT INTO users (name, email, password_hash) SELECT 'Load test', gen_random_uuid() || '@example.com', 'none' FROM generate_series(1, ${count}::int) RETURNING id`;
    await rapidfyJs.disconnectDB();
    return users.map(({ id }) => auth.sign({ sub: id }));
}

async function all(address, token) {
    const entries = [];
    for (let page = 1; ; page++) {
        const { data, total, status } = await call('GET', `${address}?limit=100&page=${page}`, { token });
        assert.equal(status, 200);
        entries.push(...data);
        if (entries.length >= total || data.length === 0) return entries;
    }
}

// ----------------------------------------------------
// People
// ----------------------------------------------------

async function openShop(token, number) {
    const { id } = await send('POST', '/api/organizations', { token, body: { name: `Load test ${number}` } });
    await send('PATCH', `/api/shops/${id}/settings`, { token, body: { isOpen: true } });
    const products = await Promise.all(Array.from({ length: PRODUCTS }, async (_, index) => {
        const stock = index === 0 ? Math.ceil(BUYERS / SHOPS / 4) : 10_000;
        return { ...await send('POST', `/api/shops/${id}/products`, { token, body: { name: index === 0 ? 'Rare' : `Product ${index}`, price: 100 * (1 + random(500)), stock } }), added: stock };
    }));
    return { id, token, path: `/api/shops/${id}`, products };
}

const counts = { paid: 0, cancelled: 0, left: 0, 'sold out': 0, 'price changed': 0, 'clicked twice': 0, 'refused by the bank': 0 };

async function buy(token, shops) {
    await call('GET', `/api/products?page=${1 + random(3)}`);
    const wanted = new Set([shops[random(shops.length)].products[0], ...Array.from({ length: 1 + random(3) }, () => pick(pick(shops).products))]);
    for (const { id } of wanted) {
        await call('GET', `/api/products/${id}`);
        await send('PUT', `/api/cart/${id}`, { token, body: { quantity: 1 + random(2) } });
    }
    let payment;
    while (!payment) {
        const { items, total } = await send('GET', '/api/cart', { token });
        if (items.length === 0) return;
        const request = { token, key: randomUUID(), body: { expectedTotal: total, recipient: 'Load test', phone: '0812345678', address: 'Bangkok' } };
        const isImpatient = random(5) === 0;
        const answers = await Promise.all(isImpatient ? [call('POST', '/api/checkout', request), call('POST', '/api/checkout', request)] : [call('POST', '/api/checkout', request)]);
        const ordered = answers.filter(({ status }) => status === 201);
        if (isImpatient) {
            counts['clicked twice'] += 1;
            if (ordered.length === 2) assert.equal(ordered[0].data.id, ordered[1].data.id);
        }
        payment = ordered[0]?.data;
        if (payment) break;
        const message = answers.map((answer) => answer.message).find((text) => /sold out|only|price/.test(text));
        assert.ok(message, JSON.stringify(answers));
        if (/price/.test(message)) {
            counts['price changed'] += 1;
            continue;
        }
        counts['sold out'] += 1;
        const name = message.match(/"(.+)"/)[1];
        for (const item of (await send('GET', '/api/cart', { token })).items) {
            if (item.name === name && item.stock < item.quantity) await send('DELETE', `/api/cart/${item.productId}`, { token });
        }
    }
    const page = `/simulated-payments/pages/${payment.payUrl.split('#')[1]}`;
    const plan = random(10);
    if (plan === 0) {
        counts.left += 1;
        return;
    }
    if (plan === 1) {
        counts.cancelled += 1;
        assert.equal((await call('POST', `/api/payments/${payment.id}/cancel`, { token })).status, 204);
        return;
    }
    if (plan === 2) {
        counts['refused by the bank'] += 1;
        assert.equal((await call('POST', page, { body: { answer: 'refuse' } })).status, 402);
    }
    counts.paid += 1;
    await send('POST', page, { body: { answer: 'pay' } });
    for (const end = Date.now() + 30_000; ; await sleep(100)) {
        if ((await send('GET', `/api/payments/${payment.id}`, { token })).status === 'paid') return;
        assert.ok(Date.now() < end, 'The webhook about a payment did not arrive');
    }
}

/** Two people of a shop work at the same time, until the buyers are done. */
async function workInShop(shop, state) {
    while (!state.isOver) {
        const product = pick(shop.products);
        await call('PATCH', `${shop.path}/products/${product.id}`, { token: shop.token, body: { price: 100 * (1 + random(500)) } });
        const other = pick(shop.products.slice(1));
        const change = random(20) - 5;
        if ((await call('POST', `${shop.path}/products/${other.id}/stock`, { token: shop.token, body: { change } })).status === 200) other.added += change;
        for (const order of (await call('GET', `${shop.path}/orders?status=paid&limit=5`, { token: shop.token })).data || []) {
            const [action, body] = random(8) === 0 ? ['cancel', { reason: 'Broken' }] : ['ship', { trackingNumber: 'TH1' }];
            const { status } = await call('POST', `${shop.path}/orders/${order.id}/${action}`, { token: shop.token, body });
            assert.ok([200, 409].includes(status)); // 409 if a colleague was faster.
        }
        await sleep(200 + random(300));
    }
}

// ----------------------------------------------------
// Does everything add up?
// ----------------------------------------------------

async function check(buyers, shops) {
    const payments = new Map();
    const sold = new Map();
    let orders = 0;
    for (let index = 0; index < shops.length; index++) {
        for (const order of await all(`${shops[index].path}/orders`, shops[index].token)) {
            orders += 1;
            assert.equal(order.total, order.items.reduce((sum, { price, quantity }) => sum + price * quantity, 0));
            if (!payments.has(order.paymentId)) payments.set(order.paymentId, []);
            payments.get(order.paymentId).push(order);
            if (order.status === 'cancelled') continue;
            for (const { productId, quantity } of order.items) sold.set(productId, (sold.get(productId) || 0) + quantity);
        }
    }
    for (const shop of shops) {
        const now = new Map((await all(`${shop.path}/products`, shop.token)).map((product) => [product.id, product.stock]));
        for (const { id, added } of shop.products) assert.equal(now.get(id) + (sold.get(id) || 0), added, `The stock of ${id} does not add up`);
    }
    let count = 0;
    for (const token of buyers) {
        for (const order of await all('/api/orders', token)) {
            count += 1;
            if (order.cancelledBy === 'shop') assert.ok(order.refund, 'A cancelled order has no refund');
        }
    }
    assert.equal(count, orders, 'Buyers and shops see different orders');
    for (const [id, list] of payments) {
        const isOpen = list.map(({ status }) => status === 'awaiting_payment');
        assert.ok(isOpen.every((value) => value === isOpen[0]), `The orders of payment ${id} are neither paid nor open`);
    }
    return { orders, payments: payments.size };
}

async function main() {
    servers = await startServers();
    try {
        console.log(`${BUYERS} buyers and ${SHOPS} shops on ${SERVERS} server(s)`);
        const shops = await Promise.all((await createUsers(SHOPS)).map((token, index) => openShop(token, index + 1)));
        const buyers = await createUsers(BUYERS);
        times.clear();

        const state = { isOver: false };
        const started = performance.now();
        const working = Promise.all(shops.flatMap((shop) => [workInShop(shop, state), workInShop(shop, state)]));
        const shopping = Promise.all(buyers.map(async (token) => { await buy(token, shops); await buy(token, shops); }));
        await Promise.race([shopping, working]);
        await shopping;
        const seconds = (performance.now() - started) / 1000;
        state.isOver = true;
        await working;

        const requests = [...times.values()].reduce((sum, list) => sum + list.length, 0);
        console.log(`\n${requests} requests in ${seconds.toFixed(1)} s, ${Math.round(requests / seconds)} each second`);
        console.log(Object.entries(counts).map(([name, count]) => `${name}: ${count}`).join(', '));
        const show = (list, part) => String(Math.round(list[Math.min(list.length - 1, Math.floor(list.length * part))])).padStart(7);
        console.log(`\n${'Milliseconds'.padEnd(44)}${' count'.padStart(7)}${'half'.padStart(7)}${'95 %'.padStart(7)}${'99 %'.padStart(7)}`);
        for (const [route, list] of [...times].sort((a, b) => b[1].length - a[1].length)) {
            list.sort((a, b) => a - b);
            console.log(route.padEnd(44) + String(list.length).padStart(7) + show(list, 0.5) + show(list, 0.95) + show(list, 0.99));
        }
        const totals = await check(buyers, shops);
        assert.deepEqual(failures, []);
        console.log(`\nEverything adds up: ${totals.orders} orders, ${totals.payments} payments, no product sold that was not there, no error.`);
    } finally {
        await Promise.all(servers.map((server) => server.stop()));
    }
}

main().catch((err) => {
    console.error(err);
    console.error([...new Set(failures)].slice(0, 20).join('\n'));
    process.exit(1);
});
