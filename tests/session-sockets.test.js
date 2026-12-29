'use strict';

const { WebSocket } = require('ws');
const rapidfyJs = require('..');
const { start, stopAll } = require('./helpers');

const clients = [];
afterEach(async () => {
    jest.restoreAllMocks();
    clients.splice(0).forEach((client) => client.terminate());
    await stopAll();
});

const ENDED = [4002, 'Session ended'];
const create = (sessions) => rapidfyJs.auth({ secret: 's'.repeat(32), expiresIn: '15m', sessions });

/** Starts an application with a WebSocket route; returns a function that opens a connection with a token. */
async function serve(auth, guard = auth.requireLogin) {
    const app = rapidfyJs({ logErrors: false });
    app.ws('/', guard, (socket) => { socket.send('ready'); });
    const { port } = await start(app);
    const connect = (token) => new Promise((resolve, reject) => {
        const client = new WebSocket(`ws://127.0.0.1:${port}/`, token ? { headers: { authorization: `Bearer ${token}` } } : {});
        clients.push(client);
        client.closed = new Promise((done) => { client.on('close', (code, reason) => done([code, reason.toString()])); });
        client.on('message', () => resolve(client));
        client.on('unexpected-response', (request, { statusCode }) => resolve(statusCode));
        client.on('error', reject);
    });
    return Object.assign(connect, { app });
}
const isOpenLater = async (client) => {
    await new Promise((resolve) => { setTimeout(resolve, 50); });
    return client.readyState === WebSocket.OPEN;
};

test('logout closes the WebSockets of that login only', async () => {
    const auth = create(true);
    const connect = await serve(auth);
    const [phone, laptop] = [await auth.login({ sub: 7 }), await auth.login({ sub: 7 })];
    const sockets = [await connect(phone.token), await connect(phone.token), await connect(laptop.token), await connect(auth.sign({ sub: 7 }))];
    await auth.logout(phone.refreshToken);
    expect(await sockets[0].closed).toEqual(ENDED);
    expect(await sockets[1].closed).toEqual(ENDED);
    expect(await isOpenLater(sockets[2])).toBe(true);
    expect(await isOpenLater(sockets[3])).toBe(true);
});

test('logoutAll closes the WebSockets of one user', async () => {
    const auth = create(true);
    const connect = await serve(auth);
    const mine = await connect((await auth.login({ sub: 7 })).token);
    const other = await connect((await auth.login({ sub: 8 })).token);
    await auth.logoutAll(7);
    expect(await mine.closed).toEqual(ENDED);
    expect(await isOpenLater(other)).toBe(true);
});

test('a stolen refresh token closes them too, a normal refresh does not', async () => {
    const auth = create({ reuseWindow: 0 });
    const connect = await serve(auth);
    const { token, refreshToken } = await auth.login({ sub: 7 });
    const client = await connect(token);
    await auth.refresh(refreshToken);
    expect(await isOpenLater(client)).toBe(true);
    await expect(auth.refresh(refreshToken)).rejects.toThrow('Invalid refresh token');
    expect(await client.closed).toEqual(ENDED);
});

test('also with instantLogout: false and optionalLogin; visitors stay', async () => {
    const auth = create({ instantLogout: false });
    const connect = await serve(auth, auth.optionalLogin);
    const { token, refreshToken } = await auth.login({ sub: 7 });
    const [client, visitor] = [await connect(token), await connect()];
    await auth.logout(refreshToken);
    expect(await client.closed).toEqual(ENDED);
    expect(await isOpenLater(visitor)).toBe(true);
});

test('a logout while the connection is being opened closes it', async () => {
    const auth = create(true);
    const { token, refreshToken } = await auth.login({ sub: 7 });
    const connect = await serve(auth, [auth.requireLogin, async (req, res, next) => {
        await auth.logout(refreshToken);
        await new Promise((resolve) => { setTimeout(resolve, 20); });
        return next();
    }]);
    expect(await (await connect(token)).closed).toEqual(ENDED);
});

