'use strict';

const DURATION_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.075, 0.1, 0.25, 0.5, 0.75, 1, 2.5, 5, 7.5, 10];
// A label with, say, a user id would make a new line for every user until the memory is full.
const MAX_SERIES = 2000;
const OVERFLOW = { otel_metric_overflow: 'true' };

const escapeLabel = (text) => (!/[\\"\n]/.test(text) ? text : text.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n'));
const escapeHelp = (text) => text.replace(/\\/g, '\\\\').replace(/\n/g, '\\n');
const formatNumber = (value) => (value === Infinity ? '+Inf' : value === -Infinity ? '-Inf' : String(value));

/** Label names and values as they appear in the text format: a="1",b="2" */
function renderLabels(labels) {
    return Object.keys(labels)
        .filter((name) => labels[name] !== undefined && labels[name] !== null)
        .sort()
        .map((name) => `${name}="${escapeLabel(String(labels[name]))}"`)
        .join(',');
}

function assertNumber(value, name) {
    if (typeof value !== 'number' || Number.isNaN(value)) throw new TypeError(`Metric '${name}' needs a number, received ${value}`);
}

class Metric {
    constructor(name, help) {
        this.name = name;
        this.help = help;
        this.entries = new Map();
    }

    /** The stored numbers for these labels. They stay the same object, so a caller can keep them. */
    series(labels = {}) {
        let key = renderLabels(labels);
        let entry = this.entries.get(key);
        if (entry) return entry;
        for (const label of Object.keys(labels)) {
            if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(label) || label === 'le') throw new TypeError(`Metric '${this.name}': '${label}' cannot be the name of a label`);
        }
        if (this.entries.size >= MAX_SERIES) {
            key = renderLabels(OVERFLOW);
            entry = this.entries.get(key);
            if (entry) return entry;
        }
        entry = this.createEntry();
        this.entries.set(key, entry);
        return entry;
    }

    createEntry() {
        return { value: 0 };
    }

    lines() {
        return [...this.entries].map(([labels, entry]) => `${this.name}${labels && `{${labels}}`} ${formatNumber(entry.value)}`);
    }
}

/** A number that only goes up, e.g. orders. */
class Counter extends Metric {
    add(value = 1, labels) {
        assertNumber(value, this.name);
        if (value < 0) throw new RangeError(`Metric '${this.name}' is a counter and cannot go down. Use a gauge`);
        this.series(labels).value += value;
    }
}

/** A number that goes up and down, e.g. waiting jobs. */
class Gauge extends Metric {
    add(value = 1, labels) {
        assertNumber(value, this.name);
        this.series(labels).value += value;
    }

    set(value, labels) {
        assertNumber(value, this.name);
        this.series(labels).value = value;
    }
}

/** How values are distributed, e.g. durations in seconds. */
class Histogram extends Metric {
    constructor(name, help, buckets = DURATION_BUCKETS) {
        super(name, help);
        if (!Array.isArray(buckets) || buckets.length === 0 || buckets.some((limit, i) => !Number.isFinite(limit) || (i > 0 && limit <= buckets[i - 1]))) {
            throw new TypeError(`Metric '${name}' needs buckets in ascending order`);
        }
        this.buckets = [...buckets];
    }

    record(value, labels) {
        assertNumber(value, this.name);
        this.recordIn(this.series(labels), value);
    }

    /** @param {object} entry - From series(). */
    recordIn(entry, value) {
        const { buckets } = this;
        let index = 0;
        while (index < buckets.length && value > buckets[index]) index++;
        entry.counts[index]++;
        entry.sum += value;
    }

    createEntry() {
        return { counts: new Array(this.buckets.length + 1).fill(0), sum: 0 };
    }

    lines() {
        const lines = [];
        for (const [labels, { counts, sum }] of this.entries) {
            let total = 0;
            counts.forEach((count, i) => {
                total += count;
                const limit = formatNumber(i < this.buckets.length ? this.buckets[i] : Infinity);
                lines.push(`${this.name}_bucket{${labels}${labels && ','}le="${limit}"} ${total}`);
            });
            const suffix = labels && `{${labels}}`;
            lines.push(`${this.name}_sum${suffix} ${formatNumber(sum)}`, `${this.name}_count${suffix} ${total}`);
        }
        return lines;
    }
}

const TYPES = { counter: Counter, gauge: Gauge, histogram: Histogram };

/** The metrics of one application, in the text format of Prometheus. */
class Metrics {
    constructor() {
        this.metrics = new Map();
        this.collectors = [];
    }

    _create(type, name, { help = '', buckets } = {}) {
        if (typeof name !== 'string' || !/^[a-zA-Z_:][a-zA-Z0-9_:]*$/.test(name)) throw new TypeError(`'${name}' cannot be the name of a metric. Use letters, digits and "_"`);
        const existing = this.metrics.get(name);
        if (existing) {
            if (existing.type !== type) throw new Error(`Metric '${name}' already exists as a ${existing.type}`);
            return existing.metric;
        }
        const metric = new TYPES[type](name, help, buckets);
        this.metrics.set(name, { type, metric });
        return metric;
    }

    counter(name, options) { return this._create('counter', name, options); }

    gauge(name, options) { return this._create('gauge', name, options); }

    histogram(name, options) { return this._create('histogram', name, options); }

    /** Runs before every text(), to read values that are only needed then. */
    onCollect(callback) {
        if (typeof callback !== 'function') throw new TypeError('onCollect() needs a function');
        this.collectors.push(callback);
        return this;
    }

    async text() {
        for (const collect of this.collectors) await collect();
        const lines = [];
        for (const [name, { type, metric }] of this.metrics) {
            if (metric.help) lines.push(`# HELP ${name} ${escapeHelp(metric.help)}`);
            lines.push(`# TYPE ${name} ${type}`, ...metric.lines());
        }
        return `${lines.join('\n')}\n`;
    }
}

module.exports = Metrics;
