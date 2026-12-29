'use strict';

const createScriptRunner = require('../utils/redis-script');
const redisBroker = require('../websocket/redis-broker');

// Every script uses one key, so that they also work in a Redis Cluster.
const CREATE = `
redis.call('HSET', KEYS[1], 'count', ARGV[1], 'data', ARGV[2])
redis.call('PEXPIRE', KEYS[1], ARGV[3])`;

const GET = "return redis.call('HGET', KEYS[1], 'data')";

// Only if nobody else replaced or deleted the session in the meantime.
const REPLACE = `
if redis.call('HGET', KEYS[1], 'count') ~= ARGV[4] then return 0 end
${CREATE}
return 1`;

const DELETE = "redis.call('DEL', KEYS[1])";

// The sessions of a user, sorted by when they end. Those that have ended are removed.
const ADD_TO_USER = `
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', ARGV[1])
redis.call('ZADD', KEYS[1], ARGV[2], ARGV[3])
if redis.call('PTTL', KEYS[1]) < tonumber(ARGV[4]) then redis.call('PEXPIRE', KEYS[1], ARGV[4]) end`;

const LIST_OF_USER = "return redis.call('ZRANGE', KEYS[1], 0, -1)";

const REMOVE_FROM_USER = "redis.call('ZREM', KEYS[1], unpack(ARGV))";

const BATCH = 1000; // Lua limits how many arguments unpack() can pass on.

/**
 * Sessions for auth() in Redis, so that they outlive a restart and several servers share them.
 * @param {object} client - A connected client of the `redis` or `ioredis` package. A copy of it listens for sessions
 *   that end, once a WebSocket is open.
 * @param {object} [options]
 * @param {string} [options.prefix='session:'] - Start of the keys.
 * @param {number} [options.timeout=1000] - Milliseconds to wait for Redis.
 */
function redisSessions(client, { prefix = 'session:', timeout = 1000 } = {}) {
    if (!client || ['eval', 'publish', 'duplicate'].some((name) => typeof client[name] !== 'function')) throw new TypeError('redisSessions() needs a client of the redis or ioredis package');
    const run = createScriptRunner(client, timeout);
    const sessionKey = (id) => prefix + id;
    const userKey = (user) => `${prefix}user:${user}`;

    const toArguments = (session) => [session.count, JSON.stringify(session), Math.max(session.expiresAt - Date.now(), 1)];
    const addToUser = (id, { user, expiresAt }) => run(ADD_TO_USER, userKey(user), Date.now(), expiresAt, id, Math.max(expiresAt - Date.now(), 1));

    return {
        // Tells the other servers which sessions have ended, so that they close the WebSockets.
        ...redisBroker(client, { channel: `${prefix}ended`, timeout }),
        async create(id, session) {
            await run(CREATE, sessionKey(id), ...toArguments(session));
            // Afterwards: a deleteUser() in between would remove the id and leave a session that nobody can find.
            await addToUser(id, session);
        },
        async get(id) {
            const data = await run(GET, sessionKey(id));
            return data ? JSON.parse(data) : undefined;
        },
        async replace(id, count, session) {
            await addToUser(id, session);
            return Number(await run(REPLACE, sessionKey(id), ...toArguments(session), count)) === 1;
        },
        async delete(id) {
            await run(DELETE, sessionKey(id));
        },
        async deleteUser(user) {
            const ids = await run(LIST_OF_USER, userKey(user));
            for (let i = 0; i < ids.length; i += BATCH) {
                const batch = ids.slice(i, i + BATCH);
                await Promise.all(batch.map((id) => run(DELETE, sessionKey(id))));
                await run(REMOVE_FROM_USER, userKey(user), ...batch);
            }
        },
    };
}

module.exports = redisSessions;
