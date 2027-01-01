'use strict';

const fs = require('fs');
const path = require('path');
const { Marked } = require('marked');
const { changedLines } = require('./changed-lines');

const escape = (text) => String(text).replace(/[&<>"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char]);
/** The text between the tags. It is not safe as HTML: the pages escape it, and the search sets it as textContent. */
const plain = (html) => html.split(/<[^>]*>/).join('').replace(/&(amp|lt|gt|quot|#39);/g, (_, name) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" })[name]);
/** The same ids as on GitHub, so that links to headings work in both places. */
const slug = (text) => text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, '').replace(/ /g, '-');

const LANGUAGES = ['javascript', 'typescript', 'bash', 'json', 'nginx', 'html', 'css'];

async function createPageRenderer({ root, site, pages }) {
    const { createHighlighter, createCssVariablesTheme } = await import('shiki');
    const theme = createCssVariablesTheme({ name: 'site', variablePrefix: '--code-' });
    // Names of variables stay plain, so that colour is left for what matters: words of the language, calls and values.
    theme.tokenColors.push({ scope: ['variable', 'variable.other.constant', 'variable.other.object', 'variable.other.property', 'support.variable'], settings: { foreground: 'var(--code-foreground)' } });
    const highlighter = await createHighlighter({ langs: LANGUAGES, themes: [theme] });

    const byFile = new Map(pages.map((page) => [page.file, page]));
    const anchors = new Map(); // Page file: ids of its headings
    const links = [];
    const images = new Set();
    const tutorialFiles = new Map(); // What a file of the tutorial looked like one step earlier

    /** options: title, and edit for a block that is only a part of a file */
    function code(text, language = '', options = {}) {
        const source = text.replace(/\n$/, '');
        const marked = options.tutorial && options.title && !options.edit ? changedLines(tutorialFiles.get(options.title), source) : new Set();
        if (options.tutorial && options.title && !options.edit) tutorialFiles.set(options.title, source);
        const html = highlighter.codeToHtml(source, {
            lang: LANGUAGES.includes(language) ? language : 'text',
            theme: 'site',
            transformers: [{
                pre(node) { node.properties = { tabindex: '0' }; },
                line(node, number) { node.properties.class = marked.has(number - 1) ? 'line new' : 'line'; },
            }],
        });
        const caption = options.title ? `<figcaption>${escape(options.title)}${marked.size ? '<span>New lines are marked</span>' : ''}</figcaption>` : '';
        return `<figure class="code">${caption}${html}</figure>\n`;
    }

    function resolve(page, href) {
        if (/^[a-z]+:/i.test(href)) return href;
        const [target, fragment] = href.split('#');
        const file = target ? path.posix.join(path.posix.dirname(page.file), target) : page.file;
        const hash = fragment ? `#${fragment}` : '';
        const home = '../'.repeat(page.address.split('/').length - 1);
        if (file === 'docs/README.md') return `${home}#guides`;
        if (file === 'README.md') return `${home}${hash}`;
        const other = byFile.get(file);
        if (other) {
            links.push({ from: page.file, file, fragment });
            return target ? `${home}${other.address}${hash}` : hash;
        }
        if (!fs.existsSync(path.join(root, file))) throw new Error(`${page.file} links to ${href}, which does not exist`);
        if (/\.(png|svg)$/.test(file)) {
            images.add(file);
            return `${home}assets/${path.basename(file)}`;
        }
        return `${site.repository}/blob/main/${file}${hash}`;
    }

    /** Returns { html, headings, sections }. Sections are the texts for the search. */
    function render(page, markdown) {
        const ids = new Map();
        const headings = [];
        const sections = [{ id: '', title: '', text: '' }];
        anchors.set(page.file, new Set());

        const text = markdown
            .replace(/^# .+\n/, '')
            .replace(/\n---\n\n\[All guides\]\(README\.md\)\s*$/, '\n') // The website has a menu
            .replace(/\n---\n\nNext: .+\n/, '\n');

        const marked = new Marked({ gfm: true });
        marked.use({
            renderer: {
                heading({ tokens, depth }) {
                    const html = this.parser.parseInline(tokens);
                    const base = slug(plain(html));
                    const count = ids.get(base) || 0;
                    ids.set(base, count + 1);
                    const id = count ? `${base}-${count}` : base;
                    anchors.get(page.file).add(id);
                    headings.push({ id, depth, html, title: plain(html) });
                    return `<h${depth} id="${id}"><a href="#${id}">${html}</a></h${depth}>\n`;
                },
                link({ href, tokens }) {
                    return `<a href="${escape(resolve(page, href))}">${this.parser.parseInline(tokens)}</a>`;
                },
                image({ href, text: alt }) {
                    return `<span class="picture" tabindex="0"><img class="chart" src="${escape(resolve(page, href))}" alt="${escape(alt)}" loading="lazy"></span>`;
                },
                html({ text: html }) {
                    const picture = html.match(/<picture>\s*<source [^>]*srcset="(.+?)">\s*<img src="(.+?)" alt="(.+?)"/);
                    if (!picture) return html;
                    const [, dark, light, alt] = picture;
                    return `<div class="picture" tabindex="0"><img class="chart in-light" src="${resolve(page, light)}" alt="${alt}" loading="lazy"><img class="chart in-dark" src="${resolve(page, dark)}" alt="${alt}" loading="lazy"></div>\n`;
                },
                code({ text: source, lang = '' }) {
                    const [language] = lang.split(' ');
                    const options = Object.fromEntries([...lang.matchAll(/(\w+)=(?:"([^"]*)"|(\S+))/g)].map(([, name, quoted, bare]) => [name, quoted ?? bare]));
                    return code(source, language, { ...options, tutorial: page.address.startsWith('tutorial/') });
                },
                table({ header, rows, align }) {
                    const cell = (tag, { tokens }, index) => `<${tag}${align[index] ? ` class="${align[index]}"` : ''}>${this.parser.parseInline(tokens)}</${tag}>`;
                    const head = header.some(({ text: title }) => title.trim()) ? `<thead><tr>${header.map((entry, index) => cell('th', entry, index)).join('')}</tr></thead>` : '';
                    const body = rows.map((row) => `<tr>${row.map((entry, index) => cell('td', entry, index)).join('')}</tr>`).join('\n');
                    return `<div class="table" tabindex="0"><table>${head}<tbody>${body}</tbody></table></div>\n`;
                },
            },
        });
        const html = marked.parse(text);

        // One entry per heading: everything up to the next one.
        for (const part of html.split(/(?=<h[1-6] id=")/)) {
            const heading = part.match(/^<h\d id="(.*?)">(.*?)<\/h\d>/);
            const content = plain(part.slice(heading ? heading[0].length : 0).replace(/<figcaption>.*?<\/figcaption>/g, ' ').replace(/<\/(td|th|li|p|pre)>/g, ' ')).replace(/\s+/g, ' ').trim();
            if (heading) sections.push({ id: heading[1], title: plain(heading[2]), text: content });
            else sections[0].text = content;
        }
        return { html, headings, sections };
    }

    function checkLinks() {
        for (const { from, file, fragment } of links) {
            if (fragment && !anchors.get(file).has(fragment)) throw new Error(`${from} links to ${file}#${fragment}, but there is no such heading`);
        }
    }

    return { render, checkLinks, code, images };
}

module.exports = { createPageRenderer, escape };
