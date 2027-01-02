'use strict';

const rapidfyJs = require('rapidfy-js');
const accounts = require('../accounts/accounts.store');
const socialLogins = require('./social-login.store');

/**
 * Login with Google and GitHub. The provider sends people back to public/login.html, and the page sends what it got
 * to this API. So the tokens are in an answer like after any other login, and never in an address.
 */
function socialLoginRoutes({ auth, logIn, limit, jobs, mailer, config }) {
    const router = rapidfyJs.Router({ prefix: '/auth/social', tags: ['Login with Google and GitHub'] });
    const providers = new Map(Object.entries(config.socialLogins).map(([provider, keys]) => [provider, rapidfyJs.oauth({
        ...keys, provider, secret: config.jwtSecret, callbackUrl: `${config.appUrl}/login.html`,
    })]));

    const params = { provider: 'required|in:google,github' };
    const answer = { code: 'string|max:2000', state: 'required|string|max:200', error: 'string|max:200' };
    const providerOf = (req) => {
        const provider = providers.get(req.valid.params.provider);
        if (!provider) throw new rapidfyJs.HttpError(404, 'This login is not set up');
        return provider;
    };
    const unverified = (label) => new rapidfyJs.HttpError(403, `${label} has not confirmed your email address. Confirm it there, or create an account with a password.`);

    // Whoever uses a login that someone else has added should find out.
    const tellOwner = jobs.define('login-connected', { attempts: 5, backoff: '30s' }, async ({ userId, label }) => {
        const user = await accounts.findById(userId);
        if (!user) return;
        await mailer.send({
            to: user.email,
            subject: `You can log in with ${label} now`,
            text: `Your account at marketplace is connected to a ${label} account.

If that was not you, remove ${label} from your account, and choose a new password:

${config.appUrl}/reset-password.html`,
        });
    });

    router.get('/', {
        summary: 'List the logins that are set up',
        responses: { 200: 'Such as ["google", "github"]' },
    }, (req, res) => res.json({ data: [...providers.keys()] }));

    router.get('/connections', { summary: 'List the logins of my account' }, auth.requireLogin, async (req, res) => {
        res.json({ data: await socialLogins.list(req.user.sub) });
    });

    router.get('/:provider/start', {
        summary: 'Go to the page of the provider',
        description: 'Open this address in the browser, with a link. It sets a cookie that the next step needs.',
        schema: { params },
        responses: { 302: 'To Google or GitHub', 404: 'This login is not set up' },
    }, (req, res) => providerOf(req).start(req, res));

    router.post('/:provider/login', {
        summary: 'Log in with what the provider sent back',
        description: 'Creates an account for a new email address. If the account needs a code, the answer only has a challenge for /auth/two-factor/login.',
        schema: { params, body: answer },
        responses: {
            200: 'The user and tokens, or a challenge', 400: 'Cancelled or too old', 403: 'The email address is not confirmed there', 409: 'This email has an account already',
        },
    }, limit('social-login', config.loginRateLimit), async (req, res) => {
        const provider = providerOf(req);
        const { label } = provider;
        const { userId, connected, problem } = await socialLogins.logIn(await provider.finish(req, res, req.valid.body));
        if (problem === 'unverified') throw unverified(label);
        if (problem) throw new rapidfyJs.HttpError(409, `This email has an account already. Log in as before, then connect ${label} to it.`);
        if (connected) await tellOwner.add({ userId, label });
        res.json({ data: await logIn(userId) });
    });

    router.post('/:provider/connect', {
        summary: 'Connect a login to my account',
        description: 'With what the provider sent back, as for the login.',
        schema: { params, body: answer },
        responses: { 204: 'Connected', 400: 'Cancelled or too old', 403: 'Confirm your email address first', 409: 'It belongs to another account, or yours has one already' },
    }, auth.requireLogin, limit('social-connect', config.loginRateLimit), async (req, res) => {
        const provider = providerOf(req);
        const { label } = provider;
        const { connected, problem } = await socialLogins.connect(req.user.sub, await provider.finish(req, res, req.valid.body));
        if (problem === 'unverified') throw new rapidfyJs.HttpError(403, 'Confirm your email address first');
        if (problem === 'used') throw new rapidfyJs.HttpError(409, `This ${label} account belongs to another account here`);
        if (problem) throw new rapidfyJs.HttpError(409, `Your account is connected to another ${label} account. Remove that one first.`);
        if (connected) await tellOwner.add({ userId: req.user.sub, label });
        res.sendStatus(204);
    });

    router.delete('/:provider', {
        summary: 'Remove a login from my account',
        schema: { params },
        responses: { 204: 'Removed', 409: 'It is the only way into the account' },
    }, auth.requireLogin, async (req, res) => {
        if (!await socialLogins.disconnect(req.user.sub, req.valid.params.provider)) {
            throw new rapidfyJs.HttpError(409, 'This is the only way into your account. Choose a password first.');
        }
        res.sendStatus(204);
    });

    return router;
}

module.exports = { socialLoginRoutes };