test.each(['before', 'after'])('a connection that is lost %s the login is checked is not remembered', async (when) => {
    const memory = rapidfyJs.memorySessions();
    const auth = create({ store: memory });
    let isDone;
    const done = new Promise((resolve) => { isDone = resolve; });
    const lose = async (req, res, next) => {
        const closed = new Promise((resolve) => { req.socket.once('close', resolve); });
        req.socket.destroy();
        await closed;
        return next();
    };
    const finish = (req, res, next) => { isDone(); return next(); };
    const connect = await serve(auth, [...(when === 'before' ? [lose, auth.requireLogin] : [auth.requireLogin, lose]), finish]);
    const { token, refreshToken } = await auth.login({ sub: 7 });
    connect(token).catch(() => {});
    await done;
    const get = jest.spyOn(memory, 'get');
    await auth.logout(refreshToken); // Asks the store about every WebSocket of the session.
    expect(get).not.toHaveBeenCalled();
});

test('a store without messages is asked every minute, once per session, until nobody is connected', async () => {
    const memory = rapidfyJs.memorySessions();
    const store = Object.fromEntries(['create', 'get', 'replace', 'delete', 'deleteUser'].map((name) => [name, (...args) => memory[name](...args)]));
    let check;
    const { setInterval: original } = global;
    jest.spyOn(global, 'setInterval').mockImplementation((callback, ms, ...args) => {
        if (ms === 60000) check = callback;
        return original(callback, ms, ...args);
    });
    const auth = create({ store });
    const connect = await serve(auth);
    const { token } = await auth.login({ sub: 7 });
    const sockets = [await connect(token), await connect(token)];
    const get = jest.spyOn(memory, 'get');

    get.mockImplementationOnce(() => { throw new Error('down'); });
    await check();
    expect(await isOpenLater(sockets[0])).toBe(true);
    get.mockClear();
    await check();
    expect(get).toHaveBeenCalledTimes(1);
    memory.deleteUser('7'); // On another server.
    await check();
    expect(await Promise.all(sockets.map((client) => client.closed))).toEqual([ENDED, ENDED]);
    await new Promise((resolve) => { setTimeout(resolve, 20); });
    get.mockClear();
    await check();
    expect(get).not.toHaveBeenCalled();
});

test('messages of the store: subscribes for the first WebSocket, asks before it closes, and stops with the application', async () => {
    const memory = rapidfyJs.memorySessions();
    const stop = jest.fn();
    let receive;
    const store = Object.assign(memory, {
        publish: jest.fn(async () => { throw new Error('down'); }),
        subscribe: jest.fn(async (onMessage) => { receive = onMessage; return stop; }),
    });
    const auth = create({ store });
    const connect = await serve(auth);
    const { token } = await auth.login({ sub: 7 });
    expect(store.subscribe).not.toHaveBeenCalled();
    const client = await connect(token);
    await connect(token);
    expect(store.subscribe).toHaveBeenCalledTimes(1);

    receive(Buffer.from('nonsense'));
    receive(Buffer.from('null'));
    receive(Buffer.from('{"user":"7"}')); // Anyone may be able to publish, so the message alone closes nothing.
    expect(await isOpenLater(client)).toBe(true);
    memory.deleteUser('7');
    receive(Buffer.from('{"user":"7"}'));
    expect(await client.closed).toEqual(ENDED);

    await auth.logoutAll(7);
    expect(JSON.parse(store.publish.mock.calls[0][0])).toEqual({ user: '7' });
    await connect.app.close();
    expect(stop).toHaveBeenCalledTimes(1);
});

test('without the messages of the store no WebSocket opens, until they are back', async () => {
    const store = Object.assign(rapidfyJs.memorySessions(), {
        publish: async () => {},
        subscribe: jest.fn(async () => {}).mockRejectedValueOnce(new Error('down')),
    });
    const auth = create({ store });
    const connect = await serve(auth);
    const { token } = await auth.login({ sub: 7 });
    expect(await connect(token)).toBe(503);
    expect(await connect(token)).toBeInstanceOf(WebSocket);
});
