'use strict';

const { encode, toRoom } = require('./SocketHub');
const { parseJson } = require('../middleware/body-parsers');

const POLICY_VIOLATION = 1008;
const INVALID_DATA = 1007;
const INTERNAL_ERROR = 1011;

/** A close reason may have 123 bytes at most. */
const toReason = (text) => Buffer.from(String(text)).subarray(0, 120).toString().replace(/\uFFFD$/, '');

/** One WebSocket connection. */
class SocketConnection {
    /**
     * @param {import('ws').WebSocket} ws
     * @param {import('http').IncomingMessage} req - The request that opened the connection.
     * @param {object} options - { json, heartbeat, maxPayload, maxBuffer }
     */
    constructor(ws, req, options) {
        this.req = req;
        /** Names of the rooms this connection is in. */
        this.rooms = new Set();
        this._ws = ws;
        this._hub = req.app.sockets;
        req._webSocket = this;
        this._options = options;
        this._onMessage = [];
        this._onClose = [];
        this._closedWith = null;
        this._waiting = [];
        this._waitingSize = 0;
        this._done = new Promise((resolve) => { this._finish = resolve; });
        this._hub._connections.add(this);

        let isAlive = true;
        ws.on('pong', () => { isAlive = true; });
        ws.on('message', (data, isBinary) => {
            isAlive = true;
            this._receive(data, isBinary);
        });
        ws.on('error', () => {}); // Broken frames and lost connections; ws closes the connection itself.

        let timer;
        if (options.heartbeat > 0) {
            timer = setInterval(() => {
                if (!isAlive) {
                    ws.terminate();
                    return;
                }
                isAlive = false;
                ws.ping();
            }, options.heartbeat);
            timer.unref();
        }

        ws.on('close', (code, reason) => {
            clearInterval(timer);
            this._closedWith = [code, reason.toString()];
            this._waiting = null;
            this._hub._connections.delete(this);
            for (const room of this.rooms) this._hub._leave(room, this);
            this.rooms.clear();
            Promise.all(this._onClose.map((callback) => this._run(callback, ...this._closedWith))).then(this._finish);
        });
    }

    get closed() {
        return this._ws.readyState !== this._ws.OPEN;
    }

    /** The subprotocol both sides agreed on, or ''. */
    get protocol() {
        return this._ws.protocol;
    }

    /**
     * Sends a message. Text and bytes are sent as they are, everything else as JSON.
     * @returns {boolean} false when the connection is closed.
     */
    send(data) {
        return this._write(encode(data));
    }

    _write({ payload, binary }) {
        if (this.closed) return false;
        if (this._ws.bufferedAmount > this._options.maxBuffer) {
            // The client reads slower than we send. Without a limit its messages would fill the memory.
            this._ws.terminate();
            return false;
        }
        this._ws.send(payload, { binary });
        return true;
    }

    /** Runs for every message: (data, { isBinary }). Text arrives as a string, bytes as a Buffer. */
    onMessage(callback) {
        if (typeof callback !== 'function') throw new TypeError('onMessage() needs a function');
        this._onMessage.push(callback);
        this._deliverWaiting();
        return this;
    }

    /** Runs when either side ends the connection: (code, reason). */
    onClose(callback) {
        if (typeof callback !== 'function') throw new TypeError('onClose() needs a function');
        // The client may leave while the handler is still loading something.
        if (this._closedWith) this._run(callback, ...this._closedWith);
        else this._onClose.push(callback);
        return this;
    }

    join(name) {
        if (this.closed) return this;
        const room = toRoom(name);
        this.rooms.add(room);
        this._hub._join(room, this);
        return this;
    }

    leave(name) {
        const room = toRoom(name);
        this.rooms.delete(room);
        this._hub._leave(room, this);
        return this;
    }

    /** Sends a message to everyone else in a room. Returns the number of receivers. */
    broadcast(room, data) {
        return this._hub.broadcast(room, data, { except: this });
    }

    /**
     * @param {number} [code=1000] - 1000, or your own from 4000 to 4999.
     * @param {string} [reason] - At most 123 bytes.
     */
    close(code = 1000, reason = '') {
        this._ws.close(code, reason);
    }

    /** Cuts the connection without saying goodbye. */
    terminate() {
        this._ws.terminate();
    }

    /** Runs the route's handler. Messages that arrive before it calls onMessage() are kept for it. */
    async _start(handler) {
        await this._run(handler, this, this.req);
        this._deliverWaiting();
        this._waiting = null;
    }

    _receive(data, isBinary) {
        if (this.closed) return; // Whatever arrives after close() is of no interest.
        if (this._onMessage.length > 0) {
            this._deliver(data, isBinary);
        } else if (this._waiting) {
            this._waitingSize += data.length + 64;
            if (this._waitingSize <= this._options.maxPayload + 64) this._waiting.push([data, isBinary]);
            else this.close(POLICY_VIOLATION, 'Too many messages before the server was ready');
        }
    }

    _deliverWaiting() {
        if (!this._waiting || this._onMessage.length === 0) return;
        const waiting = this._waiting;
        this._waiting = null;
        for (const [data, isBinary] of waiting) if (!this.closed) this._deliver(data, isBinary);
    }

    _deliver(data, isBinary) {
        let message = isBinary ? data : data.toString();
        if (this._options.json && !isBinary) {
            try {
                message = parseJson(data);
            } catch {
                this.close(INVALID_DATA, 'Invalid JSON format');
                return;
            }
        }
        for (const callback of this._onMessage) this._run(callback, message, { isBinary });
    }

    /** Runs a callback of the application. A failure ends this connection, never the process. */
    async _run(callback, ...args) {
        try {
            await callback(...args);
        } catch (err) {
            const status = Number(err && err.status);
            if (status >= 400 && status < 500) {
                this.close(POLICY_VIOLATION, toReason(err.message));
                return;
            }
            const { _observation: observation, settings } = this.req;
            const isLogged = settings.logErrors === false || (observation && observation.logError(err, `WebSocket ${this.req.pathname} failed`));
            if (!isLogged) console.error('[RapidfyJS] WebSocket %s failed:', this.req.url, err);
            this.close(INTERNAL_ERROR, 'Internal Server Error');
        }
    }
}

module.exports = SocketConnection;
