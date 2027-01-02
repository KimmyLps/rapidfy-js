'use strict';

const { escape } = require('./markdown');

const ICONS = {
    search: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/></svg>',
    menu: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg>',
    theme: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5Z"/></svg>',
    motion: '<svg class="pause" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" aria-hidden="true"><path d="M9 6v12M15 6v12"/></svg><svg class="play" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M8 5.5v13l10.5-6.5Z"/></svg>',
    github: '<svg viewBox="0 0 16 16" width="20" height="20" fill="currentColor" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z"/></svg>',
};

const logo = (base) => `<a class="logo" href="${base || './'}" aria-label="RapidfyJS, start page"><img class="in-light" src="${base}assets/logo-light.svg" alt="" width="159" height="30"><img class="in-dark" src="${base}assets/logo-dark.svg" alt="" width="159" height="30"></a>`;

const SEARCH = `
<dialog id="search" aria-label="Search">
    <form role="search">
        ${ICONS.search}
        <input type="search" role="combobox" aria-expanded="false" aria-controls="results" aria-label="Search the documentation" placeholder="Search the documentation" autocomplete="off" spellcheck="false" maxlength="100">
        <button type="button" class="close">Close</button>
    </form>
    <div id="results" role="listbox" aria-label="Results"></div>
    <p class="status" role="status"></p>
</dialog>`;

