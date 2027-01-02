'use strict';

const path = require('path');
const rapidfyJs = require('rapidfy-js');
const { createAuth, createTwoFactor } = require('./auth');
const { healthRoutes } = require('./health');
const { createJobs } = require('./jobs');
const { accountRoutes } = require('./modules/accounts/accounts.routes');
const { createAccess } = require('./modules/api-keys/access');
const { apiKeyRoutes } = require('./modules/api-keys/api-keys.routes');
const { fileRoutes } = require('./modules/files/files.routes');
const { noteRoutes } = require('./modules/notes/notes.routes');
const { socialLoginRoutes } = require('./modules/social-login/social-login.routes');
const { createLogIn } = require('./modules/two-factor/log-in');
const { twoFactorRoutes } = require('./modules/two-factor/two-factor.routes');
const { webhookRoutes } = require('./modules/webhooks/webhooks.routes');
const { createWebhooks } = require('./modules/webhooks/webhooks.sender');
const { createLimiter } = require('./rate-limit');
const { createStorage } = require('./storage');

const isHealthCheck = (req) => req.pathname.startsWith('/health/');

/** Builds the application without starting it, so that the tests can use it too. */
function createApp({ config, mailer, redis = null }) {
    const app = rapidfyJs({ trustProxy: config.trustProxy, timeout: 30_000 });
    const auth = createAuth(config, redis);
    const twoFactor = createTwoFactor(config);
    const logIn = createLogIn({ auth, twoFactor });
    const limit = createLimiter(redis);
    const storage = createStorage(config);
    const jobs = createJobs(redis);
    app.register(jobs); // Runs them while the application runs.
    const access = createAccess({ auth });
    const webhooks = createWebhooks({ jobs, config });

    // Runs for every request, in this order.
    app.use(rapidfyJs.requestId());
    app.observe({ service: '{{name}}', logs: { level: config.logLevel }, skip: isHealthCheck });
    app.use(rapidfyJs.secureHeaders());
    if (config.corsOrigins.length > 0) app.use(rapidfyJs.cors({ origin: config.corsOrigins }));
    app.use(limit('all', config.rateLimit, { skip: isHealthCheck }));
    app.use(rapidfyJs.compress());
    app.use(rapidfyJs.json({ limit: '100kb', rawBody: true }));
    app.use(rapidfyJs.static(path.join(__dirname, '../public')));

    // One line for each module. Its routes appear in the documentation by themselves.
    app.use(healthRoutes({ redis }));
    app.use('/api', accountRoutes({ auth, logIn, limit, jobs, mailer, config }));
    app.use('/api', socialLoginRoutes({ auth, logIn, limit, jobs, mailer, config }));
    app.use('/api', twoFactorRoutes({ auth, twoFactor, limit, jobs, mailer, config }));
    app.use('/api', fileRoutes({ auth, limit, storage }));
    app.use('/api', apiKeyRoutes({ auth, access }));
    app.use('/api', webhookRoutes({ auth, limit, webhooks }));
    app.use('/api', noteRoutes({ access, webhooks }));

    if (config.docs) app.docs({ info: { title: '{{name}}', version: '1.0.0' } });
    return app;
}

module.exports = { createApp };
