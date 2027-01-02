'use strict';

const path = require('path');
const rapidfyJs = require('rapidfy-js');
const { createAccess } = require('./access');
const { createAuth, createTwoFactor } = require('./auth');
const { healthRoutes } = require('./health');
const { createJobs } = require('./jobs');
const { accountRoutes } = require('./modules/accounts/accounts.routes');
const { apiKeyRoutes } = require('./modules/api-keys/api-keys.routes');
const { auditLogRoutes } = require('./modules/audit-log/audit-log.routes');
const { cartRoutes } = require('./modules/cart/cart.routes');
const { defineFileJobs } = require('./modules/files/files.jobs');
const { fileRoutes, publicFileRoutes } = require('./modules/files/files.routes');
const { orderEmails } = require('./modules/orders/orders.emails');
const { orderRoutes, shopOrderRoutes } = require('./modules/orders/orders.routes');
const orders = require('./modules/orders/orders.store');
const { organizationRoutes } = require('./modules/organizations/organizations.routes');
const { createPaymentClient } = require('./modules/payments/payments.client');
const { paymentRoutes } = require('./modules/payments/payments.routes');
const { createPayments } = require('./modules/payments/payments.service');
const { publicProductRoutes, shopProductRoutes } = require('./modules/products/products.routes');
const { createShopAccess } = require('./modules/shops/shop-access');
const { shopRoutes } = require('./modules/shops/shops.routes');
const { simulatedPaymentRoutes } = require('./modules/simulated-payments/simulated-payments');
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
    defineFileJobs({ jobs, storage });
    const access = createAccess({ auth, config });
    const webhooks = createWebhooks({ jobs, mailer, config });
    const shop = createShopAccess({ access, config });
    const emails = orderEmails({ jobs, mailer, config });
    /** Tells the webhooks of the shop that has the order, if the transaction succeeds. */
    const tell = (type, order, tx) => order.shopId && webhooks.emit({ type: 'organization', id: order.shopId }, type, order, { tx });
    const payments = createPayments({
        jobs,
        client: createPaymentClient(config.payments),
        config,
        onPaid: async (ids, tx) => { for (const id of ids) await tell('order.paid', await orders.find(orders.everyone, id, tx), tx); },
        afterPaid: (orderIds) => emails.paid.add({ orderIds }),
    });

    /** What every kind of owner can have. `guard` is a function from src/access.js that says who gets in. */
    function addOwned(prefix, guard) {
        app.use('/api', fileRoutes({ prefix: `${prefix}/files`, guards: guard('files'), limit, storage, webhooks }));
        app.use('/api', apiKeyRoutes({ prefix: `${prefix}/api-keys`, guards: guard('api-keys'), access }));
        app.use('/api', webhookRoutes({ prefix: `${prefix}/webhooks`, guards: guard('webhooks'), limit, webhooks }));
        app.use('/api', auditLogRoutes({ prefix: `${prefix}/audit-log`, guards: guard('audit-log') }));
    }

    // Runs for every request, in this order.
    app.use(rapidfyJs.requestId());
    app.observe({ service: 'marketplace', logs: { level: config.logLevel }, skip: isHealthCheck });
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
    app.use('/api', shopRoutes({ access, shop })); // Before the organizations, because it checks the orders before a shop is deleted.
    app.use('/api', organizationRoutes({ access, limit, jobs, mailer, config }));
    app.use('/api', publicFileRoutes({ storage }));
    addOwned('', access.user);
    addOwned('/organizations/:organizationId', access.organization);
    addOwned('/admin', access.app); // For the application itself.
    app.use('/api', publicProductRoutes({ storage }));
    app.use('/api', shopProductRoutes({ shop, storage, webhooks }));
    app.use('/api', cartRoutes({ access }));
    app.use('/api', orderRoutes({ access, limit, redis, payments, tell }));
    app.use('/api', shopOrderRoutes({ shop, payments, emails, tell }));
    app.use('/api', paymentRoutes({ access, payments, config }));
    if (config.payments.isSimulated) app.use(simulatedPaymentRoutes({ jobs, config }));

    if (config.docs) app.docs({ info: { title: 'marketplace', version: '1.0.0' } });
    return Object.assign(app, { payments });
}

module.exports = { createApp };
