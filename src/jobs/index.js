'use strict';

const { AsyncResource } = require('async_hooks');
const { randomUUID } = require('crypto');
const { setTimeout: sleep } = require('timers/promises');
const memoryJobs = require('./memory-store');
const context = require('../observability/context');
const parseSchedule = require('./schedule');
const parseDuration = require('../utils/duration');

const DEFAULTS = { attempts: 3, backoff: '10s', concurrency: 5, timeout: 0, schedule: undefined, timezone: undefined, catchUp: true };
const SCHEDULE_ID = 'schedule'; // The same for every run, so a schedule waits for its previous run.
const MAX_BACKOFF = 3600000;
const MAX_TIMER = 3600000; // setTimeout() cannot wait longer than 24 days, and the clock of the computer can change.
const MAX_TIMEOUT = 2 ** 31 - 1;
const KEEP_FAILED = 1000;
const GRACE = 1000;

function assertCount(value, name, min) {
    if (!Number.isSafeInteger(value) || value < min) throw new TypeError(`${name} must be a whole number of at least ${min}, received ${value}`);
}

/** The options of one kind of job, checked and with defaults. */
function readDefinition(name, options, handler) {
    if (typeof name !== 'string' || !name) throw new TypeError('define() needs a name for the job');
    if (typeof handler !== 'function') throw new TypeError(`Job '${name}' needs a function that does the work`);
    for (const key of Object.keys(options)) {
        if (!(key in DEFAULTS)) throw new TypeError(`Job '${name}': unknown option '${key}'`);
    }
    const settings = { ...DEFAULTS, ...options };
    assertCount(settings.attempts, `Job '${name}': attempts`, 1);
    assertCount(settings.concurrency, `Job '${name}': concurrency`, 1);
    assertCount(settings.timeout, `Job '${name}': timeout`, 0);
    if (settings.timeout > MAX_TIMEOUT) throw new TypeError(`Job '${name}': timeout must be at most ${MAX_TIMEOUT} ms`);
    if (typeof settings.backoff !== 'function') {
        const first = parseDuration(settings.backoff, `Job '${name}': backoff`);
        settings.backoff = (attempt) => first * 2 ** (attempt - 1) * (1 + Math.random() / 10); // Not all at the same moment.
    }
    const schedule = settings.schedule === undefined ? undefined : parseSchedule(settings.schedule, settings.timezone);
    return { ...settings, name, handler, schedule, running: 0, isClaiming: false, isWoken: false, timer: undefined, scheduleTimer: undefined };
}

function describeError(err) {
    const isError = err instanceof Error;
    return JSON.stringify({ message: isError ? err.message : String(err), stack: isError ? String(err.stack).slice(0, 4000) : undefined });
}

function toError(text) {
    const { message, stack } = JSON.parse(text);
    const err = Object.assign(new Error(message), { stack: stack || message });
    // Otherwise it would be {} in the answer of a route.
    return Object.defineProperty(err, 'toJSON', { value: () => ({ message }) });
}

let lastId = 0;
/** Ids sort by the time they were created, which is the order of jobs that are due in the same millisecond. */
function createId() {
    lastId = (lastId + 1) % 36 ** 5;
    return `${Date.now().toString(36)}-${lastId.toString(36).padStart(5, '0')}-${randomUUID().slice(0, 8)}`;
}

/** Adds and manages the jobs of one kind. */
class JobType {
    constructor(jobs, definition) {
        this.name = definition.name;
        Object.defineProperties(this, { _jobs: { value: jobs }, _definition: { value: definition } });
    }

    /**
     * Adds a job.
     * @param {*} [data] - Anything that JSON can hold.
     * @param {object} [options]
     * @param {number|string} [options.delay] - Seconds, or a text such as '10m'.
     * @param {Date} [options.at] - When to run it, instead of a delay.
     * @param {string|number} [options.id] - While a job with this id is waiting or running, no other is added.
     */
    async add(data, { delay, at, id = createId() } = {}) {
        if (delay !== undefined && at !== undefined) throw new TypeError('add(): use either delay or at');
        if (at !== undefined && !(at instanceof Date && !Number.isNaN(at.getTime()))) throw new TypeError('add(): at must be a valid Date');
        if ((typeof id !== 'string' && typeof id !== 'number') || id === '') throw new TypeError('add(): id must be a text or a number');
        let wait = delay === undefined ? 0 : parseDuration(delay, 'add(): delay') * 1000;
        if (at) wait = Math.max(at.getTime() - Date.now(), 0);
        return { id: String(id), added: await this._jobs._add(this._definition, String(id), { data }, wait) };
    }

