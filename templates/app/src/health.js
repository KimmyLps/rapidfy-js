'use strict';

const rapidfyJs = require('rapidfy-js');

/** For Docker, Kubernetes or a load balancer. */
function healthRoutes({ redis }) {
    const router = rapidfyJs.Router({ prefix: '/health' });

    // Restart the server if this one fails. It does not ask the database, because a restart would not repair that.
    router.get('/live', { hidden: true }, (req, res) => res.json({ status: 'ok' }));

    // Send no requests while this one fails.
    router.get('/ready', { hidden: true }, async (req, res) => {
        const { default: database = false } = await rapidfyJs.db.health();
        const checks = { database, ...(redis && { redis: redis.isReady }) };
        const ok = Object.values(checks).every(Boolean);
        res.status(ok ? 200 : 503).json({ status: ok ? 'ok' : 'unavailable', checks });
    });

    return router;
}

module.exports = { healthRoutes };
