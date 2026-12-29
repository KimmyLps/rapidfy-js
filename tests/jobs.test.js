'use strict';

const { AsyncLocalStorage } = require('async_hooks');
const { setTimeout: sleep } = require('timers/promises');
const rapidfyJs = require('..');
const { start, stopAll } = require('./helpers');

const opened = [];
/** Jobs whose errors are collected instead of printed. */
function createJobs(options) {
    const errors = [];
    const jobs = rapidfyJs.jobs({ onError: (err, job, next) => { errors.push([err.message, job && job.attempt, next !== undefined]); }, ...options });
    opened.push(jobs);
    return Object.assign(jobs, { errors });
}

async function until(check) {
    for (const end = Date.now() + 3000; ;) {
        if (await check()) return;
        if (Date.now() > end) throw new Error(`Never happened: ${check}`);
        await sleep(5);
    }
}
const isEmpty = (type) => async () => Object.values(await type.counts()).every((count) => count === 0);
const soon = () => 0.01;

afterEach(async () => {
    await stopAll();
    await Promise.all(opened.splice(0).map((jobs) => jobs.stop({ timeout: 0 })));
});

test('runs jobs in order, with their data, and forgets them', async () => {
    const jobs = createJobs();
    const seen = [];
    const mail = jobs.define('mail', { concurrency: 1 }, async (data, job) => { seen.push([data.n, job.name, job.attempt, job.createdAt instanceof Date]); });
    await mail.add({ n: 1 });
    expect(await mail.counts()).toEqual({ waiting: 1, delayed: 0, running: 0, failed: 0 });
    await jobs.start();
    for (const n of [2, 3]) expect(await mail.add({ n })).toEqual({ id: expect.any(String), added: true });
    await until(isEmpty(mail));
    expect(seen).toEqual([1, 2, 3].map((n) => [n, 'mail', 1, true]));
});

test('an application starts jobs after its onStart hooks and stops them before its onClose hooks', async () => {
    const jobs = createJobs();
    const events = [];
    const slow = jobs.define('slow', async () => { events.push('begin'); await sleep(50); events.push('end'); });
    await slow.add();
    const app = rapidfyJs();
    app.register(jobs);
    app.onStart(async () => { await sleep(20); events.push('database open'); });
    app.onClose(() => events.push('database closed'));
    await start(app);
    await until(() => events.includes('begin'));
    await app.close();
    expect(events).toEqual(['database open', 'begin', 'end', 'database closed']);
    expect(() => app.register(jobs)).toThrow('already registered');
});

test('a failed job runs again until it works', async () => {
    const jobs = createJobs();
    const waits = [];
    const type = jobs.define('flaky', { attempts: 5, backoff: (attempt, err) => { waits.push([attempt, err.message]); return 0.01; } }, (data, { attempt }) => {
        if (attempt < 3) throw new Error(`no ${attempt}`);
    });
    await jobs.start();
    await type.add();
    await until(isEmpty(type));
    expect(waits).toEqual([[1, 'no 1'], [2, 'no 2']]);
    expect(jobs.errors).toEqual([['no 1', 1, true], ['no 2', 2, true]]);
});

test('the default backoff doubles', async () => {
    const waits = [];
    const jobs = createJobs({ onError: (err, job, next) => waits.push(next && next.retryIn) });
    const store = jobs._store;
    store.retryLater = ((original) => (name, id, token, delay, error) => original(name, id, token, 0, error))(store.retryLater);
    const type = jobs.define('flaky', { attempts: 4, backoff: '10s' }, () => { throw new Error('no'); });
    await jobs.start();
    await type.add();
    await until(() => waits.length === 4);
    [10000, 20000, 40000].forEach((wait, i) => {
        expect(waits[i]).toBeGreaterThanOrEqual(wait);
        expect(waits[i]).toBeLessThanOrEqual(wait * 1.1);
    });
    expect(waits[3]).toBeUndefined();
});

test('after the last attempt a job can be looked at, repeated and removed', async () => {
    const jobs = createJobs();
    let isBroken = true;
    const type = jobs.define('broken', { attempts: 2, backoff: soon }, () => { if (isBroken) throw new TypeError('no paper'); });
    await jobs.start();
    const { id } = await type.add({ page: 1 });
    await type.add({ page: 2 }, { id: 7 });
    await until(async () => (await type.counts()).failed === 2);
    const failed = await type.failed();
    expect(failed.map((job) => job.data.page).sort()).toEqual([1, 2]);
    expect(failed.find((job) => job.id === id)).toMatchObject({ attempt: 2, failedAt: expect.any(Date), error: { message: 'no paper', stack: expect.stringContaining('jobs.test.js') } });
    expect(await type.failed({ limit: 1 })).toHaveLength(1);

    isBroken = false;
    expect(await type.retry(id)).toBe(true);
    expect(await type.remove(7)).toBe(true);
    await until(isEmpty(type));
    expect([await type.retry(id), await type.remove(7)]).toEqual([false, false]);
});

