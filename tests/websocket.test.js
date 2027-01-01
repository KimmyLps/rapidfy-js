'use strict';

const http = require('http');
const net = require('net');
const { EventEmitter } = require('events');
const { WebSocket, WebSocketServer } = require('ws');
const rapidfyJs = require('..');
const { isWebSocketRequest, replayWithoutUpgrade } = require('../src/websocket/upgrade');
const RoomCounts = require('../src/websocket/RoomCounts');
const { start, stopAll } = require('./helpers');

const clients = [];
afterEach(async () => {
    jest.restoreAllMocks();
    clients.splice(0).forEach((client) => client.terminate());
    await stopAll();
});

const create = (options) => rapidfyJs({ logErrors: false, ...options });

/** Connects and collects messages. Rejects with the HTTP answer when the server refuses. */
function connect(server, path, options = {}) {
    const { protocols, ...rest } = options;
    const client = new WebSocket(`ws://127.0.0.1:${server.port}${path}`, protocols, rest);
    clients.push(client);
    const received = [];
    const waiting = [];
    client.on('message', (data, isBinary) => {
        const message = isBinary ? data : data.toString();
        if (waiting.length > 0) waiting.shift()(message);
        else received.push(message);
    });
    client.next = () => (received.length > 0 ? Promise.resolve(received.shift()) : new Promise((resolve) => { waiting.push(resolve); }));
    client.closed = new Promise((resolve) => { client.on('close', (code, reason) => resolve([code, reason.toString()])); });
    return new Promise((resolve, reject) => {
        client.on('upgrade', (response) => { client.headers = response.headers; });
        client.on('open', () => resolve(client));
        client.on('error', reject);
        client.on('unexpected-response', (request, response) => {
            let body = '';
            response.on('data', (chunk) => { body += chunk; });
            response.on('end', () => reject(Object.assign(new Error('refused'), { status: response.statusCode, headers: response.headers, body: body && JSON.parse(body) })));
        });
    });
}

const HANDSHAKE = 'Host: a\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n';

describe('messages', () => {
    test('text, bytes and objects', async () => {
        const app = create();
        app.ws('/echo', (socket) => { socket.onMessage((data, { isBinary }) => socket.send(isBinary ? data : { got: data })); });
        const client = await connect(await start(app), '/echo');
        client.send('สวัสดี');
        expect(await client.next()).toBe('{"got":"สวัสดี"}');
        client.send(Buffer.from([1, 2]));
        expect(await client.next()).toEqual(Buffer.from([1, 2]));
    });

    test('messages that arrive while the handler is loading are kept in order', async () => {
        const app = create();
        app.ws('/', async (socket) => {
            await new Promise((resolve) => { setTimeout(resolve, 50); });
            socket.onMessage((text) => socket.send(text));
        });
        const client = await connect(await start(app), '/');
        client.send('1');
        client.send('2');
        expect([await client.next(), await client.next()]).toEqual(['1', '2']);
    });

    test('too many of them end the connection', async () => {
        const app = create();
        app.ws('/', { maxPayload: 10 }, () => new Promise(() => {}));
        const client = await connect(await start(app), '/');
        for (let i = 0; i < 5; i++) client.send('12345');
        expect((await client.closed)[0]).toBe(1008);
    });

    test('json: true parses, drops __proto__ and refuses anything else', async () => {
        const app = create();
        app.ws('/', { json: true }, (socket) => { socket.onMessage((data) => socket.send({ keys: Object.keys(data) })); });
        const client = await connect(await start(app), '/');
        client.send('{"a":1,"__proto__":{"b":1}}');
        expect(await client.next()).toBe('{"keys":["a"]}');
        client.send('{');
        expect(await client.closed).toEqual([1007, 'Invalid JSON format']);
    });

    test('a message over maxPayload ends the connection', async () => {
        const app = create();
        app.ws('/', { maxPayload: '1kb' }, (socket) => { socket.onMessage(() => socket.send('no')); });
        const client = await connect(await start(app), '/');
        client.send('x'.repeat(1025));
        expect((await client.closed)[0]).toBe(1009);
    });

    test('errors in callbacks end only that connection', async () => {
        const app = rapidfyJs();
        const log = jest.spyOn(console, 'error').mockImplementation(() => {});
        app.ws('/', (socket) => {
            socket.onMessage(async (text) => {
                if (text === 'client') throw new rapidfyJs.HttpError(403, 'ห้าม'.repeat(30));
                if (text === 'server') throw new Error('secret');
                socket.send(text);
            });
        });
        app.ws('/broken', () => { throw new Error('secret'); });
        const server = await start(app);
        const [a, b, c] = await Promise.all([connect(server, '/'), connect(server, '/'), connect(server, '/')]);
        a.send('client');
        const [code, reason] = await a.closed;
        expect(code).toBe(1008);
        expect(reason).toMatch(/^ห้ามห้าม[^\uFFFD]*$/);
        expect(log).not.toHaveBeenCalled();
        b.send('server');
        expect(await b.closed).toEqual([1011, 'Internal Server Error']);
        expect(await (await connect(server, '/broken')).closed).toEqual([1011, 'Internal Server Error']);
        expect(log).toHaveBeenCalledTimes(2);
        c.send('still here');
        expect(await c.next()).toBe('still here');
    });

    test('a client that does not read is cut off', async () => {
        const app = create();
        let refused;
        const done = new Promise((resolve) => { refused = resolve; });
        app.ws('/', { maxBuffer: '1mb' }, (socket) => {
            const timer = setInterval(() => { if (!socket.send('x'.repeat(1e6))) { clearInterval(timer); refused(app.sockets.size); } }, 1);
        });
        const client = await connect(await start(app), '/');
        client.pause();
        await done;
        client.resume();
        expect((await client.closed)[0]).toBe(1006);
    });
});