    /** The jobs that failed for good, latest first. The last 1000 are kept. */
    async failed({ limit = 100 } = {}) {
        assertCount(limit, 'failed(): limit', 1);
        const entries = await this._jobs._store.failed(this.name, limit);
        return entries.map(({ id, payload, attempt, failedAt, error }) => {
            const { data, createdAt } = JSON.parse(payload);
            return { id, data, attempt, createdAt: new Date(createdAt), failedAt: new Date(failedAt), error: toError(error) };
        });
    }

    /** Runs a failed job again, with all its attempts. Returns false if there is none with this id. */
    async retry(id) {
        const isFound = await this._jobs._store.retry(this.name, String(id));
        if (isFound) this._jobs._announce(this._definition);
        return isFound;
    }

    /** Deletes a waiting or failed job. Returns false if there is none, or if it is running. */
    async remove(id) {
        return this._jobs._store.remove(this.name, String(id));
    }

    /** @returns {Promise<{ waiting: number, delayed: number, running: number, failed: number }>} */
    async counts() {
        return this._jobs._store.counts(this.name);
    }
}

/** Runs work in the background, now, later or on a schedule. */
class Jobs {
    constructor(options = {}) {
        for (const key of Object.keys(options)) {
            if (!['store', 'onError'].includes(key)) throw new TypeError(`jobs(): unknown option '${key}'`);
        }
        const { store = memoryJobs(), onError } = options;
        if (!store || typeof store.claim !== 'function') throw new TypeError('jobs(): store must be redisJobs() or memoryJobs()');
        if (onError !== undefined && typeof onError !== 'function') throw new TypeError('jobs(): onError must be a function');
        this._store = store;
        this._onError = onError;
        this._definitions = new Map();
        this._running = new Set();
        this._pending = new Set(); // Calls that stop() has to wait for.
        this._starting = null;
        this._stopping = null;
        this._isWorking = false;
        this._isStoreFailing = false;
        this._unsubscribe = null;
        this._app = null;
        /** Milliseconds until the jobs of a worker that disappeared go to another one. */
        this._lock = 30000;
        /** Milliseconds between looks at the store, in case a message was lost. */
        this._poll = 5000;
        // A job does not belong to the request that added it, so it must not see its AsyncLocalStorage.
        this._wake = AsyncResource.bind((definition) => this._track(this._claim(definition)));
    }

    /**
     * Describes a kind of job.
     * @param {string} name
     * @param {object} [options] - { attempts, backoff, concurrency, timeout, schedule, timezone, catchUp }
     * @param {(data: *, job: object) => *} handler
     * @returns {JobType}
     */
    define(name, options, handler) {
        const definition = typeof options === 'function' ? readDefinition(name, {}, options) : readDefinition(name, options || {}, handler);
        if (this._definitions.has(name)) throw new Error(`Job '${name}' is already defined`);
        if (this._starting) throw new Error(`Job '${name}' is defined too late: the jobs have already started`);
        this._definitions.set(name, definition);
        return new JobType(this, definition);
    }

    /** For app.register(jobs): jobs run while the application does. */
    register(app) {
        if (this._app) throw new Error('These jobs are already registered');
        if (app._starting) throw new Error('register() is too late for jobs: the application has already started');
        this._app = app;
        app._workers.push(this);
    }

    /** Starts to run jobs in this process. An application does it when it starts. */
    start() {
        if (!this._starting) {
            const starting = this._start().catch((err) => {
                if (this._starting === starting) this._starting = null;
                throw err;
            });
            this._starting = starting;
        }
        return this._starting;
    }

    async _start() {
        if (this._stopping) await this._stopping;
        const definitions = [...this._definitions.values()];
        const schedules = [];
        for (const definition of definitions.filter(({ schedule }) => schedule)) {
            const now = Date.now();
            const last = await this._store.lastRun(definition.name, definition.schedule.key, now);
            const missed = definition.schedule.next(last);
            if (definition.catchUp && missed <= now) schedules.push([definition, missed, last]);
            else schedules.push([definition, definition.schedule.next(now)]);
        }
        if (this._store.subscribe) {
            this._unsubscribe = await this._store.subscribe((message) => {
                const definition = this._definitions.get(Buffer.from(message).toString());
                if (definition) this._wake(definition);
            }, (err) => this._reportStore(err));
        }
        this._isWorking = true;
        for (const args of schedules) this._plan(...args);
        for (const definition of definitions) this._wake(definition);
    }

    /**
     * Takes no more jobs and waits for those that are running. After the timeout their signal is aborted, and they go
     * back into the queue.
     */
    stop({ timeout = 10000 } = {}) {
        if (!this._stopping) {
            const starting = this._starting;
            this._starting = null;
            this._stopping = this._stop(starting, timeout).finally(() => { this._stopping = null; });
        }
        return this._stopping;
    }

