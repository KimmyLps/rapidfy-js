'use strict';

const crypto = require('crypto');
const HttpError = require('../core/HttpError');
const { encode, decode, signature, isEqual } = require('./jwt');
const providers = require('./providers');
const readSecrets = require('./secrets');

const OPTIONS = ['provider', 'clientId', 'clientSecret', 'callbackUrl', 'secret', 'params'];
const LIFETIME = 10 * 60; // Seconds for the login at the provider. The codes of GitHub last as long.
const TIMEOUT = 10_000; // Milliseconds to wait for the provider.
const MAX_COOKIE = 3800; // Browsers drop larger ones without a word.
// What providers answer if a code was used before, or is too old.
const OLD_CODE = ['invalid_grant', 'bad_verification_code'];

const isText = (value) => typeof value === 'string' && value !== '';
const isHttpUrl = (value) => URL.canParse(value) && ['http:', 'https:'].includes(new URL(value).protocol);
const random = () => crypto.randomBytes(32).toString('base64url');

function readProvider(given) {
    if (typeof given === 'string') {
        if (!Object.hasOwn(providers, given)) throw new TypeError(`Unknown provider '${given}'. Use ${Object.keys(providers).join(' or ')}, or describe yours with an object`);
        return providers[given];
    }
    if (!given || !/^[\w-]+$/.test(given.name) || !isHttpUrl(given.authorizeUrl) || !isHttpUrl(given.tokenUrl) || typeof given.getProfile !== 'function') {
        throw new TypeError('The provider of oauth() needs a name of letters and digits, authorizeUrl, tokenUrl and getProfile()');
    }
    return { label: given.name, ...given };
}

function readOptions(options) {
    for (const name of Object.keys(options)) {
        if (!OPTIONS.includes(name)) throw new TypeError(`Unknown oauth option '${name}'`);
    }
    for (const name of ['clientId', 'clientSecret']) {
        if (!isText(options[name])) throw new TypeError(`oauth() needs a ${name}, which the provider shows in its settings`);
    }
    if (!isHttpUrl(options.callbackUrl)) throw new TypeError('oauth() needs a callbackUrl, such as https://www.example.com/login/google/callback');
    return { ...options, provider: readProvider(options.provider), secrets: readSecrets(options.secret, 'oauth()') };
}

/**
 * Login with an account of another service, with the authorization code flow of OAuth 2.0 and PKCE.
 *
 * Between start() and finish(), a signed cookie of the browser holds the state and the verifier. So a code
 * is worth nothing in another browser, and nobody can be logged in to an account of someone else with a link.
 *
 * @param {object} options
 * @param {'google'|'github'|object} options.provider - Or { name, label, authorizeUrl, tokenUrl, scope, getProfile }.
 * @param {string} options.clientId - From the settings of the provider, like the clientSecret.
 * @param {string} options.clientSecret
 * @param {string} options.callbackUrl - Where the provider sends people back to. It must know the same address.
 * @param {string|Buffer|Array} options.secret - Signs the cookie. At least 32 bytes; can be the one of auth().
 * @param {object} [options.params] - More parameters for the page of the provider, such as { prompt: 'select_account' }.
 */
