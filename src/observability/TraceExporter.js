'use strict';

const context = require('./context');

const MAX_QUEUE = 2048;
const MAX_BATCH = 512;
const INTERVAL = 5000;
const BUDGET = 10000; // Milliseconds for one batch, with all attempts.
const CLOSE_BUDGET = 3000;
const RETRY = [408, 429, 502, 503, 504];

function encodeValue(value) {
    switch (typeof value) {
        case 'string': return { stringValue: value };
        case 'boolean': return { boolValue: value };
        case 'bigint': return { intValue: String(value) };
        case 'number':
            if (Number.isSafeInteger(value)) return { intValue: String(value) };
            return { doubleValue: Number.isFinite(value) ? value : String(value) };
        default:
            if (Array.isArray(value)) return { arrayValue: { values: value.map(encodeValue) } };
            try {
                return { stringValue: String(JSON.stringify(value)).slice(0, 4096) };
            } catch {
                return { stringValue: String(value) };
            }
    }
}

const encodeAttributes = (attributes) => Object.entries(attributes).map(([key, value]) => ({ key, value: encodeValue(value) }));

function encodeSpan(span) {
    const time = (moment) => String(moment + span.clock);
    return {
        traceId: span.traceId,
        spanId: span.spanId,
        ...(span.parentId ? { parentSpanId: span.parentId } : {}),
        ...(span.state ? { traceState: span.state } : {}),
        name: span.name,
        kind: span.kind,
        startTimeUnixNano: time(span.startedAt),
        endTimeUnixNano: time(span.endedAt),
        attributes: encodeAttributes(span.attributes),
        events: span.events.map((event) => ({ name: event.name, timeUnixNano: time(event.time), attributes: encodeAttributes(event.attributes) })),
        status: span.failure === undefined ? {} : { code: 2, message: span.failure },
    };
}

/** Milliseconds that a Retry-After header asks for. */
function readRetryAfter(value) {
    if (!value) return undefined;
    const wait = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
    return Number.isNaN(wait) ? undefined : Math.max(wait, 0);
}

/** Sends finished spans in batches to an OpenTelemetry collector (OTLP over HTTP, as JSON). */
class TraceExporter {
    /**
     * @param {object} options
     * @param {string} options.url
     * @param {object} options.headers
     * @param {object} options.resource - Attributes of the service.
     * @param {{ name: string, version: string }} options.scope
     * @param {(message: string, err?: Error) => void} options.report - Told once per outage.
     */
    constructor({ url, headers, resource, scope, report }) {
        this.url = url;
        this.headers = { ...headers, 'Content-Type': 'application/json' };
        this.resource = { attributes: encodeAttributes(resource) };
        this.scope = scope;
        this.report = report;
        this.queue = [];
        this.sending = null;
        this.timer = null;
        this.closeBy = Infinity;
        this.wake = null;
        this.attempt = null;
        this.isFailing = false;
    }

    add(span) {
        if (this.queue.length >= MAX_QUEUE) {
            this._fail('Some traces were dropped, because they arrive faster than the collector takes them');
            return;
        }
        this.queue.push(span);
        if (this.queue.length >= MAX_BATCH) this.flush();
        else if (!this.timer) {
            this.timer = setTimeout(() => this.flush(), INTERVAL);
            this.timer.unref(); // Waiting spans do not keep the process alive.
        }
    }

    /** Sends everything that is waiting. Never fails. */
    flush() {
        clearTimeout(this.timer);
        this.timer = null;
        if (!this.sending) {
            // Outside of the request that filled the batch, or the export would become part of its trace.
            this.sending = context.exit(() => this._drain()).finally(() => { this.sending = null; });
        }
        return this.sending;
    }

    /** Sends the rest before the process ends, without holding it up for long. */
    async close() {
        this.closeBy = Date.now() + CLOSE_BUDGET;
        if (this.wake) this.wake();
        const timer = setTimeout(() => { if (this.attempt) this.attempt.abort(new Error('the application closed')); }, CLOSE_BUDGET);
        // Spans that were added during the last moments of a running flush need another one.
        while (this.queue.length > 0 || this.sending) await this.flush();
        clearTimeout(timer);
        this.closeBy = Infinity;
    }

    async _drain() {
        while (this.queue.length > 0) {
            const batch = this.queue.splice(0, MAX_BATCH);
            if (Date.now() < this.closeBy) await this._send(batch);
            else this._fail('Some traces were not sent before the application closed');
        }
    }

    async _send(batch) {
        const started = Date.now();
        const remaining = () => Math.min(started + BUDGET, this.closeBy) - Date.now();
        const body = JSON.stringify({ resourceSpans: [{ resource: this.resource, scopeSpans: [{ scope: this.scope, spans: batch.map(encodeSpan) }] }] });

        for (let attempt = 0; ; attempt++) {
            let reason;
            let cause;
            let wait = (2 ** attempt) * 1000 * (0.5 + Math.random() / 2);
            this.attempt = new AbortController();
            const { attempt: { signal } } = this;
            const timer = setTimeout(() => this.attempt.abort(new Error('no answer in time')), Math.max(remaining(), 1));
            try {
                const response = await fetch(this.url, {
                    method: 'POST',
                    headers: this.headers,
                    body,
                    redirect: 'manual', // The headers may contain a key, which must not reach another host.
                    signal,
                });
                const answer = await response.text();
                if (response.ok) {
                    this._succeed(answer);
                    return;
                }
                reason = `status ${response.status}`;
                if (!RETRY.includes(response.status)) wait = Infinity;
                else wait = readRetryAfter(response.headers.get('retry-after')) ?? wait;
            } catch (err) {
                cause = err.cause || err;
                reason = cause.code || cause.message;
            } finally {
                clearTimeout(timer);
            }
            if (wait >= remaining()) {
                this._fail(`Traces do not reach ${this.url}: ${reason}`, cause);
                return;
            }
            await new Promise((resolve) => {
                const pause = setTimeout(resolve, wait);
                pause.unref();
                this.wake = () => { clearTimeout(pause); resolve(); };
            });
            this.wake = null;
        }
    }

    _succeed(answer) {
        let partial;
        try {
            partial = JSON.parse(answer).partialSuccess;
        } catch {
            // Some collectors answer with an empty body.
        }
        if (partial && Number(partial.rejectedSpans) > 0) {
            this._fail(`The collector refused ${partial.rejectedSpans} spans: ${partial.errorMessage || 'no reason given'}`);
        } else {
            this.isFailing = false;
        }
    }

    /** Once per outage; a line per batch would flood the log. */
    _fail(message, err) {
        if (!this.isFailing) this.report(message, err);
        this.isFailing = true;
    }
}

module.exports = TraceExporter;
