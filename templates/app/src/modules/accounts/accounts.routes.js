'use strict';

const rapidfyJs = require('rapidfy-js');
const { accountEmails } = require('./accounts.emails');
const accounts = require('./accounts.store');

const refreshToken = 'required|string|max:1000';
const newPassword = 'required|string|between:8,200';
const emailToken = 'required|string|max:100';

const invalidLink = () => new rapidfyJs.HttpError(400, 'This link does not work any more. Ask for a new one.');

function accountRoutes({ auth, logIn, limit, jobs, mailer, config }) {
    const router = rapidfyJs.Router({ prefix: '/auth', tags: ['Account'] });
    const emails = accountEmails({ jobs, mailer, config });
    // Nobody can fill the mailbox of someone else.
    const limitEmails = (name, key) => limit(name, 3, { windowMs: 15 * 60_000, key });

    router.post('/register', {
        summary: 'Create an account',
        schema: {
            body: {
                name: 'required|string|max:100',
                email: 'required|email|max:255',
                password: newPassword,
            },
        },
        responses: { 201: 'The new user and tokens', 409: 'This email has an account already' },
    }, limit('register', config.loginRateLimit), async (req, res) => {
        const { name, email, password } = req.valid.body;
        const user = await accounts.create({ name, email, passwordHash: await rapidfyJs.hashPassword(password) });
        if (!user) throw new rapidfyJs.HttpError(409, 'This email has an account already');
        await emails.verifyEmail.add({ userId: user.id });
        res.status(201).json({ data: { user, ...await auth.login({ sub: user.id }) } });
    });

    router.post('/login', {
        summary: 'Log in',
        description: 'If the account needs a code, the answer only has a challenge for /auth/two-factor/login.',
        schema: { body: { email: 'required|email|max:255', password: 'required|string|max:200' } },
        responses: { 200: 'The user and tokens, or a challenge', 401: 'Wrong email or password' },
    }, limit('login', config.loginRateLimit), async (req, res) => {
        const { email, password } = req.valid.body;
        const found = await accounts.findByEmail(email);
        // Also runs for an unknown email, so that the time it takes does not reveal who has an account.
        if (!await rapidfyJs.verifyPassword(password, found?.passwordHash)) {
            throw new rapidfyJs.HttpError(401, 'Wrong email or password');
        }
        res.json({ data: await logIn(found.id) });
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

    router.post('/verify-email', {
        summary: 'Confirm the email address',
        description: 'With the token from the email. People can log in before, see requireVerifiedEmail.',
        schema: { body: { token: emailToken } },
        responses: { 204: 'Confirmed', 400: 'The link is wrong or too old' },
    }, limit('verify-email', config.loginRateLimit), async (req, res) => {
        if (!await accounts.verifyEmail(req.valid.body.token)) throw invalidLink();
        res.sendStatus(204);
    });

    router.post('/verify-email/resend', {
        summary: 'Send the email to confirm my address again',
        responses: { 202: 'On its way, unless the address is confirmed already' },
    }, auth.requireLogin, limitEmails('resend', (req) => req.user.sub), async (req, res) => {
        await emails.verifyEmail.add({ userId: req.user.sub });
        res.status(202).json({ message: 'The email is on its way' });
    });

    router.post('/forgot-password', {
        summary: 'Ask for a link to choose a new password',
        description: 'The answer is always the same, so that it does not reveal who has an account.',
        schema: { body: { email: 'required|email|max:255' } },
        responses: { 202: 'On its way, if there is an account' },
    }, limit('forgot-password', config.loginRateLimit), limitEmails('reset', (req) => req.valid.body.email.toLowerCase()), async (req, res) => {
        // Only the job looks for the account, so that the time of the answer reveals nothing either.
        await emails.resetPassword.add({ email: req.valid.body.email });
        res.status(202).json({ message: 'If this address has an account, an email is on its way' });
    });

    router.post('/reset-password', {
        summary: 'Choose a new password',
        description: 'With the token from the email, which works once. Ends all logins of the account.',
        schema: { body: { token: emailToken, password: newPassword } },
        responses: { 204: 'Changed', 400: 'The link is wrong, used or too old' },
    }, limit('reset-password', config.loginRateLimit), async (req, res) => {
        const { token, password } = req.valid.body;
        const passwordHash = await rapidfyJs.hashPassword(password);
        if (!await accounts.resetPassword(token, passwordHash, (userId) => auth.logoutAll(userId))) throw invalidLink();
        res.sendStatus(204);
    });

    return router;
}

module.exports = { accountRoutes };
