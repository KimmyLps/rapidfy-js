'use strict';

const { createClient } = require('redis');

async function connectRedis(url) {
    const redis = createClient({ url });
    // The client connects again by itself. Without this listener, an error would end the process.
    redis.on('error', (err) => console.error('Redis:', err.message || err.code));
    await redis.connect();
    return redis;
}

module.exports = { connectRedis };