    async _stop(starting, timeout) {
        if (starting) await starting.catch(() => {});
        this._isWorking = false;
        for (const { timer, scheduleTimer } of this._definitions.values()) {
            clearTimeout(timer);
            clearTimeout(scheduleTimer);
        }
        const unsubscribe = this._unsubscribe;
        this._unsubscribe = null;
        if (unsubscribe) await unsubscribe();

        const timer = setTimeout(() => { for (const run of this._running) run.interrupt(); }, timeout);
        while (this._pending.size > 0) await Promise.allSettled(this._pending);
        clearTimeout(timer);
    }

    _track(promise) {
        this._pending.add(promise);
        promise.finally(() => this._pending.delete(promise));
        return promise;
    }

    // ----------------------------------------------------
    // Adding
    // ----------------------------------------------------

    async _add(definition, id, content, delay, scheduled) {
        const payload = JSON.stringify({ ...content, createdAt: Date.now() });
        const isAdded = await this._store.add(definition.name, id, payload, delay, scheduled);
        if (isAdded) this._announce(definition);
        return isAdded;
    }

    /** Tells every worker that there may be something to do. */
    _announce(definition) {
        if (!this._store.publish) {
            this._wake(definition);
            return;
        }
        // Nobody waits for the message: the job is safe in the store, and the workers look there every few seconds.
        this._store.publish(Buffer.from(definition.name)).catch(() => this._wake(definition));
    }

    /** Waits for a time of a schedule and adds its job. Every server does, and the store lets only one of them. */
    _plan(definition, time, since) {
        const wait = Math.min(Math.max(time - Date.now(), 0), MAX_TIMER);
        definition.scheduleTimer = setTimeout(() => this._track(this._runSchedule(definition, time, since)), wait);
    }

    async _runSchedule(definition, time, since) {
        const now = Date.now();
        let next = time;
        if (now >= time) {
            try {
                // A missed run is noted with the present time, so that the runs missed after it are not made up for as well.
                await this._add(definition, SCHEDULE_ID, { scheduledFor: time }, 0, { at: since === undefined ? time : now, since });
                next = undefined;
            } catch (err) {
                this._reportStore(err);
                await sleep(Math.min(this._poll, 1000));
            }
        }
        if (!this._isWorking) return;
        if (next === undefined) this._plan(definition, definition.schedule.next(Math.max(time, now)));
        else this._plan(definition, time, since);
    }

    // ----------------------------------------------------
    // Running
    // ----------------------------------------------------

    /** Takes as many jobs as there is room for, and comes back when the next one is due. */
    async _claim(definition) {
        if (!this._isWorking) return;
        definition.isWoken = true;
        if (definition.isClaiming) return;
        definition.isClaiming = true;
        clearTimeout(definition.timer);
        let wait;
        while (this._isWorking && definition.isWoken && definition.running < definition.concurrency) {
            definition.isWoken = false;
            try {
                wait = await this._claimOnce(definition);
                this._isStoreFailing = false;
            } catch (err) {
                this._reportStore(err);
                wait = Math.min(this._poll, 1000);
            }
        }
        definition.isClaiming = false;
        // When there is no room, the next job that ends calls this again.
        if (this._isWorking && definition.running < definition.concurrency) {
            definition.timer = setTimeout(() => this._wake(definition), Math.min(wait === undefined ? this._poll : wait, this._poll));
        }
    }

    async _claimOnce(definition) {
        const { name, attempts, concurrency } = definition;
        const token = randomUUID();
        const lostError = new Error('The process that ran this job stopped before it was done');
        const { jobs, lost, wait } = await this._store.claim(name, token, {
            limit: concurrency - definition.running, lock: this._lock, attempts, error: describeError(lostError), keep: KEEP_FAILED,
        });
        for (const entry of lost) this._report(lostError, this._describe(definition, entry), undefined);
        for (const entry of jobs) {
            if (this._isWorking) this._track(this._run(definition, entry, token));
            else await this._settle(() => this._store.release(name, entry.id, token));
        }
        return wait;
    }

    _describe({ name, attempts }, { id, payload, attempt }, signal) {
        const { data, createdAt, scheduledFor } = JSON.parse(payload);
        return {
            id, name, data, attempt, attempts, createdAt: new Date(createdAt), scheduledFor: scheduledFor === undefined ? undefined : new Date(scheduledFor), signal,
        };
    }

