// For login.html, to which Google and GitHub also send people back.
//
// The tokens stay in this tab, where every script of the page can read them. Before you load scripts of others,
// keep the refresh token in a cookie: https://github.com/KimmyLps/rapidfy-js/blob/main/docs/login.md#refresh-tokens-and-logout
const tokens = {
    read: () => JSON.parse(sessionStorage.getItem('login')),
    write: ({ token, refreshToken }) => sessionStorage.setItem('login', JSON.stringify({ token, refreshToken })),
    remove: () => sessionStorage.removeItem('login'),
};
const LABELS = { google: 'Google', github: 'GitHub' };
const byId = (id) => document.getElementById(id);
let challenge = null; // Says that the password was right, while the page waits for a code.
const show = (message) => { byId('status').textContent = message; };

async function send(method, path, body) {
    const login = tokens.read();
    const response = await fetch(`api/auth/${path}`, {
        method,
        headers: { ...(body && { 'Content-Type': 'application/json' }), ...(login && { Authorization: `Bearer ${login.token}` }) },
        body: body && JSON.stringify(body),
    });
    const answer = response.status === 204 ? {} : await response.json();
    if (response.ok) return answer.data;
    throw Object.assign(new Error(Object.values(answer.errors || {}).flat()[0] || answer.message), { status: response.status });
}

/** Gets new tokens, because those in this tab can be too old. Returns whether someone is logged in. */
async function refresh() {
    const login = tokens.read();
    if (!login) return false;
    try {
        tokens.write(await send('POST', 'refresh', { refreshToken: login.refreshToken }));
        return true;
    } catch (err) {
        if (err.status !== 401) throw err;
        tokens.remove();
        return false;
    }
}

/** What Google or GitHub added to the address. Removes it, so that reloading the page does not send it again. */
function takeAnswer() {
    const { code, state, error } = Object.fromEntries(new URLSearchParams(location.search));
    if (!state) return null;
    history.replaceState(null, '', location.pathname);
    const [provider] = state.split('.'); // The state begins with the name of the provider.
    return Object.hasOwn(LABELS, provider) ? { provider, body: { code, state, error } } : null;
}

/** Keeps the tokens of a login, or asks for a code first. */
function accept(answer) {
    challenge = answer.challenge || null;
    if (!challenge) tokens.write(answer);
}

function createLogin(provider, connection) {
    const item = document.createElement('li');
    const text = document.createElement('span');
    text.textContent = LABELS[provider] + (connection ? `: ${connection.email || 'connected'}` : '');
    const button = document.createElement('button');
    button.textContent = connection ? 'Remove' : 'Connect';
    button.ariaLabel = `${button.textContent} ${LABELS[provider]}`;
    button.addEventListener('click', () => run(async () => {
        if (!connection) {
            location.assign(`api/auth/social/${provider}/start`);
            return;
        }
        await refresh();
        await send('DELETE', `social/${provider}`);
        await render();
    }));
    item.append(text, button);
    return item;
}

async function render() {
    const isLoggedIn = Boolean(tokens.read());
    const available = await send('GET', 'social');
    if (isLoggedIn) {
        const [user, connections] = await Promise.all([send('GET', 'me'), send('GET', 'social/connections')]);
        byId('email').textContent = user.email;
        const shown = new Set([...connections.map(({ provider }) => provider), ...available]);
        await renderTwoFactor(); // In two-factor.js.
        byId('logins').replaceChildren(...[...shown].map((provider) => createLogin(provider, connections.find((entry) => entry.provider === provider))));
    }
    for (const link of document.querySelectorAll('.provider')) link.hidden = !available.includes(link.dataset.provider);
    document.querySelector('.or').hidden = available.length === 0;
    byId('account').hidden = !isLoggedIn;
    byId('challenge').hidden = isLoggedIn || !challenge;
    byId('visitor').hidden = isLoggedIn || Boolean(challenge);
    if (challenge) byId('code-form').elements.code.focus();
}

async function run(work) {
    show('');
    try {
        await work();
    } catch (err) {
        show(err instanceof TypeError ? 'The server does not answer. Try again.' : err.message);
    }
}

byId('password-form').addEventListener('submit', (event) => {
    event.preventDefault();
    run(async () => {
        accept(await send('POST', 'login', Object.fromEntries(new FormData(event.target))));
        event.target.reset();
        await render();
    });
});

byId('code-form').addEventListener('submit', (event) => {
    event.preventDefault();
    run(async () => {
        const { code } = event.target.elements;
        try {
            accept(await send('POST', 'two-factor/login', { challenge, code: code.value }));
        } catch (err) {
            if (err.status !== 401) throw err;
            challenge = null; // It took too long.
            await render();
            throw err;
        } finally {
            code.value = '';
        }
        await render();
    });
});

byId('start-again').addEventListener('click', () => run(async () => {
    challenge = null;
    await render();
}));

byId('logout').addEventListener('click', () => run(async () => {
    await send('POST', 'logout', { refreshToken: tokens.read().refreshToken });
    tokens.remove();
    forgetSetup();
    await render();
}));

run(async () => {
    const answer = takeAnswer();
    const isLoggedIn = await refresh();
    try {
        // Someone who is logged in already came here to connect another login.
        if (answer && isLoggedIn) await send('POST', `social/${answer.provider}/connect`, answer.body);
        else if (answer) accept(await send('POST', `social/${answer.provider}/login`, answer.body));
    } finally {
        await render();
    }
});
