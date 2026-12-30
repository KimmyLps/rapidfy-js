'use strict';

const crypto = require('crypto');

const KIND = { internal: 1, server: 2, client: 3 };
const MAX_ATTRIBUTES = 128;
const MAX_EVENTS = 32;
const MAX_LENGTH = 4096;

const shorten = (text) => (text.length > MAX_LENGTH ? text.slice(0, MAX_LENGTH) : text);
const errorType = (err) => (err && typeof err === 'object' && (typeof err.code === 'string' && err.code ? err.code : err.name)) || 'Error';

// Asking for random bytes takes about as long as the rest of a span, so they are fetched for many ids at once.
const pool = Buffer.alloc(4096);
let used = pool.length;

function randomId(bytes) {
    if (used + bytes > pool.length) {
        crypto.randomFillSync(pool);
        used = 0;
    }
    used += bytes;
    return pool.toString('hex', used - bytes, used);
}

/** One timed step of a trace. */
class Span {
    /**
     * @param {string} name
     * @param {object} options
     * @param {import('./index')} options.observer
     * @param {Span} [options.parent] - A span of this process.
     * @param {{ traceId, spanId, sampled, state }} [options.remote] - The caller, from its traceparent header.
     * @param {boolean} options.sampled
     * @param {'internal'|'server'|'client'} [options.kind]
     */
    constructor(name, { observer, parent, remote, sampled, kind = 'internal' }) {
        const origin = parent || remote;
        this.name = name;
        this.kind = KIND[kind];
        this.observer = observer;
        this.root = parent ? parent.root : this;
        this.origin = origin;
        this._traceId = undefined;
        this._spanId = undefined;
        this.state = origin ? origin.state : undefined;
        this.sampled = sampled;
        this.recording = sampled && observer.isExporting;
        this.attributes = {};
        this.events = [];
        this.failure = undefined;
        this.startedAt = process.hrtime.bigint();
        // All spans of a request use one clock, so that a step never seems to start before its parent.
        this.clock = parent ? parent.clock : BigInt(Date.now()) * 1000000n - this.startedAt;
        this.endedAt = undefined;
    }

    // Most ids are never read when nothing is logged or exported, so they are made on first use.
    get traceId() {
        if (this._traceId === undefined) this._traceId = this.origin ? this.origin.traceId : randomId(16);
        return this._traceId;
    }

    get spanId() {
        if (this._spanId === undefined) this._spanId = randomId(8);
        return this._spanId;
    }

    get parentId() {
        return this.origin && this.origin.spanId;
    }

    /** Value of the traceparent header for a request to another service. */
    get traceparent() {
        return `00-${this.traceId}-${this.spanId}-${this.sampled ? '01' : '00'}`;
    }

    /** Adds one detail, or several from an object. */
    set(name, value) {
        if (!this.recording || this.endedAt !== undefined) return this;
        const entries = name !== null && typeof name === 'object' ? Object.entries(name) : [[name, value]];
        for (const [key, item] of entries) {
            if (item === undefined || item === null) continue;
            if (!(key in this.attributes) && Object.keys(this.attributes).length >= MAX_ATTRIBUTES) return this;
            this.attributes[key] = typeof item === 'string' ? shorten(item) : item;
        }
        return this;
    }

    /** Marks the step as failed. */
    fail(err) {
        if (!this.recording || this.endedAt !== undefined) return this;
        const isObject = err !== null && typeof err === 'object';
        const message = shorten(String((isObject && err.message) || err));
        this.failure = message;
        this.set('error.type', errorType(err));
        if (this.events.length < MAX_EVENTS) {
            this.events.push({
                name: 'exception',
                time: process.hrtime.bigint(),
                attributes: {
                    'exception.type': (isObject && err.name) || 'Error',
                    'exception.message': message,
                    ...(isObject && typeof err.stack === 'string' ? { 'exception.stacktrace': shorten(err.stack) } : {}),
                },
            });
        }
        return this;
    }

    /** Ends the step. @returns {number} Seconds it took. */
    end() {
        if (this.endedAt === undefined) {
            this.endedAt = process.hrtime.bigint();
            if (this.recording) this.observer.exporter.add(this);
        }
        return Number(this.endedAt - this.startedAt) / 1e9;
    }
}

/** Reads the W3C Trace Context headers of a request. @returns the caller, or undefined when there is no valid one. */
function readParent(headers) {
    const match = /^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})(-.*)?$/.exec(headers.traceparent || '');
    if (!match) return undefined;
    const [, version, traceId, spanId, flags, rest] = match;
    if (version === 'ff' || (version === '00' && rest) || /^0+$/.test(traceId) || /^0+$/.test(spanId)) return undefined;
    const state = headers.tracestate;
    return { traceId, spanId, sampled: (parseInt(flags, 16) & 1) === 1, state: state && state.length <= 512 ? state : undefined };
}

module.exports = { Span, readParent, errorType };