describe('rooms', () => {
    test('broadcast reaches the room, without the sender, until someone leaves', async () => {
        const app = create();
        app.ws('/rooms/:room', (socket, req) => {
            socket.join(req.params.room);
            socket.onMessage((text) => {
                if (text === 'leave') socket.leave(req.params.room).send('left');
                else socket.send(`sent to ${socket.broadcast(req.params.room, text)}`);
            });
        });
        const server = await start(app);
        const [a, b, other] = await Promise.all([connect(server, '/rooms/1'), connect(server, '/rooms/1'), connect(server, '/rooms/2')]);
        a.send('hi');
        expect(await a.next()).toBe('sent to 1');
        expect(await b.next()).toBe('hi');
        expect(app.sockets.broadcast('1', { all: true })).toBe(2);
        expect(await a.next()).toBe('{"all":true}');
        b.send('leave');
        await b.next();
        await b.next();
        expect(app.sockets.in('1')).toHaveLength(1);
        expect(app.sockets.size).toBe(3);
        other.close();
        await other.closed;
        await new Promise((resolve) => { setTimeout(resolve, 20); });
        expect(app.sockets.in('2')).toEqual([]);
        expect(app.sockets.size).toBe(2);
        expect(app.sockets.broadcast('nobody', 'x')).toBe(0);
    });

    test('closeRoom() closes the connections of one room, after the messages before it', async () => {
        const app = create();
        app.ws('/rooms/:room', (socket, req) => { socket.join(req.params.room); });
        const server = await start(app);
        const [a, b, other] = await Promise.all([connect(server, '/rooms/1'), connect(server, '/rooms/1'), connect(server, '/rooms/2')]);
        app.sockets.broadcast(1, 'bye');
        expect(app.sockets.closeRoom(1, 4004, 'Room deleted')).toBe(2);
        expect(app.sockets.closeRoom(1)).toBe(0); // They are closing already.
        expect(await a.next()).toBe('bye');
        expect(await Promise.all([a.closed, b.closed])).toEqual([[4004, 'Room deleted'], [4004, 'Room deleted']]);
        expect(other.readyState).toBe(WebSocket.OPEN);
        expect(app.sockets.closeRoom('2')).toBe(1);
        expect(await other.closed).toEqual([1000, '']);
    });

    test('closeRoom() reports a wrong code or reason, also when nobody is in the room', () => {
        const { sockets } = create();
        for (const code of [0, 999, 1005, 1006, 2000, 5000, '4000', null]) expect(() => sockets.closeRoom('a', code)).toThrow('code');
        expect(() => sockets.closeRoom('a', 4000, 'ก'.repeat(42))).toThrow('123 bytes');
        expect(() => sockets.closeRoom('a', 4000, 5)).toThrow('reason');
        expect(() => sockets.closeRoom({})).toThrow('name of a room');
        expect(sockets.closeRoom('a', 4000, 'ก'.repeat(41))).toBe(0);
    });
});

