'use strict';

const rapidfyJs = require('rapidfy-js');
const { limitsOf } = require('../../limits');
const { lockOwner } = require('../../owner');
const { SCOPES, covers } = require('../../permissions');
const audit = require('../audit-log/audit-log.store');
const store = require('./api-keys.store');

const DAY = 86_400_000;
const params = { id: 'required|uuid' };

/** Keys that other systems use. `guards` from src/access.js say who manages them, and whose data they open. */
function apiKeyRoutes({ prefix = '/api-keys', guards, access }) {
    const router = rapidfyJs.Router({ prefix, tags: ['API keys'] });
    router.use(guards); // Only people. A key cannot create others, because 'api-keys' is in no scope.

    router.get('/', {
        summary: 'List the API keys',
        description: 'With createdBy, so that you find the keys that somebody knows who has left.',
    }, async (req, res) => {
        res.json({ data: await store.list(req.owner) });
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
        responses: { 201: 'The new key', 403: 'The key could do more than you', 409: 'There are too many keys' },
    }, async (req, res) => {
        const { name, scopes, expiresInDays } = req.valid.body;
        checkScopes(req, scopes);
        const { apiKeys: max } = await limitsOf(req.owner);
        const { key, hash, start } = access.keys.create();
        const expiresAt = expiresInDays && new Date(Date.now() + expiresInDays * DAY);
        const data = await audit.record(req, 'api_key.created', async (tx) => {
            await lockOwner(tx, req.owner);
            if (await store.count(req.owner, tx) >= max) throw new rapidfyJs.HttpError(409, `There can be ${max} keys. Delete one first.`);
            return store.create(req.owner, { name, keyHash: hash, start, scopes: [...new Set(scopes)], expiresAt, createdBy: req.user.sub }, tx);
        }, ({ id }) => ({ targetId: id, details: { name, start, scopes } }));
        res.set('Cache-Control', 'no-store').status(201).json({ data: { ...data, key } });
    });

    router.post('/:id/replace', {
        summary: 'Replace an API key without an interruption',
        description: 'The new key may do the same. The old one goes on working for 24 hours, or as many as you say. If it has leaked, say 0.',
        schema: { params, body: { hours: 'integer|between:0,720' } },
        responses: { 201: 'The new key', 404: 'There is no such key, or it has ended or was replaced before' },
    }, async (req, res) => {
        const { id } = req.valid.params;
        const { hours = 24 } = req.valid.body;
        checkScopes(req, found(await store.find(req.owner, id)).scopes);
        const { key, hash, start } = access.keys.create();
        const data = await audit.record(req, 'api_key.replaced',
            (tx) => store.replace(req.owner, id, { keyHash: hash, start, createdBy: req.user.sub, hours }, tx),
            (created) => ({ targetId: id, details: { name: created.name, newId: created.id, hours } }));
        res.set('Cache-Control', 'no-store').status(201).json({ data: { ...found(data), key } });
    });

    router.delete('/:id', {
        summary: 'Delete an API key',
        description: 'It stops working at once.',
        schema: { params },
        responses: { 204: 'Deleted', 404: 'There is no such key' },
    }, async (req, res) => {
        const { id, name, start } = found(await store.find(req.owner, req.valid.params.id));
        await audit.record(req, 'api_key.deleted', (tx) => store.remove(req.owner, id, tx), () => ({ targetId: id, details: { name, start } }));
        res.sendStatus(204);
    });

    return router;
}

/** Otherwise, a member could do with a key what their role does not allow. */
function checkScopes(req, scopes) {
    if (req.permissions && !covers(req.permissions, scopes)) throw new rapidfyJs.HttpError(403, 'A key cannot do more than your role allows');
}

function found(key) {
    if (!key) throw new rapidfyJs.HttpError(404, 'API key not found');
    return key;
}

module.exports = { apiKeyRoutes };
