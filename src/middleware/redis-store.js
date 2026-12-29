'use strict';

// One script, so that a counter can never stay behind without an end, even if a server stops half-way.
const SCRIPT = `
local count = redis.call('INCR', KEYS[1])
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return {count, ttl}`;

const usedPrefixes = new WeakMap();

/**
 * Counts for rateLimit() in Redis, so that several processes or servers share one limit.
 * @param {object} client - A connected client of the `redis` or `ioredis` package.
 * @param {object} [options]
 * @param {string} [options.prefix='rate-limit:'] - Start of the keys. Every limit needs its own.
 * @param {number} [options.timeout=1000] - Milliseconds to wait for Redis.
 */
function redisStore(client, { prefix = 'rate-limit:', timeout = 1000 } = {}) {
    if (!client || typeof client.eval !== 'function') throw new TypeError('redisStore() needs a client of the redis or ioredis package');
    const used = usedPrefixes.get(client) || new Set();
    if (used.has(prefix)) throw new TypeError(`Another limit already uses the prefix '${prefix}'; pass a different one, or both would count together`);
    usedPrefixes.set(client, used.add(prefix));

    const isIORedis = typeof client.call === 'function';
    const run = (key, windowMs) => (isIORedis
        ? client.eval(SCRIPT, 1, key, windowMs)
        : client.eval(SCRIPT, { keys: [key], arguments: [String(windowMs)] }));

    return {
        async increment(key, windowMs) {
            // While disconnected, both clients keep commands waiting instead of failing.
            let timer;
            const expired = new Promise((resolve, reject) => {
                timer = setTimeout(() => reject(new Error(`Redis did not answer within ${timeout} ms`)), timeout);
            });
            try {
                const [count, ttl] = await Promise.race([run(prefix + key, Math.ceil(windowMs)), expired]);
                return { count: Number(count), resetAt: Date.now() + Number(ttl) };
            } finally {
                clearTimeout(timer);
            }
        },
    };
}

module.exports = redisStore;
