'use strict';

const { setTimeout: sleep } = require('timers/promises');

/** Milliseconds between attempts to listen on another node of a Redis Cluster. */
const RETRY_DELAY = 200;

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

    // ioredis moves a subscription to another node of a Redis Cluster when its node fails. The `redis` package waits for the
    // same node to come back, however long that takes, and only reports it as 'node-error'.
    const isCluster = isIORedis ? client.isCluster === true : typeof client.nodeClient === 'function';
    const movesByHand = isCluster && !isIORedis;

    /** A connection that listens cannot do anything else, so it needs one of its own. */
    function createListener() {
        // Without connections to the other nodes, every 'node-error' is about the subscription.
        if (movesByHand) return client.duplicate({ minimizeConnections: true });
        if (!isIORedis) return client.duplicate();
        return isCluster ? client.duplicate([], { lazyConnect: true }) : client.duplicate({ lazyConnect: true });
    }

    function disconnect(listener) {
        try {
            if (isIORedis || !listener.destroy) listener.disconnect();
            else listener.destroy();
        } catch {
            // It was closed already.
        }
    }

    // In a Redis Cluster, both clients send every message to a different node, also to one that is down. Messages then
    // overtake each other or get lost. Any node passes a message on to all others, so this stays with one that is connected.
    let publisher;
    const isConnected = (node) => (isIORedis ? node.status === 'ready' : node.isReady);

    function findPublisher() {
        if (!isCluster) return client;
        const nodes = isIORedis ? client.nodes('master') : client.masters.map((node) => node.client).filter(Boolean);
        if (!nodes.includes(publisher) || !isConnected(publisher)) {
            const connected = nodes.filter(isConnected);
            publisher = connected[Math.floor(Math.random() * connected.length)];
        }
        return publisher || client;
    }

    function createLimit() {
        let timer;
        let over = false;
        const expired = new Promise((resolve, reject) => {
            timer = setTimeout(() => {
                over = true;
                reject(new Error(`no answer within ${timeout} ms`));
            }, timeout);
        });
        expired.catch(() => {});
        return { expired, isOver: () => over, clear: () => clearTimeout(timer) };
    }

    return {
        async publish(message) {
            // Both clients would keep it until Redis is back, which fills the memory and delivers old messages.
            if (!isReady()) throw new Error('Redis is not connected');
            await findPublisher().publish(channel, message);
        },

        async subscribe(onMessage, onError) {
            const receive = (message) => { if (message.length > 0) onMessage(message); };
            let listener;
            let opening;
            let stopped = false;
            let lastError;

            /** Opens a connection that listens. Later, `onLost` is called if it has to be replaced. */
            async function listen(expired, onLost) {
                const next = createListener();
                opening = next;
                let started = false;
                next.on('error', (err) => {
                    lastError = err;
                    if (started) onError(err);
                });
                const nodeFailed = new Promise((resolve, reject) => {
                    if (!movesByHand) return;
                    next.on('node-error', (err) => {
                        lastError = err;
                        reject(err);
                        if (started) onLost(next, err);
                    });
                });
                const connect = async () => {
                    await next.connect();
                    if (isIORedis) {
                        next.on('messageBuffer', (name, message) => receive(message));
                        await next.subscribe(channel);
                    } else {
                        await next.subscribe(channel, receive, true);
                    }
                };
                try {
                    await Promise.race([connect(), nodeFailed, expired]);
                } catch (err) {
                    disconnect(next);
                    throw err;
                }
                started = true;
                lastError = undefined;
                return next;
            }

            /** Every attempt picks a node by chance, so another one may work. */
            async function listenAnywhere(expired, isOver) {
                for (;;) {
                    try {
                        return await listen(expired, replace);
                    } catch (err) {
                        if (isOver()) throw err;
                    }
                    await Promise.race([sleep(RETRY_DELAY, undefined, { ref: false }), expired]);
                }
            }

            async function replace(lost, err) {
                if (stopped || lost !== listener) return;
                listener = undefined;
                disconnect(lost);
                onError(err);
                while (!stopped && !listener) {
                    const limit = createLimit();
                    try {
                        const next = await listenAnywhere(limit.expired, () => stopped || limit.isOver());
                        if (stopped) disconnect(next);
                        else listener = next;
                    } catch {
                        // The next round tries again, until somebody stops it.
                    } finally {
                        limit.clear();
                    }
                }
            }

            const limit = createLimit();
            try {
                listener = await listenAnywhere(limit.expired, () => !movesByHand || limit.isOver());
                await Promise.race([findPublisher().publish(channel, ''), limit.expired]); // Finds a client that is not connected or may not publish.
            } catch (err) {
                stopped = true;
                if (listener) disconnect(listener);
                const cause = lastError || err;
                throw new Error(`redisBroker() could not connect to Redis: ${cause.message || cause.code}`, { cause });
            } finally {
                limit.clear();
            }
            return () => {
                stopped = true;
                disconnect(listener || opening);
            };
        },
    };
}

module.exports = redisBroker;