describe('several processes', () => {
    /** Delivers to everyone who listens, the sender included, like Redis does. */
    function createBus() {
        const listeners = new Set();
        const published = [];
        return {
            listeners,
            published,
            async publish(message) {
                published.push(message);
                for (const [onMessage] of listeners) setImmediate(onMessage, message);
            },
            async subscribe(...callbacks) {
                listeners.add(callbacks);
                return () => listeners.delete(callbacks);
            },
        };
    }

    function createRooms(broker, options) {
        const app = create(options);
        app.sockets.use(broker);
        app.ws('/:room', (socket, req) => {
            socket.join(req.params.room);
            socket.onMessage((data) => socket.send(`sent to ${socket.broadcast(req.params.room, data)}`));
        });
        return app;
    }

    test('a broadcast reaches the room everywhere, once, but not the sender', async () => {
        const bus = createBus();
        const apps = [createRooms(bus), createRooms(bus)];
        const [one, two] = await Promise.all(apps.map(start));
        const [sender, near, far, other] = await Promise.all([connect(one, '/7'), connect(one, '/7'), connect(two, '/7'), connect(two, '/8')]);

        sender.send('สวัสดี\nทุกคน');
        expect(await Promise.all([near.next(), far.next(), sender.next()])).toEqual(['สวัสดี\nทุกคน', 'สวัสดี\nทุกคน', 'sent to 1']);
        sender.send(Buffer.from([0, 10, 255]));
        expect(await Promise.all([near.next(), far.next()])).toEqual([Buffer.from([0, 10, 255]), Buffer.from([0, 10, 255])]);

        const bytes = new Uint8Array([9, 1, 2, 9]).subarray(1, 3);
        expect(apps[0].sockets.broadcast(7, bytes)).toBe(2);
        bytes.fill(0);
        expect(await far.next()).toEqual(Buffer.from([1, 2]));

        // Had anything been sent twice or to the wrong room, it would arrive before these.
        await near.next();
        apps[1].sockets.broadcast(7, { last: true });
        apps[1].sockets.broadcast(8, 'other');
        expect(await Promise.all([near.next(), far.next(), other.next()])).toEqual(['{"last":true}', '{"last":true}', 'other']);
        expect(await sender.next()).toBe('sent to 1');
    });

    test('closeRoom() closes the room everywhere, after the messages before it', async () => {
        const bus = createBus();
        const apps = [createRooms(bus), createRooms(bus)];
        const [one, two] = await Promise.all(apps.map(start));
        const [near, far, other] = await Promise.all([connect(one, '/7'), connect(two, '/7'), connect(two, '/8')]);
        apps[0].sockets.broadcast(7, 'bye');
        expect(apps[0].sockets.closeRoom(7, 4004, 'Room deleted')).toBe(1);
        expect(await far.next()).toBe('bye');
        expect(await Promise.all([near.closed, far.closed])).toEqual([[4004, 'Room deleted'], [4004, 'Room deleted']]);
        expect(other.readyState).toBe(WebSocket.OPEN);

        // A broken message must not take the server down.
        const [[onMessage]] = [...bus.listeners].slice(1);
        for (const wrong of [{ code: 1 }, {}, { code: 4000, reason: 'a'.repeat(200) }]) onMessage(Buffer.from(`${JSON.stringify({ from: 'x', type: 'close', room: '8', ...wrong })}\n`));
        apps[0].sockets.broadcast(8, 'still here');
        expect(await other.next()).toBe('still here');
    });

    test('a failing broker is reported once, and clients of the same process still get messages', async () => {
        const log = jest.spyOn(console, 'error').mockImplementation(() => {});
        const bus = createBus();
        const app = createRooms(bus, { logErrors: true });
        const client = await connect(await start(app), '/1');
        const { publish } = bus;
        await new Promise((resolve) => { setTimeout(resolve, 60); }); // The messages of the start are through.
        for (const broken of [async () => { throw new Error('down'); }, () => { throw new Error('down'); }]) {
            bus.publish = broken;
            expect(app.sockets.broadcast(1, 'a')).toBe(1);
            expect(await client.next()).toBe('a');
        }
        expect(log).toHaveBeenCalledTimes(1);

        bus.publish = publish;
        app.sockets.broadcast(1, 'b');
        await client.next();
        await new Promise(setImmediate);
        const [[onMessage, onError]] = bus.listeners;
        onError(new Error('down again'));
        expect(log).toHaveBeenCalledTimes(2);
        for (const text of ['', 'hello', 'null\n', '{}\n', '{"type":1}\n', '{"type":"from a newer version"}\n', '{"type":"rooms","all":[1]}\n']) onMessage(Buffer.from(text));
        app.sockets.broadcast(1, 'still here');
        expect(await client.next()).toBe('still here');
    });

    test('people are counted in all processes, and are gone when their process closes', async () => {
        const bus = createBus();
        const [first, second] = [createRooms(bus), createRooms(bus)];
        const servers = await Promise.all([first, second].map(start));
        const counted = async (app, expected, room = 1) => {
            for (let i = 0; i < 200 && app.sockets.count(room) !== expected; i++) await new Promise((resolve) => { setTimeout(resolve, 5); });
            expect(app.sockets.count(room)).toBe(expected);
        };
        const [a] = await Promise.all([connect(servers[0], '/1'), connect(servers[0], '/1'), connect(servers[1], '/1'), connect(servers[1], '/2')]);
        await Promise.all([counted(first, 3), counted(second, 3), counted(first, 1, 2)]); // The rooms can arrive in separate messages
        expect([first.sockets.count(2), first.sockets.count('3'), first.sockets.in(1).length]).toEqual([1, 0, 2]);

        const late = createRooms(bus);
        await start(late);
        await counted(late, 3);
        a.close();
        await Promise.all([first, second, late].map((app) => counted(app, 2)));
        await first.close();
        await Promise.all([second, late].map((app) => counted(app, 1)));
    });

    test('a process says goodbye before its onClose hooks close the broker', async () => {
        const bus = createBus();
        const log = jest.spyOn(console, 'error').mockImplementation(() => {});
        let isClosed = false;
        const publish = (message) => {
            if (isClosed) throw new Error('Redis is not connected');
            return bus.publish(message);
        };
        const [first, second] = [createRooms(bus), createRooms({ publish, subscribe: bus.subscribe }, { logErrors: true })];
        second.onClose(() => { isClosed = true; }); // Runs first, because it was added last.
        await start(first);
        await connect(await start(second), '/1');
        const until = async (count) => {
            for (let i = 0; i < 200 && first.sockets.count(1) !== count; i++) await new Promise((resolve) => { setTimeout(resolve, 5); });
            expect(first.sockets.count(1)).toBe(count);
        };
        await until(1);
        await second.close();
        await until(0);
        expect(log).not.toHaveBeenCalled();
    });

    test('a message about someone who joined arrives after they are counted', async () => {
        const bus = createBus();
        const [first, second] = [createRooms(bus), createRooms(bus)];
        first.ws('/join/:room', (socket, req) => { first.sockets.broadcast(socket.join(req.params.room).req.params.room, 'joined'); });
        const servers = await Promise.all([first, second].map(start));
        const client = await connect(servers[1], '/1');
        const seen = [];
        const { _deliver: deliver } = second.sockets;
        second.sockets._deliver = function (...args) {
            seen.push(this.count(1));
            return deliver.apply(this, args);
        };
        await new Promise((resolve) => { setTimeout(resolve, 60); });
        await connect(servers[0], '/join/1');
        expect(await client.next()).toBe('joined');
        expect(seen).toEqual([2]);
    });

    test('onCount() reports changes in every process, and survives a callback that fails', async () => {
        const log = jest.spyOn(console, 'error').mockImplementation(() => {});
        const bus = createBus();
        const apps = [createRooms(bus, { logErrors: true }), createRooms(bus)];
        const reports = [[], []];
        apps[0].sockets.onCount(async () => { throw new Error('broken'); });
        apps.forEach((app, i) => app.sockets.onCount((...args) => reports[i].push(args)));
        const servers = await Promise.all(apps.map(start));
        const until = async (check) => { while (!check()) await new Promise((resolve) => { setTimeout(resolve, 5); }); };

        const [a] = await Promise.all(servers.flatMap((server) => [connect(server, '/1'), connect(server, '/1')]));
        await until(() => reports.every((list) => list.length > 0 && list.at(-1)[1] === 4));
        a.close();
        await until(() => reports.every((list) => list.at(-1)[1] === 3));
        expect(reports.flat().every(([room]) => room === '1')).toBe(true);
        expect(log).toHaveBeenCalledWith(expect.stringContaining('onCount() failed'), expect.any(Error));
        await apps[0].close();
        await until(() => reports[1].at(-1)[1] === 2);

        const alone = create();
        expect(() => alone.sockets.onCount()).toThrow('needs a function');
        const counts = [];
        alone.sockets.onCount((room, count) => counts.push(count));
        alone.ws('/', (socket) => { socket.join('x'); });
        const client = await connect(await start(alone), '/');
        await until(() => counts.length === 1);
        client.close();
        await until(() => counts.length === 2);
        expect(counts).toEqual([1, 0]);
    });

    describe('counts', () => {
        beforeEach(() => jest.useFakeTimers());
        afterEach(() => jest.useRealTimers());

        /** Processes that hear each other, except while `offline` contains one of them. */
        function createCounts(...ids) {
            const offline = new Set();
            const sent = [];
            const all = new Map();
            for (const id of ids) {
                const rooms = new Map();
                const counts = new RoomCounts(id, (header) => {
                    if (offline.has(id)) return;
                    const text = JSON.stringify({ from: id, ...header });
                    sent.push(JSON.parse(text));
                    for (const [other, { counts: target }] of all) if (other !== id && !offline.has(other)) target.receive(JSON.parse(text));
                }, rooms, () => {});
                all.set(id, {
                    counts,
                    set(room, size) {
                        rooms.set(room, { size });
                        counts.change(room);
                        jest.advanceTimersByTime(1);
                    },
                });
            }
            for (const { counts } of all.values()) counts.start();
            jest.advanceTimersByTime(100);
            return { offline, sent, processes: [...all.values()] };
        }

        test('a missed change is noticed and fetched again', () => {
            const { offline, sent, processes: [a, b] } = createCounts('a', 'b');
            a.set('__proto__', 2);
            expect(b.counts.count('__proto__')).toBe(2);
            offline.add('b');
            a.set('x', 1);
            offline.clear();
            a.set('y', 1);
            jest.advanceTimersByTime(100);
            expect(['x', 'y', '__proto__'].map((room) => b.counts.count(room))).toEqual([1, 1, 2]);

            offline.add('b');
            a.set('x', 5);
            offline.clear();
            jest.advanceTimersByTime(5100); // Nothing else happens, so the sign of life has to show it.
            expect(b.counts.count('x')).toBe(5);

            sent.length = 0;
            jest.advanceTimersByTime(60000);
            expect(new Set(sent.map(({ type }) => type))).toEqual(new Set(['alive']));
        });

        test('a process that crashed is forgotten, and one that returns is counted again', () => {
            const { offline, processes: [a, b, c] } = createCounts('a', 'b', 'c');
            a.set('x', 3);
            b.set('x', 1);
            offline.add('a');
            jest.advanceTimersByTime(9000);
            expect(c.counts.count('x')).toBe(4);
            jest.advanceTimersByTime(11001);
            expect(c.counts.count('x')).toBe(1);
            offline.clear();
            jest.advanceTimersByTime(5100);
            expect([a, b, c].map(({ counts }) => counts.count('x'))).toEqual([1, 3, 4]);
        });

        test('processes that ask together get one answer', () => {
            const { sent, processes: [a] } = createCounts('a', 'b');
            sent.length = 0;
            for (const from of ['c', 'd', 'e']) a.counts.receive({ type: 'ask', from });
            a.counts.receive({ type: 'ask', from: 'c', to: 'b' });
            jest.advanceTimersByTime(100);
            expect(sent.filter(({ from }) => from === 'a')).toHaveLength(1);
        });
    });

    test('closing sends the last messages, then stops listening, and the application can start again', async () => {
        const bus = createBus();
        const { publish } = bus;
        const arrived = [];
        bus.publish = async (message) => {
            await new Promise((resolve) => { setTimeout(resolve, 50); });
            await publish(message);
            arrived.push(JSON.parse(message.toString().split('\n')[0]).type);
        };
        const app = createRooms(bus);
        app.ws('/bye/:room', (socket) => { socket.onClose(() => app.sockets.broadcast('news', 'left')); });
        await connect(await start(app), '/bye/1');
        await app.close();
        expect(arrived).toEqual(expect.arrayContaining(['broadcast', 'bye']));
        expect(bus.listeners.size).toBe(0);
        await start(app);
        expect(bus.listeners.size).toBe(1);
    });

    test('mistakes are reported', async () => {
        const app = createRooms(createBus());
        expect(() => app.sockets.use(createBus())).toThrow('already called');
        expect(() => app.sockets.broadcast(undefined, 'a')).toThrow('name of a room');
        // Rooms are found by their name. Two objects are never the same, even with the same id inside.
        for (const use of ['in', 'count', 'closeRoom', 'broadcast']) expect(() => create().sockets[use]({ id: 1 }, 1)).toThrow('must be a text or a number');
        const plain = create();
        expect(() => plain.sockets.use({ publish() {} })).toThrow('needs a broker');
        await start(plain);
        expect(() => plain.sockets.use(createBus())).toThrow('too late');
        expect(() => rapidfyJs.redisBroker({})).toThrow('redis or ioredis');
        expect(() => rapidfyJs.redisBroker({ publish() {}, duplicate() {} }, { channel: '' })).toThrow('channel');
    });
});

