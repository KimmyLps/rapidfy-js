'use strict';

const { HttpError } = require('rapidfy-js');
const accounts = require('./accounts.store');

/**
 * For routes that only the people in ADMIN_EMAILS can use: router.use(auth.requireLogin, requireAdmin(config))
 * They need a confirmed address. Otherwise, whoever registers with the address of an admin first would be one.
 */
const requireAdmin = (config) => async (req, res, next) => {
    const user = await accounts.findById(req.user.sub);
    if (!user?.emailVerifiedAt || !config.adminEmails.includes(user.email)) throw new HttpError(403, 'Only admins can do this');
    return next();
};

module.exports = { requireAdmin };