function oauth(options = {}) {
    const { provider, clientId, clientSecret, callbackUrl, secrets, params } = readOptions(options);
    const { label } = provider;
    const secure = new URL(callbackUrl).protocol === 'https:';
    // With this prefix, browsers refuse the cookie from any other subdomain.
    const cookieName = `${secure ? '__Host-' : ''}oauth_${provider.name}`;
    // The first words keep these signatures apart from others with the same secret.
    const sign = (payload, secret) => signature(`oauth:${provider.name}:${payload}`, secret);

    const restart = () => new HttpError(400, `This login with ${label} has expired. Start again.`);
    const failed = (cause) => new HttpError(502, `The login with ${label} does not work at the moment. Try again later.`, { cause, expose: true });

    /** Sends the browser to the page of the provider. finish() gives `data` back. */
    function start(req, res, { data } = {}) {
        const state = `${provider.name}.${random()}`;
        const verifier = random();
        const payload = encode({ state, verifier, data, expiresAt: Date.now() + LIFETIME * 1000 });
        const value = `${payload}.${sign(payload, secrets[0])}`;
        if (value.length > MAX_COOKIE) throw new TypeError('The data for start() is too long for a cookie');
        res.cookie(cookieName, value, { maxAge: LIFETIME, secure });

        const url = new URL(provider.authorizeUrl);
        const query = {
            ...params,
            response_type: 'code',
            client_id: clientId,
            redirect_uri: callbackUrl,
            ...(provider.scope && { scope: provider.scope }),
            state,
            code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'),
            code_challenge_method: 'S256',
        };
        for (const [name, text] of Object.entries(query)) url.searchParams.set(name, text);
        res.set('Cache-Control', 'no-store');
        return res.redirect(url.href);
    }

    /** What start() has left in this browser, or null if the state is not from there. */
    function readAttempt(req, state) {
        const [payload, actual] = String(req.cookies[cookieName] || '').split('.');
        if (!actual || !isText(state) || !secrets.some((secret) => isEqual(sign(payload, secret), actual))) return null;
        const attempt = decode(payload);
        return attempt && attempt.expiresAt > Date.now() && isEqual(attempt.state, state) ? attempt : null;
    }

    /** Sends a request to the provider. The details of a failure are for the log, not for the visitor. */
    async function request(req, url, { headers, ...init } = {}) {
        try {
            const response = await fetch(url, {
                ...init,
                headers: { Accept: 'application/json', 'User-Agent': 'rapidfy-js', ...headers },
                redirect: 'error',
                signal: AbortSignal.any([req.signal, AbortSignal.timeout(TIMEOUT)]),
            });
            const text = await response.text();
            let body = null;
            try {
                body = JSON.parse(text);
            } catch {
                // Such as an error page. The status says enough.
            }
            return { ok: response.ok && body !== null && typeof body === 'object', status: response.status, body };
        } catch (err) {
            throw failed(err);
        }
    }

    async function exchange(req, code, verifier) {
        const { ok, status, body } = await request(req, provider.tokenUrl, {
            method: 'POST',
            body: new URLSearchParams({
                grant_type: 'authorization_code', code, redirect_uri: callbackUrl, client_id: clientId, client_secret: clientSecret, code_verifier: verifier,
            }),
        });
        // GitHub reports errors with status 200.
        if (ok && !body.error) return body;
        const error = body && body.error;
        if (OLD_CODE.includes(error)) throw restart();
        throw failed(new Error(`${label} refused the code: ${error ? `${error} ${body.error_description || ''}`.trim() : `status ${status}`}`));
    }

    /**
     * Checks what the browser brought back from the provider, and asks the provider who the user is.
     * @param {object} [answer] - { code, state, error }. Default: the query of this request.
     */
    async function finish(req, res, answer = req.query) {
        const { code, state, error } = answer || {};
        const attempt = readAttempt(req, state);
        if (!attempt) throw restart();
        res.clearCookie(cookieName, { secure });
        if (error === 'access_denied') throw new HttpError(400, `The login with ${label} was cancelled.`);
        if (error) throw failed(new Error(`${label} answered with the error ${error}`));
        if (!isText(code)) throw restart();

        const tokens = await exchange(req, code, attempt.verifier);
        const get = async (url, { optional = false } = {}) => {
            const { ok, status, body } = await request(req, url, { headers: { Authorization: `Bearer ${tokens.access_token}` } });
            if (ok) return body;
            if (optional && (status === 403 || status === 404)) return null;
            throw failed(new Error(`${label} answered ${url} with status ${status}`));
        };
        const profile = await provider.getProfile({ tokens, get, clientId });
        if (!profile || !['string', 'number'].includes(typeof profile.id) || profile.id === '') {
            throw failed(new Error(`${label} did not say who the user is`));
        }
        const { id, email, emailVerified, emailAuthoritative, name, picture, raw } = profile;
        return {
            provider: provider.name,
            id: String(id),
            email: email || null,
            emailVerified: Boolean(email && emailVerified),
            emailAuthoritative: Boolean(email && emailVerified && emailAuthoritative),
            name: name || null,
            picture: picture || null,
            raw,
            data: attempt.data,
        };
    }

    return { name: provider.name, label, start, finish };
}

module.exports = oauth;
