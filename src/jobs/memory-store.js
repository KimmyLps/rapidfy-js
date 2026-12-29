'use strict';

/**
 * Keeps jobs in the memory of this process, for development and tests. They are lost when it stops.
 * It has the same methods as redisJobs(), which explains them.
 */
function memoryJobs() {
    const queues = new Map();
    const schedules = new Map();
    let count = 0;

    /** Entries: { id, payload, state: 'due' | 'running' | 'failed', time, order, attempts, token, error } */
    const queue = (name) => {
        if (!queues.has(name)) queues.set(name, new Map());
        return queues.get(name);
    };
    const inState = (name, state) => [...queue(name).values()].filter((entry) => entry.state === state).sort((a, b) => a.time - b.time || a.order - b.order);
    const owned = (name, id, token) => {
        const entry = queue(name).get(id);
        return entry && entry.token === token ? entry : undefined;
    };

    function moveToFailed(name, entry, error, keep) {
        Object.assign(entry, { state: 'failed', time: Date.now(), token: undefined, error });
        for (const { id } of inState(name, 'failed').slice(0, -keep)) queue(name).delete(id);
    }

    return {
        add(name, id, payload, delay, run) {
            if (run) {
                const { at } = schedules.get(name) || {};
                if (at >= run.at || (run.since !== undefined && at !== run.since)) return false;
                schedules.set(name, { ...schedules.get(name), at: run.at });
            }
            const existing = queue(name).get(id);
            if (existing && existing.state !== 'failed') return false;
            queue(name).set(id, { id, payload, state: 'due', time: Date.now() + delay, order: count++, attempts: 0 });
            return true;
        },
        lastRun(name, key, now) {
            const last = schedules.get(name);
            if (last && last.key === key) return last.at;
            schedules.set(name, { key, at: now });
            return now;
        },
        claim(name, token, { limit, lock, attempts, error, keep }) {
            const now = Date.now();
            const lost = [];
            for (const entry of inState(name, 'running').filter(({ time }) => time <= now)) {
                if (entry.attempts >= attempts) {
                    moveToFailed(name, entry, error, keep);
                    lost.push({ id: entry.id, payload: entry.payload, attempt: entry.attempts });
                } else {
                    Object.assign(entry, { state: 'due', time: now, token: undefined });
                }
            }
            const jobs = inState(name, 'due').filter(({ time }) => time <= now).slice(0, limit).map((entry) => {
                Object.assign(entry, { state: 'running', time: now + lock, token, attempts: entry.attempts + 1 });
                return { id: entry.id, payload: entry.payload, attempt: entry.attempts };
            });
            const [next] = inState(name, 'due');
            return { jobs, lost, wait: next ? Math.max(next.time - now, 0) : undefined };
        },
        renew(name, id, token, lock) {
            const entry = owned(name, id, token);
            if (entry) entry.time = Date.now() + lock;
            return Boolean(entry);
        },
        complete(name, id, token) {
            if (owned(name, id, token)) queue(name).delete(id);
        },
        retryLater(name, id, token, delay, error) {
            const entry = owned(name, id, token);
            if (entry) Object.assign(entry, { state: 'due', time: Date.now() + delay, token: undefined, error });
        },
        fail(name, id, token, error, keep) {
            const entry = owned(name, id, token);
            if (entry) moveToFailed(name, entry, error, keep);
        },
        release(name, id, token) {
            const entry = owned(name, id, token);
            if (entry) Object.assign(entry, { state: 'due', time: Date.now(), token: undefined, attempts: entry.attempts - 1 });
        },
        failed(name, limit) {
            return inState(name, 'failed').reverse().slice(0, limit)
                .map(({ id, payload, attempts, time, error }) => ({ id, payload, attempt: attempts, failedAt: time, error }));
        },
        retry(name, id) {
            const entry = queue(name).get(id);
            if (!entry || entry.state !== 'failed') return false;
            Object.assign(entry, { state: 'due', time: Date.now(), attempts: 0 });
            return true;
        },
        remove(name, id) {
            const entry = queue(name).get(id);
            return Boolean(entry) && entry.state !== 'running' && queue(name).delete(id);
        },
        counts(name) {
            const now = Date.now();
            const due = inState(name, 'due');
            const waiting = due.filter(({ time }) => time <= now).length;
            return { waiting, delayed: due.length - waiting, running: inState(name, 'running').length, failed: inState(name, 'failed').length };
        },
    };
}

module.exports = memoryJobs;
