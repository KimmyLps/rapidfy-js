'use strict';

const crypto = require('crypto');
const rapidfyJs = require('..');
const { start, stopAll } = require('./helpers');

const SECRET = 's'.repeat(32);
const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const realFetch = globalThis.fetch;
let calls;
let answers; // What the provider says, by address: { status, body } or an error.

beforeEach(() => {
    calls = [];
    answers = {};
    jest.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
        if (String(url).startsWith('http://127.0.0.1')) return realFetch(url, init);
        calls.push({ url, ...init });
        const answer = answers[url];
        if (!answer) throw new TypeError('fetch failed');
        return new Response(typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body), { status: answer.status || 200 });
    });
});
afterEach(async () => {
    jest.restoreAllMocks();
    await stopAll();
});

const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token';
const GITHUB_TOKEN = 'https://github.com/login/oauth/access_token';
const GITHUB_USER = 'https://api.github.com/user';
const GITHUB_EMAILS = 'https://api.github.com/user/emails';
const claims = (changes) => ({
    iss: 'https://accounts.google.com', aud: 'id', sub: '108', exp: Date.now() / 1000 + 3600, email: 'kim@gmail.com', email_verified: true, name: 'คิม', picture: 'https://a.com/kim.png', ...changes,
});
const idToken = (changes) => ({ body: { access_token: 'access', id_token: `${encode({ alg: 'RS256' })}.${encode(claims(changes))}.signature` } });

/** An application with a login; begin() opens its first page as a browser does. */
async function create(options) {
    const login = rapidfyJs.oauth({
        provider: 'google', clientId: 'id', clientSecret: 'hidden', callbackUrl: 'http://localhost/callback', secret: SECRET, ...options,
    });
    const app = rapidfyJs({ logErrors: false });
    app.get('/login', (req, res) => login.start(req, res, { data: { to: '/orders' } }));
    app.get('/callback', async (req, res) => res.json(await login.finish(req, res)));
    const server = await start(app);
    return {
        ...server,
        async begin() {
            const response = await server.fetch('/login');
            const url = new URL(response.headers.get('location'));
            const setCookie = response.headers.get('set-cookie');
            return { response, url, setCookie, cookie: setCookie.split(';')[0], state: url.searchParams.get('state') };
        },
        finish: (query, cookie) => server.json(`/callback?${new URLSearchParams(query)}`, { headers: cookie ? { cookie } : {} }),
    };
}

describe('start', () => {
    test('sends the browser to Google, and keeps the secrets in a cookie', async () => {
        const { begin } = await create({ params: { prompt: 'select_account', state: 'mine' } });
        const { response, url, setCookie, state } = await begin();
        expect(response.status).toBe(302);
        expect(response.headers.get('cache-control')).toBe('no-store');
        expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
        expect(Object.fromEntries(url.searchParams)).toEqual({
            response_type: 'code', client_id: 'id', redirect_uri: 'http://localhost/callback', scope: 'openid email profile', prompt: 'select_account',
            state: expect.stringMatching(/^google\.[\w-]{43}$/), code_challenge: expect.stringMatching(/^[\w-]{43}$/), code_challenge_method: 'S256',
        });
        expect(setCookie).toMatch(/^oauth_google=.+; Path=\/; Max-Age=600; HttpOnly; SameSite=Lax$/);
        expect((await begin()).state).not.toBe(state);
    });

    test('over HTTPS, no other subdomain can set the cookie', async () => {
        const { begin } = await create({ callbackUrl: 'https://a.com/callback' });
        expect((await begin()).setCookie).toMatch(/^__Host-oauth_google=.+; Path=\/; Max-Age=600; HttpOnly; Secure; SameSite=Lax$/);
    });

    test('refuses data that no cookie can hold', () => {
        const login = rapidfyJs.oauth({ provider: 'github', clientId: 'a', clientSecret: 'b', callbackUrl: 'http://a.com', secret: SECRET });
        expect(() => login.start({}, {}, { data: 'a'.repeat(5000) })).toThrow('too long');
    });
});

