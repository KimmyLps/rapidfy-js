'use strict';

/**
 * Carries messages between the processes of an application through Redis, for app.sockets.use().
 * @param {object} client - A connected client of the `redis` or `ioredis` package. It publishes; a copy of it listens.
 * @param {object} [options]
 * @param {string} [options.channel='rapidfy:sockets'] - Applications that share a Redis server need different ones.
 * @param {number} [options.timeout=5000] - Milliseconds to wait for Redis when the application starts.
 */
function redisBroker(client, { channel = 'rapidfy:sockets', timeout = 5000 } = {}) {
    if (!client || typeof client.publish !== 'function' || typeof client.duplicate !== 'function') {
        throw new TypeError('redisBroker() needs a client of the redis or ioredis package');
    }
    if (typeof channel !== 'string' || !channel) throw new TypeError('redisBroker(): channel must be a text');

    const isIORedis = typeof client.call === 'function';
    const isReady = () => (isIORedis ? client.status === 'ready' : client.isReady !== false);

    /** A connection that listens cannot do anything else, so it needs one of its own. */
    function createListener() {
        if (!isIORedis) return client.duplicate();
        return client.isCluster ? client.duplicate([], { lazyConnect: true }) : client.duplicate({ lazyConnect: true });
    }

    function disconnect(listener) {
        try {
            if (isIORedis || !listener.destroy) listener.disconnect();
            else listener.destroy();
        } catch {
            // It was closed already.
        }
    }

    return {
        async publish(message) {
            // Both clients would keep it until Redis is back, which fills the memory and delivers old messages.
            if (!isReady()) throw new Error('Redis is not connected');
            await client.publish(channel, message);
        },

        async subscribe(onMessage, onError) {
            const listener = createListener();
            let started = false;
            let lastError;
            listener.on('error', (err) => {
                lastError = err;
                if (started) onError(err);
            });
            const receive = (message) => { if (message.length > 0) onMessage(message); };

            let timer;
            const expired = new Promise((resolve, reject) => {
                timer = setTimeout(() => reject(new Error(`no answer within ${timeout} ms`)), timeout);
            });
            const connect = async () => {
                await listener.connect();
                if (isIORedis) {
                    listener.on('messageBuffer', (name, message) => receive(message));
                    await listener.subscribe(channel);
                } else {
                    await listener.subscribe(channel, receive, true);
                }
                await client.publish(channel, ''); // Finds a client that is not connected or may not publish.
            };
            try {
                await Promise.race([connect(), expired]);
            } catch (err) {
                disconnect(listener);
                const cause = lastError || err;
                throw new Error(`redisBroker() could not connect to Redis: ${cause.message || cause.code}`, { cause });
            } finally {
                clearTimeout(timer);
            }
            started = true;
            return () => disconnect(listener);
        },
    };
}

module.exports = redisBroker;
