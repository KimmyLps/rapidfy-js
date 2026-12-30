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

    /** Line icons; the paths are fixed, so nothing from the specification reaches them. */
    const ICONS = {
        lock: 'M6 11h12v9H6zM8.5 11V7.5a3.5 3.5 0 017 0V11',
        menu: 'M4 7h16M4 12h16M4 17h10',
        close: 'M6 6l12 12M18 6L6 18',
        copy: 'M9 9h10v10H9zM5 15V5h10',
        done: 'M5 12.5l4.5 4.5L19 7.5',
        sun: 'M12 8a4 4 0 100 8 4 4 0 000-8zM12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4',
        moon: 'M19.5 14.5A8 8 0 019.5 4.5a8 8 0 1010 10z',
    };
    const svg = (tag, attributes, ...children) => {
        const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
        for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
        node.append(...children);
        return node;
    };
    const icon = (name) => svg('svg', {
        viewBox: '0 0 24 24', width: 20, height: 20, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.75, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true',
    }, svg('path', { d: ICONS[name] }));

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
                list.push({ id: `${method}${path}`, path, method, operation, parameters, tag: (operation.tags || [])[0] });
            }
        }
        // Without tags, a large API is grouped by the first part of the path that names something.
        const untagged = list.filter((endpoint) => !endpoint.tag);
        for (const endpoint of untagged) {
            const part = endpoint.path.split('/').find((item) => item && !/^(api|v\d+|\{.*\})$/i.test(item));
            endpoint.tag = untagged.length > 12 && part ? part : 'Endpoints';
        }
        // The start that every path shares, such as /api/v1, says nothing in a list.
        const parts = list.map((endpoint) => endpoint.path.split('/'));
        let shared = 0;
        while (parts.length > 1 && parts.every((path) => path.length > shared + 1 && path[shared] === parts[0][shared])) shared++;
        list.forEach((endpoint, i) => { endpoint.shortPath = `/${parts[i].slice(Math.max(shared, 1)).join('/')}`; });
        // Lines keep one colour everywhere, in the order they first appear.
        const tags = [...new Set(list.map((endpoint) => endpoint.tag))];
        for (const endpoint of list) endpoint.line = tags.indexOf(endpoint.tag) % 6;
        return list;
    }

    const typeOf = (schema) => [].concat(schema.type || (schema.properties ? 'object' : schema.items ? 'array' : 'any')).filter((type) => type !== 'null');

    function describeType(schema) {
        let text = typeOf(schema).join(' or ');
        if (text === 'array' && schema.items) {
            const items = typeOf(deref(schema.items)).join(' or ');
            text = items === 'any' ? 'array' : `array of ${items}`;
        }
        if (schema.format) text += ` (${schema.format})`;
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
        const pre = el('pre', { tabindex: '0', 'aria-label': label }, json && text.length < 200000 ? highlight(text) : text);
        if (!copy) return el('div', { class: 'code' }, pre);
        const button = el('button', {
            type: 'button',
            class: 'icon copy',
            'aria-label': 'Copy',
            title: 'Copy',
            async onclick() {
                try {
                    await navigator.clipboard.writeText(text);
                    button.replaceChildren(icon('done'));
                    button.setAttribute('aria-label', 'Copied');
                    setTimeout(() => {
                        button.replaceChildren(icon('copy'));
                        button.setAttribute('aria-label', 'Copy');
                    }, 1500);
                } catch {
                    getSelection().selectAllChildren(pre); // Without clipboard access, select it for the reader.
                }
            },
        }, icon('copy'));
        return el('div', { class: 'code' }, pre, button);
    }

    function fieldList(properties, required = [], depth = 0) {
        return el('ul', { class: 'fields' }, Object.entries(properties).map(([name, raw]) => {
            const schema = deref(raw);
            const nested = typeOf(schema)[0] === 'array' ? deref(schema.items) : schema;
            const limits = describeLimits(schema);
            const description = schema.description || raw.description;
            return el('li', {},
                el('div', {},
                    el('span', { class: 'field-name' }, name),
                    el('span', { class: 'field-type' }, describeType(schema), required.includes(name) && [', ', el('span', { class: 'need' }, 'required')])),
                el('div', {}, description && el('p', {}, description), limits && el('p', { class: 'note' }, limits)),
                nested.properties && depth < 6 && fieldList(nested.properties, nested.required, depth + 1));
        }));
    }

    function schemaView(raw) {
        const schema = deref(raw);
        const target = typeOf(schema)[0] === 'array' && schema.items ? deref(schema.items) : schema;
        if (!target.properties) return el('p', { class: 'note' }, describeType(schema));
        return el('div', {}, target !== schema && el('p', { class: 'note' }, 'A list of:'), fieldList(target.properties, target.required));
    }

    // ------------------------------------------------------------ Line map

    /** Thai stacks vowels and tone marks, so its headings need more room between lines. */
    const heading = (text) => el('h1', { lang: /[\u0e00-\u0e7f]/.test(text) ? 'th' : null }, text);

    const linkTo = (endpoint) => `#/${encodeURI(endpoint.id)}`;
    const nameOf = (endpoint) => endpoint.operation.summary || endpoint.shortPath;

    /** Groups endpoints by line. */
    function byLine(list) {
        const lines = new Map();
        for (const endpoint of list) lines.set(endpoint.tag, [...(lines.get(endpoint.tag) || []), endpoint]);
        return [...lines];
    }

    const LARGE = 40; // Above this many endpoints, lines start folded.
    const MANY = 30; // Endpoints of one group listed at a time.
    const opened = new Map(); // Groups the reader opened or closed.
    const unfolded = new Set(); // Groups listed in full.

    /** The list on the left. Closed groups are not drawn, so hundreds of endpoints stay quick. */
    function drawMap(filter = '') {
        const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
        const visible = words.length === 0 ? endpoints : endpoints.filter((endpoint) => {
            const text = `${endpoint.method} ${endpoint.path} ${endpoint.operation.summary || ''} ${endpoint.tag}`.toLowerCase();
            return words.every((word) => text.includes(word));
        });
        const current = currentId();
        const box = $('.lines');
        const top = box.scrollTop;
        const redraw = (tag) => {
            drawMap(filter);
            const button = [...box.querySelectorAll('.group > button')].find((item) => item.dataset.tag === tag);
            button.focus({ preventScroll: true });
        };
        box.replaceChildren(...(visible.length === 0
            ? [el('p', { class: 'note' }, endpoints.length ? 'No endpoint matches. Try part of a path or a method.' : 'No endpoints yet.')]
            : byLine(visible).map(([tag, stops]) => {
                const holdsCurrent = stops.some((stop) => stop.id === current);
                const open = words.length > 0 || (opened.has(tag) ? opened.get(tag) : holdsCurrent || endpoints.length <= LARGE);
                const at = stops.findIndex((stop) => stop.id === current);
                const shown = unfolded.has(tag) || at >= MANY ? stops : stops.slice(0, MANY);
                return el('div', { class: 'group', 'data-line': String(stops[0].line) },
                    el('button', { type: 'button', 'data-tag': tag, 'aria-expanded': String(open), onclick: () => { opened.set(tag, !open); redraw(tag); } },
                        el('span', { title: tag }, tag), el('small', {}, String(stops.length)), el('i', { class: 'chevron' })),
                    open && el('ul', { class: 'stops' },
                        shown.map((stop) => el('li', { class: 'stop' },
                            el('a', { href: linkTo(stop), title: `${stop.method.toUpperCase()} ${stop.path}`, 'aria-current': stop.id === current ? 'page' : null },
                                el('span', { class: stop.operation.deprecated ? 'old' : null }, nameOf(stop)),
                                el('small', {}, stop.method.toUpperCase()),
                                words.length > 0 && stop.operation.summary && el('small', { class: 'path' }, stop.path)))),
                        shown.length < stops.length && el('li', { class: 'stop' },
                            el('button', { type: 'button', onclick: () => { unfolded.add(tag); redraw(tag); } }, `Show ${stops.length - shown.length} more`))));
            })));
        box.scrollTop = words.length ? 0 : top;
    }

    /** Brings the current endpoint into view without moving the page. */
    function revealCurrent() {
        const link = $('.lines [aria-current]');
        const box = $('.lines');
        if (!link) return;
        const offset = link.getBoundingClientRect().top - box.getBoundingClientRect().top;
        if (offset < 48 || offset > box.clientHeight - 48) box.scrollTop += offset - box.clientHeight / 3;
    }

    /** Draws the whole API as a transit map. Narrow screens and very wide networks get an index of lines. */
    function drawNetwork(box) {
        const width = box.clientWidth;
        const lines = byLine(endpoints);
        const wide = width >= 640 && lines.length <= 12;
        const key = `${wide ? width : 'list'} ${[...box.unfolded || []].join()}`;
        if (!width || box.drawn === key) return; // Hidden, or nothing changed.
        box.classList.toggle('still', Boolean(box.drawn)); // The map draws itself in only once.
        box.drawn = key;
        box.classList.toggle('list', !wide);
        const limitOf = (tag, limit) => (endpoints.length <= LARGE || (box.unfolded && box.unfolded.has(tag)) ? Infinity : limit);
        const more = (tag, stops, limit, props) => el('button', {
            type: 'button',
            ...props,
            onclick() {
                box.unfolded = new Set(box.unfolded).add(tag);
                drawNetwork(box);
                const next = [...box.querySelectorAll('a')].find((link) => link.getAttribute('href') === linkTo(stops[limit]));
                if (next) next.focus({ preventScroll: true });
            },
        }, `${stops.length - limit} more`);
        if (!wide) {
            box.style.height = '';
            box.replaceChildren(...lines.map(([tag, stops]) => {
                const limit = limitOf(tag, 4);
                return el('div', { 'data-line': String(stops[0].line) },
                    el('h2', {}, tag),
                    el('ul', { class: 'stops' },
                        stops.slice(0, limit).map((stop) => el('li', { class: 'stop' }, el('a', { href: linkTo(stop) },
                            el('span', { class: stop.operation.deprecated ? 'old' : null }, nameOf(stop)),
                            el('small', {}, stop.method.toUpperCase(), stop.operation.summary && ` ${stop.path}`)))),
                        stops.length > limit && el('li', { class: 'stop' }, more(tag, stops, limit))));
            }));
            return;
        }

        const GAP = 11; // Between parallel tracks below the hub.
        const ROW = 118;
        const BEND = 18;
        const trackX = (i) => 15 + (lines.length - 1 - i) * GAP;
        const left = 15 + lines.length * GAP + 104;
        const room = width - left - 84;
        const longest = Math.max(...lines.map(([, stops]) => stops.length));
        const STEP = Math.min(232, Math.max(160, room / Math.max(1, longest - 1))); // Between stations.
        const perRow = Math.max(1, Math.floor(room / STEP + 0.01) + 1);
        const right = left + (perRow - 1) * STEP;

        const paths = [];
        const nodes = [];
        let y = 96;
        lines.forEach(([tag, stops], i) => {
            const line = String(stops[0].line);
            const x = trackX(i);
            // Down from the hub, around the corner at 45 degrees, then along the stations.
            let d = `M${x} 15V${y - BEND}L${x + BEND} ${y}`;
            nodes.push(place(el('h2', { 'data-line': line }, tag), x + BEND + 8, y - 36));
            // One row per line in a large API; its last station opens the rest.
            const limit = stops.length > perRow ? Math.max(1, limitOf(tag, perRow - 1)) : Infinity;
            stops.slice(0, limit + 1).forEach((stop, n) => {
                const row = Math.floor(n / perRow);
                const column = n % perRow;
                const forward = row % 2 === 0;
                if (n > 0 && column === 0) {
                    // End of the row: the line turns around and comes back below.
                    const edge = forward ? left : right;
                    const out = forward ? -80 : 80; // Clear of the station names.
                    d += `H${edge + out - Math.sign(out) * BEND}L${edge + out} ${y + BEND}V${y + ROW - BEND}L${edge + out - Math.sign(out) * BEND} ${y + ROW}`;
                    y += ROW;
                }
                const stationX = forward ? left + column * STEP : right - column * STEP;
                d += `H${stationX}`;
                if (n === limit) {
                    nodes.push(place(more(tag, stops, limit, { class: 'station', 'data-line': line }), stationX, y));
                    return;
                }
                nodes.push(place(el('a', { class: 'station', href: linkTo(stop), 'data-line': line, title: `${stop.method.toUpperCase()} ${stop.path}` },
                    el('span', { class: stop.operation.deprecated ? 'old' : null }, nameOf(stop)),
                    el('small', {}, stop.method.toUpperCase())), stationX, y));
            });
            paths.push(svg('path', { d, 'data-line': line, pathLength: 1 }));
            y += ROW + 14;
        });
        const hub = el('div', { class: 'hub' });
        hub.style.width = `${30 + (lines.length - 1) * GAP}px`;
        box.style.height = `${y - 24}px`;
        box.replaceChildren(svg('svg', { width, height: y, 'aria-hidden': 'true' }, ...paths), hub, ...nodes);
    }

    function place(node, x, y) {
        node.style.left = `${x}px`;
        node.style.top = `${y}px`;
        return node;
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

    /** Whether a request without a token or key is refused. An empty alternative means that visitors are welcome too. */
    function isLocked(operation) {
        const alternatives = operation.security || spec.security || [];
        return alternatives.length > 0 && alternatives.every((item) => Object.keys(item).length > 0);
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
            `curl ${method === 'GET' ? '' : `-X ${method} `}${quote(url)}`,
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
            el('h2', { class: 'result' }, el('span', { class: 'ok' }, `${response.status} ${response.statusText}`), el('span', { class: 'hint' }, 'live')),
            log,
            el('button', { type: 'button', class: 'plain', onclick: () => running && running.abort() }, 'Stop'));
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
        output.querySelector('.plain').remove();
    }

    async function sendRequest(request, output, button) {
        if (running) running.abort();
        const controller = new AbortController();
        running = controller;
        button.disabled = true;
        button.textContent = 'Sending';
        const started = performance.now();
        const show = () => output.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
        try {
            let { body } = request;
            if (request.form) {
                body = new FormData();
                for (const part of request.form) body.append(part.name, part.file || part.value);
            }
            const response = await fetch(request.url, { method: request.method, headers: request.headers, body, signal: controller.signal });
            if (/^text\/event-stream/.test(response.headers.get('content-type') || '')) {
                button.disabled = false;
                button.textContent = 'Send';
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
                el('h2', { class: 'result' }, el('span', { class: tone }, `${response.status} ${response.statusText}`), el('span', { class: 'hint' }, `${duration} ms, ${formatSize(blob.size)}`)),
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
                show();
                running = null;
                button.disabled = false;
                button.textContent = 'Send';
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
        return { input, label: el('label', { class: schema.format === 'binary' ? 'control wide' : 'control' }, name, el('span', { class: 'hint' }, hint || (required ? 'required' : 'optional')), input) };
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
        form.body = el('textarea', { spellcheck: 'false', autocapitalize: 'off', autocomplete: 'off' });
        form.body.value = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
        form.isJson = isJson;
        const copy = el('pre', { 'aria-hidden': 'true' });
        // The coloured copy also sets the height, so the editor grows with its text.
        const paint = () => {
            const text = `${form.body.value}\n`;
            copy.replaceChildren(...(isJson && text.length < 50000 ? highlight(text) : [text]));
        };
        form.body.addEventListener('input', paint);
        paint();
        return el('label', { class: 'control wide' }, 'Body', el('span', { class: 'hint' }, contentType), el('div', { class: 'editor' }, copy, form.body));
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
            form.bar.after(el('p', { class: 'wrong', role: 'alert' }, text));
            input.focus();
        }
        return problems.length === 0;
    }

    /** Previous and next endpoint of the same line, like the sign on a platform. */
    function stationSign(endpoint) {
        const stops = endpoints.filter((item) => item.tag === endpoint.tag);
        const at = stops.indexOf(endpoint);
        if (stops.length === 1) return null;
        const neighbour = (stop, label) => (stop ? el('a', { href: linkTo(stop), 'aria-label': `${label}: ${nameOf(stop)}` }, nameOf(stop)) : el('span'));
        return el('nav', { class: `sign${at === 0 ? ' starts' : ''}${at === stops.length - 1 ? ' ends' : ''}`, 'aria-label': endpoint.tag },
            neighbour(stops[at - 1], 'Previous'), el('b'), neighbour(stops[at + 1], 'Next'));
    }

    /** On small screens the console is a sheet over the page. */
    function toggleDeck(open) {
        const deck = $('.deck');
        if (!deck || deck.classList.contains('open') === open) return;
        deck.classList.toggle('open', open);
        document.querySelectorAll('.backdrop').forEach((node) => node.remove());
        if (open) {
            document.body.append(el('div', { class: 'backdrop', onclick: () => toggleDeck(false) }));
            deck.querySelector('.close button').focus({ preventScroll: true });
        } else {
            $('.try button').focus({ preventScroll: true });
        }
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

        const output = el('div', { class: 'output', 'aria-live': 'polite' }, el('h2', {}, 'Response'), el('p', { class: 'empty' }, 'Send the request to see the answer here.'));
        form.button = el('button', { class: 'send', type: 'submit' }, 'Send');
        form.bar = el('div', { class: 'request' }, line, form.button);
        const formNode = el('form', {
            novalidate: true,
            oninput: update,
            onsubmit(event) {
                event.preventDefault();
                if (validateForm(form)) sendRequest(buildRequest(endpoint, form), output, form.button);
            },
        }, form.bar, el('div', { class: 'controls' }, authControls(endpoint, update), extra, bodyControls(endpoint, form)));

        const body = deref(operation.requestBody);
        const bodySchema = body.content && Object.values(body.content)[0].schema;
        const listed = endpoint.parameters.filter((parameter) => parameter.in !== 'cookie');

        const deck = el('aside', { class: 'deck', id: 'deck', 'aria-label': 'Try this endpoint' },
            el('div', { class: 'close' }, 'Try it', el('button', { type: 'button', class: 'icon', 'aria-label': 'Close', onclick: () => toggleDeck(false) }, icon('close'))),
            formNode,
            el('section', {}, output),
            el('section', {}, el('h2', {}, 'Code'), el('div', { class: 'tabs', role: 'tablist' }, tabs), snippet));

        main.replaceChildren(el('div', { class: 'page', 'data-line': String(endpoint.line) },
            el('article', { class: 'article' },
                stationSign(endpoint),
                heading(nameOf(endpoint)),
                el('p', { class: 'address' }, el('b', {}, endpoint.method.toUpperCase()), ` ${endpoint.path}`),
                isLocked(operation) && el('p', { class: 'lock' }, icon('lock'), 'Authorization required'),
                operation.deprecated && el('p', { class: 'prose bad' }, 'This endpoint is deprecated and may be removed.'),
                operation.description && prose(operation.description),
                listed.length > 0 && el('section', {}, el('h2', {}, 'Parameters'),
                    fieldList(
                        Object.fromEntries(listed.map((item) => [item.name, { ...deref(item.schema), description: item.description || deref(item.schema).description || { path: 'Part of the path', query: 'Query parameter', header: 'Request header' }[item.in] }])),
                        listed.filter((item) => item.required).map((item) => item.name),
                    )),
                bodySchema && el('section', {}, el('h2', {}, 'Body'), schemaView(bodySchema)),
                el('section', {}, el('h2', {}, 'Responses'), el('div', {}, Object.entries(operation.responses || {}).map(([code, raw]) => {
                    const response = deref(raw);
                    const media = response.content && Object.values(response.content)[0];
                    const heading = [el('b', { class: /^2/.test(code) ? 'ok' : /^3/.test(code) ? 'moved' : /^[45]/.test(code) ? 'bad' : null }, code), el('span', {}, response.description)];
                    if (!media) return el('div', { class: 'answer' }, el('div', {}, heading));
                    return el('details', { class: 'answer' }, el('summary', {}, heading),
                        media.example !== undefined && codeBlock(JSON.stringify(media.example, null, 2), { json: true, copy: true, label: 'Example' }),
                        media.schema && schemaView(media.schema));
                })))),
            deck,
            el('div', { class: 'try' }, el('button', { type: 'button', 'aria-controls': 'deck', onclick: () => toggleDeck(true) }, 'Try it'))));
        update();
        document.title = `${operation.summary || endpoint.path} | ${spec.info.title}`;
    }

    const resizer = new ResizeObserver(([entry]) => drawNetwork(entry.target));

    function showOverview() {
        const servers = spec.servers || [];
        const select = el('select', { onchange() { store.set('server', select.value); } },
            servers.map((server, i) => el('option', { value: String(i) }, server.description ? `${server.url} (${server.description})` : server.url)));
        select.value = String(store.get('server') || 0);
        const network = el('div', { class: 'network' });
        main.replaceChildren(el('div', { class: 'overview' },
            heading(spec.info.title),
            spec.info.description && prose(spec.info.description),
            el('div', { class: 'facts' },
                servers.length > 1 ? el('label', {}, 'Server ', select) : el('code', {}, baseUrl()),
                el('span', {}, `Version ${spec.info.version}`),
                el('a', { href: document.documentElement.dataset.spec }, 'OpenAPI document')),
            endpoints.length > 0 ? network
                : el('section', {}, el('h2', {}, 'No endpoints yet'), el('p', {}, 'Add a route such as ', el('code', {}, "app.get('/users', handler)"), ' and reload this page.'))));
        drawNetwork(network);
        resizer.disconnect();
        resizer.observe(network);
        document.title = spec.info.title;
    }

    // ------------------------------------------------------------ Page

    function openMenu(open) {
        map.classList.toggle('open', open);
        $('.menu').setAttribute('aria-expanded', String(open));
        $('.menu').replaceChildren(icon(open ? 'close' : 'menu'));
        if (open) revealCurrent();
    }

    function closeMenu() {
        openMenu(false);
    }

    function route(moveFocus) {
        if (running) running.abort();
        toggleDeck(false);
        const id = currentId();
        const endpoint = endpoints.find((item) => item.id === id);
        if (endpoint) showEndpoint(endpoint);
        else showOverview();
        if (endpoint && opened.get(endpoint.tag) === false) opened.delete(endpoint.tag); // Always show the current endpoint.
        drawMap(search.value);
        closeMenu();
        revealCurrent();
        if (moveFocus) {
            scrollTo(0, 0);
            main.focus({ preventScroll: true });
        }
    }

    function setTheme(theme) {
        document.documentElement.dataset.theme = theme;
        $('.theme').replaceChildren(icon(theme === 'dark' ? 'sun' : 'moon'));
        $('.theme').setAttribute('aria-label', `Switch to ${theme === 'dark' ? 'light' : 'dark'} colours`);
    }

    openMenu(false);
    setTheme(store.get('theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));
    $('.theme').addEventListener('click', () => {
        const theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
        store.set('theme', theme);
        setTheme(theme);
    });
    $('.menu').addEventListener('click', () => {
        openMenu(!map.classList.contains('open'));
    });
    const search = $('.search input');
    search.addEventListener('input', () => drawMap(search.value));
    search.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter') return;
        const link = map.querySelector('.stop a');
        if (link) link.click();
    });
    // Arrow keys walk from the search field through the list.
    map.addEventListener('keydown', (event) => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        const stops = [search, ...map.querySelectorAll('.lines a, .lines button')];
        const next = stops[stops.indexOf(document.activeElement) + (event.key === 'ArrowDown' ? 1 : -1)];
        if (!next) return;
        event.preventDefault();
        next.focus();
    });
    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') {
            closeMenu();
            toggleDeck(false);
        }
        if (event.key !== '/' || /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName)) return;
        event.preventDefault();
        openMenu(true);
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
            route(false);
        })
        .catch((err) => {
            main.replaceChildren(el('p', { class: 'status' }, `The API description could not be loaded. ${err.message} Reload the page to try again.`));
        });
})();