test('an error with retry: false ends the job at once', async () => {
    const jobs = createJobs();
    const type = jobs.define('refused', () => { throw Object.assign(new Error('card refused'), { retry: false }); });
    await jobs.start();
    await type.add();
    await until(async () => (await type.counts()).failed === 1);
    expect(jobs.errors).toEqual([['card refused', 1, false]]);
});

test('an id is used once at a time', async () => {
    const jobs = createJobs();
    let runs = 0;
    const type = jobs.define('once', async () => { runs++; await sleep(20); });
    const results = await Promise.all([1, 2, 3].map(() => type.add(null, { id: 'order-7' })));
    expect(results.map(({ added }) => added)).toEqual([true, false, false]);
    await jobs.start();
    await until(async () => (await type.counts()).running === 1);
    expect(await type.add(null, { id: 'order-7' })).toEqual({ id: 'order-7', added: false });
    expect(await type.remove('order-7')).toBe(false);
    await until(isEmpty(type));
    expect((await type.add(null, { id: 'order-7' })).added).toBe(true);
    await until(isEmpty(type));
    expect(runs).toBe(2);
});

test('jobs wait for their time', async () => {
    const jobs = createJobs();
    const seen = [];
    const type = jobs.define('later', (name) => { seen.push(name); });
    await jobs.start();
    await type.add('second', { at: new Date(Date.now() + 100) });
    await type.add('first', { at: new Date(Date.now() + 40) });
    await type.add('tomorrow', { delay: '1d' });
    await type.add('now', { at: new Date(0) });
    expect((await type.counts()).delayed).toBe(3);
    await until(() => seen.length === 3);
    expect(seen).toEqual(['now', 'first', 'second']);
});

test('no more jobs than allowed run at the same time', async () => {
    const jobs = createJobs();
    let running = 0;
    let most = 0;
    const type = jobs.define('busy', { concurrency: 3 }, async () => {
        most = Math.max(most, ++running);
        await sleep(5);
        running--;
    });
    await jobs.start();
    await Promise.all(Array.from({ length: 20 }, () => type.add()));
    await until(isEmpty(type));
    expect(most).toBe(3);
});

test('a job that takes too long fails and learns about it', async () => {
    const jobs = createJobs();
    let reason;
    const type = jobs.define('hanging', { attempts: 1, timeout: 20 }, (data, { signal }) => new Promise(() => { signal.addEventListener('abort', () => { reason = signal.reason.message; }); }));
    await jobs.start();
    await type.add();
    await until(async () => (await type.counts()).failed === 1);
    expect(reason).toBe('The job took longer than 20 ms');
    expect(jobs.errors).toEqual([[reason, 1, false]]);
});

test('a job that is still running at the end goes back into the queue without losing an attempt', async () => {
    const store = rapidfyJs.memoryJobs();
    const seen = [];
    const define = (jobs, work) => jobs.define('long', { attempts: 1 }, work);
    const first = createJobs({ store });
    const type = define(first, (data, { signal }) => new Promise((resolve, reject) => { signal.addEventListener('abort', () => reject(signal.reason)); }));
    await first.start();
    await type.add('a');
    await until(async () => (await type.counts()).running === 1);
    await first.stop({ timeout: 10 });
    expect(await type.counts()).toEqual({ waiting: 1, delayed: 0, running: 0, failed: 0 });
    expect(first.errors).toEqual([]);

    const second = createJobs({ store });
    define(second, (data, { attempt }) => { seen.push([data, attempt]); });
    await second.start();
    await until(isEmpty(type));
    expect(seen).toEqual([['a', 1]]);
});

test('a job that ignores the end does not hold up the application', async () => {
    const jobs = createJobs();
    const type = jobs.define('deaf', () => new Promise(() => {}));
    await jobs.start();
    await type.add();
    await until(async () => (await type.counts()).running === 1);
    const before = Date.now();
    await jobs.stop({ timeout: 10 });
    expect(Date.now() - before).toBeLessThan(1500);
    expect((await type.counts()).waiting).toBe(1);
});