/** base leads from the page to the start page, e.g. '../../'. */
function document({ site, base, title, description, address, body, className }) {
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title>
<meta name="description" content="${escape(description)}">
${address === undefined ? '<meta name="robots" content="noindex">' : `<link rel="canonical" href="${site.url}${address}">
<meta property="og:url" content="${site.url}${address}">`}${address === '' ? `
<meta name="google-site-verification" content="${site.googleVerification}">` : ''}
<meta property="og:title" content="${escape(title)}">
<meta property="og:description" content="${escape(description)}">
<meta property="og:type" content="website">
<meta property="og:image" content="${site.url}assets/social-preview.png">
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="${base}assets/icon.svg" type="image/svg+xml">
<link rel="preload" href="${base}assets/jetbrains-mono.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="${base}assets/style.css">
<script>
let theme; try { theme = localStorage.getItem('theme'); } catch {}
document.documentElement.dataset.theme = theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
</script>
<script src="${base}assets/app.js" data-base="${base}" defer></script>
<script src="${base}assets/network.js" defer></script>
</head>
<body class="${className}">
<a class="skip" href="#main">Skip to content</a>
${body}
${SEARCH}
</body>
</html>
`;
}

const searchButton = '<button type="button" class="find" aria-haspopup="dialog"><span>Search</span><kbd>/</kbd></button>';
const themeButton = `<button type="button" class="icon theme" aria-label="Dark mode">${ICONS.theme}</button>`;
const motionButton = `<button type="button" class="icon motion" aria-label="Pause the background">${ICONS.motion}</button>`;
const backdrop = (line) => `<div class="backdrop" aria-hidden="true"><canvas${line === undefined ? '' : ` data-line="${line}"`}></canvas></div>`;
const githubLink = (site) => `<a class="icon" href="${site.repository}" aria-label="RapidfyJS on GitHub">${ICONS.github}</a>`;

/** Only the line you are on is open, so the menu stays short however many pages there are. */
function menuOf(menu, base, current) {
    return menu.map((group, line) => `<details data-line="${line}"${group.title === current.group ? ' open' : ''}>
<summary>${escape(group.title)}</summary>
<ol>${group.pages.map((page) => `<li><a href="${base}${page.address}"${page.address === current.address ? ' aria-current="page"' : ''}>${escape(page.title)}</a></li>`).join('')}</ol>
</details>`).join('\n');
}

function guide({ site, menu, page, previous, next }) {
    const base = '../'.repeat(page.address.split('/').length - 1);
    const inTutorial = page.address.startsWith('tutorial/');
    // The changelog has a heading for every version: its menu would only repeat the numbers.
    const contents = page.headings.filter(({ depth }) => depth <= 3);
    const body = `
<header class="bar">
    <button type="button" class="icon menu" aria-expanded="false" aria-controls="map" aria-label="Menu">${ICONS.menu}</button>
    ${logo(base)}
    <button type="button" class="icon find-small" aria-label="Search">${ICONS.search}</button>
</header>
<nav id="map" class="map" aria-label="Pages">
    <div class="top">${logo(base)}<span>${motionButton}${themeButton}</span></div>
    ${searchButton}
    <div class="lines">${menuOf(menu, base, page)}</div>
    <p class="foot"><a href="${site.repository}">GitHub</a> <span>Version ${site.version}</span></p>
</nav>
<main id="main" tabindex="-1" data-line="${page.line}">
${backdrop(page.line)}
<article>
${inTutorial ? `<p class="step">Step ${page.step} of ${page.steps}</p>` : ''}
<h1>${escape(page.title)}</h1>
${page.html}
<p class="edit"><a href="${site.repository}/edit/main/${page.file}">Improve this page on GitHub</a></p>
<nav class="sign ${previous ? '' : 'starts'} ${next ? '' : 'ends'}" aria-label="Previous and next page">
${previous ? `<a rel="prev" href="${base}${previous.address}"><span>Previous</span>${escape(previous.title)}</a>` : '<span></span>'}
<b></b>
${next ? `<a rel="next" href="${base}${next.address}"><span>Next</span>${escape(next.title)}</a>` : '<span></span>'}
</nav>
</article>
${contents.length > 1 ? `<aside><nav aria-label="On this page"><h2>On this page</h2><ul>${contents.map(({ id, depth, title }) => `<li class="depth-${depth}"><a href="#${id}">${escape(title)}</a></li>`).join('')}</ul></nav></aside>` : ''}
</main>`;
    return document({
        site, base, address: page.address, className: 'guide', body,
        title: `${page.title} | RapidfyJS`,
        description: `${page.description || page.title}. ${inTutorial ? `Step ${page.step} of the RapidfyJS tutorial.` : 'RapidfyJS, a web framework for Node.js.'}`,
    });
}

const homeBar = (site, base) => `
<header class="home-bar">
    ${logo(base)}
    <nav aria-label="Main"><a href="${base}tutorial/first-route/">Tutorial</a><a href="${base || './'}#guides">Guides</a><a href="${base}changelog/">Changelog</a></nav>
    ${searchButton}
    <div>${githubLink(site)}${motionButton}${themeButton}</div>
</header>`;

/** Every group of guides as a line with its stations. */
const network = (menu, base, first = 0) => `<div class="network">${menu.slice(first).map((group, index) => `
<section data-line="${first + index}">
<h3>${escape(group.title)}</h3>
<ol>${group.pages.map((page) => `<li><a href="${base}${page.address}">${escape(page.title)}</a></li>`).join('')}</ol>
</section>`).join('')}</div>`;

const ROUTE = `app.post('/users', {
  summary: 'Create a user',
  schema: {
    body: {
      name: 'required|string|max:255',
      email: 'required|email',
      role: 'in:admin,member',
    },
  },
}, async (req, res) => {
  const user = await users.insert(req.valid.body);
  res.status(201).json({ data: user });
});`;

/** What the route above gives you. The answers are those of the real framework. */
const RESULTS = [
    {
        name: 'Checks',
        text: 'Wrong data never reaches your code. The client learns everything that is wrong at once.',
        language: 'json',
        code: `{
  "status": "error",
  "code": 400,
  "message": "Validation failed",
  "data": null,
  "metadata": null,
  "errors": {
    "name": ["Name is required."],
    "email": ["Email must be a valid email address."],
    "role": ["Role must be one of: admin, member."]
  }
}`,
    },
    {
        name: 'Docs',
        text: 'A page at /docs where people can try the route, and an OpenAPI 3.1 document.',
        image: 'assets/docs-page.png',
        alt: 'The documentation page of the route: its fields name, email and role with their rules, and a console to send a request',
    },
    {
        name: 'Types',
        text: 'TypeScript reads the rules, so you do not write the types a second time.',
        language: 'typescript',
        code: `req.valid.body;
// {
//   name: string;
//   email: string;
//   role?: 'admin' | 'member';
// }

req.valid.body.nmae;
// Error: Property 'nmae' does not exist`,
    },
    {
        name: 'Client',
        text: 'Web pages call the API with functions that know every path and field.',
        language: 'javascript',
        code: `import { createClient } from './api.js';

const api = createClient();

const { data } = await api.post('/users', {
  body: {
    name: 'Kimmy',
    email: 'kimmy@example.com',
  },
});`,
    },
];