describe('redisBroker() with a cluster client of the redis package', () => {
    const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

    /** Like createCluster(): a subscription is on one node, chosen by chance, and stays there when it fails. */
    function createCluster(nodes, choices) {
        const open = new Set();
        const attempts = [];
        const client = {
            nodeClient() {},
            masters: [],
            async publish(channel, message) {
                for (const { node, receive } of open) if (nodes[node]) receive(Buffer.from(message));
            },
            duplicate(options) {
                expect(options).toEqual({ minimizeConnections: true });
                const listener = Object.assign(new EventEmitter(), {
                    node: choices.shift(),
                    async connect() {},
                    async subscribe(channel, receive) {
                        attempts.push(listener.node);
                        listener.receive = receive;
                        open.add(listener);
                        if (nodes[listener.node]) return;
                        listener.emit('node-error', new Error(`${listener.node} is down`));
                        await new Promise(() => {}); // It goes on trying the same node.
                    },
                    destroy: () => open.delete(listener),
                });
                return listener;
            },
        };
        return { client, open, attempts, fail(node) {
            nodes[node] = false;
            for (const listener of [...open]) if (listener.node === node) for (let i = 0; i < 3; i++) listener.emit('node-error', new Error(`${node} is down`));
        } };
    }

    test('listens on another node when the one it uses fails', async () => {
        const { client, open, attempts, fail } = createCluster({ a: true, b: true, c: false }, ['a', 'c', 'a', 'b']);
        const received = [];
        const errors = [];
        const stop = await rapidfyJs.redisBroker(client).subscribe((message) => received.push(String(message)), (err) => errors.push(err.message));
        fail('a');
        while (attempts.length < 4) await sleep(10);
        await sleep(10);
        await client.publish('rapidfy:sockets', 'hello');
        expect(attempts).toEqual(['a', 'c', 'a', 'b']);
        expect(received).toEqual(['hello']);
        expect(errors).toEqual(['a is down']);
        stop();
        expect(open.size).toBe(0);
    });

    test('starts on another node when the first one is down, and gives up in the end', async () => {
        const { client, open } = createCluster({ a: true, b: false }, ['b', 'a']);
        const stop = await rapidfyJs.redisBroker(client).subscribe(() => {}, () => {});
        expect([...open].map(({ node }) => node)).toEqual(['a']);
        stop();
        const lost = createCluster({ b: false }, Array(100).fill('b'));
        await expect(rapidfyJs.redisBroker(lost.client, { timeout: 300 }).subscribe(() => {}, () => {})).rejects.toThrow('could not connect to Redis: b is down');
        expect(lost.open.size).toBe(0);
    });

    test.each(['redis', 'ioredis'])('publishes through one node, and changes it when it fails (%s)', async (library) => {
        const sent = [];
        const createNode = (name, isUp) => ({ name, isReady: isUp, status: isUp ? 'ready' : 'reconnecting', publish: async () => { sent.push(name); } });
        let nodes = [createNode('a', false), createNode('b', true), createNode('c', true)];
        const client = { duplicate() {}, publish: async () => { sent.push('any'); } };
        if (library === 'redis') Object.defineProperty(client, 'masters', { get: () => [{}, ...nodes.map((node) => ({ client: node }))] }).nodeClient = () => {};
        else Object.assign(client, { call() {}, status: 'ready', isCluster: true, nodes: () => nodes });
        const broker = rapidfyJs.redisBroker(client);
        const publish = async () => { for (let i = 0; i < 20; i++) await broker.publish('hi'); return new Set(sent.splice(0)); };

        const [first, ...others] = await publish();
        expect(['b', 'c']).toContain(first);
        expect(others).toEqual([]);
        const second = first === 'b' ? 'c' : 'b';
        Object.assign(nodes.find(({ name }) => name === first), { isReady: false, status: 'reconnecting' });
        expect(await publish()).toEqual(new Set([second]));
        nodes = [createNode('d', true)]; // The others have left the cluster.
        expect(await publish()).toEqual(new Set(['d']));
        nodes = []; // With minimizeConnections there may be no connection yet.
        expect(await publish()).toEqual(new Set(['any']));
    });

    test('stops while it is looking for another node', async () => {
        const { client, open, attempts, fail } = createCluster({ a: true, b: false }, ['a', ...Array(100).fill('b')]);
        const stop = await rapidfyJs.redisBroker(client).subscribe(() => {}, () => {});
        fail('a');
        while (attempts.length < 2) await sleep(5);
        stop();
        await sleep(300);
        const count = attempts.length;
        await sleep(300);
        expect(attempts).toHaveLength(count);
        expect(open.size).toBe(0);
    });
});

