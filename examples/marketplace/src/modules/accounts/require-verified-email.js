'use strict';

const { HttpError } = require('rapidfy-js');
const accounts = require('./accounts.store');

/** For routes that need a confirmed address: router.use(auth.requireLogin, requireVerifiedEmail) */
async function requireVerifiedEmail(req, res, next) {
    const user = await accounts.findById(req.user.sub);
    if (!user?.emailVerifiedAt) throw new HttpError(403, 'Confirm your email address first');
    return next();
}

module.exports = { requireVerifiedEmail };