test('stopped jobs can start again', async () => {
    const jobs = createJobs();
    const type = jobs.define('again', () => {});
    await jobs.start();
    const stopped = jobs.stop();
    const started = jobs.start();
    await Promise.all([stopped, started]);
    await type.add();
    await until(isEmpty(type));
    await jobs.stop();
    await type.add();
    await sleep(20);
    expect((await type.counts()).waiting).toBe(1);
});

test('jobs of a process that disappeared run elsewhere, as often as attempts allow', async () => {
    const store = rapidfyJs.memoryJobs();
    const lost = { limit: 5, lock: 0, attempts: 2, error: '{}', keep: 1000 };
    const jobs = createJobs({ store });
    const seen = [];
    const type = jobs.define('orphan', { attempts: 2 }, (data, { attempt }) => { seen.push([data, attempt]); });
    await type.add('crashed twice');
    store.claim('orphan', 'gone', lost);
    await type.add('crashed once');
    store.claim('orphan', 'gone', lost);
    await jobs.start();
    await until(() => seen.length === 1);
    expect(seen).toEqual([['crashed once', 2]]);
    expect(jobs.errors).toEqual([[expect.stringContaining('stopped before'), 2, false]]);
    expect(await type.failed()).toMatchObject([{ data: 'crashed twice' }]);
});

test('a job keeps its lock while it runs, and gives up when it has lost it', async () => {
    const jobs = createJobs();
    jobs._lock = 60;
    let runs = 0;
    let reason;
    const type = jobs.define('long', async (ms, { signal }) => {
        runs++;
        signal.addEventListener('abort', () => { reason = signal.reason.message; });
        await sleep(ms);
    });
    await jobs.start();
    await type.add(200);
    await until(isEmpty(type));
    expect(runs).toBe(1);

    await type.add(200, { id: 'taken' });
    await until(() => runs === 2);
    jobs._store.release('long', 'taken', 'wrong token');
    expect((await type.counts()).running).toBe(1);
    jobs._store.renew = () => false;
    await until(() => reason);
    expect(reason).toContain('taken this job over');
});

test('a store that fails for a moment loses nothing', async () => {
    const store = rapidfyJs.memoryJobs();
    const { claim, complete } = store;
    let failures = 1;
    for (const [name, original] of Object.entries({ claim, complete })) {
        store[name] = (...args) => {
            if (failures-- > 0) throw new Error(`${name} is down`);
            return original(...args);
        };
    }
    const jobs = createJobs({ store });
    let runs = 0;
    const type = jobs.define('steady', () => { runs++; failures = 1; });
    await jobs.start();
    await type.add();
    await until(isEmpty(type));
    expect(runs).toBe(1);
    expect(jobs.errors).toEqual([['claim is down', undefined, false]]);
});

test('a job does not see the request that added it', async () => {
    const storage = new AsyncLocalStorage();
    const jobs = createJobs();
    const seen = [];
    const type = jobs.define('free', () => { seen.push(storage.getStore()); });
    await jobs.start();
    await storage.run('request', () => type.add());
    await until(() => seen.length === 1);
    expect(seen).toEqual([undefined]);
});

test('without onError failures are printed', async () => {
    const print = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
        const jobs = createJobs({ onError: undefined });
        const type = jobs.define('loud', { attempts: 2, backoff: soon }, () => { throw new Error('no'); });
        await jobs.start();
        await type.add(null, { id: 'x' });
        await until(async () => (await type.counts()).failed === 1);
        await until(() => print.mock.calls.length === 2);
        expect(print.mock.calls.map(([text]) => text)).toEqual([
            "[RapidfyJS] Job 'loud' (x) failed, attempt 1 of 2. Next attempt in 1 s:", "[RapidfyJS] Job 'loud' (x) failed, attempt 2 of 2. It will not run again:",
        ]);
    } finally {
        print.mockRestore();
    }
});

test('app.observe() shows jobs in metrics and logs', async () => {
    const lines = [];
    const app = rapidfyJs().observe({ logs: { stream: { write: (line) => lines.push(JSON.parse(line)) }, format: 'json' } });
    const jobs = createJobs({ onError: undefined });
    const type = jobs.define('seen', { attempts: 2, backoff: soon }, (data, { attempt }) => {
        app.log.info(`try ${attempt}`);
        if (attempt === 1) throw new Error('no');
    });
    app.register(jobs);
    await start(app);
    await type.add();
    await until(isEmpty(type));
    const [first, failure, second] = lines;
    expect(first).toMatchObject({ message: 'try 1', trace_id: expect.any(String) });
    expect(failure).toMatchObject({ level: 'warn', message: expect.stringContaining("Job 'seen'"), trace_id: first.trace_id, err: { message: 'no' } });
    expect(second.message).toBe('try 2');
    expect(second.trace_id).not.toBe(first.trace_id);
    const metrics = await app.metrics.text();
    expect(metrics).toContain('job_duration_seconds_count{job="seen",result="done"} 1');
    expect(metrics).toContain('job_duration_seconds_count{job="seen",result="failed"} 1');
});

