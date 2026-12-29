'use strict';

const SWEEP_INTERVAL = 60000;

/** Answers in the memory of one process. They are lost when it stops; use redisIdempotency() to keep and share them. */
class MemoryIdempotency {
    constructor() {
        this.entries = new Map();
        this.nextSweep = 0;
    }

    start(id, { token, fingerprint }, lockMs) {
        const now = Date.now();
        if (now >= this.nextSweep) {
            for (const [key, entry] of this.entries) if (entry.expiresAt <= now) this.entries.delete(key);
            this.nextSweep = now + SWEEP_INTERVAL;
        }
        const entry = this.entries.get(id);
        if (entry && entry.expiresAt > now) return { fingerprint: entry.fingerprint, answer: entry.answer };
        this.entries.set(id, { token, fingerprint, expiresAt: now + lockMs });
        return null;
    }

    renew(id, token, lockMs) {
        const entry = this.entries.get(id);
        if (entry && entry.token === token) entry.expiresAt = Date.now() + lockMs;
    }

    save(id, { token, fingerprint, answer }, keepMs) {
        const entry = this.entries.get(id);
        if (entry && entry.token !== token) return;
        this.entries.set(id, { token, fingerprint, answer, expiresAt: Date.now() + keepMs });
    }

    release(id, token) {
        const entry = this.entries.get(id);
        if (entry && entry.token === token) this.entries.delete(id);
    }
}

module.exports = MemoryIdempotency;