describe('opening a connection', () => {
    test('middleware of the application, the router and the route can refuse', async () => {
        const app = create();
        const auth = rapidfyJs.auth({ secret: 'a'.repeat(32) });
        const opened = [];
        const router = rapidfyJs.Router({ prefix: '/staff' });
        router.use(auth.requireLogin);
        router.ws('/live', auth.requireRole('admin'), (socket, req) => { opened.push(req.user.sub); socket.send('welcome'); });
        app.use(router);
        const server = await start(app);
        const as = (roles) => ({ headers: { authorization: `Bearer ${auth.sign({ sub: 7, roles })}` } });

        await expect(connect(server, '/staff/live')).rejects.toMatchObject({ status: 401, headers: { 'www-authenticate': 'Bearer' }, body: { message: 'Login required' } });
        await expect(connect(server, '/staff/live', as(['member']))).rejects.toMatchObject({ status: 403 });
        expect(opened).toEqual([]);
        expect(await (await connect(server, '/staff/live', as(['admin']))).next()).toBe('welcome');
        expect(opened).toEqual([7]);
    });

    test('a path guard and a rate limit apply too', async () => {
        const app = create();
        app.use('/private', () => { throw new rapidfyJs.HttpError(401); });
        app.use(rapidfyJs.rateLimit({ max: 1 }));
        app.ws('/private/a', () => {});
        app.ws('/open', () => {});
        const server = await start(app);
        await expect(connect(server, '/%70rivate/a')).rejects.toMatchObject({ status: 401 });
        await connect(server, '/open');
        await expect(connect(server, '/open')).rejects.toMatchObject({ status: 429 });
    });

    test('other websites are refused unless they are listed', async () => {
        const app = create();
        app.ws('/', () => {});
        app.ws('/listed', { origin: ['https://shop.com'] }, () => {});
        app.ws('/any', { origin: '*' }, () => {});
        const server = await start(app);
        await connect(server, '/', { origin: server.base });
        await expect(connect(server, '/', { origin: 'https://evil.com' })).rejects.toMatchObject({ status: 403 });
        await expect(connect(server, '/', { origin: 'null' })).rejects.toMatchObject({ status: 403 });
        await connect(server, '/listed', { origin: 'https://shop.com' });
        await expect(connect(server, '/listed', { origin: server.base })).rejects.toMatchObject({ status: 403 });
        await connect(server, '/any', { origin: 'https://evil.com' });
        // Version 8 sends the origin in another header.
        await expect(connect(server, '/', { protocolVersion: 8, origin: 'https://evil.com' })).rejects.toMatchObject({ status: 426 });
    });

    test('validates the path and the query', async () => {
        const app = create();
        app.ws('/:id', { schema: { params: { id: 'required|integer' }, query: { name: 'required' } } }, (socket, req) => { socket.send(req.valid); });
        const server = await start(app);
        await expect(connect(server, '/x?name=a')).rejects.toMatchObject({ status: 400, body: { errors: { id: expect.any(Array) } } });
        expect(JSON.parse(await (await connect(server, '/5?name=a')).next())).toEqual({ params: { id: 5 }, query: { name: 'a' } });
    });

    test('headers and cookies set by middleware reach the client', async () => {
        const app = create();
        app.use(rapidfyJs.requestId());
        app.use((req, res, next) => { res.cookie('a', '1').cookie('b', '2').set('Content-Type', 'text/plain'); return next(); });
        app.ws('/', () => {});
        const { headers } = await connect(await start(app), '/');
        expect(headers['set-cookie']).toHaveLength(2);
        expect(headers['x-request-id']).toMatch(/-/);
        expect(headers['content-type']).toBeUndefined();
    });

    test('protocols', async () => {
        const app = create();
        app.ws('/', { protocols: ['v2', 'v1'] }, (socket) => { socket.send(socket.protocol); });
        const client = await connect(await start(app), '/', { protocols: ['v1', 'v2'] });
        expect(client.protocol).toBe('v2');
        expect(await client.next()).toBe('v2');
    });

    test('static files and a single-page application do not answer instead', async () => {
        const app = create();
        app.use(rapidfyJs.static(`${__dirname}/../examples/public`, { spa: true }));
        app.ws('/', (socket) => { socket.send('root'); });
        app.ws('/chat', (socket) => { socket.send('chat'); });
        const server = await start(app);
        expect(await (await connect(server, '/')).next()).toBe('root');
        expect(await (await connect(server, '/chat')).next()).toBe('chat');
        expect((await server.fetch('/')).status).toBe(200);
    });

    test('logger writes one line', async () => {
        const app = create();
        const lines = [];
        app.use(rapidfyJs.logger({ format: 'json', stream: { write: (line) => lines.push(JSON.parse(line)) } }));
        app.ws('/ok', () => {});
        const server = await start(app);
        await connect(server, '/ok');
        await expect(connect(server, '/missing')).rejects.toMatchObject({ status: 404 });
        await new Promise((resolve) => { setTimeout(resolve, 20); });
        expect(lines.map(({ url, status, aborted }) => [url, status, aborted])).toEqual([['/ok', 101, undefined], ['/missing', 404, undefined]]);
    });

    test('normal requests to a WebSocket address, and the reverse', async () => {
        const app = create();
        app.ws('/live', () => {});
        app.get('/both', (req, res) => res.send('page'));
        app.ws('/both', (socket) => { socket.send('socket'); });
        app.all('/page', (req, res) => res.send('page'));
        const server = await start(app);
        const response = await server.fetch('/live');
        expect([response.status, response.headers.get('upgrade')]).toEqual([426, 'websocket']);
        expect(await (await server.fetch('/both')).text()).toBe('page');
        expect((await server.fetch('/both', { method: 'POST' })).headers.get('allow')).toBe('GET, HEAD, OPTIONS');
        expect(await (await connect(server, '/both')).next()).toBe('socket');
        await expect(connect(server, '/page')).rejects.toMatchObject({ status: 404 });
        expect(app.routes().map((route) => route.method)).toContain('WS');
        app.docs();
        expect(Object.keys((await server.json('/openapi.json')).body.paths)).toEqual(['/both']);
    });

    test('broken handshakes get an answer and the server stays up', async () => {
        const app = create();
        app.ws('/', () => {});
        const server = await start(app);
        expect(await server.raw(`GET / HTTP/1.1\r\n${HANDSHAKE.replace('dGhl', '')}\r\n`)).toMatch(/^HTTP\/1.1 400 /);
        expect(await server.raw(`GET /%zz HTTP/1.1\r\n${HANDSHAKE}\r\n`)).toMatch(/^HTTP\/1.1 400 /);
        await connect(server, '/');
    });

    test('a client that leaves during the middleware does no harm', async () => {
        const app = create();
        let opened = false;
        let finished;
        const done = new Promise((resolve) => { finished = resolve; });
        app.use(async (req, res, next) => {
            await new Promise((resolve) => { setTimeout(resolve, 60); });
            await next();
            finished();
        });
        app.ws('/', () => { opened = true; });
        const server = await start(app);
        const socket = net.connect(server.port, '127.0.0.1', () => {
            socket.write(`GET / HTTP/1.1\r\n${HANDSHAKE}\r\n`);
            setTimeout(() => socket.resetAndDestroy(), 20);
        });
        await done;
        expect(opened).toBe(false);
        expect(app.sockets.size).toBe(0);
    });

    test('mistakes fail at start-up', () => {
        const app = create();
        expect(() => app.ws('/')).toThrow('at least one handler');
        expect(() => app.ws('/', { orgin: '*' }, () => {})).toThrow("unknown option 'orgin'");
        expect(() => app.ws('/', { schema: { body: { a: 'required' } } }, () => {})).toThrow('no body');
        expect(() => app.ws('/', { maxPayload: 'big' }, () => {})).toThrow('Invalid size');
    });
});

