'use strict';

const rapidfyJs = require('rapidfy-js');

/** Short access tokens, and refresh tokens that keep a user logged in for 30 days. */
function createAuth(config, redis) {
    return rapidfyJs.auth({
        secret: config.jwtSecret,
        expiresIn: '15m',
        sessions: {
            expiresIn: '30d',
            store: redis ? rapidfyJs.redisSessions(redis) : rapidfyJs.memorySessions(),
        },
    });
}

module.exports = { createAuth };