describe('finish', () => {
    test('returns the user of Google', async () => {
        const { begin, finish } = await create();
        answers[GOOGLE_TOKEN] = idToken();
        const { url, state, cookie } = await begin();
        const { status, body, headers } = await finish({ code: 'abc', state }, cookie);
        expect(status).toBe(200);
        expect(body).toEqual({
            provider: 'google', id: '108', email: 'kim@gmail.com', emailVerified: true, emailAuthoritative: true, name: 'คิม', picture: 'https://a.com/kim.png',
            raw: expect.objectContaining({ sub: '108' }), data: { to: '/orders' },
        });
        expect(headers.get('set-cookie')).toMatch(/^oauth_google=; .*Max-Age=0/);

        const sent = Object.fromEntries(calls[0].body);
        expect(sent).toMatchObject({ grant_type: 'authorization_code', code: 'abc', client_id: 'id', client_secret: 'hidden', redirect_uri: 'http://localhost/callback' });
        expect(crypto.createHash('sha256').update(sent.code_verifier).digest('base64url')).toBe(url.searchParams.get('code_challenge'));
    });

    test.each([
        [{ email: 'kim@shop.com' }, true, false],
        [{ email: 'kim@shop.com', hd: 'shop.com' }, true, true],
        [{ email_verified: false }, false, false],
        [{ email: 'kim@gmail.com.evil.com' }, true, false],
    ])('knows whether Google hands out the address: %j', async (changes, emailVerified, emailAuthoritative) => {
        const { begin, finish } = await create();
        answers[GOOGLE_TOKEN] = idToken(changes);
        const { state, cookie } = await begin();
        expect((await finish({ code: 'abc', state }, cookie)).body).toMatchObject({ emailVerified, emailAuthoritative });
    });

    test.each([
        ['another application', { aud: 'other' }], ['another issuer', { iss: 'https://evil.com' }], ['the past', { exp: 1 }], ['nobody', { sub: undefined }],
    ])('refuses an id token for %s', async (name, changes) => {
        const { begin, finish } = await create();
        answers[GOOGLE_TOKEN] = idToken(changes);
        const { state, cookie } = await begin();
        expect((await finish({ code: 'abc', state }, cookie)).status).toBe(502);
    });

    test('returns the user of GitHub with the main address', async () => {
        const { begin, finish } = await create({ provider: 'github' });
        answers[GITHUB_TOKEN] = { body: { access_token: 'access' } };
        answers[GITHUB_USER] = { body: { id: 7, login: 'kim', name: null, email: 'public@a.com', avatar_url: 'https://a.com/7' } };
        answers[GITHUB_EMAILS] = { body: [{ email: 'old@a.com', verified: true, primary: false }, { email: 'kim@gmail.com', verified: true, primary: true }] };
        const { url, state, cookie } = await begin();
        expect(url.href).toMatch(/^https:\/\/github\.com\/login\/oauth\/authorize\?.*scope=user%3Aemail/);
        expect((await finish({ code: 'abc', state }, cookie)).body).toMatchObject({
            provider: 'github', id: '7', email: 'kim@gmail.com', emailVerified: true, emailAuthoritative: false, name: 'kim', picture: 'https://a.com/7',
        });
        expect(calls[1].headers).toMatchObject({ Authorization: 'Bearer access', 'User-Agent': 'rapidfy-js' });

        // Without the permission for it, the public address is no replacement.
        answers[GITHUB_EMAILS] = { status: 403, body: {} };
        const again = await begin();
        expect((await finish({ code: 'abc', state: again.state }, again.cookie)).body).toMatchObject({ email: null, emailVerified: false });
    });

    test('works only in the browser that started, once, and for ten minutes', async () => {
        const { begin, finish } = await create();
        answers[GOOGLE_TOKEN] = idToken();
        const mine = await begin();
        const other = await begin();
        const expired = { status: 400, body: expect.objectContaining({ message: 'This login with Google has expired. Start again.' }) };
        expect(await finish({ code: 'abc', state: mine.state })).toMatchObject(expired);
        expect(await finish({ code: 'abc', state: mine.state }, other.cookie)).toMatchObject(expired);
        expect(await finish({ code: 'abc', state: mine.state }, `${mine.cookie.slice(0, -2)}xx`)).toMatchObject(expired);
        expect(await finish({ code: 'abc' }, mine.cookie)).toMatchObject(expired);
        expect(await finish({ state: mine.state }, mine.cookie)).toMatchObject(expired);
        const now = Date.now();
        jest.spyOn(Date, 'now').mockReturnValue(now + 601_000);
        expect(await finish({ code: 'abc', state: mine.state }, mine.cookie)).toMatchObject(expired);
        expect(calls).toEqual([]);
    });

    test('a state that does not fit leaves the running login alone', async () => {
        const { begin, finish } = await create();
        const { cookie } = await begin();
        expect((await finish({ code: 'abc', state: 'google.wrong' }, cookie)).headers.get('set-cookie')).toBe(null);
    });

    test('says when the user cancelled', async () => {
        const { begin, finish } = await create();
        const { state, cookie } = await begin();
        expect(await finish({ error: 'access_denied', state }, cookie)).toMatchObject({ status: 400, body: { message: 'The login with Google was cancelled.' } });
    });

    test.each([
        ['a code that was used', { status: 400, body: { error: 'invalid_grant' } }, 400],
        ['a code that was used, as GitHub says it', { body: { error: 'bad_verification_code' } }, 400],
        ['a wrong client secret', { status: 401, body: { error: 'invalid_client' } }, 502],
        ['an error page', { status: 500, body: '<html>' }, 502],
        ['no connection', undefined, 502],
    ])('answers %s with %s', async (name, answer, expected) => {
        const { begin, finish } = await create();
        answers[GOOGLE_TOKEN] = answer;
        const { state, cookie } = await begin();
        const { status, body } = await finish({ code: 'abc', state }, cookie);
        expect(status).toBe(expected);
        expect(JSON.stringify(body)).not.toMatch(/invalid_|hidden|fetch/);
    });

    test('a list of secrets lets logins finish while a secret is replaced', async () => {
        const before = await create();
        const after = await create({ secret: ['n'.repeat(32), SECRET] });
        answers[GOOGLE_TOKEN] = idToken();
        const { state, cookie } = await before.begin();
        expect((await after.finish({ code: 'abc', state }, cookie)).status).toBe(200);
    });
});

