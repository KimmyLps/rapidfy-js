'use strict';

const fs = require('fs');
const { fileURLToPath } = require('url');

const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

/** ES modules are in the stack as addresses, such as file:///C:/my%20app/index.js. */
function readLocation(location) {
    if (!location.startsWith('file://')) return location;
    try {
        return fileURLToPath(location);
    } catch {
        return location;
    }
}

/** Stack frames; the ones from the application itself are marked. */
function parseStack(stack) {
    return String(stack || '').split('\n').map((line) => {
        const match = /^\s*at (?:(.*?) \()?(.+?):(\d+):(\d+)\)?$/.exec(line);
        if (!match) return null;
        const [, name, location, row] = match;
        const file = readLocation(location);
        const isApp = !file.startsWith('node:') && !file.includes('node_modules') && !file.startsWith(__dirname);
        return { name: name || '(anonymous)', file, line: Number(row), isApp };
    }).filter(Boolean);
}

function readSource(frame) {
    try {
        const lines = fs.readFileSync(frame.file, 'utf8').split('\n');
        const start = Math.max(frame.line - 5, 0);
        return lines.slice(start, frame.line + 4).map((text, i) => ({ number: start + i + 1, text }));
    } catch {
        return [];
    }
}

/** HTML error page for development: what failed, where, and for which request. */
function renderErrorPage(req, err, status) {
    const frames = parseStack(err.stack);
    const origin = frames.find((frame) => frame.isApp);
    const source = status >= 500 && origin ? readSource(origin) : [];
    const code = source.map(({ number, text }) => (
        `<span class="row${number === origin.line ? ' hit' : ''}"><i>${number}</i>${escapeHtml(text) || ' '}</span>`)).join('');
    const stack = frames.map((frame) => (
        `<li${frame.isApp ? ' class="app"' : ''}><b>${escapeHtml(frame.name)}</b> <span>${escapeHtml(frame.file)}:${frame.line}</span></li>`)).join('');

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${status} ${escapeHtml(err.message)}</title>
<style>
:root { color-scheme: light dark; --ink: #14213d; --soft: #56617a; --ground: #fff; --panel: #eef1f6; --stop: #c4152b; --hit: #fbdde1; }
@media (prefers-color-scheme: dark) { :root { --ink: #e9eefb; --soft: #a3afc9; --ground: #101a30; --panel: #1a2744; --stop: #ff7a87; --hit: #57233a; } }
* { box-sizing: border-box; }
body { margin: 0; padding: clamp(1.5rem, 5vw, 4rem); background: var(--ground); color: var(--ink); font: 1rem/1.5 "JetBrains Mono", ui-monospace, Menlo, Consolas, "Noto Sans Thai", monospace; }
main { max-width: 62rem; }
.request { margin: 0; color: var(--soft); overflow-wrap: anywhere; }
h1 { margin: .5rem 0 2rem; padding-left: 1rem; border-left: 8px solid var(--stop); font-size: clamp(1.5rem, 4vw, 2.5rem); line-height: 1.2; overflow-wrap: anywhere; }
h2 { margin: 2rem 0 .5rem; font-size: 1rem; overflow-wrap: anywhere; }
pre { margin: 0; padding: 1rem 0; background: var(--panel); overflow-x: auto; font: .875rem/1.7 ui-monospace, Menlo, Consolas, monospace; }
.row { display: block; min-width: max-content; padding-right: 1rem; }
.row i { display: inline-block; width: 4rem; padding-right: 1.25rem; text-align: right; color: var(--soft); font-style: normal; }
.hit { background: var(--hit); }
ol { margin: 0; padding: 0; list-style: none; color: var(--soft); font-size: .875rem; overflow-wrap: anywhere; }
li { padding: .25rem 0; }
.app, .app b { color: var(--ink); }
b { font-weight: 600; }
</style>
</head>
<body>
<main>
<p class="request">${status} on ${escapeHtml(req.method)} ${escapeHtml(req.url)}</p>
<h1>${escapeHtml(err.message || 'Unknown error')}</h1>
${code ? `<h2>${escapeHtml(origin.file)}, line ${origin.line}</h2><pre>${code}</pre>` : ''}
${status >= 500 && stack ? `<h2>Call stack</h2><ol>${stack}</ol>` : ''}
</main>
</body>
</html>`;
}

module.exports = renderErrorPage;
