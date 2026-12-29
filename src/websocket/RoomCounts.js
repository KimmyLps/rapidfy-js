'use strict';

/** How often a process says that it is still there. */
const INTERVAL = 5000;
/** A process that was silent this long has crashed or lost its connection. */
const EXPIRES = 15000;
/** Many processes may ask at once, e.g. after Redis was down. They share one answer. */
const ANSWER_DELAY = 20;
/** Changes of a room within this time are reported once, e.g. when everybody reconnects. */
const REPORT_DELAY = 100;

/**
 * Knows how many connections the rooms of the other processes have.
 *
 * Every process sends its changes with a running number. Whoever finds a gap in the numbers asks for the
 * complete list again, so lost messages do not leave wrong counts behind.
 */
class RoomCounts {
    /**
     * @param {string} id - Name of this process.
     * @param {Function} send - (header) => void, sends a message to the other processes.
     * @param {Map<string, Set>} rooms - The rooms of this process.
     * @param {Function} report - (rooms) => void, gets the names of rooms that changed in any process.
     */
    constructor(id, send, rooms, report) {
        this._report = report;
        this._toReport = new Set();
        this._id = id;
        this._send = send;
        this._rooms = rooms;
        /** By process: { number, seenAt, asked, rooms: Map<string, number> } */
        this._others = new Map();
        this._changed = new Set();
        this._number = 0;
        this._timer = null;
        this._answer = null;
    }

    start() {
        this._timer = setInterval(() => this._tick(), INTERVAL);
        this._timer.unref();
        this._sendAll();
        this._send({ type: 'ask' });
    }

    stop() {
        if (!this._timer) return;
        clearInterval(this._timer);
        clearTimeout(this._answer);
        this._timer = null;
        this._answer = null;
        this._changed.clear();
        for (const id of [...this._others.keys()]) this._forget(id);
        this._send({ type: 'bye' });
    }

    /** Connections in a room at the other processes. */
    count(room) {
        let sum = 0;
        for (const { rooms } of this._others.values()) sum += rooms.get(room) || 0;
        return sum;
    }

    /** Somebody joined or left. Changes of the same moment are sent together. */
    change(room) {
        this._reportLater([room]);
        if (!this._timer) return;
        if (this._changed.size === 0) setImmediate(() => this.flush());
        this._changed.add(room);
    }

    flush() {
        if (this._changed.size === 0) return;
        const changes = [...this._changed].map((room) => [room, this._sizeOf(room)]);
        this._changed.clear();
        this._number++;
        this._send({ type: 'rooms', number: this._number, changes });
    }

    receive({ type, from, to, number, changes, all }) {
        if (!this._timer) return;
        if (type === 'bye') {
            this._forget(from);
            return;
        }
        if (type === 'ask') {
            if ((to === undefined || to === this._id) && !this._answer) {
                this._answer = setTimeout(() => this._sendAll(), ANSWER_DELAY);
            }
            return;
        }

        if (!this._others.has(from)) this._others.set(from, { number: -1, asked: false, rooms: new Map() });
        const other = this._others.get(from);
        other.seenAt = Date.now();
        if (Array.isArray(all)) {
            const before = other.rooms;
            Object.assign(other, { number, asked: false, rooms: new Map(all) });
            this._reportLater([...new Set([...before.keys(), ...other.rooms.keys()])].filter((room) => before.get(room) !== other.rooms.get(room)));
        } else if (type === 'rooms' && number === other.number + 1 && other.number >= 0) {
            other.number = number;
            for (const [room, count] of changes) {
                if (count > 0) other.rooms.set(room, count);
                else other.rooms.delete(room);
            }
            this._reportLater(changes.map(([room]) => room));
        } else if (number !== other.number && (!other.asked || type === 'alive')) {
            other.asked = true;
            this._send({ type: 'ask', to: from });
        }
    }

    _forget(id) {
        const other = this._others.get(id);
        if (!other) return;
        this._others.delete(id);
        this._reportLater(other.rooms.keys());
    }

    _reportLater(rooms) {
        const isWaiting = this._toReport.size > 0;
        for (const room of rooms) this._toReport.add(room);
        if (isWaiting || this._toReport.size === 0) return;
        setTimeout(() => {
            const changed = [...this._toReport];
            this._toReport.clear();
            this._report(changed);
        }, REPORT_DELAY).unref();
    }

    _tick() {
        const oldest = Date.now() - EXPIRES;
        for (const [id, { seenAt }] of this._others) if (seenAt < oldest) this._forget(id);
        this._send({ type: 'alive', number: this._number });
    }

    _sendAll() {
        this._answer = null;
        this._changed.clear();
        this._number++;
        this._send({ type: 'rooms', number: this._number, all: [...this._rooms.keys()].map((room) => [room, this._sizeOf(room)]) });
    }

    _sizeOf(room) {
        const members = this._rooms.get(room);
        return members ? members.size : 0;
    }
}

module.exports = RoomCounts;
