'use strict';

const { randomUUID } = require('crypto');

/** How long close() waits for messages that are still on their way to the broker. */
const FLUSH_TIMEOUT = 1000;
const NEWLINE = 10;

/** Turns data into something to send: text and bytes stay as they are, everything else becomes JSON. */
function encode(data) {
    if (ArrayBuffer.isView(data) || data instanceof ArrayBuffer) return { payload: data, binary: true };
    const text = typeof data === 'string' ? data : JSON.stringify(data === undefined ? null : data);
    return { payload: Buffer.from(text), binary: false };
}

/** Ids are numbers in a database and text in a path, but mean the same room. */
const toRoom = (name) => (typeof name === 'number' ? String(name) : name);

const toBuffer = (data) => {
    if (Buffer.isBuffer(data)) return data;
    return ArrayBuffer.isView(data) ? Buffer.from(data.buffer, data.byteOffset, data.byteLength) : Buffer.from(data);
};

/** The open WebSocket connections of one application, and the rooms they are in. */
class SocketHub {
    /** @param {import('../core/Application')} app */
    constructor(app) {
        this._app = app;
        this._connections = new Set();
        this._rooms = new Map();
        /** Network sockets that asked for a WebSocket but have no answer yet. */
        this._handshakes = new Set();
        this._id = randomUUID();
        this._broker = null;
        this._brokerFailed = false;
        this._publishing = new Set();
    }

    /** Number of open connections. */
    get size() {
        return this._connections.size;
    }

    [Symbol.iterator]() {
        return this._connections.values();
    }

    /** Connections in a room. */
    in(room) {
        return [...(this._rooms.get(toRoom(room)) || [])];
    }

    /**
     * Lets broadcasts reach the rooms of other processes too.
     * @param {{ publish: Function, subscribe: Function }} broker - redisBroker(client), or one of your own:
     *   publish(buffer) sends a message to every process; subscribe(onMessage, onError) receives them and
     *   returns a function that stops it.
     */
    use(broker) {
        if (!broker || typeof broker.publish !== 'function' || typeof broker.subscribe !== 'function') {
            throw new TypeError('sockets.use() needs a broker with publish() and subscribe(), such as redisBroker(client)');
        }
        if (this._broker) throw new Error('sockets.use() was already called');
        const app = this._app;
        if (app._starting || (app.server && !app._closing)) throw new Error('sockets.use() is too late: the application has already started');
        this._broker = broker;

        let unsubscribe;
        app.onStart(async () => {
            unsubscribe = await broker.subscribe((message) => this._receive(message), (err) => this._reportBroker(err));
        });
        app.onClose(async () => {
            let timer;
            const expired = new Promise((resolve) => { timer = setTimeout(resolve, FLUSH_TIMEOUT); });
            await Promise.race([Promise.all(this._publishing), expired]);
            clearTimeout(timer);
            if (typeof unsubscribe === 'function') await unsubscribe();
            unsubscribe = undefined;
        });
        return this;
    }

    /**
     * Sends one message to everyone in a room, with use() also in other processes.
     * @param {string|number} room
     * @param {*} data - Objects become JSON.
     * @param {object} [options] - { except: socket }
     * @returns {number} How many connections of this process it was sent to.
     */
    broadcast(room, data, { except } = {}) {
        const message = encode(data);
        if (this._broker) this._publish(toRoom(room), message);
        return this._deliver(room, message, except);
    }

    _deliver(room, message, except) {
        let count = 0;
        for (const connection of this.in(room)) {
            if (connection !== except && connection._write(message)) count++;
        }
        return count;
    }

    _publish(room, { payload, binary }) {
        if (typeof room !== 'string') throw new TypeError('The name of a room must be a text or a number');
        const header = Buffer.from(`${JSON.stringify({ from: this._id, room, binary })}\n`);
        // Copied right here, so the caller may change the bytes afterwards.
        const message = Buffer.concat([header, toBuffer(payload)]);
        const sending = (async () => this._broker.publish(message))()
            .catch((err) => this._reportBroker(err))
            .finally(() => this._publishing.delete(sending));
        this._publishing.add(sending);
    }

    /** A message from the broker, which also returns our own. */
    _receive(data) {
        let header;
        const message = toBuffer(data);
        const end = message.indexOf(NEWLINE);
        try {
            header = JSON.parse(message.subarray(0, end));
        } catch {
            header = null;
        }
        if (end === -1 || !header || typeof header.room !== 'string') {
            this._reportBroker(new Error('Received a message that is not from RapidfyJS. Does another program use the same channel?'));
            return;
        }
        this._brokerFailed = false;
        if (header.from === this._id) return;
        this._deliver(header.room, { payload: message.subarray(end + 1), binary: header.binary === true });
    }

    /** Clients of this process still get their messages, so a failure is reported once until it is over. */
    _reportBroker(err) {
        if (this._brokerFailed) return;
        this._brokerFailed = true;
        if (this._app.settings.logErrors !== false) {
            console.error('[RapidfyJS] WebSocket messages do not reach other processes:', err);
        }
    }

    _join(room, connection) {
        if (!this._rooms.has(room)) this._rooms.set(room, new Set());
        this._rooms.get(room).add(connection);
    }

    _leave(room, connection) {
        const members = this._rooms.get(room);
        if (!members) return;
        members.delete(connection);
        if (members.size === 0) this._rooms.delete(room);
    }

    /** Says goodbye to every client and waits for their onClose callbacks, but no longer than `timeout`. */
    async _close(timeout) {
        const connections = [...this._connections];
        for (const connection of connections) connection.close(1001, 'Server is shutting down');
        let timer;
        const expired = new Promise((resolve) => {
            timer = setTimeout(() => {
                for (const connection of this._connections) connection.terminate();
                for (const socket of this._handshakes) socket.destroy();
                resolve();
            }, timeout);
        });
        const done = Promise.all([
            ...connections.map((connection) => connection._done),
            ...[...this._handshakes].map((socket) => new Promise((resolve) => { socket.once('close', resolve); })),
        ]);
        await Promise.race([done, expired]);
        clearTimeout(timer);
    }
}

module.exports = { SocketHub, encode, toRoom };
