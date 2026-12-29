// Client for Client test, written by rapidfy-js. Changes to this file get lost.

/** Requests that do not send JSON. */
const BODY_TYPES = {
    "put /photos/:id": "multipart/form-data",
    "patch /text": "text/plain"
};

/** An answer with an error status. `errors` has the messages by field when the validation failed. */
export class ApiError extends Error {
    constructor(status, body) {
        super((body && typeof body === 'object' && body.message) || `The server answered with status ${status}`);
        this.name = 'ApiError';
        this.status = status;
        this.body = body;
        this.errors = (body && typeof body === 'object' && body.errors) || {};
    }
}

const isObject = (value) => value !== null && typeof value === 'object';

function toText(name, value) {
    if (value instanceof Date) return value.toISOString();
    if (isObject(value)) throw new TypeError(`'${name}' cannot be sent as text`);
    return String(value);
}

/** Adds the fields to a query string or a form. Lists repeat the name. */
function fill(target, values) {
    for (const [name, value] of Object.entries(values || {})) {
        for (const item of Array.isArray(value) ? value : [value]) {
            if (item === undefined || item === null) continue;
            target.append(name, item instanceof Blob ? item : toText(name, item));
        }
    }
    return target;
}

function createUrl(baseUrl, path, params = {}, query) {
    const filled = path.replace(/:(\w+)/g, (token, name) => {
        if (params[name] === undefined || params[name] === null || params[name] === '') throw new TypeError(`${path} needs a value for '${name}'`);
        return encodeURIComponent(toText(name, params[name]));
    });
    const search = fill(new URLSearchParams(), query).toString();
    return baseUrl.replace(/\/+$/, '') + filled + (search && `?${search}`);
}

function createBody(body, type, headers) {
    const isRaw = typeof body === 'string' || body instanceof Blob || body instanceof FormData || body instanceof URLSearchParams
        || body instanceof ArrayBuffer || ArrayBuffer.isView(body);
    // fetch() sets the type of forms itself, because it has to add the boundary.
    if (type === 'multipart/form-data') return isRaw ? body : fill(new FormData(), body);
    if (type === 'application/x-www-form-urlencoded') return isRaw ? body : fill(new URLSearchParams(), body);
    if (type !== 'application/json') {
        if (!headers.has('content-type')) headers.set('content-type', type);
        return isRaw ? body : JSON.stringify(body);
    }
    if (!headers.has('content-type')) headers.set('content-type', type);
    return JSON.stringify(body);
}

async function readAnswer(response) {
    const type = response.headers.get('content-type') || '';
    if (/^application\/([\w.-]+\+)?json\b/i.test(type)) {
        const text = await response.text();
        return text === '' ? undefined : JSON.parse(text);
    }
    if (type === '' || /^text\//i.test(type)) return (await response.text()) || undefined;
    return response.blob();
}

/**
 * Creates functions that call the API: api.get('/users/:id', { params: { id: 1 } }).
 * They return the data of the answer, or throw an ApiError.
 */
export function createClient(options = {}) {
    const call = async (method, path, { params, query, body, headers: extra, signal } = {}) => {
        const url = createUrl(options.baseUrl || '', path, params, query);
        const common = typeof options.headers === 'function' ? await options.headers() : options.headers;
        const headers = new Headers(common);
        new Headers(extra).forEach((value, name) => headers.set(name, value));
        const init = { method: method.toUpperCase(), headers, signal };
        if (options.credentials) init.credentials = options.credentials;
        if (body !== undefined) init.body = createBody(body, BODY_TYPES[`${method} ${path}`] || 'application/json', headers);
        const response = await (options.fetch || fetch)(url, init);
        if (!response.ok) throw new ApiError(response.status, await readAnswer(response).catch(() => undefined));
        return readAnswer(response);
    };
    return Object.fromEntries(['get', 'post', 'put', 'patch', 'delete'].map((method) => [method, (path, input) => call(method, path, input)]));
}
