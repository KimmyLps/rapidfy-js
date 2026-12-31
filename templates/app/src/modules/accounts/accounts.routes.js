'use strict';

const rapidfyJs = require('rapidfy-js');
const accounts = require('./accounts.store');

const refreshToken = 'required|string|max:1000';

function accountRoutes({ auth, limit, config }) {
    const router = rapidfyJs.Router({ prefix: '/auth', tags: ['Account'] });

    router.post('/register', {
        summary: 'Create an account',
        schema: {
            body: {
                name: 'required|string|max:100',
                email: 'required|email|max:255',
                password: 'required|string|between:8,200',
            },
        },
        responses: { 201: 'The new user and tokens', 409: 'This email has an account already' },
    }, limit('register', config.loginRateLimit), async (req, res) => {
        const { name, email, password } = req.valid.body;
        const user = await accounts.create({ name, email, passwordHash: await rapidfyJs.hashPassword(password) });
        if (!user) throw new rapidfyJs.HttpError(409, 'This email has an account already');
        res.status(201).json({ data: { user, ...await auth.login({ sub: user.id }) } });
    });

    router.post('/login', {
        summary: 'Log in',
        schema: { body: { email: 'required|email|max:255', password: 'required|string|max:200' } },
        responses: { 200: 'The user and tokens', 401: 'Wrong email or password' },
    }, limit('login', config.loginRateLimit), async (req, res) => {
        const { email, password } = req.valid.body;
        const found = await accounts.findByEmail(email);
        // Also runs for an unknown email, so that the time it takes does not reveal who has an account.
        if (!await rapidfyJs.verifyPassword(password, found?.passwordHash)) {
            throw new rapidfyJs.HttpError(401, 'Wrong email or password');
        }
        const { passwordHash, ...user } = found;
        res.json({ data: { user, ...await auth.login({ sub: user.id }) } });
    });

    router.post('/refresh', {
        summary: 'Get new tokens',
        description: 'A refresh token works once. Store the new one.',
        schema: { body: { refreshToken } },
        responses: { 200: 'New tokens', 401: 'The login has ended' },
    }, async (req, res) => {
        // Returning nothing ends the login, e.g. when the account was deleted.
        const tokens = await auth.refresh(req.valid.body.refreshToken, async ({ sub }) => (await accounts.findById(sub)) && {});
        res.json({ data: tokens });
    });

    router.post('/logout', {
        summary: 'Log out',
        schema: { body: { refreshToken } },
        responses: { 204: 'Logged out' },
    }, async (req, res) => {
        await auth.logout(req.valid.body.refreshToken);
        res.sendStatus(204);
    });

    router.get('/me', { summary: 'Show my account' }, auth.requireLogin, async (req, res) => {
        const user = await accounts.findById(req.user.sub);
        if (!user) throw new rapidfyJs.HttpError(404, 'Account not found');
        res.json({ data: user });
    });

    return router;
}

module.exports = { accountRoutes };
