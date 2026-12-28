'use strict';

(() => {
    const METHODS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'];
    const $ = (selector) => document.querySelector(selector);
    const main = $('#main');
    const map = $('#map');

    /** Creates an element. Text always goes in as text, so a description can never inject markup. */
    function el(tag, props = {}, ...children) {
        const node = document.createElement(tag);
        for (const [key, value] of Object.entries(props)) {
            if (value === undefined || value === null || value === false) continue;
            if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
            else if (key === 'class') node.className = value;
            else node.setAttribute(key, value === true ? '' : value);
        }
        node.append(...children.flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false && child !== ''));
        return node;
    }

    const store = {
        get(key) { try { return JSON.parse(sessionStorage.getItem(`rapidfy-docs-${key}`)); } catch { return null; } },
        set(key, value) { try { sessionStorage.setItem(`rapidfy-docs-${key}`, JSON.stringify(value)); } catch { /* Storage is optional. */ } },
    };

    let spec;
    let endpoints = [];
    let auth = store.get('auth') || {};

    // ------------------------------------------------------------ Specification

    function deref(value, depth = 0) {
        if (!value || typeof value.$ref !== 'string' || depth > 20) return value || {};
        const target = value.$ref.replace(/^#\//, '').split('/')
            .reduce((node, key) => (node ? node[key.replace(/~1/g, '/').replace(/~0/g, '~')] : undefined), spec);
        return deref(target, depth + 1);
    }

    function readEndpoints() {
        const list = [];
        for (const [path, item] of Object.entries(spec.paths || {})) {
            for (const method of METHODS) {
                const operation = item[method];
                if (!operation) continue;
                const shared = (item.parameters || []).map((parameter) => deref(parameter));
                const own = (operation.parameters || []).map((parameter) => deref(parameter));
                const parameters = [...shared.filter((a) => !own.some((b) => b.name === a.name && b.in === a.in)), ...own];
                list.push({ id: `${method}${path}`, path, method, operation, parameters, tag: (operation.tags || [])[0] || 'Endpoints' });
            }
        }
        return list;
    }

    const typeOf = (schema) => [].concat(schema.type || (schema.properties ? 'object' : schema.items ? 'array' : 'any')).filter((type) => type !== 'null');

    function describeType(schema) {
        let text = typeOf(schema).join(' or ');
        if (text === 'array' && schema.items) {
            const items = typeOf(deref(schema.items)).join(' or ');
            text = items === 'any' ? 'array' : `array of ${items}`;
        }
        if (schema.format) text += `, ${schema.format}`;
        return text;
    }

    function describeLimits(schema) {
        const parts = [];
        const range = (min, max, unit) => {
            if (min !== undefined && max !== undefined) parts.push(min === max ? `exactly ${min}${unit}` : `${min} to ${max}${unit}`);
            else if (min !== undefined) parts.push(`at least ${min}${unit}`);
            else if (max !== undefined) parts.push(`at most ${max}${unit}`);
        };
        range(schema.minLength, schema.maxLength, ' characters');
        range(schema.minimum, schema.maximum, '');
        range(schema.minItems, schema.maxItems, ' items');
        const options = schema.enum || (schema.items && schema.items.enum);
        if (options) parts.push(`one of ${options.join(', ')}`);
        if (schema.pattern) parts.push(`matches ${schema.pattern}`);
        if (schema.default !== undefined) parts.push(`default ${JSON.stringify(schema.default)}`);
        const text = parts.join('; ');
        return text.charAt(0).toUpperCase() + text.slice(1);
    }

    /** A value that satisfies a schema, to start editing from. */
    function example(input, name = '', depth = 0) {
        const schema = deref(input);
        if (schema.example !== undefined) return schema.example;
        if (Array.isArray(schema.examples) && schema.examples.length) return schema.examples[0];
        if (schema.default !== undefined) return schema.default;
        if (schema.enum) return schema.enum[0];
        if (depth > 6) return null;
        if (schema.allOf) return Object.assign({}, ...schema.allOf.map((part) => example(part, name, depth + 1)));
        if (schema.oneOf || schema.anyOf) return example((schema.oneOf || schema.anyOf)[0], name, depth + 1);
        switch (typeOf(schema)[0]) {
            case 'object': return Object.fromEntries(Object.entries(schema.properties || {}).map(([key, value]) => [key, example(value, key, depth + 1)]));
            case 'array': return schema.items && Object.keys(schema.items).length ? [example(schema.items, name, depth + 1)] : [];
            case 'integer': case 'number': return schema.minimum !== undefined ? schema.minimum : Math.min(1, schema.maximum === undefined ? 1 : schema.maximum);
            case 'boolean': return true;
            case 'string': {
                const known = {
                    email: 'name@example.com', uri: 'https://example.com', date: '2025-01-31', 'date-time': '2025-01-31T09:00:00Z',
                    uuid: '3f2b8c1e-5d4a-4c7b-9a1f-2e6d8b0c4f17', ip: '192.0.2.1', binary: '',
                };
                const text = known[schema.format] !== undefined ? known[schema.format] : (name || 'text');
                return text.padEnd(schema.minLength || 0, 'x').slice(0, schema.maxLength);
            }
            default: return null;
        }
    }

    // ------------------------------------------------------------ Shared pieces

    /** Paragraphs, `code` and links; the parts of Markdown that descriptions really use. */
    function prose(text) {
        return el('div', { class: 'prose' }, String(text || '').trim().split(/\n\s*\n/).filter(Boolean).map((paragraph) => (
            el('p', {}, paragraph.split(/(`[^`]+`|\[[^\]]+\]\(https?:\/\/[^)\s]+\))/).map((part) => {
                const link = /^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/.exec(part);
                if (link) return el('a', { href: link[2], rel: 'noopener noreferrer' }, link[1]);
                return /^`.+`$/.test(part) ? el('code', {}, part.slice(1, -1)) : part;
            })))));
    }

    function highlight(json) {
        const nodes = [];
        let last = 0;
        for (const match of json.matchAll(/("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g)) {
            nodes.push(json.slice(last, match.index));
            if (match[2]) nodes.push(el('span', { class: 'key' }, match[1]), match[2]);
            else nodes.push(el('span', { class: match[1] ? 'text' : 'value' }, match[0]));
            last = match.index + match[0].length;
        }
        return [...nodes, json.slice(last)];
    }

    function codeBlock(text, { json = false, copy = false, label } = {}) {
        // Colouring a very large response would freeze the page.
        const pre = el('pre', { tabindex: '0', class: copy ? 'with-copy' : null, 'aria-label': label }, json && text.length < 200000 ? highlight(text) : text);
        if (!copy) return el('div', { class: 'code' }, pre);
        const button = el('button', {
            type: 'button',
            class: 'plain',
            async onclick() {
                try {
                    await navigator.clipboard.writeText(text);
                    button.textContent = 'Copied';
                } catch {
                    getSelection().selectAllChildren(pre);
                    button.textContent = 'Selected';
                }
                setTimeout(() => { button.textContent = 'Copy'; }, 1500);
            },
        }, 'Copy');
        return el('div', { class: 'code' }, pre, button);
    }

    function fieldList(properties, required = [], depth = 0) {
        return el('ul', { class: 'fields' }, Object.entries(properties).map(([name, raw]) => {
            const schema = deref(raw);
            const nested = typeOf(schema)[0] === 'array' ? deref(schema.items) : schema;
            const limits = describeLimits(schema);
            return el('li', {},
                el('span', { class: 'field-name' }, name),
                el('span', { class: 'field-type' }, describeType(schema)),
                required.includes(name) && el('span', { class: 'need' }, 'required'),
                (schema.description || raw.description) && el('p', { class: 'hint' }, schema.description || raw.description),
                limits && el('p', { class: 'hint' }, limits),
                nested.properties && depth < 6 && fieldList(nested.properties, nested.required, depth + 1));
        }));
    }

    function schemaView(raw) {
        const schema = deref(raw);
        const target = typeOf(schema)[0] === 'array' && schema.items ? deref(schema.items) : schema;
        if (!target.properties) return el('p', { class: 'note' }, describeType(schema));
        return el('div', {}, target !== schema && el('p', { class: 'hint' }, 'A list of:'), fieldList(target.properties, target.required));
    }

    // ------------------------------------------------------------ Line map

    function drawMap(filter = '') {
        const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
        const visible = endpoints.filter((endpoint) => {
            const text = `${endpoint.method} ${endpoint.path} ${endpoint.operation.summary || ''} ${endpoint.tag}`.toLowerCase();
            return words.every((word) => text.includes(word));
        });
        const lines = new Map();
        for (const endpoint of visible) lines.set(endpoint.tag, [...(lines.get(endpoint.tag) || []), endpoint]);

        const current = currentId();
        $('.lines').replaceChildren(...(visible.length === 0
            ? [el('p', { class: 'note' }, endpoints.length ? 'No endpoint matches. Try part of a path or a method.' : 'No endpoints yet.')]
            : [...lines].map(([tag, stops]) => el('div', {},
                el('h2', { class: 'line-name' }, tag),
                el('ul', { class: 'stops' }, stops.map((stop) => el('li', { class: 'stop' },
                    el('a', { href: `#/${encodeURI(stop.id)}`, 'aria-current': stop.id === current ? 'page' : null },
                        el('span', { class: stop.operation.deprecated ? 'old' : null }, stop.operation.summary || stop.path),
                        el('small', {}, el('span', { class: `method ${stop.method}` }, stop.method.toUpperCase()), ` ${stop.path}`)))))))));
    }

    const currentId = () => {
        try { return decodeURI(location.hash.replace(/^#\//, '')); } catch { return ''; }
    };

    // ------------------------------------------------------------ Requests

    const baseUrl = () => {
        const server = (spec.servers || [])[Number(store.get('server')) || 0] || (spec.servers || [])[0];
        // Without a listed server the API is next to this page, below the same proxy prefix.
        const root = new URL(`${document.documentElement.dataset.base}/`, location.href);
        return (server ? new URL(server.url, root) : root).href.replace(/\/$/, '');
    };

    function schemesFor(operation) {
        const known = (spec.components && spec.components.securitySchemes) || {};
        const names = new Set((operation.security || spec.security || []).flatMap((item) => Object.keys(item)));
        return [...names].filter((name) => known[name]).map((name) => {
            const scheme = deref(known[name]);
            // An API key scheme also has a `name`: the header or query parameter it travels in.
            return { ...scheme, name, header: scheme.name };
        });
    }

    /** Builds the request that the form describes. */
    function buildRequest(endpoint, form) {
        const headers = {};
        const query = new URLSearchParams();
        let path = endpoint.path;
        for (const { parameter, input } of form.parameters) {
            const { value } = input;
            if (parameter.in === 'path') path = path.replace(`{${parameter.name}}`, () => (value ? encodeURIComponent(value) : `{${parameter.name}}`));
            else if (value === '') continue;
            else if (parameter.in === 'query') query.append(parameter.name, value);
            else if (parameter.in === 'header') headers[parameter.name] = value;
        }
        for (const scheme of schemesFor(endpoint.operation)) {
            const value = auth[scheme.name];
            if (!value) continue;
            if (scheme.type === 'http' && scheme.scheme.toLowerCase() === 'basic') {
                const bytes = new TextEncoder().encode(value);
                headers.Authorization = `Basic ${btoa(String.fromCharCode(...bytes))}`;
            } else if (scheme.type === 'apiKey') {
                if (scheme.in === 'header') headers[scheme.header] = value;
                else if (scheme.in === 'query') query.append(scheme.header, value);
            } else {
                headers.Authorization = `Bearer ${value}`;
            }
        }
        const search = query.toString();
        const request = { method: endpoint.method.toUpperCase(), url: `${baseUrl()}${path}${search ? `?${search}` : ''}`, headers };
        if (form.files) {
            request.form = form.files.map(({ name, input }) => ({ name, file: input.type === 'file' ? input.files[0] : null, isFile: input.type === 'file', value: input.value }))
                .filter((part) => part.file || (!part.isFile && part.value !== ''));
        } else if (form.body) {
            headers['Content-Type'] = form.contentType;
            request.body = form.body.value;
        }
        return request;
    }

    const quote = (text) => `'${String(text).replace(/'/g, "'\\''")}'`;

    const SNIPPETS = {
        cURL: ({ method, url, headers, body, form }) => [
            `curl -X ${method} ${quote(url)}`,
            ...Object.entries(headers).map(([name, value]) => `-H ${quote(`${name}: ${value}`)}`),
            ...(form || []).map((part) => `-F ${quote(`${part.name}=${part.file ? `@${part.file.name}` : part.value}`)}`),
            ...(body ? [`-d ${quote(body)}`] : []),
        ].join(' \\\n  '),
        JavaScript: ({ method, url, headers, body, form }) => {
            const options = [`  method: ${JSON.stringify(method)},`];
            if (Object.keys(headers).length) options.push(`  headers: ${JSON.stringify(headers, null, 2).replace(/\n/g, '\n  ')},`);
            if (form) options.push('  body: form,');
            else if (body) options.push(`  body: ${JSON.stringify(body)},`);
            const setup = form ? `const form = new FormData();\n${form.map((part) => `form.append(${JSON.stringify(part.name)}, ${part.file ? 'fileInput.files[0]' : JSON.stringify(part.value)});\n`).join('')}\n` : '';
            return `${setup}const response = await fetch(${JSON.stringify(url)}, {\n${options.join('\n')}\n});\nconst data = await response.json();`;
        },
        Python: ({ method, url, headers, body, form }) => {
            const args = [`    ${JSON.stringify(method)}, ${JSON.stringify(url)},`];
            if (Object.keys(headers).length) args.push(`    headers=${JSON.stringify(headers)},`);
            if (body) args.push(`    data=${JSON.stringify(body)}.encode(),`);
            if (form) {
                const text = form.filter((part) => !part.file);
                const files = form.filter((part) => part.file);
                if (text.length) args.push(`    data={${text.map((part) => `${JSON.stringify(part.name)}: ${JSON.stringify(part.value)}`).join(', ')}},`);
                if (files.length) args.push(`    files={${files.map((part) => `${JSON.stringify(part.name)}: open(${JSON.stringify(part.file.name)}, "rb")`).join(', ')}},`);
            }
            return `import requests\n\nresponse = requests.request(\n${args.join('\n')}\n)\nprint(response.json())`;
        },
    };

    const formatSize = (bytes) => (bytes < 1024 ? `${bytes} bytes` : `${(bytes / 1024).toFixed(1)} KB`);

    let running = null;

    /** Shows Server-Sent Events as they arrive, until the server or the reader stops. */
    async function showStream(response, output) {
        const log = codeBlock('', { label: 'Events' });
        const pre = log.firstChild;
        output.replaceChildren(
            el('h2', {}, el('span', { class: 'ok' }, `${response.status} ${response.statusText}`), el('span', { class: 'hint' }, 'live')),
            log,
            el('p', {}, el('button', { type: 'button', class: 'plain', onclick: () => running && running.abort() }, 'Stop')));
        const decoder = new TextDecoder();
        const reader = response.body.getReader();
        try {
            for (;;) {
                const { done, value } = await reader.read();
                if (done) break;
                // Keep the newest part only, so a stream can stay open for hours.
                pre.textContent = (pre.textContent + decoder.decode(value, { stream: true })).slice(-20000);
                pre.scrollTop = pre.scrollHeight;
            }
        } catch (err) {
            if (err.name !== 'AbortError') throw err;
        }
        output.querySelector('.hint').textContent = 'ended';
        output.querySelector('p').remove();
    }

    async function sendRequest(request, output, button) {
        if (running) running.abort();
        const controller = new AbortController();
        running = controller;
        button.disabled = true;
        button.textContent = 'Sending…';
        const started = performance.now();
        try {
            let { body } = request;
            if (request.form) {
                body = new FormData();
                for (const part of request.form) body.append(part.name, part.file || part.value);
            }
            const response = await fetch(request.url, { method: request.method, headers: request.headers, body, signal: controller.signal });
            if (/^text\/event-stream/.test(response.headers.get('content-type') || '')) {
                button.disabled = false;
                button.textContent = 'Send request';
                await showStream(response, output);
                return;
            }
            const blob = await response.blob();
            const duration = Math.round(performance.now() - started);
            const type = response.headers.get('content-type') || '';
            let content;
            if (blob.size === 0) {
                content = el('p', { class: 'note' }, 'The response has no body.');
            } else if (/json/.test(type)) {
                const text = await blob.text();
                let pretty = text;
                try { pretty = JSON.stringify(JSON.parse(text), null, 2); } catch { /* Show it as it came. */ }
                content = codeBlock(pretty, { json: true, copy: true, label: 'Response body' });
            } else if (/^text\/|xml|javascript/.test(type)) {
                content = codeBlock(await blob.text(), { copy: true, label: 'Response body' });
            } else {
                content = el('p', { class: 'note' }, `Binary content (${type || 'unknown type'}).`);
            }
            const tone = response.ok ? 'ok' : response.status < 400 ? 'moved' : 'bad';
            output.replaceChildren(
                el('h2', {}, el('span', { class: tone }, `${response.status} ${response.statusText}`), el('span', { class: 'hint' }, `${duration} ms, ${formatSize(blob.size)}`)),
                content,
                el('details', { class: 'answer' }, el('summary', {}, 'Response headers'),
                    codeBlock([...response.headers].map(([name, value]) => `${name}: ${value}`).join('\n'))));
        } catch (err) {
            if (err.name === 'AbortError') return;
            output.replaceChildren(
                el('h2', { class: 'bad' }, 'No response'),
                el('p', {}, 'The server could not be reached, or it does not allow requests from this page. Check that it is running and that its CORS settings include this address.'),
                el('p', { class: 'hint' }, err.message));
        } finally {
            if (running === controller) {
                running = null;
                button.disabled = false;
                button.textContent = 'Send request';
            }
        }
    }

    // ------------------------------------------------------------ Endpoint page

    function control(name, schema, { required, value = '', hint } = {}) {
        const type = typeOf(schema)[0];
        const options = schema.enum || (type === 'boolean' ? ['true', 'false'] : null);
        const input = options
            ? el('select', { name }, el('option', { value: '' }, required ? 'Choose a value' : 'Not set'), options.map((option) => el('option', { value: option }, String(option))))
            : el('input', {
                name,
                type: schema.format === 'binary' ? 'file' : 'text',
                inputmode: type === 'integer' ? 'numeric' : type === 'number' ? 'decimal' : null,
                autocomplete: 'off',
                spellcheck: 'false',
            });
        if (value !== '' && input.type !== 'file') input.value = value;
        if (required) input.setAttribute('aria-required', 'true');
        return { input, label: el('label', { class: 'control' }, name, el('span', { class: 'hint' }, hint || (required ? 'required' : 'optional')), input) };
    }

    function requestLine(endpoint, form) {
        const parts = endpoint.path.split(/(\{[^}]+\})/).filter(Boolean).map((part) => {
            const name = /^\{(.+)\}$/.exec(part);
            if (!name) return el('span', { class: 'part' }, part);
            const parameter = endpoint.parameters.find((item) => item.in === 'path' && item.name === name[1]) || { name: name[1], in: 'path', schema: {} };
            const input = el('input', { size: '1', placeholder: name[1], 'aria-label': `${name[1]} (part of the path)`, autocomplete: 'off', spellcheck: 'false' });
            const slot = el('span', { class: 'slot', 'data-size': name[1] }, input);
            // The hidden copy of the text makes the box as wide as what is typed.
            input.addEventListener('input', () => { slot.dataset.size = input.value || name[1]; });
            form.parameters.push({ parameter, input, required: true });
            return slot;
        });
        return el('div', { class: 'request-line' }, el('span', { class: 'verb' }, endpoint.method.toUpperCase()), parts);
    }

    function bodyControls(endpoint, form) {
        const requestBody = deref(endpoint.operation.requestBody);
        const content = requestBody.content || {};
        const contentType = Object.keys(content)[0];
        if (!contentType) return null;
        const media = content[contentType];
        const schema = deref(media.schema);
        if (/multipart|urlencoded/.test(contentType)) {
            form.files = [];
            return Object.entries(schema.properties || {}).map(([name, raw]) => {
                const required = (schema.required || []).includes(name);
                const { input, label } = control(name, deref(raw), { required });
                form.files.push({ name, input, required });
                return label;
            });
        }
        const isJson = /json/.test(contentType);
        const value = media.example !== undefined ? media.example : example(schema);
        form.contentType = contentType;
        form.body = el('textarea', { spellcheck: 'false', autocapitalize: 'off' });
        form.body.value = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
        form.isJson = isJson;
        return el('label', { class: 'control' }, 'Body', el('span', { class: 'hint' }, contentType), form.body);
    }

    function authControls(endpoint, update) {
        return schemesFor(endpoint.operation).map((scheme) => {
            const isBasic = scheme.type === 'http' && scheme.scheme.toLowerCase() === 'basic';
            const { input, label } = control(isBasic ? 'Sign-in' : scheme.type === 'apiKey' ? 'API key' : 'Access token', {}, {
                value: auth[scheme.name] || '',
                hint: isBasic ? 'username:password' : scheme.type === 'apiKey' ? `sent as ${scheme.header}` : 'sent as a bearer token',
            });
            input.type = 'password';
            input.addEventListener('input', () => {
                auth = { ...auth, [scheme.name]: input.value };
                store.set('auth', auth); // Kept in this tab only.
                update();
            });
            return label;
        });
    }

    function validateForm(form) {
        main.querySelectorAll('.wrong').forEach((node) => node.remove());
        main.querySelectorAll('[aria-invalid]').forEach((node) => node.removeAttribute('aria-invalid'));
        const problems = [];
        const check = (input, name) => { if (!input.value) problems.push({ input, text: `Fill in ${name} first.` }); };
        form.parameters.filter((item) => item.required).forEach(({ input, parameter }) => check(input, parameter.name));
        (form.files || []).filter((item) => item.required).forEach(({ input, name }) => check(input, name));
        if (form.isJson && form.body.value.trim()) {
            try { JSON.parse(form.body.value); } catch (err) { problems.push({ input: form.body, text: `The body is not valid JSON: ${err.message}` }); }
        }
        for (const { input } of problems) input.setAttribute('aria-invalid', 'true');
        if (problems.length > 0) {
            const [{ input, text }] = problems;
            form.button.before(el('p', { class: 'wrong', role: 'alert' }, text));
            input.focus();
        }
        return problems.length === 0;
    }

    function showEndpoint(endpoint) {
        const { operation } = endpoint;
        const form = { parameters: [], body: null, files: null };
        const line = requestLine(endpoint, form);

        const extra = endpoint.parameters.filter((parameter) => ['query', 'header'].includes(parameter.in)).map((parameter) => {
            const schema = deref(parameter.schema);
            const { input, label } = control(parameter.name, schema, {
                required: parameter.required,
                value: parameter.example !== undefined ? parameter.example : '',
            });
            form.parameters.push({ parameter, input, required: parameter.required });
            return label;
        });

        const snippet = el('div', { role: 'tabpanel' });
        let language = store.get('language') || 'cURL';
        const tabs = Object.keys(SNIPPETS).map((name) => el('button', {
            type: 'button', role: 'tab', onclick() { language = name; store.set('language', name); update(); },
        }, name));
        function update() {
            tabs.forEach((tab) => tab.setAttribute('aria-selected', String(tab.textContent === language)));
            snippet.replaceChildren(codeBlock(SNIPPETS[language](buildRequest(endpoint, form)), { copy: true, label: `${language} example` }));
        }

        const output = el('div', { class: 'output', 'aria-live': 'polite' });
        const formNode = el('form', {
            novalidate: true,
            oninput: update,
            onsubmit(event) {
                event.preventDefault();
                if (validateForm(form)) sendRequest(buildRequest(endpoint, form), output, form.button);
            },
        }, authControls(endpoint, update), extra, bodyControls(endpoint, form));
        form.button = el('button', { class: 'send', type: 'submit' }, 'Send request');
        formNode.append(form.button);
        line.addEventListener('input', update);
        line.addEventListener('keydown', (event) => { if (event.key === 'Enter') formNode.requestSubmit(); });

        const body = deref(operation.requestBody);
        const bodySchema = body.content && Object.values(body.content)[0].schema;
        const listed = endpoint.parameters.filter((parameter) => parameter.in !== 'cookie');

        main.replaceChildren(
            el('div', { class: 'sign' },
                el('h1', {}, operation.summary || endpoint.path, operation.deprecated && ' (deprecated)'),
                line,
                operation.description && prose(operation.description)),
            el('div', { class: 'columns' },
                el('div', {},
                    listed.length > 0 && el('section', {}, el('h2', {}, 'Parameters'),
                        fieldList(
                            Object.fromEntries(listed.map((item) => [item.name, { ...deref(item.schema), description: item.description || deref(item.schema).description || (item.in === 'path' ? 'Part of the path' : item.in === 'header' ? 'Request header' : undefined) }])),
                            listed.filter((item) => item.required).map((item) => item.name),
                        )),
                    bodySchema && el('section', {}, el('h2', {}, 'Body'), schemaView(bodySchema)),
                    el('section', {}, el('h2', {}, 'Responses'),
                        Object.entries(operation.responses || {}).map(([code, raw]) => {
                            const response = deref(raw);
                            const media = response.content && Object.values(response.content)[0];
                            const heading = [el('b', { class: /^2/.test(code) ? 'ok' : /^3/.test(code) ? 'moved' : /^[45]/.test(code) ? 'bad' : null }, code), response.description];
                            if (!media) return el('div', { class: 'answer' }, heading.map((item, i) => (i ? ` ${item}` : item)));
                            return el('details', { class: 'answer' }, el('summary', {}, heading),
                                media.example !== undefined && codeBlock(JSON.stringify(media.example, null, 2), { json: true }),
                                media.schema && schemaView(media.schema));
                        }))),
                el('div', {},
                    el('div', { class: 'console' },
                        el('section', {}, el('h2', {}, 'Try it'), formNode, output),
                        el('section', {}, el('h2', {}, 'Use it in code'), el('div', { class: 'tabs', role: 'tablist' }, tabs), snippet)))));
        update();
        document.title = `${operation.summary || endpoint.path} | ${spec.info.title}`;
    }

    function showOverview() {
        const servers = spec.servers || [];
        const select = el('select', { onchange() { store.set('server', select.value); } },
            servers.map((server, i) => el('option', { value: String(i) }, server.description ? `${server.url} (${server.description})` : server.url)));
        select.value = String(store.get('server') || 0);
        const first = endpoints[0];
        main.replaceChildren(el('div', { class: 'overview' },
            el('h1', {}, spec.info.title),
            el('p', { class: 'note' }, `Version ${spec.info.version}, ${endpoints.length} ${endpoints.length === 1 ? 'endpoint' : 'endpoints'}`),
            spec.info.description && el('section', {}, prose(spec.info.description)),
            el('section', {}, el('h2', {}, 'Server'), servers.length > 1
                ? el('label', { class: 'control' }, 'Send requests to', select)
                : el('p', {}, el('code', {}, baseUrl()))),
            el('section', {}, el('h2', {}, 'Start here'),
                first ? el('p', {}, 'Pick an endpoint from the list, fill in the request and send it. Try ', el('a', { href: `#/${encodeURI(first.id)}` }, first.operation.summary || first.path), '.')
                    : el('p', {}, 'Add a route such as ', el('code', {}, "app.get('/users', handler)"), ' and reload this page.'),
                el('p', { class: 'note' }, 'For other tools, download the ', el('a', { href: document.documentElement.dataset.spec }, 'OpenAPI document'), '.'))));
        document.title = spec.info.title;
    }

    // ------------------------------------------------------------ Page

    function closeMenu() {
        map.classList.remove('open');
        $('.menu').setAttribute('aria-expanded', 'false');
    }

    function route(moveFocus) {
        if (running) running.abort();
        const id = currentId();
        const endpoint = endpoints.find((item) => item.id === id);
        if (endpoint) showEndpoint(endpoint);
        else showOverview();
        map.querySelectorAll('a').forEach((link) => {
            if (id && link.getAttribute('href') === `#/${encodeURI(id)}`) link.setAttribute('aria-current', 'page');
            else link.removeAttribute('aria-current');
        });
        closeMenu();
        if (moveFocus) {
            scrollTo(0, 0);
            main.focus({ preventScroll: true });
        }
    }

    function setTheme(theme) {
        document.documentElement.dataset.theme = theme;
        $('.theme').textContent = theme === 'dark' ? 'Light' : 'Dark';
        $('.theme').setAttribute('aria-label', `Switch to ${theme === 'dark' ? 'light' : 'dark'} colours`);
    }

    setTheme(store.get('theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));
    $('.theme').addEventListener('click', () => {
        const theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
        store.set('theme', theme);
        setTheme(theme);
    });
    $('.menu').addEventListener('click', () => {
        $('.menu').setAttribute('aria-expanded', String(map.classList.toggle('open')));
    });
    const search = $('.search input');
    search.addEventListener('input', () => drawMap(search.value));
    search.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter') return;
        const link = map.querySelector('.stop a');
        if (link) link.click();
    });
    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') closeMenu();
        if (event.key !== '/' || /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName)) return;
        event.preventDefault();
        map.classList.add('open');
        search.focus();
    });
    addEventListener('hashchange', () => { if (spec) route(true); });

    fetch(document.documentElement.dataset.spec)
        .then((response) => {
            if (!response.ok) throw new Error(`The server answered ${response.status}.`);
            return response.json();
        })
        .then((loaded) => {
            spec = loaded;
            endpoints = readEndpoints();
            drawMap();
            route(false);
        })
        .catch((err) => {
            main.replaceChildren(el('p', { class: 'status' }, `The API description could not be loaded. ${err.message} Reload the page to try again.`));
        });
})();