describe('ending a connection', () => {
    test('onClose gets the code, also when it is registered too late', async () => {
        const app = create();
        const seen = [];
        let finish;
        const done = new Promise((resolve) => { finish = resolve; });
        app.ws('/', async (socket) => {
            socket.onClose((code, reason) => seen.push([code, reason]));
            await new Promise((resolve) => { setTimeout(resolve, 60); });
            socket.join('late');
            socket.onClose((code) => { seen.push(code); finish(); });
        });
        const client = await connect(await start(app), '/');
        client.close(4001, 'bye');
        await done;
        expect(seen).toEqual([[4001, 'bye'], 4001]);
        expect(app.sockets.in('late')).toEqual([]);
    });

    test('clients that stop answering are dropped, others stay', async () => {
        const app = create();
        app.ws('/', { heartbeat: 40 }, () => {});
        const server = await start(app);
        const alive = await connect(server, '/');
        const dead = await connect(server, '/', { autoPong: false });
        expect((await dead.closed)[0]).toBe(1006);
        expect(alive.readyState).toBe(WebSocket.OPEN);
    });

    test('app.close() says goodbye, then runs the onClose hooks', async () => {
        const app = create();
        const order = [];
        app.onClose(() => { order.push('hook'); });
        app.ws('/', (socket) => {
            socket.onClose(async () => {
                await new Promise((resolve) => { setTimeout(resolve, 30); });
                order.push('socket');
            });
        });
        const client = await connect(await start(app), '/');
        await app.close();
        expect(await client.closed).toEqual([1001, 'Server is shutting down']);
        expect(order).toEqual(['socket', 'hook']);
    });

    test('app.close() does not wait for silent clients or unfinished handshakes', async () => {
        const app = create();
        app.ws('/', () => {});
        app.ws('/slow', () => new Promise(() => {}), () => {});
        const server = await start(app);
        const open = (path) => new Promise((resolve) => {
            const socket = net.connect(server.port, '127.0.0.1', () => socket.write(`GET ${path} HTTP/1.1\r\n${HANDSHAKE}\r\n`));
            socket.on('error', () => {});
            setTimeout(() => resolve(socket), 50);
        });
        await Promise.all([open('/'), open('/slow')]);
        const before = Date.now();
        await app.close({ timeout: 100 });
        expect(Date.now() - before).toBeLessThan(1000);
    });
});

