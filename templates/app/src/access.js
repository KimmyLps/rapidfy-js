'use strict';

const rapidfyJs = require('rapidfy-js');
const { APP, ownerColumns } = require('./owner');
const { PERMISSIONS, SCOPES } = require('./permissions');
const { requireAdmin } = require('./modules/accounts/require-admin');
const apiKeys = require('./modules/api-keys/api-keys.store');
const organizations = require('./modules/organizations/organizations.store');

/**
 * Says who gets in, for router.use(). Afterwards the routes find
 *   req.owner        whose data it is, { type, id }, for every query
 *   req.actor        who sends the request, { type: 'user' or 'api_key', id }
 *   req.user         { sub }, if it is a person or the key of one
 *   req.permissions  what the role or the key allows, or nothing if everything is allowed
 *
 * With the name of a module, such as 'files', GET needs files:read, and everything else files:write. An API key needs them as a
 * scope, and a member of an organization from their role. Names without SCOPES in src/permissions.js are only for people.
 */
function createAccess({ auth, config }) {
    const keys = rapidfyJs.apiKeys({ find: apiKeys.use, prefix: 'key' });

    /**
     * For owners of your own: access.custom('files', async (req) => owner). The function says whose data the request is about,
     * and throws an error if this user or key (req.apiKey) has no business there. It can set req.permissions.
     */
    function custom(name, findOwner) {
        const needed = (req) => `${name}:${['GET', 'HEAD'].includes(req.method) ? 'read' : 'write'}`;
        const allowsKeys = name !== undefined && SCOPES.includes(`${name}:read`);
        if (name !== undefined && ![...SCOPES, ...PERMISSIONS].includes(`${name}:read`)) throw new Error(`Add '${name}:read' to SCOPES or PERMISSIONS in src/permissions.js`);

        return [allowsKeys ? keys.requireScope(needed, { or: auth.requireLogin }) : auth.requireLogin, async (req, res, next) => {
            const key = allowsKeys ? req.apiKey : undefined;
            if (key?.owner.type === 'user') req.user = { sub: key.owner.id };
            req.actor = key ? { type: 'api_key', id: key.id } : { type: 'user', id: req.user.sub };
            req.permissions = key?.scopes;
            const owner = await findOwner(req);
            ownerColumns(owner); // Throws if it is none.
            // A key opens only what its own owner has, whatever the function says.
            if (key && (key.owner.type !== owner.type || key.owner.id !== String(owner.id))) throw new rapidfyJs.HttpError(403, 'This API key belongs to another owner');
            if (name && req.permissions && !req.permissions.includes(needed(req))) throw new rapidfyJs.HttpError(403, `You need the permission ${needed(req)}`);
            req.owner = owner;
            return next();
        }];
    }

    /** For what belongs to the user who sends the request: access.user('notes') */
    const user = (name) => custom(name, (req) => {
        if (!req.user) throw new rapidfyJs.HttpError(403, 'This API key does not belong to a user');
        return { type: 'user', id: req.user.sub };
    });

    /**
     * For routes below /organizations/:organizationId: access.organization('files'). Without a name, every member gets in. It
     * asks the database for every request, so a change of a role counts at once. Also sets req.organization, with the role.
     */
    const organization = (name) => custom(name, async (req) => {
        const { error, validated } = req.validate('params', { organizationId: 'required|uuid' });
        // As the database writes it, because files, keys and the audit log are found by this text.
        const id = error ? undefined : validated.organizationId.toLowerCase();
        const isKey = req.actor.type === 'api_key';
        const found = id && (isKey
            ? req.apiKey.owner.type === 'organization' && req.apiKey.owner.id === id && await organizations.find(id)
            : await organizations.findOfMember(id, req.user.sub));
        // The same answer, whether it exists or not.
        if (!found) throw new rapidfyJs.HttpError(404, 'Organization not found');
        req.organization = found;
        if (!isKey) req.permissions = found.permissions;
        return { type: 'organization', id };
    });

    /** For what belongs to the application itself: the people in ADMIN_EMAILS, and keys that they create at /api/admin/api-keys. */
    const app = (name) => custom(name, async (req) => {
        if (req.actor.type === 'user') await requireAdmin(config)(req, null, () => {});
        return APP;
    });

    return { keys, custom, user, organization, app };
}

/** For a single route that needs another permission than the rest of its router, after one of the above. */
const requirePermission = (permission) => (req, res, next) => {
    if (req.permissions && !req.permissions.includes(permission)) throw new rapidfyJs.HttpError(403, `You need the permission ${permission}`);
    return next();
};

module.exports = { createAccess, requirePermission };
