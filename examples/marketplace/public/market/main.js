// Finds the page for the part of the address after #, and shows it.
import { forgetLogin, get, isLoggedIn, keepLogin, logOut, post } from './api.js';
import * as buy from './buy.js';
import * as sell from './sell.js';
import { button, field, form, h, toast } from './ui.js';

const content = document.getElementById('content');

const go = (path) => { location.hash = path; };

/** Log in, or create an account. */
function login({ next = '/' }) {
    const accept = async (answer) => {
        if (answer.challenge) { // This account needs a code, which the other page asks for.
            location.assign('login.html');
            return;
        }
        keepLogin(answer);
        await refreshMenu();
        go(next.startsWith('/') ? next : '/');
    };
    const email = () => field('Email address', { type: 'email', name: 'email', autocomplete: 'username', maxlength: 255, required: true });
    return h('div', { class: 'two' },
        form({ class: 'panel' }, async (values) => accept(await post('api/auth/login', values)),
            h('h1', {}, 'Log in'), email(),
            field('Password', { type: 'password', name: 'password', autocomplete: 'current-password', maxlength: 200, required: true }),
            h('button', {}, 'Log in'), h('p', {}, h('a', { href: 'reset-password.html' }, 'Forgot your password?'), ' ', h('a', { href: 'login.html' }, 'Other ways to log in'))),
        form({ class: 'panel' }, async (values) => accept(await post('api/auth/register', values)),
            h('h2', {}, 'New here?'), field('Name', { name: 'name', autocomplete: 'name', maxlength: 100, required: true }), email(),
            field('Password', { type: 'password', name: 'password', autocomplete: 'new-password', minlength: 8, maxlength: 200, required: true }, 'At least 8 characters'),
            h('button', {}, 'Create an account')));
}

const ROUTES = [
    [/^\/$/, buy.home],
    [/^\/products\/(?<id>[\w-]+)$/, buy.product],
    [/^\/shops\/(?<id>[\w-]+)$/, buy.shop],
    [/^\/login$/, login],
    [/^\/cart$/, buy.cart, true],
    [/^\/payments\/(?<id>[\w-]+)$/, buy.payment, true],
    [/^\/orders$/, buy.orders, true],
    [/^\/sell$/, sell.account, true],
    [/^\/sell\/(?<id>[\w-]+)(\/(?<tab>products|orders|team|settings))?$/, sell.shop, true],
    [/^\/marketplace$/, sell.marketplace, true],
];

let current = 0; // Counts the pages, so that a slow one never replaces a newer one.
let timer;

async function render() {
    const [path, query] = (location.hash.slice(1) || '/').split('?');
    if (!path.startsWith('/')) return;
    const turn = ++current;
    clearTimeout(timer);
    const [pattern, view, needsLogin] = ROUTES.find(([candidate]) => candidate.test(path)) || [];
    const params = { ...Object.fromEntries(new URLSearchParams(query)), ...Object.fromEntries(Object.entries(path.match(pattern)?.groups || {}).filter(([, value]) => value)) };
    const tools = { go, reload: render, refreshMenu, after: (ms, work) => { timer = setTimeout(() => turn === current && work(), ms); } };
    let page;
    try {
        if (!view) throw new Error('There is no such page');
        if (needsLogin && !isLoggedIn()) {
            go(`/login?next=${encodeURIComponent(path)}`);
            return;
        }
        page = await view(params, tools);
    } catch (err) {
        if (err.status === 401) {
            forgetLogin();
            await refreshMenu();
            go(`/login?next=${encodeURIComponent(path)}`);
            return;
        }
        page = [h('h1', {}, err.message), h('p', {}, h('a', { href: '#/' }, 'To the products'))];
    }
    if (turn !== current) return;
    content.replaceChildren(...[page].flat(3).filter(Boolean));
    document.title = `${content.querySelector('h1')?.textContent || 'Marketplace'} · Marketplace`;
    document.forms.search.elements.search.value = params.search || '';
}

async function refreshMenu() {
    const items = isLoggedIn() ? await get('api/cart').then((cart) => cart.items, () => []) : [];
    const count = items.reduce((sum, { quantity }) => sum + quantity, 0);
    document.getElementById('menu').replaceChildren(...(isLoggedIn()
        ? [h('a', { href: '#/orders' }, 'Orders'), h('a', { href: '#/sell' }, 'My shops'),
            h('a', { href: '#/cart' }, 'Cart', count > 0 && h('b', { class: 'badge' }, String(count))),
            button('Log out', async () => { await logOut(); await refreshMenu(); go('/'); }, { class: 'plain' })]
        : [h('a', { href: '#/login?next=/sell' }, 'Sell'), h('a', { href: '#/login' }, 'Log in')]));
}

document.forms.search.addEventListener('submit', (event) => {
    event.preventDefault();
    go(`/?${new URLSearchParams(new FormData(event.target))}`);
});
addEventListener('hashchange', async () => {
    await render();
    scrollTo(0, 0);
    content.focus({ preventScroll: true });
});
refreshMenu().catch((err) => toast(err.message));
render();
