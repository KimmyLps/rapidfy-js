'use strict';

const rapidfyJs = require('rapidfy-js');
const store = require('./audit-log.store');

/** Shows who did what. `guards` from src/access.js say whose log it is. */
function auditLogRoutes({ prefix = '/audit-log', guards }) {
    const router = rapidfyJs.Router({ prefix, tags: ['Audit log'] });
    router.use(guards);

    router.get('/', {
        summary: 'List who did what',
        description: 'Changes to members, keys, webhooks and files, the newest first.',
        schema: { query: { page: 'integer|between:1,10000', limit: 'integer|between:1,100' } },
    }, async (req, res) => {
        const { page = 1, limit = 50 } = req.valid.query;
        const { rows, total } = await store.list(req.owner, { page, limit });
        res.json({ data: rows, page, limit, total });
    });

    return router;
}

module.exports = { auditLogRoutes };
