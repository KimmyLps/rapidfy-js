'use strict';

const rapidfyJs = require('rapidfy-js');
const { SCOPES } = require('./access');
const store = require('./api-keys.store');

const MAX_KEYS = 20;
const DAY = 86_400_000;

/**
 * Keys that other systems use. They belong to the user, unless the options say something else, such as a shop with several admins:
 *   apiKeyRoutes({ auth, access, prefix: '/shops/:shopId/api-keys', guards: [requireMember], ownerOf: (req) => ({ shopId: req.shop.id }) })
 */
function apiKeyRoutes({ auth, access, prefix = '/api-keys', guards = [], ownerOf = (req) => ({ userId: req.user.sub }) }) {
    const router = rapidfyJs.Router({ prefix, tags: ['API keys'] });
    router.use(auth.requireLogin, ...guards); // Only people create keys. A key cannot create others.

    router.get('/', { summary: 'List the API keys' }, async (req, res) => {
        res.json({ data: await store.list(ownerOf(req)) });
    });

    router.post('/', {
        summary: 'Create an API key',
        description: 'The answer is the only one with the whole key. Send it in the header X-API-Key.',
        schema: {
            body: {
                name: 'required|string|max:100',
                scopes: `required|array|max:${SCOPES.length}`,
                'scopes.*': ['required', `in:${SCOPES.join(',')}`],
                expiresInDays: 'integer|between:1,3650',
            },
        },
        responses: { 201: 'The new key', 409: 'There are too many keys' },
    }, async (req, res) => {
        const owner = ownerOf(req);
        if (await store.count(owner) >= MAX_KEYS) throw new rapidfyJs.HttpError(409, `There can be ${MAX_KEYS} keys. Delete one first.`);
        const { name, scopes, expiresInDays } = req.valid.body;
        const { key, hash, start } = access.keys.create();
        const expiresAt = expiresInDays && new Date(Date.now() + expiresInDays * DAY);
        const data = await store.create(owner, { name, keyHash: hash, start, scopes: [...new Set(scopes)], expiresAt });
        res.set('Cache-Control', 'no-store').status(201).json({ data: { ...data, key } });
    });

    router.delete('/:id', {
        summary: 'Delete an API key',
        description: 'It stops working at once.',
        schema: { params: { id: 'required|uuid' } },
        responses: { 204: 'Deleted', 404: 'There is no such key' },
    }, async (req, res) => {
        if (!await store.remove(ownerOf(req), req.valid.params.id)) throw new rapidfyJs.HttpError(404, 'API key not found');
        res.sendStatus(204);
    });

    return router;
}

module.exports = { apiKeyRoutes };
