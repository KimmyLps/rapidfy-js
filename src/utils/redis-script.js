'use strict';

/**
 * Prepares Lua scripts for a client of the `redis` or `ioredis` package.
 * @param {object} client
 * @param {number} timeout - Milliseconds to wait for Redis.
 * @param {(answer: *) => void} [onLate] - Receives answers that came after the timeout. The script did run then.
 * @returns {(script: string, keys: string|string[], ...args) => Promise<*>}
 */
function createScriptRunner(client, timeout, onLate) {
    const isIORedis = typeof client.call === 'function';
    return async (script, key, ...args) => {
        const keys = [].concat(key);
        const values = args.map(String);
        // While disconnected, both clients keep commands waiting instead of failing.
        let timer;
        let isLate = false;
        const expired = new Promise((resolve, reject) => {
            timer = setTimeout(() => {
                isLate = true;
                reject(new Error(`Redis did not answer within ${timeout} ms`));
            }, timeout);
        });
        try {
            const answer = isIORedis ? client.eval(script, keys.length, ...keys, ...values) : client.eval(script, { keys, arguments: values });
            if (onLate) answer.then((value) => { if (isLate) onLate(value); }, () => {});
            return await Promise.race([answer, expired]);
        } finally {
            clearTimeout(timer);
        }
    };
}

module.exports = createScriptRunner;
