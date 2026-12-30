# Background jobs

Visitors should not have to wait for an email to be sent. `jobs()` does such work in the background, and tries again when it fails:

```javascript
const jobs = rapidfyJs.jobs({ store: rapidfyJs.redisJobs(redis) }); // A connected client, as for rateLimit()

const sendReceipt = jobs.define('send-receipt', { attempts: 5, backoff: '30s' }, async ({ orderId }, job) => {
  await mailer.send(await createReceipt(orderId), { signal: job.signal });
});

app.post('/orders', async (req, res) => {
  const order = await createOrder(req.body);
  await sendReceipt.add({ orderId: order.id });
  res.status(201).json(order);
});

app.register(jobs); // Runs the jobs while the application runs
```

The data of a job can be anything that JSON can hold. Without `store`, jobs are in the memory of one process and are lost when it stops, which is enough for development.

## Schedules

```javascript
jobs.define('daily-report', { schedule: '0 8 * * mon-fri', timezone: 'Asia/Bangkok' }, async (data, { scheduledFor }) => {
  await sendReport(scheduledFor);
});
jobs.define('clean-up', { schedule: '15m' }, deleteOldFiles);
```

A schedule is a cron expression (minute, hour, day, month, weekday) or a duration. If several servers share a Redis, only one of them runs each time. If the previous run has not ended, the next one is left out. Runs that were missed while no server was up are made up for once, at the next start.

| Option of `define()` | |
| --- | --- |
| `attempts` | How often a job may run until it works (`3`) |
| `backoff` | Wait before the second attempt (`'10s'`). It doubles each time, up to an hour. Or a function `(attempt, err) => seconds` |
| `concurrency` | Jobs of this kind that one process runs at the same time (`5`) |
| `timeout` | Milliseconds until an attempt counts as failed; no limit by default. The code only stops if it uses `job.signal` |
| `schedule`, `timezone` | See above. The default time zone is that of the server, which is often UTC |
| `catchUp` | `false` skips missed runs of a schedule |

| Method | |
| --- | --- |
| `type.add(data, { delay: '10m' })` | Runs later; `at` takes a `Date` |
| `type.add(data, { id: 'order-7' })` | Adds nothing while a job with this id is waiting or running. Returns `{ id, added }` |
| `type.failed({ limit })` | Jobs that used up their attempts, with their data and error. The last 1000 are kept |
| `type.retry(id)`, `type.remove(id)` | Runs a failed job again; deletes a waiting or failed one |
| `type.counts()` | `{ waiting, delayed, running, failed }` |

`type` is what `define()` returns, such as `sendReceipt`. The second parameter of the function has the `id`, `attempt`, `attempts`, `createdAt`, `signal` and, for a schedule, `scheduledFor`.

* **A job can run twice**, for example if a server crashes just before it is done. Write it so that this does no harm: check whether the receipt was sent, or pass the job's `id` to the payment service as its idempotency key.
* If trying again is pointless, throw an error with `retry: false`: `throw Object.assign(new Error('Unknown address'), { retry: false })`.
* Failures are printed. To handle them yourself, pass `jobs({ onError: (err, job, next) => ... })`. Without `next`, the job will not run again; without `job`, Redis has a problem.
* With [`app.observe()`](observability.md), every attempt is a trace with its queries as steps, `job_duration_seconds` measures jobs by name and result, and failures are in the log.
* When the application closes, running jobs may finish within its `timeout`. After that, `job.signal` is aborted and they go back into the queue. If a server crashes, others take its jobs over after 30 seconds. Code that blocks the process for that long looks like a crash too.
* Applications that share a Redis server need different names: `redisJobs(redis, { prefix: 'shop:' })`. Set `maxmemory-policy noeviction` in Redis, or it may delete jobs when its memory is full, and turn on [persistence](https://redis.io/docs/latest/operate/oss_and_stack/management/persistence/) to keep them when Redis itself restarts.

Heavy work slows down the requests of the same process, so give it one of its own. Define the jobs in a file that both load. The web server only adds jobs and does not call `app.register(jobs)`, and the worker is:

```javascript
// worker.js
const { jobs } = require('./jobs');

jobs.start();
process.once('SIGTERM', () => jobs.stop().then(() => process.exit(0)));
```

---

[All guides](README.md)
