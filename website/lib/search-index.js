'use strict';

/** What assets/app.js searches: one entry for each heading of a page. */
function searchEntries(page) {
    return page.sections.filter(({ id, text }) => id || text).map(({ id, title, text }) => ({
        page: page.title,
        line: page.line,
        url: page.address + (id && `#${id}`),
        title,
        text: id ? text : `${page.description}. ${text}`.replace(/^\. /, ''),
    }));
}

module.exports = { searchEntries };