describe('schedules', () => {
    test('several servers run each time once', async () => {
        const store = rapidfyJs.memoryJobs();
        const seen = [];
        const servers = [1, 2, 3].map(() => createJobs({ store }));
        for (const jobs of servers) jobs.define('tick', { schedule: '1s' }, (data, { scheduledFor }) => { seen.push([data, scheduledFor.getTime()]); });
        await Promise.all(servers.map((jobs) => jobs.start()));
        await sleep(2100);
        expect([2, 3]).toContain(seen.length);
        expect(seen.map(([, time]) => time)).toEqual(seen.map((entry, i) => seen[0][1] + i * 1000));
        expect(seen[0]).toEqual([undefined, expect.any(Number)]);
        expect(seen[0][1] % 1000).toBe(0);
    });

    const missed = async (options, key) => {
        const store = rapidfyJs.memoryJobs();
        const now = Date.now();
        const hour = 3600000;
        store.lastRun('hourly', key || '1h', now - 5 * hour);
        const seen = [];
        for (let i = 0; i < 2; i++) {
            const jobs = createJobs({ store });
            jobs.define('hourly', { schedule: '1h', ...options }, (data, job) => { seen.push(job.scheduledFor.getTime()); });
            await jobs.start();
            await sleep(30);
        }
        return { seen, first: (Math.floor(now / hour) - 4) * hour };
    };

    test('runs that were missed are made up for once', async () => {
        const { seen, first } = await missed();
        expect(seen).toEqual([first]);
    });

    test('nothing is made up for without catchUp, or when the schedule has changed', async () => {
        expect((await missed({ catchUp: false })).seen).toEqual([]);
        expect((await missed({}, '30m')).seen).toEqual([]);
    });
});

test('mistakes are reported at once', async () => {
    const jobs = createJobs();
    const work = () => {};
    const type = jobs.define('a', work);
    expect(() => jobs.define('a', work)).toThrow('already defined');
    expect(() => jobs.define('', work)).toThrow('needs a name');
    expect(() => jobs.define('b')).toThrow('needs a function');
    expect(() => jobs.define('b', { retries: 1 }, work)).toThrow("unknown option 'retries'");
    expect(() => jobs.define('b', { attempts: 0 }, work)).toThrow('attempts must be');
    expect(() => jobs.define('b', { timeout: 2 ** 31 }, work)).toThrow('at most');
    expect(() => jobs.define('b', { backoff: '10 s' }, work)).toThrow('backoff must be');
    expect(() => jobs.define('b', { schedule: 'daily' }, work)).toThrow('five fields');
    expect(() => rapidfyJs.jobs({ stroe: 1 })).toThrow("unknown option 'stroe'");
    expect(() => rapidfyJs.jobs({ store: {} })).toThrow('store must be');
    expect(() => rapidfyJs.redisJobs({})).toThrow('needs a client');
    await expect(type.add(1, { delay: 1, at: new Date() })).rejects.toThrow('either');
    await expect(type.add(1, { at: new Date('x') })).rejects.toThrow('valid Date');
    await expect(type.add(1, { id: '' })).rejects.toThrow('id must be');
    await jobs.start();
    expect(() => jobs.define('late', work)).toThrow('too late');
});

test('the errors of failed() keep their message as JSON, but not their stack', async () => {
    const jobs = createJobs();
    const type = jobs.define('report', { attempts: 1 }, () => { throw new Error('No paper'); });
    await type.add();
    await jobs.start();
    await until(async () => (await type.counts()).failed === 1);
    expect(JSON.parse(JSON.stringify(await type.failed()))[0].error).toEqual({ message: 'No paper' });
});

test('the message about a failure names the wait that was chosen', async () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(Math, 'random').mockReturnValue(0.4);
    const jobs = rapidfyJs.jobs();
    opened.push(jobs);
    await jobs.define('mail', { backoff: '10s' }, () => { throw new Error('busy'); }).add();
    await jobs.start();
    await until(() => log.mock.calls.length > 0);
    expect(log.mock.calls[0][0]).toContain('Next attempt in 10 s');
    jest.restoreAllMocks();
});
