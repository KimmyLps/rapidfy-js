'use strict';

const createScriptRunner = require('../utils/redis-script');
const redisBroker = require('../websocket/redis-broker');

// Each kind of job has five keys, and one more is shared by all schedules. Every script gets all of them:
//   data     hash        id -> payload
//   state    hash        a:<id> -> attempts, t:<id> -> token of the worker that runs it, e:<id> -> last error
//   due      sorted set  id -> when it may run
//   running  sorted set  id -> when its worker counts as lost
//   failed   sorted set  id -> when it failed for good
// The time comes from Redis, so the clocks of the servers do not have to agree.
const HEAD = `
local data, state, due, running, failed, schedules = unpack(KEYS)
local clock = redis.call('TIME')
local now = clock[1] * 1000 + math.floor(clock[2] / 1000)
local function forget(id)
  redis.call('HDEL', data, id)
  redis.call('HDEL', state, 'a:' .. id, 't:' .. id, 'e:' .. id)
end
local function move_to_failed(id, error, keep)
  redis.call('ZREM', running, id)
  redis.call('HDEL', state, 't:' .. id)
  redis.call('HSET', state, 'e:' .. id, error)
  redis.call('ZADD', failed, now, id)
  for _, old in ipairs(redis.call('ZRANGE', failed, 0, -1 - keep)) do
    redis.call('ZREM', failed, old)
    forget(old)
  end
end
`;

const ADD = `${HEAD}
local id, payload, delay, name, at, since = unpack(ARGV)
if name then
  local last = redis.call('HGET', schedules, 'at:' .. name)
  if last and tonumber(last) >= tonumber(at) then return 0 end
  if since ~= '' and last ~= since then return 0 end
  redis.call('HSET', schedules, 'at:' .. name, at)
end
if redis.call('HEXISTS', data, id) == 1 then
  if redis.call('ZREM', failed, id) == 0 then return 0 end
  forget(id)
end
redis.call('HSET', data, id, payload)
redis.call('ZADD', due, now + delay, id)
return 1`;

const LAST_RUN = `${HEAD}
local name, key, time = unpack(ARGV)
if redis.call('HGET', schedules, 'key:' .. name) == key then return redis.call('HGET', schedules, 'at:' .. name) end
redis.call('HSET', schedules, 'key:' .. name, key, 'at:' .. name, time)
return time`;

const CLAIM = `${HEAD}
local token, limit, lock, attempts, error, keep = unpack(ARGV)
local jobs, lost = {}, {}
for _, id in ipairs(redis.call('ZRANGEBYSCORE', running, '-inf', now, 'LIMIT', 0, 100)) do
  local attempt = tonumber(redis.call('HGET', state, 'a:' .. id) or 0)
  if attempt >= tonumber(attempts) then
    lost[#lost + 1] = {id, redis.call('HGET', data, id), attempt}
    move_to_failed(id, error, keep)
  else
    redis.call('ZREM', running, id)
    redis.call('HDEL', state, 't:' .. id)
    redis.call('ZADD', due, now, id)
  end
end
for _, id in ipairs(redis.call('ZRANGEBYSCORE', due, '-inf', now, 'LIMIT', 0, limit)) do
  redis.call('ZREM', due, id)
  redis.call('ZADD', running, now + lock, id)
  redis.call('HSET', state, 't:' .. id, token)
  jobs[#jobs + 1] = {id, redis.call('HGET', data, id), redis.call('HINCRBY', state, 'a:' .. id, 1)}
end
local first = redis.call('ZRANGE', due, 0, 0, 'WITHSCORES')
return {jobs, lost, first[2] and math.max(first[2] - now, 0) or -1}`;

/** Scripts for the worker that holds a job. They do nothing if another one has taken it over. */
const owned = (body) => `${HEAD}
local id, token, a, b = unpack(ARGV)
if redis.call('HGET', state, 't:' .. id) ~= token then return 0 end
${body}
return 1`;

const RENEW = owned("redis.call('ZADD', running, now + a, id)");

const COMPLETE = owned(`
redis.call('ZREM', running, id)
forget(id)`);

const RETRY_LATER = owned(`
redis.call('ZREM', running, id)
redis.call('HDEL', state, 't:' .. id)
redis.call('HSET', state, 'e:' .. id, b)
redis.call('ZADD', due, now + a, id)`);

const FAIL = owned('move_to_failed(id, a, b)');

const RELEASE = owned(`
redis.call('ZREM', running, id)
redis.call('HDEL', state, 't:' .. id)
redis.call('HINCRBY', state, 'a:' .. id, -1)
redis.call('ZADD', due, now, id)`);

const FAILED = `${HEAD}
local result = {}
local ids = redis.call('ZREVRANGE', failed, 0, ARGV[1] - 1, 'WITHSCORES')
for i = 1, #ids, 2 do
  local id = ids[i]
  result[#result + 1] = {id, redis.call('HGET', data, id), redis.call('HGET', state, 'a:' .. id) or 0, ids[i + 1], redis.call('HGET', state, 'e:' .. id)}
end
return result`;

