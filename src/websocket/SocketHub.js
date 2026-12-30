'use strict';

const { randomUUID } = require('crypto');
const RoomCounts = require('./RoomCounts');

/** How long close() waits for messages that are still on their way to the broker. */
const FLUSH_TIMEOUT = 1000;
const NEWLINE = 10;

/** Turns data into something to send: text and bytes stay as they are, everything else becomes JSON. */
function encode(data) {
    if (ArrayBuffer.isView(data) || data instanceof ArrayBuffer) return { payload: data, binary: true };
    const text = typeof data === 'string' ? data : JSON.stringify(data === undefined ? null : data);
    return { payload: Buffer.from(text), binary: false };
}

/** Fails on what a WebSocket cannot close with, before anything is sent to other processes. */
function assertClosing(code, reason) {
    const isValid = Number.isInteger(code) && ((code >= 1000 && code <= 1014 && ![1004, 1005, 1006].includes(code)) || (code >= 3000 && code <= 4999));
    if (!isValid) throw new TypeError(`The code to close a WebSocket with must be 1000 or from 4000 to 4999, not ${code}`);
    if (typeof reason !== 'string') throw new TypeError('The reason to close a WebSocket must be a text');
    if (Buffer.byteLength(reason) > 123) throw new RangeError('The reason to close a WebSocket can have at most 123 bytes');
}

/** Ids are numbers in a database and text in a path, but mean the same room. */
const toRoom = (name) => {
    // Two objects with the same id, such as an ObjectId of MongoDB, would be two different rooms.
    if (typeof name === 'object' && name !== null) throw new TypeError('The name of a room must be a text or a number');
    return typeof name === 'number' ? String(name) : name;
};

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
        this._counts = new RoomCounts(this._id, (header) => this._send(header), this._rooms, (rooms) => this._reportCounts(rooms));
        this._onCount = [];
    }

    /** Number of open connections. */
    get size() {
        return this._connections.size;
    }

    [Symbol.iterator]() {
        return this._connections.values();
    }

    /**
     * Number of connections in a room, with use() those of all processes together. Changes in other
     * processes arrive a moment later; one that crashed counts for up to 20 seconds.
     */
    count(room) {
        const members = this._rooms.get(toRoom(room));
        return (members ? members.size : 0) + this._counts.count(toRoom(room));
    }

    /**
     * Runs shortly after the number of connections in a room changed, in any process: (room, count).
     * Every process runs its own callbacks, so tell only the clients of this one: app.sockets.in(room).
     */
    onCount(callback) {
        if (typeof callback !== 'function') throw new TypeError('onCount() needs a function');
        this._onCount.push(callback);
        return this;
    }

    async _reportCounts(rooms) {
        for (const room of rooms) {
            for (const callback of this._onCount) {
                try {
                    await callback(room, this.count(room));
                } catch (err) {
                    this._logError('sockets.onCount() failed', err);
                }
            }
        }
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
            this._counts.start();
        });
        app.onClose(async () => {
            await this._flush(); // Other hooks may have sent something.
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

    /**
     * Closes the connections of everyone in a room, with use() also in other processes. It does not keep
     * anybody from joining again.
     * @param {string|number} room
     * @param {number} [code=1000] - Use codes from 4000 to 4999 for your own reasons.
     * @param {string} [reason] - At most 123 bytes.
     * @returns {number} How many connections of this process it closed.
     */
    closeRoom(room, code = 1000, reason = '') {
        const name = toRoom(room);
        if (typeof name !== 'string') throw new TypeError('The name of a room must be a text or a number');
        assertClosing(code, reason);
        if (this._broker) this._send({ type: 'close', room: name, code, reason });
        return this._closeRoom(name, code, reason);
    }

    _closeRoom(room, code, reason) {
        const open = this.in(room).filter((connection) => !connection.closed);
        for (const connection of open) connection.close(code, reason);
        return open.length;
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
        this._counts.flush(); // Whoever reads "Ann joined" should count Ann already.
        this._send({ type: 'broadcast', room, binary }, payload);
    }

    /** Sends a message to the other processes: a line of JSON, then the payload. */
    _send(header, payload = '') {
        const line = Buffer.from(`${JSON.stringify({ from: this._id, ...header })}\n`);
        // Copied right here, so the caller may change the bytes afterwards.
        const message = Buffer.concat([line, toBuffer(payload)]);
        const sending = (async () => this._broker.publish(message))()
            .catch((err) => this._reportBroker(err))
            .finally(() => this._publishing.delete(sending));
        this._publishing.add(sending);
    }

    /** Waits until the broker has the messages, but not forever. */
    async _flush() {
        let timer;
        const expired = new Promise((resolve) => { timer = setTimeout(resolve, FLUSH_TIMEOUT); });
        await Promise.race([Promise.all(this._publishing), expired]);
        clearTimeout(timer);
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
        if (end === -1 || !header || typeof header.type !== 'string') {
            this._reportBroker(new Error('Received a message that is not from RapidfyJS. Does another program use the same channel?'));
            return;
        }
        this._brokerFailed = false;
        if (header.from === this._id) return;
        if (header.type === 'broadcast') {
            this._deliver(header.room, { payload: message.subarray(end + 1), binary: header.binary === true });
        } else if (header.type === 'close') {
            try {
                assertClosing(header.code, header.reason);
                this._closeRoom(header.room, header.code, header.reason);
            } catch (err) {
                this._reportBroker(err);
            }
        } else if (['rooms', 'alive', 'ask', 'bye'].includes(header.type)) {
            try {
                this._counts.receive(header);
            } catch (err) {
                this._reportBroker(err); // A list in a form that only another version understands.
            }
        } // Anything else comes from a newer version, while servers are being updated.
    }

    /** Clients of this process still get their messages, so a failure is reported once until it is over. */
    _reportBroker(err) {
        if (this._brokerFailed) return;
        this._brokerFailed = true;
        this._logError('WebSocket messages do not reach other processes', err);
    }

    /** Writes to the log of app.observe(), or else to the console. */
    _logError(message, err) {
        const { settings, _observer: observer } = this._app;
        if (settings.logErrors === false) return;
        if (observer && observer.settings.logs.enabled) observer.log.error(message, { err });
        else console.error(`[RapidfyJS] ${message}:`, err);
    }

    _join(room, connection) {
        if (!this._rooms.has(room)) this._rooms.set(room, new Set());
        this._rooms.get(room).add(connection);
        this._counts.change(room);
    }

    _leave(room, connection) {
        const members = this._rooms.get(room);
        if (!members) return;
        members.delete(connection);
        if (members.size === 0) this._rooms.delete(room);
        this._counts.change(room);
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
        // Not in an onClose hook: one of the application may close Redis before that.
        this._counts.stop();
        await this._flush();
    }
}

module.exports = { SocketHub, encode, toRoom };