describe('servers', () => {
    test('another WebSocket library can share the server', async () => {
        const app = create();
        app.ws('/ours', (socket) => { socket.send('ours'); });
        const server = await start(app);
        const wss = new WebSocketServer({ noServer: true });
        app.server.on('upgrade', (req, socket, head) => {
            if (req.url === '/theirs') wss.handleUpgrade(req, socket, head, (ws) => ws.send('theirs'));
        });
        expect(await (await connect(server, '/theirs')).next()).toBe('theirs');
        expect(await (await connect(server, '/ours')).next()).toBe('ours');
    });

    test('works in a server of your own, and with routes added later', async () => {
        const app = create();
        const own = http.createServer(app.handleRequest).on('upgrade', app.handleUpgrade);
        await new Promise((resolve) => { own.listen(0, '127.0.0.1', resolve); });
        app.ws('/', (socket) => { socket.send('own'); });
        const client = await connect({ port: own.address().port }, '/');
        expect(await client.next()).toBe('own');
        await app.close();
        expect((await client.closed)[0]).toBe(1001);
        await expect(connect({ port: own.address().port }, '/')).rejects.toMatchObject({ status: 503 });
        await new Promise((resolve) => { own.close(resolve); });
    });

    const H2C = 'POST /data HTTP/1.1\r\nHost: a\r\nConnection: Upgrade, HTTP2-Settings, close\r\nUpgrade: h2c\r\nHTTP2-Settings: AAMAAABkAAQAoAAAAAIAAAAA\r\nContent-Type: application/json\r\nContent-Length: 7\r\n\r\n{"a":1}';

    test('a request that offers HTTP/2 is answered normally', async () => {
        const app = create();
        app.use(rapidfyJs.json());
        app.ws('/', () => {});
        app.post('/data', (req, res) => res.json(req.body));
        const server = await start(app);
        expect(await server.raw(H2C)).toMatch(/^HTTP\/1.1 200 [^]*\{"a":1\}$/);
    });

    test('also where Node.js cannot decide about upgrades itself', async () => {
        const app = create();
        app.use(rapidfyJs.json());
        app.post('/data', (req, res) => res.json({ ...req.body, upgrade: req.headers.upgrade }));
        const server = http.createServer(app.handleRequest);
        server.on('upgrade', (req, socket, head) => {
            expect(isWebSocketRequest(req)).toBe(false);
            replayWithoutUpgrade(req, socket, head, server);
        });
        await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
        const answer = await new Promise((resolve, reject) => {
            const socket = net.connect(server.address().port, '127.0.0.1', () => {
                socket.write(H2C.slice(0, -4)); // The body arrives in two parts.
                setTimeout(() => socket.write(H2C.slice(-4)), 20);
            });
            let data = '';
            socket.on('data', (chunk) => { data += chunk; });
            socket.on('end', () => resolve(data));
            socket.on('error', reject);
        });
        expect(answer).toMatch(/^HTTP\/1.1 200 [^]*\{"a":1\}$/);
        await new Promise((resolve) => { server.close(resolve); });
    });
});

