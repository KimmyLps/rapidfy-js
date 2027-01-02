// Sends requests to the API. The tokens are in this tab, shared with login.html.
const KEY = 'login';
const read = () => JSON.parse(sessionStorage.getItem(KEY));
const write = ({ token, refreshToken }) => sessionStorage.setItem(KEY, JSON.stringify({ token, refreshToken }));

export const isLoggedIn = () => read() !== null;
export const keepLogin = write;
export const forgetLogin = () => sessionStorage.removeItem(KEY);

async function request(method, path, { body, headers } = {}) {
    const login = read();
    const isForm = body instanceof FormData;
    try {
        return await fetch(path, {
            method,
            headers: { ...(body && !isForm && { 'Content-Type': 'application/json' }), ...(login && { Authorization: `Bearer ${login.token}` }), ...headers },
            body: body && !isForm ? JSON.stringify(body) : body,
        });
    } catch {
        throw Object.assign(new Error('The server does not answer. Try again.'), { status: 0 });
    }
}

let refreshing = null;
/** A refresh token works once, so requests at the same time share one refresh. */
function refresh() {
    refreshing ||= (async () => {
        const response = await request('POST', 'api/auth/refresh', { body: { refreshToken: read().refreshToken } });
        if (response.ok) write((await response.json()).data);
        else if (response.status === 401) forgetLogin();
        return response.ok;
    })().finally(() => { refreshing = null; });
    return refreshing;
}

async function send(method, path, options) {
    let response = await request(method, path, options);
    if (response.status === 401 && isLoggedIn() && await refresh()) response = await request(method, path, options);
    if (response.ok) return response;
    const { message, errors } = await response.json().catch(() => ({}));
    throw Object.assign(new Error(Object.values(errors || {}).flat()[0] || message || 'Something went wrong. Try again.'), { status: response.status });
}

/** Returns the whole answer, such as { data, total }. */
export async function call(method, path, options) {
    const response = await send(method, path, options);
    return response.status === 204 ? {} : response.json();
}

export const get = async (path) => (await call('GET', path)).data;
export const post = async (path, body, headers) => (await call('POST', path, { body, headers })).data;

/** The address of a picture that only some people can see, for <img>. */
export async function loadImage(path) {
    const blob = await (await send('GET', path)).blob();
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result); // As data:, which the Content-Security-Policy of the server allows.
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
    });
}

export async function logOut() {
    await request('POST', 'api/auth/logout', { body: { refreshToken: read().refreshToken } });
    forgetLogin();
}
