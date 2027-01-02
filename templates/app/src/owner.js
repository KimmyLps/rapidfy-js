'use strict';

/**
 * Files, keys, webhooks and the audit log belong to one owner, { type, id }:
 *   user          one person
 *   organization  a company, a team or a shop, whoever its members are
 *   app           the application itself
 *
 * Add the types of your own application here, such as 'project' or 'branch'. Each needs limits in src/limits.js, a guard made
 * with access.custom(), and a trigger like those in migrations/008_webhooks.sql.
 */
const OWNER_TYPES = ['user', 'organization', 'app'];

const APP = Object.freeze({ type: 'app', id: 'app' });

/**
 * The owner as columns, for a query. Anything that is no owner is an error, because a query without one would find the
 * rows of everybody.
 */
function ownerColumns({ type, id } = {}) {
    if (!OWNER_TYPES.includes(type)) throw new TypeError(`'${type}' is not in OWNER_TYPES of src/owner.js`);
    if (!['string', 'number'].includes(typeof id) || id === '') throw new TypeError(`The owner of type '${type}' has no id`);
    return { ownerType: type, ownerId: String(id) };
}

/** Until the transaction ends, others with the same owner wait here. So two requests cannot both take the last place of a limit. */
async function lockOwner(tx, owner) {
    const { ownerType, ownerId } = ownerColumns(owner);
    await tx.sql`SELECT pg_advisory_xact_lock(hashtext(${`${ownerType}:${ownerId}`}))`;
}

module.exports = { OWNER_TYPES, APP, ownerColumns, lockOwner };
