'use strict';

const rapidfyJs = require('rapidfy-js');
const accounts = require('../accounts/accounts.store');
const { twoFactorEmails } = require('./two-factor.emails');
const store = require('./two-factor.store');

/** Login with a code from an app such as Google Authenticator, after the password, Google or GitHub. */
function twoFactorRoutes({ auth, twoFactor, limit, jobs, mailer, config }) {
    const router = rapidfyJs.Router({ prefix: '/auth/two-factor', tags: ['Two-step login'] });
    const tellOwner = twoFactorEmails({ jobs, mailer, config });

    const code = 'required|string|max:50';
    // 400 and not 401, which tells clients that the login has ended.
    const wrongCode = () => new rapidfyJs.HttpError(400, 'This code is wrong or was used before');
    const perAccount = { windowMs: 15 * 60_000, key: (req) => req.user.sub };
    // Six digits can be guessed. This counts for the account, because the guesses can come from many addresses.
    const limitCodes = limit('two-factor', 5, {
        ...perAccount, key: (req) => req.user?.sub ?? twoFactor.readChallenge(req.valid.body.challenge).userId,
    });

    router.get('/', {
        summary: 'Show whether my login needs a code',
        description: 'isEnabled, recoveryCodesLeft, and hasPassword, which says whether /setup needs the password.',
    }, auth.requireLogin, async (req, res) => {
        const status = await store.status(req.user.sub);
        if (!status) throw new rapidfyJs.HttpError(404, 'Account not found');
        res.json({ data: status });
    });

    router.post('/login', {
        summary: 'Log in with a code',
        description: 'With the challenge that a login answered, within 5 minutes. The code is from the app, or a recovery code.',
        schema: { body: { challenge: 'required|string|max:1000', code } },
        responses: { 200: 'The user and tokens', 400: 'Wrong code', 401: 'Too late. Log in again from the start', 429: 'Too many codes' },
    }, limit('two-factor-login', config.loginRateLimit), limitCodes, async (req, res) => {
        const { userId } = twoFactor.readChallenge(req.valid.body.challenge);
        const used = await store.check(twoFactor, userId, req.valid.body.code);
        if (!used) throw wrongCode();
        if (used === 'recovery') await tellOwner.add({ userId, event: 'recovery' });
        res.json({ data: { user: await accounts.findById(userId), ...await auth.login({ sub: userId }) } });
    });

    router.post('/setup', {
        summary: 'Get a key for the app',
        description: 'Changes nothing before /enable. Needs the password, if the account has one, so that a login that was left open is not enough to lock the owner out.',
        schema: { body: { password: 'string|max:200' } },
        responses: { 200: 'key to type, or qrCode for an image', 400: 'Wrong password', 403: 'Confirm your email address first', 409: 'It is on already' },
    }, auth.requireLogin, limit('two-factor-setup', 10, perAccount), async (req, res) => {
        const user = await accounts.findById(req.user.sub);
        // Otherwise someone could lock the owner of an address out, before they have ever been here.
        if (!user?.emailVerifiedAt) throw new rapidfyJs.HttpError(403, 'Confirm your email address first');
        const { passwordHash } = await accounts.findByEmail(user.email);
        if (passwordHash && !await rapidfyJs.verifyPassword(req.valid.body.password, passwordHash)) {
            throw new rapidfyJs.HttpError(400, 'Wrong password');
        }
        const { key, encryptedKey, uri, qrCode } = twoFactor.create(user.email);
        if (!await store.prepare(user.id, encryptedKey)) throw new rapidfyJs.HttpError(409, 'Your login needs a code already');
        res.set('Cache-Control', 'no-store').json({ data: { key, uri, qrCode } });
    });

    router.post('/enable', {
        summary: 'Turn it on with a first code',
        description: 'Ends all logins of the account, and answers with new tokens for this one. The recovery codes are shown only here.',
        schema: { body: { code } },
        responses: { 200: 'recoveryCodes and tokens', 400: 'Wrong code' },
    }, auth.requireLogin, limit('two-factor-enable', config.loginRateLimit), async (req, res) => {
        const userId = req.user.sub;
        const recoveryCodes = await store.enable(twoFactor, userId, req.valid.body.code, () => auth.logoutAll(userId));
        if (!recoveryCodes) throw wrongCode();
        await tellOwner.add({ userId, event: 'enabled' });
        res.set('Cache-Control', 'no-store').json({ data: { recoveryCodes, ...await auth.login({ sub: userId }) } });
    });

    router.post('/recovery-codes', {
        summary: 'Get new recovery codes',
        description: 'The old ones stop working.',
        schema: { body: { code } },
        responses: { 200: 'recoveryCodes', 400: 'Wrong code', 429: 'Too many codes' },
    }, auth.requireLogin, limitCodes, async (req, res) => {
        const recoveryCodes = await store.renewRecoveryCodes(twoFactor, req.user.sub, req.valid.body.code);
        if (!recoveryCodes) throw wrongCode();
        await tellOwner.add({ userId: req.user.sub, event: 'renewed' });
        res.set('Cache-Control', 'no-store').json({ data: { recoveryCodes } });
    });

    router.post('/disable', {
        summary: 'Turn it off',
        schema: { body: { code } },
        responses: { 204: 'Off', 400: 'Wrong code', 429: 'Too many codes' },
    }, auth.requireLogin, limitCodes, async (req, res) => {
        if (!await store.disable(twoFactor, req.user.sub, req.valid.body.code)) throw wrongCode();
        await tellOwner.add({ userId: req.user.sub, event: 'disabled' });
        res.sendStatus(204);
    });

    return router;
}

module.exports = { twoFactorRoutes };
