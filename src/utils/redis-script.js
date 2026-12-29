'use strict';

/**
 * Prepares Lua scripts for a client of the `redis` or `ioredis` package.
 * @returns {(script: string, key: string, ...args) => Promise<*>}
 */
function createScriptRunner(client, timeout) {
    const isIORedis = typeof client.call === 'function';
    return async (script, key, ...args) => {
        const values = args.map(String);
        // While disconnected, both clients keep commands waiting instead of failing.
        let timer;
        const expired = new Promise((resolve, reject) => {
            timer = setTimeout(() => reject(new Error(`Redis did not answer within ${timeout} ms`)), timeout);
        });
        try {
            return await Promise.race([
                isIORedis ? client.eval(script, 1, key, ...values) : client.eval(script, { keys: [key], arguments: values }),
                expired,
            ]);
        } finally {
            clearTimeout(timer);
        }
    };
}

module.exports = createScriptRunner;
