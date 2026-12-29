'use strict';

const SWEEP_INTERVAL = 60000;

/** Sessions in the memory of one process. They end when it stops; use redisSessions() to keep and share them. */
class MemorySessions {
    constructor() {
        this.sessions = new Map();
        this.users = new Map(); // The ids of the sessions of each user.
        this.nextSweep = 0;
    }

    get size() {
        return this.sessions.size;
    }

    create(id, session) {
        this._sweep();
        this.sessions.set(id, session);
        if (!this.users.has(session.user)) this.users.set(session.user, new Set());
        this.users.get(session.user).add(id);
    }

    get(id) {
        return this.sessions.get(id);
    }

    replace(id, count, session) {
        const current = this.sessions.get(id);
        if (!current || current.count !== count) return false;
        this.sessions.set(id, session);
        return true;
    }

    delete(id) {
        const session = this.sessions.get(id);
        if (!session) return;
        this.sessions.delete(id);
        const ids = this.users.get(session.user);
        ids.delete(id);
        if (ids.size === 0) this.users.delete(session.user);
    }

    deleteUser(user) {
        for (const id of [...(this.users.get(user) || [])]) this.delete(id);
    }

    _sweep() {
        const now = Date.now();
        if (now < this.nextSweep) return;
        for (const [id, session] of this.sessions) if (session.expiresAt <= now) this.delete(id);
        this.nextSweep = now + SWEEP_INTERVAL;
    }
}

module.exports = MemorySessions;
