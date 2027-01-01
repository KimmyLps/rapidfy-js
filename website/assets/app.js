'use strict';

/* Theme, menu on small screens, copy buttons and search. Without JavaScript, the pages can still be read. */
{
    const base = document.currentScript.dataset.base;
    const root = document.documentElement;
    const $ = (selector, from = document) => from.querySelector(selector);

    // ---------------------------------------------------------------- Theme
    const themeButton = $('.theme');
    const showTheme = () => themeButton.setAttribute('aria-pressed', root.dataset.theme === 'dark');
    themeButton.addEventListener('click', () => {
        root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
        try { localStorage.setItem('theme', root.dataset.theme); } catch { /* Private window */ }
        showTheme();
    });
    showTheme();

    // ---------------------------------------------------------------- Menu
    const menuButton = $('.menu');
    const showMenu = (open) => {
        document.body.classList.toggle('menu-open', open);
        menuButton?.setAttribute('aria-expanded', open);
    };
    menuButton?.addEventListener('click', () => showMenu(!document.body.classList.contains('menu-open')));
    document.addEventListener('keydown', (event) => { if (event.key === 'Escape') showMenu(false); });
    $('.map [aria-current]')?.scrollIntoView({ block: 'center' });

    // ---------------------------------------------------------------- Copy
    for (const figure of document.querySelectorAll('figure.code')) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'copy';
        button.textContent = 'Copy';
        button.addEventListener('click', async () => {
            try {
                await navigator.clipboard.writeText($('code', figure).textContent);
                button.textContent = 'Copied';
            } catch {
                getSelection().selectAllChildren($('code', figure));
                button.textContent = 'Press Ctrl+C';
            }
            setTimeout(() => { button.textContent = 'Copy'; }, 2000);
        });
        figure.append(button);
    }

    // ---------------------------------------------------------------- On this page
    const contents = new Map([...document.querySelectorAll('aside a')].map((link) => [link.hash.slice(1), link]));
    if (contents.size) {
        const headings = [...contents.keys()].map((id) => document.getElementById(decodeURIComponent(id)));
        const mark = () => {
            const atEnd = innerHeight + scrollY >= document.body.scrollHeight - 2;
            const passed = headings.filter((heading) => heading.getBoundingClientRect().top < 140);
            const current = atEnd && scrollY > 0 ? headings.at(-1) : passed.at(-1);
            for (const [id, link] of contents) link.toggleAttribute('aria-current', id === current?.id);
        };
        addEventListener('scroll', mark, { passive: true });
        mark();
    }

    // ---------------------------------------------------------------- Search
    const dialog = $('#search');
    const input = $('input', dialog);
    const list = $('#results');
    const status = $('.status', dialog);
    let entries;
    let words; // Every word of the documentation, to suggest one for a typing mistake
    let chosen = -1;

    const wordsOf = (text) => text.toLowerCase().match(/[\p{L}\p{M}\p{N}_]+/gu) || [];

    async function load() {
        if (entries) return;
        const response = await fetch(`${base}search.json`);
        if (!response.ok) throw new Error(`Status ${response.status}`);
        const loaded = await response.json();
        words = new Set();
        for (const entry of loaded) {
            entry.parts = { title: entry.title.toLowerCase(), page: entry.page.toLowerCase(), text: entry.text.toLowerCase() };
            entry.parts.joined = entry.parts.text.replace(/[^\p{L}\p{M}\p{N}]/gu, '');
            for (const word of wordsOf(`${entry.page} ${entry.title} ${entry.text}`)) words.add(word);
        }
        entries = loaded;
    }

    /** At the start of a word counts more than inside of one, as in "store" and "redisStore". */
    function scoreOf(text, term, whole, start, inside) {
        let best = 0;
        for (let at = text.indexOf(term); at >= 0; at = text.indexOf(term, at + 1)) {
            const starts = at === 0 || !/[\p{L}\p{N}_]/u.test(text[at - 1]);
            const ends = !/[\p{L}\p{N}_]/u.test(text[at + term.length] || ' ');
            best = Math.max(best, starts && ends ? whole : starts ? start : inside);
            if (best === whole) break;
        }
        return best;
    }

    /** Every term has to be somewhere in the entry. */
    function find(terms) {
        const found = [];
        for (const entry of entries) {
            let score = 0;
            for (const term of terms) {
                const points = scoreOf(entry.parts.title, term, 40, 25, 8) + scoreOf(entry.parts.page, term, ...(entry.title ? [15, 9, 3] : [30, 18, 6])) + scoreOf(entry.parts.text, term, 8, 5, 2);
                if (!points) { score = 0; break; }
                score += points;
            }
            if (!score) continue;
            const phrase = terms.join(' ');
            if (entry.parts.title === phrase || (!entry.title && entry.parts.page === phrase)) score += 60;
            if (terms.length > 1) { // "rate limit" also means rateLimit()
                const times = entry.parts.joined.split(terms.join('')).length - 1;
                if (times) score += 30 + 3 * Math.min(times, 8);
            }
            if (!entry.title) score += 6; // The page itself before its parts
            if (entry.url.startsWith('changelog/')) score /= 4;
            found.push({ entry, score });
        }
        return found.sort((a, b) => b.score - a.score).slice(0, 12).map(({ entry }) => entry);
    }

    /** Number of letters to change, add, leave out or swap to get from one word to the other. */
    function distance(a, b) {
        const rows = [Array.from({ length: b.length + 1 }, (_, j) => j)];
        for (let i = 1; i <= a.length; i++) {
            rows[i] = [i];
            for (let j = 1; j <= b.length; j++) {
                rows[i][j] = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, rows[i - 1][j - 1] + (a[i - 1] !== b[j - 1]));
                if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) rows[i][j] = Math.min(rows[i][j], rows[i - 2][j - 2] + 1);
            }
        }
        return rows[a.length][b.length];
    }

    function correct(term) {
        if (term.length < 4 || [...words].some((word) => word.includes(term))) return term;
        let best = term;
        let least = term.length > 7 ? 3 : 2;
        for (const word of words) {
            if (Math.abs(word.length - term.length) >= least) continue;
            const changes = distance(term, word);
            if (changes < least) { least = changes; best = word; }
        }
        return best;
    }

    /** Text with its terms in <mark>. */
    function highlight(text, terms) {
        const fragment = document.createDocumentFragment();
        const lower = text.toLowerCase();
        for (let at = 0; at < text.length;) {
            const [next, term] = terms.map((entry) => [lower.indexOf(entry, at), entry]).filter(([index]) => index >= 0).sort((a, b) => a[0] - b[0] || b[1].length - a[1].length)[0] || [text.length, ''];
            fragment.append(text.slice(at, next));
            if (!term) break;
            const mark = document.createElement('mark');
            mark.textContent = text.slice(next, next + term.length);
            fragment.append(mark);
            at = next + term.length;
        }
        return fragment;
    }

    function excerpt({ text, parts }, terms) {
        const at = Math.min(...terms.map((term) => parts.text.indexOf(term)).filter((index) => index >= 0), Infinity);
        if (at === Infinity || at < 60) return text.slice(0, 150);
        const start = text.lastIndexOf(' ', at - 40) + 1;
        return `… ${text.slice(start, start + 150)}`;
    }

    function choose(index) {
        const options = [...list.children];
        chosen = options.length ? (index + options.length) % options.length : -1;
        options.forEach((option, position) => option.setAttribute('aria-selected', position === chosen));
        options[chosen]?.scrollIntoView({ block: 'nearest' });
        if (chosen < 0) input.removeAttribute('aria-activedescendant');
        else input.setAttribute('aria-activedescendant', options[chosen].id);
    }

    function show(results, terms) {
        list.replaceChildren(...results.map((entry, index) => {
            const link = document.createElement('a');
            link.id = `result-option-${index}`;
            link.href = base + entry.url;
            link.setAttribute('role', 'option');
            link.tabIndex = -1;
            link.dataset.line = entry.line;
            const title = document.createElement('b');
            title.append(highlight(entry.title || entry.page, terms));
            const where = document.createElement('small');
            where.textContent = entry.title ? entry.page : '';
            const text = document.createElement('p');
            text.append(highlight(excerpt(entry, terms), terms));
            link.append(title, where, text);
            return link;
        }));
        input.setAttribute('aria-expanded', results.length > 0);
        choose(0);
    }

    async function search() {
        try {
            await load();
        } catch {
            status.textContent = 'The search did not load. Check your connection and type again.';
            return;
        }
        const typed = input.value.trim();
        const terms = [...new Set(wordsOf(typed))];
        let results = terms.length ? find(terms) : [];
        let used = terms;
        if (terms.length && !results.length) {
            used = terms.map(correct);
            results = find(used);
        }
        show(results, used);
        if (!typed) status.textContent = 'Try redis, upload, login or cron.';
        else if (!results.length) status.textContent = `Nothing found for "${typed}". Try fewer or other words.`;
        else if (used !== terms) status.textContent = `Nothing found for "${typed}". Showing "${used.join(' ')}".`;
        else status.textContent = results.length === 1 ? '1 result' : `${results.length === 12 ? 'The best 12' : results.length} results`;
    }

    function openSearch() {
        showMenu(false);
        if (!dialog.open) dialog.showModal();
        input.select();
        search();
    }

    for (const button of document.querySelectorAll('.find, .find-small')) button.addEventListener('click', openSearch);
    $('.close', dialog).addEventListener('click', () => dialog.close());
    dialog.addEventListener('click', (event) => { if (event.target === dialog || event.target.closest('#results a')) dialog.close(); });
    input.addEventListener('input', search);
    $('form', dialog).addEventListener('submit', (event) => {
        event.preventDefault();
        list.children[chosen]?.click();
    });
    input.addEventListener('keydown', (event) => {
        const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
        if (!step) return;
        event.preventDefault();
        choose(chosen + step);
    });
    document.addEventListener('keydown', (event) => {
        const typing = event.target.closest?.('input, textarea, select');
        if ((event.key === '/' && !typing && !event.ctrlKey && !event.metaKey && !event.altKey) || (event.key === 'k' && (event.ctrlKey || event.metaKey))) {
            event.preventDefault();
            openSearch();
        }
    });
}
