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

/** Codes from an app such as Google Authenticator, which shows them next to this issuer. */
const createTwoFactor = (config) => rapidfyJs.twoFactor({ issuer: 'marketplace', secret: config.twoFactorSecret });

module.exports = { createAuth, createTwoFactor };
