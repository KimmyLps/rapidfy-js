'use strict';

const crypto = require('crypto');
const parseBytes = require('../utils/bytes');

const SWEEP_INTERVAL = 60000;

/**
 * Keeps answers in the memory of one process. Use redisCache() when several processes serve the same application,
 * or clear() would only reach one of them.
 * @param {object} [options]
 * @param {number|string} [options.maxSize='50mb'] - The answers that were not used for the longest time make room.
 */
class MemoryCache {
    constructor({ maxSize = '50mb' } = {}) {
        this.maxSize = parseBytes(maxSize);
        this.size = 0;
        this.entries = new Map();
        this.groups = new Map();
        this.nextSweep = 0;
    }

    _remove(key) {
        const entry = this.entries.get(key);
        if (!entry) return;
        this.size -= entry.text.length;
        this.entries.delete(key);
    }

    _sweep(now) {
        if (now < this.nextSweep) return;
        this.nextSweep = now + SWEEP_INTERVAL;
        for (const [key, entry] of this.entries) if (entry.expiresAt <= now) this._remove(key);
        for (const [name, group] of this.groups) if (group.expiresAt <= now) this.groups.delete(name);
    }

    get(key) {
        const entry = this.entries.get(key);
        if (!entry) return undefined;
        if (entry.expiresAt <= Date.now()) {
            this._remove(key);
            return undefined;
        }
        this.entries.delete(key); // Moves it to the end, away from the ones that make room.
        this.entries.set(key, entry);
        return JSON.parse(entry.text);
    }

    set(key, value, keepMs) {
        this._remove(key);
        const text = JSON.stringify(value);
        if (text.length > this.maxSize) return;
        this.entries.set(key, { text, expiresAt: Date.now() + keepMs });
        this.size += text.length;
        for (const oldest of this.entries.keys()) {
            if (this.size <= this.maxSize) break;
            this._remove(oldest);
        }
    }

    versions(groups, keepMs) {
        const now = Date.now();
        this._sweep(now);
        return groups.map((name) => {
            let group = this.groups.get(name);
            if (!group || group.expiresAt <= now) {
                group = { version: crypto.randomUUID() };
                this.groups.set(name, group);
            }
            group.expiresAt = Math.max(group.expiresAt || 0, now + keepMs);
            return group.version;
        });
    }

    clear(groups) {
        for (const name of groups) this.groups.delete(name);
    }
}

module.exports = MemoryCache;
