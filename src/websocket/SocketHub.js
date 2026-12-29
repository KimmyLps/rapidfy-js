'use strict';

/** Turns data into something to send: text and bytes stay as they are, everything else becomes JSON. */
function encode(data) {
    if (ArrayBuffer.isView(data) || data instanceof ArrayBuffer) return { payload: data, binary: true };
    const text = typeof data === 'string' ? data : JSON.stringify(data === undefined ? null : data);
    return { payload: Buffer.from(text), binary: false };
}

/** Ids are numbers in a database and text in a path, but mean the same room. */
const toRoom = (name) => (typeof name === 'number' ? String(name) : name);

/** The open WebSocket connections of one application, and the rooms they are in. */
class SocketHub {
    constructor() {
        this._connections = new Set();
        this._rooms = new Map();
        /** Network sockets that asked for a WebSocket but have no answer yet. */
        this._handshakes = new Set();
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
     * Sends one message to everyone in a room.
     * @param {string|number} room
     * @param {*} data - Objects become JSON.
     * @param {object} [options] - { except: socket }
     * @returns {number} How many connections it was sent to.
     */
    broadcast(room, data, { except } = {}) {
        const message = encode(data);
        let count = 0;
        for (const connection of this.in(room)) {
            if (connection !== except && connection._write(message)) count++;
        }
        return count;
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
