'use strict';

const fs = require('fs');
const path = require('path');
const YAML = require('yaml');

const TOP_LEVEL = new Set(['openapi', 'info', 'servers', 'paths', 'components', 'security', 'tags', 'webhooks', 'externalDocs']);

/** Files that match a pattern with "*", "**" and "?". */
function findFiles(pattern) {
    const absolute = path.resolve(pattern).split(path.sep).join('/');
    if (!/[*?]/.test(absolute)) return fs.existsSync(absolute) ? [absolute] : [];

    const root = absolute.slice(0, absolute.slice(0, absolute.search(/[*?]/)).lastIndexOf('/')) || '/';
    const source = absolute
        .replace(/[.+^${}()|[\]\\]/g, '\\$&')
        .replace(/\*\*\/|\*\*|\*|\?/g, (token) => ({ '**/': '(?:.*/)?', '**': '.*', '*': '[^/]*', '?': '[^/]' }[token]));
    const matcher = new RegExp(`^${source}$`);

    const files = [];
    const visit = (folder) => {
        let entries;
        try {
            entries = fs.readdirSync(folder, { withFileTypes: true });
        } catch {
            return;
        }
        for (const entry of entries) {
            if (entry.name === 'node_modules' || entry.name === '.git') continue;
            const file = path.posix.join(folder, entry.name);
            if (entry.isDirectory()) visit(file);
            else if (matcher.test(file)) files.push(file);
        }
    };
    visit(root);
    return files.sort();
}

/** The YAML inside `@openapi` or `@swagger` tags of JSDoc comments. */
function extractComments(content) {
    const blocks = [];
    for (const [, comment] of content.matchAll(/\/\*\*([\s\S]*?)\*\//g)) {
        const text = comment.split(/\r?\n/).map((line) => line.replace(/^\s*\* ?/, '')).join('\n');
        for (const [, yaml] of text.matchAll(/(?:^|\n)\s*@(?:openapi|swagger)\b[^\n]*\n([\s\S]*?)(?=\n\s*@\w|$)/g)) blocks.push(yaml);
    }
    return blocks;
}

/**
 * Reads partial OpenAPI documents from source comments and YAML files.
 * @param {string[]} patterns - e.g. ['./routes/**\/*.js', './openapi/*.yaml']
 */
function readAnnotations(patterns) {
    const fragments = [];
    for (const file of patterns.flatMap(findFiles)) {
        const content = fs.readFileSync(file, 'utf8');
        const blocks = /\.ya?ml$/i.test(file) ? [content] : extractComments(content);
        for (const block of blocks) {
            let parsed;
            try {
                parsed = YAML.parse(block);
            } catch (err) {
                throw new Error(`Invalid OpenAPI annotation in ${file}: ${err.message}`, { cause: err });
            }
            if (!parsed || typeof parsed !== 'object') continue;
            // Comments may start directly with a path: "/users: get: ..."
            const fragment = { paths: {} };
            for (const [key, value] of Object.entries(parsed)) {
                if (key.startsWith('/')) fragment.paths[key] = value;
                else if (key === 'paths') Object.assign(fragment.paths, value);
                else if (TOP_LEVEL.has(key) || key.startsWith('x-')) fragment[key] = value;
                else throw new Error(`Unknown key '${key}' in an OpenAPI annotation in ${file}`);
            }
            fragments.push(fragment);
        }
    }
    return fragments;
}

module.exports = { readAnnotations, findFiles };
