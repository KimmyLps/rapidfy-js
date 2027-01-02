'use strict';

const rapidfyJs = require('rapidfy-js');
const store = require('./api-keys.store');

/** What a key can be allowed to do. Add two for each module that other systems may use. */
const SCOPES = ['notes:read', 'notes:write'];

/** Lets users in with their login, and other systems with an API key. */
function createAccess({ auth }) {
    const keys = rapidfyJs.apiKeys({ find: store.use, prefix: 'key' });

    /**
     * For a module of users: router.use(access.allow('notes')). A key needs the scope notes:read for GET, and
     * notes:write for everything else. The routes find the owner in req.user.sub, as after a login.
     */
    function allow(name) {
        for (const scope of [`${name}:read`, `${name}:write`]) if (!SCOPES.includes(scope)) throw new Error(`Add '${scope}' to SCOPES in access.js`);
        const scopeOf = (req) => `${name}:${['GET', 'HEAD'].includes(req.method) ? 'read' : 'write'}`;
        return [keys.requireScope(scopeOf, { or: auth.requireLogin }), actAsOwner];
    }

    return { keys, allow };
}

function actAsOwner(req, res, next) {
    if (req.apiKey) {
        if (!req.apiKey.userId) throw new rapidfyJs.HttpError(403, 'This API key does not belong to a user');
        req.user = { sub: req.apiKey.userId };
    }
    return next();
}

module.exports = { createAccess, SCOPES };