    async _run(definition, entry, token) {
        const { name, handler, timeout } = definition;
        const { id } = entry;
        const controller = new AbortController();
        const job = this._describe(definition, entry, controller.signal);
        const timers = [];
        let isInterrupted = false;
        let end;
        const ended = new Promise((resolve) => { end = resolve; });

        const run = {
            /** The process stops. */
            interrupt() {
                isInterrupted = true;
                controller.abort(new Error('The application is stopping'));
                timers.push(setTimeout(() => end({ isUnfinished: true }), GRACE));
            },
        };
        definition.running++;
        this._running.add(run);
        timers.push(setInterval(() => {
            Promise.resolve().then(() => this._store.renew(name, id, token, this._lock)).then((isOwn) => {
                if (isOwn) return;
                controller.abort(new Error('Another process has taken this job over'));
                end({ isLost: true });
            }).catch(() => {}); // There is time for further tries.
        }, this._lock / 3));
        if (timeout > 0) {
            timers.push(setTimeout(() => {
                const err = new Error(`The job took longer than ${timeout} ms`);
                controller.abort(err);
                end({ err });
            }, timeout));
        }

        const span = this._startSpan(job);
        const call = async () => handler(job.data, job);
        const work = (span ? context.run(span, call) : call()).then(() => ({ isDone: true }), (err) => ({ err }));
        const result = await Promise.race([work, ended]);
        if (span) this._endSpan(span, job, result);
        try {
            if (result.isDone) await this._settle(() => this._store.complete(name, id, token));
            else if (result.isUnfinished || (isInterrupted && !result.isLost)) await this._settle(() => this._store.release(name, id, token));
            else if (!result.isLost) await this._fail(definition, job, token, result.err, span);
        } finally {
            timers.forEach(clearTimeout);
            this._running.delete(run);
            definition.running--;
            this._wake(definition);
        }
    }

    async _fail(definition, job, token, err, span) {
        const { name, attempts, backoff } = definition;
        const error = describeError(err);
        let delay;
        if (job.attempt < attempts && !(err && err.retry === false)) {
            const seconds = Number(await (async () => backoff(job.attempt, err))().catch(() => NaN));
            delay = Math.min(seconds >= 0 ? seconds * 1000 : MAX_BACKOFF, MAX_BACKOFF);
        }
        if (delay === undefined) await this._settle(() => this._store.fail(name, job.id, token, error, KEEP_FAILED));
        else await this._settle(() => this._store.retryLater(name, job.id, token, delay, error));
        this._report(err, job, delay, span);
    }

    /** Stores a result. A short failure of the store must not make a finished job run again. */
    async _settle(save) {
        for (let tries = 1; ; tries++) {
            try {
                await save();
                return;
            } catch (err) {
                if (tries === 5 || !this._isWorking) {
                    this._reportStore(err);
                    return;
                }
                await sleep(1000);
            }
        }
    }

    // ----------------------------------------------------
    // Traces, metrics and logs
    // ----------------------------------------------------

    /** With app.observe(), every attempt is a trace of its own. */
    _startSpan({ name, id, attempt }) {
        const observer = this._app && this._app._observer;
        return observer ? observer.startSpan(`job ${name}`, {}).set({ 'job.name': name, 'job.id': id, 'job.attempt': attempt }) : undefined;
    }

    _endSpan(span, { name }, result) {
        let outcome = 'interrupted';
        if (result.isDone) outcome = 'done';
        else if ('err' in result) outcome = 'failed';
        if (outcome === 'failed') span.fail(result.err);
        const { metrics } = span.observer;
        metrics.histogram('job_duration_seconds', { help: 'Duration of background jobs.' }).record(span.end(), { job: name, result: outcome });
    }

    /** Writes to the log of app.observe(), or else to the console. */
    _print(level, message, err, span) {
        const app = this._app;
        if (app && app.settings.logErrors === false) return;
        const observer = app && app._observer;
        if (!observer || !observer.settings.logs.enabled) console.error(`[RapidfyJS] ${message}:`, err);
        else if (span) context.run(span, () => observer.log[level](message, { err }));
        else observer.log[level](message, { err });
    }

    _report(err, job, retryIn, span) {
        if (this._onError) {
            this._callOnError(err, job, retryIn);
            return;
        }
        const next = retryIn === undefined ? 'It will not run again' : `Next attempt in ${Math.max(Math.round(retryIn / 1000), 1)} s`;
        this._print(retryIn === undefined ? 'error' : 'warn', `Job '${job.name}' (${job.id}) failed, attempt ${job.attempt} of ${job.attempts}. ${next}`, err, span);
    }

    /** Problems with the store, reported once until it works again. */
    _reportStore(err) {
        if (this._isStoreFailing) return;
        this._isStoreFailing = true;
        if (this._onError) this._callOnError(err);
        else this._print('error', 'Jobs are waiting, because their store failed', err);
    }

    async _callOnError(err, job, retryIn) {
        try {
            await this._onError(err, job, retryIn === undefined ? undefined : { retryIn });
        } catch (nested) {
            console.error('[RapidfyJS] onError of jobs() failed:', nested);
        }
    }
}

module.exports = (options) => new Jobs(options);
