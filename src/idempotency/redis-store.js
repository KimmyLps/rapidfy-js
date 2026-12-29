'use strict';

const createScriptRunner = require('../utils/redis-script');

// Checking and locking in one script, so that only one of two requests at the same time can start.
const START = `
local entry = redis.call('HMGET', KEYS[1], 'fingerprint', 'answer')
if entry[1] then return {entry[1], entry[2] or ''} end
redis.call('HSET', KEYS[1], 'token', ARGV[1], 'fingerprint', ARGV[2])
redis.call('PEXPIRE', KEYS[1], ARGV[3])
return {}`;

const RENEW = "if redis.call('HGET', KEYS[1], 'token') == ARGV[1] then redis.call('PEXPIRE', KEYS[1], ARGV[2]) end";

// Also if the lock has run out, but not if another request has started since then.
const SAVE = `
local token = redis.call('HGET', KEYS[1], 'token')
if token and token ~= ARGV[1] then return end
redis.call('HSET', KEYS[1], 'token', ARGV[1], 'fingerprint', ARGV[2], 'answer', ARGV[3])
redis.call('PEXPIRE', KEYS[1], ARGV[4])`;

const RELEASE = "if redis.call('HGET', KEYS[1], 'token') == ARGV[1] then redis.call('DEL', KEYS[1]) end";

/**
 * Keeps the answers of idempotency() in Redis, so that they outlive a restart and several servers share them.
 * @param {object} client - A connected client of the `redis` or `ioredis` package.
 * @param {object} [options]
 * @param {string} [options.prefix='idempotency:'] - Start of the keys.
 * @param {number} [options.timeout=1000] - Milliseconds to wait for Redis.
 */
function redisIdempotency(client, { prefix = 'idempotency:', timeout = 1000 } = {}) {
    if (!client || typeof client.eval !== 'function') throw new TypeError('redisIdempotency() needs a client of the redis or ioredis package');
    const run = createScriptRunner(client, timeout);
    return {
        async start(id, { token, fingerprint }, lockMs) {
            const [existing, answer] = await run(START, prefix + id, token, fingerprint, lockMs);
            return existing ? { fingerprint: existing, answer: answer ? JSON.parse(answer) : undefined } : null;
        },
        async renew(id, token, lockMs) {
            await run(RENEW, prefix + id, token, lockMs);
        },
        async save(id, { token, fingerprint, answer }, keepMs) {
            await run(SAVE, prefix + id, token, fingerprint, JSON.stringify(answer), keepMs);
        },
        async release(id, token) {
            await run(RELEASE, prefix + id, token);
        },
    };
}

module.exports = redisIdempotency;