const RETRY = `${HEAD}
if redis.call('ZREM', failed, ARGV[1]) == 0 then return 0 end
redis.call('HDEL', state, 'a:' .. ARGV[1])
redis.call('ZADD', due, now, ARGV[1])
return 1`;

const REMOVE = `${HEAD}
if redis.call('ZREM', due, ARGV[1]) + redis.call('ZREM', failed, ARGV[1]) == 0 then return 0 end
forget(ARGV[1])
return 1`;

const COUNTS = `${HEAD}
local waiting = redis.call('ZCOUNT', due, '-inf', now)
return {waiting, redis.call('ZCARD', due) - waiting, redis.call('ZCARD', running), redis.call('ZCARD', failed)}`;

/**
 * Keeps the jobs of jobs() in Redis, so that they outlive a restart and several servers share them.
 * @param {object} client - A connected client of the `redis` or `ioredis` package. A copy of it listens for new jobs.
 * @param {object} [options]
 * @param {string} [options.prefix='jobs:'] - Start of the keys. Applications that share a Redis server need different ones.
 * @param {number} [options.timeout=5000] - Milliseconds to wait for Redis.
 */
function redisJobs(client, { prefix = 'jobs:', timeout = 5000 } = {}) {
    if (!client || ['eval', 'publish', 'duplicate'].some((name) => typeof client[name] !== 'function')) throw new TypeError('redisJobs() needs a client of the redis or ioredis package');
    if (typeof prefix !== 'string' || !prefix) throw new TypeError('redisJobs(): prefix must be a text');

    // The braces keep all keys on one server of a Redis Cluster, which scripts with several keys need.
    const keys = (name) => [...['data', 'state', 'due', 'running', 'failed'].map((part) => `{${prefix}}${part}:${name}`), `{${prefix}}schedules`];
    const runner = createScriptRunner(client, timeout);
    const run = (script, name, ...args) => runner(script, keys(name), ...args);
    const toJob = ([id, payload, attempt]) => ({ id, payload, attempt: Number(attempt) });
    const release = (name, id, token) => run(RELEASE, name, id, token);

    return {
        // Tells the workers which kind of job was added, so that they do not have to ask all the time.
        ...redisBroker(client, { channel: `${prefix}added`, timeout }),

        /**
         * Adds a job, unless one with this id is waiting or running.
         * @param {{ at: number, since?: number }} [scheduled] - Of a schedule: adds nothing if this run was added before, or if
         *   the last one is not from `since`.
         */
        async add(name, id, payload, delay, scheduled) {
            const extra = scheduled ? [name, scheduled.at, scheduled.since === undefined ? '' : scheduled.since] : [];
            return Number(await run(ADD, name, id, payload, Math.ceil(delay), ...extra)) === 1;
        },
        /** When a schedule ran last. If it is new or has changed, it counts from now. */
        async lastRun(name, key, now) {
            return Number(await run(LAST_RUN, name, name, key, now));
        },
        /** Takes jobs that are due. Those of workers that disappeared count as due too, or as failed after the last attempt. */
        async claim(name, token, { limit, lock, attempts, error, keep }) {
            // Jobs that arrive after the timeout have nobody who runs them.
            const takeBack = ([jobs]) => { for (const [id] of jobs) release(name, id, token).catch(() => {}); };
            const claim = createScriptRunner(client, timeout, takeBack);
            const [jobs, lost, wait] = await claim(CLAIM, keys(name), token, limit, lock, attempts, error, keep);
            return { jobs: jobs.map(toJob), lost: lost.map(toJob), wait: Number(wait) === -1 ? undefined : Number(wait) };
        },
        /** Returns false if another worker has taken the job over. */
        async renew(name, id, token, lock) {
            return Number(await run(RENEW, name, id, token, lock)) === 1;
        },
        complete: (name, id, token) => run(COMPLETE, name, id, token),
        retryLater: (name, id, token, delay, error) => run(RETRY_LATER, name, id, token, Math.ceil(delay), error),
        fail: (name, id, token, error, keep) => run(FAIL, name, id, token, error, keep),
        /** Gives a job back as if it had never started. */
        release,
        async failed(name, limit) {
            const entries = await run(FAILED, name, limit);
            return entries.map(([id, payload, attempt, failedAt, error]) => ({ ...toJob([id, payload, attempt]), failedAt: Number(failedAt), error }));
        },
        async retry(name, id) {
            return Number(await run(RETRY, name, id)) === 1;
        },
        async remove(name, id) {
            return Number(await run(REMOVE, name, id)) === 1;
        },
        async counts(name) {
            const [waiting, delayed, running, failed] = (await run(COUNTS, name)).map(Number);
            return { waiting, delayed, running, failed };
        },
    };
}

module.exports = redisJobs;