test('takes other providers', async () => {
    const { begin, finish } = await create({
        provider: {
            name: 'line', label: 'LINE', authorizeUrl: 'https://a.com/authorize?v=2', tokenUrl: 'https://a.com/token', scope: 'profile',
            getProfile: async ({ get }) => { const user = await get('https://a.com/me'); return { id: user.userId, name: user.displayName }; },
        },
    });
    answers['https://a.com/token'] = { body: { access_token: 'access' } };
    answers['https://a.com/me'] = { body: { userId: 'U1', displayName: 'Kim' } };
    const { url, state, cookie } = await begin();
    expect(url.href).toMatch(/^https:\/\/a\.com\/authorize\?v=2&response_type=code&/);
    expect((await finish({ code: 'abc', state }, cookie)).body).toMatchObject({ provider: 'line', id: 'U1', name: 'Kim', email: null, emailVerified: false });

    answers['https://a.com/me'] = { status: 500, body: {} };
    const again = await begin();
    expect(await finish({ code: 'abc', state: again.state }, again.cookie)).toMatchObject({ status: 502, body: { message: 'The login with LINE does not work at the moment. Try again later.' } });
});

test.each([
    [{ provider: 'gogle' }, 'Unknown provider'],
    [{ provider: 'toString' }, 'Unknown provider'],
    [{ provider: { name: 'a' } }, 'authorizeUrl'],
    [{ clientSecret: undefined }, 'clientSecret'],
    [{ callbackUrl: '/callback' }, 'callbackUrl'],
    [{ secret: 'short' }, '32 bytes'],
    [{ scopes: [] }, "Unknown oauth option 'scopes'"],
])('refuses the options %j', (options, message) => {
    expect(() => rapidfyJs.oauth({ provider: 'google', clientId: 'a', clientSecret: 'b', callbackUrl: 'http://a.com', secret: SECRET, ...options })).toThrow(message);
});
