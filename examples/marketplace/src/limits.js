'use strict';

const GB = 1024 ** 3;

const LIMITS = {
    user: { apiKeys: 20, webhooks: 10, fileBytes: 0.5 * GB, organizations: 10 },
    organization: { apiKeys: 50, webhooks: 25, fileBytes: 5 * GB, members: 100, roles: 20, products: 10_000 },
    app: { apiKeys: 50, webhooks: 25, fileBytes: 50 * GB },
};

/** How much an owner may have. It is asked each time, so it can also look up the plan that owner.id pays for. */
async function limitsOf(owner) {
    const limits = LIMITS[owner.type];
    if (!limits) throw new Error(`Add '${owner.type}' to LIMITS in src/limits.js`);
    return limits;
}

module.exports = { limitsOf };
