'use strict';

const crypto = require('crypto');
const createScriptRunner = require('../utils/redis-script');

// Every script uses one key, so that they also work in a Redis Cluster.
const GET = "return redis.call('GET', KEYS[1])";

const SET = "redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[2])";

// The version of a group is random, so it never comes back after Redis has lost or removed it.
const VERSION = `
local version = redis.call('GET', KEYS[1])
if not version then
  redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[2])
  return ARGV[1]
end
if redis.call('PTTL', KEYS[1]) < tonumber(ARGV[2]) / 2 then redis.call('PEXPIRE', KEYS[1], ARGV[2]) end
return version`;

const DELETE = "redis.call('DEL', KEYS[1])";

/**
 * Keeps the answers of cache() in Redis, so that several servers share them and clear them together.
 * @param {object} client - A connected client of the `redis` or `ioredis` package.
 * @param {object} [options]
 * @param {string} [options.prefix='cache:'] - Start of the keys. Applications that share a Redis server need different ones.
 * @param {number} [options.timeout=1000] - Milliseconds to wait for Redis.
 */
function redisCache(client, { prefix = 'cache:', timeout = 1000 } = {}) {
    if (!client || typeof client.eval !== 'function') throw new TypeError('redisCache() needs a client of the redis or ioredis package');
    const run = createScriptRunner(client, timeout);
    const answerKey = (key) => `${prefix}answer:${key}`;
    const groupKey = (name) => `${prefix}group:${name}`;
    return {
        async get(key) {
            const text = await run(GET, answerKey(key));
            return text ? JSON.parse(text) : undefined;
        },
        async set(key, value, keepMs) {
            await run(SET, answerKey(key), JSON.stringify(value), keepMs);
        },
        // Twice the time, so that it is only written again after half of it.
        versions: (groups, keepMs) => Promise.all(groups.map((name) => run(VERSION, groupKey(name), crypto.randomUUID(), keepMs * 2))),
        async clear(groups) {
            await Promise.all(groups.map((name) => run(DELETE, groupKey(name))));
        },
    };
}

module.exports = redisCache;