function home({ site, menu, code }) {
    const count = menu[0].pages.length;
    const body = `${homeBar(site, '')}
<main id="main" tabindex="-1">
<div class="stage">
${backdrop()}
<section class="hero">
    <h1>Describe a route once</h1>
    <p>RapidfyJS is a web framework for Node.js. From one description of a route, it checks the requests, writes the documentation, and gives you the types and a client.</p>
    <div class="start" id="quick-start">
        ${code('npx rapidfy-js new my-app', 'bash')}
        <a class="button" href="tutorial/first-route/">Start the tutorial</a>
    </div>
    <p>Then <code>cd my-app</code>, <code>npm install</code> and <code>npm run dev</code>. You need Node.js 20 or newer, and no database.</p>
</section>
</div>
<section class="route" aria-label="What one route gives you">
    <div class="from">${code(ROUTE, 'javascript', { title: 'One route' })}</div>
    <div class="to">
        ${RESULTS.map((result, index) => `<input type="radio" name="result" id="result-${index}"${index ? '' : ' checked'}>`).join('')}
        <div class="stations">${RESULTS.map(({ name }, index) => `<label for="result-${index}">${name}</label>`).join('')}</div>
        ${RESULTS.map((result) => `<div class="result"><p>${result.text}</p>${result.image ? `<img src="${result.image}" alt="${result.alt}">` : code(result.code, result.language)}</div>`).join('\n')}
    </div>
</section>
<section class="learn">
    <h2>Learn it in ${count} steps</h2>
    <p>${escape(menu[0].intro)} You can stop after any step, and every command in it is tested.</p>
    <ol class="steps" data-line="0">${menu[0].pages.map((page) => `<li><a href="${page.address}"><b>${escape(page.title)}</b><span>${escape(page.description)}</span></a></li>`).join('')}</ol>
</section>
<section class="guides" id="guides">
    <h2>All guides</h2>
    ${network(menu, '', 1)}
</section>
<section class="speed">
    <h2>3 to 4 times as fast as Express for small requests</h2>
    <p>Where most of the time goes into the data itself, the difference is small. Measured with version 2.6.0 on one CPU core. <a href="speed/">How it was measured, and how to repeat it</a></p>
    <div class="picture" tabindex="0"><img class="chart in-light" src="assets/express-speed-light.svg" alt="Requests per second of RapidfyJS and Express 5.3. The speed page has the numbers as a table" loading="lazy"><img class="chart in-dark" src="assets/express-speed-dark.svg" alt="Requests per second of RapidfyJS and Express 5.3. The speed page has the numbers as a table" loading="lazy"></div>
</section>
</main>
<footer>
    <p>RapidfyJS ${site.version}, MIT license</p>
    <nav aria-label="More"><a href="${site.repository}">GitHub</a><a href="https://www.npmjs.com/package/rapidfy-js">npm</a><a href="${site.repository}/issues/new/choose">Ask or report</a><a href="${site.repository}/blob/main/CONTRIBUTING.md">Contribute</a></nav>
</footer>`;
    return document({
        site, base: '', address: '', className: 'home', body,
        title: 'RapidfyJS, a web framework for Node.js',
        description: 'Describe a route once. RapidfyJS checks its requests, documents it, and gives you the types. Tutorial, guides and search.',
    });
}

/** GitHub shows it at any address, so its links begin at the root of the host. */
function notFound({ site, menu }) {
    const base = new URL(site.url).pathname;
    const body = `${homeBar(site, base)}
<main id="main" tabindex="-1">
<div class="stage">${backdrop()}<section class="hero"><h1>No page at this address</h1><p>Search for what you need with the / key, or choose a guide.</p></section></div>
<section class="guides">${network(menu, base)}</section>
</main>`;
    return document({ site, base, className: 'home', body, title: 'Page not found | RapidfyJS', description: 'This page does not exist.' });
}

const sitemap = ({ site, pages }) => `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${['', ...pages.map((page) => page.address)].map((address) => `<url><loc>${site.url}${address}</loc></url>`).join('\n')}
</urlset>
`;

module.exports = { guide, home, notFound, sitemap };
