'use strict';

/** Returns a list of secrets. The first one signs, and all of them verify. */
function readSecrets(secret, caller) {
    const secrets = [].concat(secret === undefined || secret === null ? [] : secret);
    if (secrets.length === 0) throw new TypeError(`${caller} needs a secret, e.g. process.env.JWT_SECRET`);
    for (const item of secrets) {
        if ((typeof item !== 'string' && !Buffer.isBuffer(item)) || Buffer.byteLength(item) < 32) {
            throw new TypeError(`The secret for ${caller} must have at least 32 bytes, or what it signs can be forged`);
        }
    }
    return secrets;
}

module.exports = readSecrets;