test('a room has one name, as a number or as text', async () => {
    const app = create();
    app.ws('/:id', { schema: { params: { id: 'integer' } } }, (socket, req) => {
        socket.join(req.valid.params.id);
        socket.onMessage(() => socket.leave(req.params.id));
    });
    const client = await connect(await start(app), '/5');
    expect([app.sockets.broadcast('5', 'a'), app.sockets.broadcast(5, 'b'), app.sockets.in('5').length]).toEqual([1, 1, 1]);
    expect([await client.next(), await client.next()]).toEqual(['a', 'b']);
    client.send('leave');
    while (app.sockets.in(5).length > 0) await new Promise((resolve) => setTimeout(resolve, 5));
});

describe('closeOnExpiry', () => {
    const secret = 'a'.repeat(32);
    /** Connects with a new token to a route that closes on expiry. */
    async function open(options, guard = 'requireLogin') {
        const app = create();
        const auth = rapidfyJs.auth({ secret, ...options });
        app.ws('/', (req, res, next) => (guard ? auth[guard](req, res, next) : next()), (socket) => {
            auth.closeOnExpiry(socket);
            socket.send('ready');
        });
        const server = await start(app);
        return connect(server, '/', guard === 'requireLogin' ? { headers: { authorization: `Bearer ${auth.sign({ sub: 1 })}` } } : {});
    }
    const isOpenLater = async (client) => {
        await client.next();
        await new Promise((resolve) => setTimeout(resolve, 50));
        return client.readyState === WebSocket.OPEN;
    };

    test('closes when the token ends, whatever loadUser returns', async () => {
        const client = await open({ expiresIn: 2, loadUser: () => ({ id: 1 }) });
        expect(await isOpenLater(client)).toBe(true);
        expect(await client.closed).toEqual([4001, 'Token expired']);
    });

    test('a token that lasts longer than a timer can does not close at once', async () => {
        expect(await isOpenLater(await open({ expiresIn: '60d' }))).toBe(true);
    });

    test('visitors of optionalLogin stay; a route without login is a mistake', async () => {
        expect(await isOpenLater(await open({}, 'optionalLogin'))).toBe(true);
        expect((await (await open({}, null)).closed)[0]).toBe(1011);
    });
});
