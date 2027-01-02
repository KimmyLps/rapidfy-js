'use strict';

/*
 * Builds the documentation website into website/dist.
 *
 *     npm run build    once, as for GitHub Pages
 *     npm run dev      and again after every change, at http://localhost:4000/rapidfy-js/
 *
 * The pages are the guides in docs, so there is nothing to keep in step: docs/README.md is the menu.
 * A link to a page, heading or file that does not exist stops the build.
 */
const fs = require('fs');
const path = require('path');
const { createPageRenderer } = require('./lib/markdown');
const { searchEntries } = require('./lib/search-index');
const templates = require('./lib/templates');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(__dirname, 'dist');
const SITE = {
    url: 'https://kimmylps.github.io/rapidfy-js/',
    repository: 'https://github.com/KimmyLps/rapidfy-js',
    googleVerification: '8w5Exqc_SE0h76EvRWjL1QkFeE44x2WAn2PwseYmK3s', // Public. Google Search Console looks for it on the start page.
    version: JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version,
};
/** Pages that are not in docs, and where they go. */
const OTHER_PAGES = { 'benchmark/README.md': 'speed/', 'CHANGELOG.md': 'changelog/' };

const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');

function addressOf(file) {
    if (OTHER_PAGES[file]) return OTHER_PAGES[file];
    return file.replace(/^docs\/(tutorial\/)?(.+)\.md$/, (_, tutorial, name) => `${tutorial || 'guides/'}${name}/`);
}

/** The groups of docs/README.md: [{ title, intro, pages: [{ file, address, title, description }] }] */
function readMenu() {
    const groups = [];
    for (const section of read('docs/README.md').split(/^## /m).slice(1)) {
        const [title, ...lines] = section.split('\n');
        const pages = lines.map((line) => line.match(/^\* \[(.+?)\]\((.+?)\)(?:: (.+))?$/)).filter(Boolean).map(([, name, link, description = '']) => {
            const file = path.posix.join('docs', link);
            return { file, address: addressOf(file), title: name, description: description && `${description[0].toUpperCase()}${description.slice(1)}` };
        });
        const intro = lines.find((line) => /^[A-Z]/.test(line) && !line.startsWith('Upgrading')) || '';
        groups.push({ title, intro, pages });
    }
    groups.at(-1).pages.push({ file: 'CHANGELOG.md', address: addressOf('CHANGELOG.md'), title: 'Changelog', description: 'What is new in each version, and upgrading from 1.x' });

    const listed = new Set(groups.flatMap((group) => group.pages.map((page) => page.file)));
    for (const file of fs.readdirSync(path.join(ROOT, 'docs'), { recursive: true }).map((name) => `docs/${name.replaceAll('\\', '/')}`)) {
        if (file.endsWith('.md') && file !== 'docs/README.md' && !listed.has(file)) throw new Error(`${file} is not in the list of docs/README.md`);
    }
    return groups;
}

function write(file, content) {
    const target = path.join(OUT, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
}

const copy = (from, to) => write(to, fs.readFileSync(path.join(ROOT, from)));

async function build() {
    const menu = readMenu();
    const pages = menu.flatMap((group, line) => group.pages.map((page, index) => ({ ...page, line, group: group.title, step: index + 1, steps: group.pages.length })));
    const renderer = await createPageRenderer({ root: ROOT, site: SITE, pages });
    for (const page of pages) Object.assign(page, renderer.render(page, read(page.file)));
    renderer.checkLinks();

    fs.rmSync(OUT, { recursive: true, force: true });
    pages.forEach((page, index) => {
        write(`${page.address}index.html`, templates.guide({ site: SITE, menu, page, previous: pages[index - 1], next: pages[index + 1] }));
    });
    write('index.html', templates.home({ site: SITE, menu, code: renderer.code }));
    write('404.html', templates.notFound({ site: SITE, menu }));
    write('search.json', JSON.stringify(pages.flatMap(searchEntries)));
    write('sitemap.xml', templates.sitemap({ site: SITE, pages }));

    for (const name of ['style.css', 'app.js', 'network.js']) copy(`website/assets/${name}`, `assets/${name}`);
    copy('website/assets/docs-page.png', 'assets/docs-page.png');
    for (const name of ['jetbrains-mono.woff2', 'anuphan-thai.woff2', 'icon.svg', 'LICENSE-jetbrains-mono.txt', 'LICENSE-anuphan.txt']) copy(`src/docs/ui/${name}`, `assets/${name}`);
    for (const name of ['logo-light.svg', 'logo-dark.svg', 'social-preview.png', 'express-speed-light.svg', 'express-speed-dark.svg']) copy(`docs/images/${name}`, `assets/${name}`);
    for (const file of renderer.images) copy(file, `assets/${path.basename(file)}`);
    return pages.length + 1;
}

/** A server for writing: builds again when a file changes. */
function serve() {
    const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.xml': 'application/xml', '.txt': 'text/plain' };
    const base = new URL(SITE.url).pathname;
    require('http').createServer((req, res) => {
        const address = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
        const wanted = path.join(OUT, address.startsWith(base) ? address.slice(base.length) : '404.html');
        let file = [wanted, path.join(wanted, 'index.html')].find((name) => name.startsWith(OUT) && fs.statSync(name, { throwIfNoEntry: false })?.isFile());
        res.statusCode = file ? 200 : 404;
        file ||= path.join(OUT, '404.html');
        res.setHeader('Content-Type', `${types[path.extname(file)]}; charset=utf-8`);
        res.end(fs.readFileSync(file));
    }).listen(4000, 'localhost', () => console.log(`http://localhost:4000${base}`));

    let waiting;
    const again = () => {
        clearTimeout(waiting);
        waiting = setTimeout(() => build().catch((err) => console.error(err.message)), 100);
    };
    for (const folder of ['docs', 'website/assets']) fs.watch(path.join(ROOT, folder), { recursive: true }, again);
}

build().then((count) => {
    console.log(`Built ${count} pages in website/dist`);
    if (process.argv.includes('--serve')) serve();
}).catch((err) => {
    console.error(err.message);
    process.exit(1);
});
