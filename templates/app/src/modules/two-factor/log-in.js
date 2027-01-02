'use strict';

const accounts = require('../accounts/accounts.store');
const store = require('./two-factor.store');

/**
 * Returns logIn(userId), with which every login ends, whether it began with a password, Google or GitHub.
 * It gives the user and tokens, or only a challenge if the account needs a code too.
 */
function createLogIn({ auth, twoFactor }) {
    return async (userId) => {
        if (await store.isEnabled(userId)) return { challenge: twoFactor.createChallenge({ userId }) };
        return { user: await accounts.findById(userId), ...await auth.login({ sub: userId }) };
    };
}

module.exports = { createLogIn };
