'use strict';

const fs = require('fs');
const path = require('path');
const { readField, readModuleName } = require('./module-names');
const { migration, routes, store, tests } = require('./module-files');

/** A mistake that the person at the command line can correct. */
class UsageError extends Error {}

/** The last line that matches, with the place where it ends. */
function lastMatch(source, pattern) {
    const match = [...source.matchAll(pattern)].at(-1);
    return match && { indent: match[1], end: match.index + match[0].length };
}

/**
 * Adds the import and the line of a module to src/app.js.
 * Returns undefined if the file no longer looks like the one of a new project.
 */
function addToApp(source, importLine, useLine) {
    const use = lastMatch(source, /^([ \t]*)app\.use\(['"]\/api['"], \w+Routes\(.*\)\);?[ \t]*$/gm);
    const imported = lastMatch(source, /^()const \{.*\} = require\(['"]\.\/modules\/.*\);?[ \t]*$/gm);
    if (!use || !imported || imported.end > use.end) return undefined;
    const newline = source.includes('\r\n') ? '\r\n' : '\n';
    return source.slice(0, imported.end) + newline + importLine
        + source.slice(imported.end, use.end) + newline + use.indent + useLine
        + source.slice(use.end);
}

/** The names of the tables that a migration creates. */
const tablesIn = (sql) => [...sql.matchAll(/\bcreate\s+table\s+(?:if\s+not\s+exists\s+)?(?:"?public"?\.)?"?(\w+)/gi)].map((match) => match[1].toLowerCase());

/** The number after the highest one, such as '003'. */
function nextNumber(migrations) {
    const numbers = migrations.map((file) => /^\d+/.exec(file)?.[0]).filter(Boolean);
    const highest = Math.max(0, ...numbers.map(Number));
    return String(highest + 1).padStart(Math.max(3, ...numbers.map((number) => number.length)), '0');
}

/**
 * Creates a module in a project from "rapidfy-js new". It changes nothing if something is wrong.
 * @param {string} project - The folder of the project.
 * @param {string} name - Such as 'orders' or 'order-items'.
 * @param {string[]} definitions - The fields, such as 'title:string' or 'note:text:optional'.
 * @returns {{ name: string, created: string[], byHand?: string[] }} byHand has the lines that the user has to add to src/app.js.
 */
function addModule(project, name, definitions) {
    const inProject = (...names) => path.join(project, ...names);
    if (!['src/app.js', 'src/modules', 'migrations'].every((part) => fs.existsSync(inProject(part)))) {
        throw new UsageError('This folder has no src/app.js, src/modules and migrations. Go to the folder of a project from "npx rapidfy-js new" first. Projects with --minimal have no modules.');
    }

    const module = readModuleName(name);
    if (module.error) throw new UsageError(module.error);
    const fields = (definitions.length > 0 ? definitions : ['name:string']).map(readField);
    const wrong = fields.find((field) => field.error);
    if (wrong) throw new UsageError(wrong.error);
    const twice = fields.find((field, i) => fields.findIndex((other) => other.column === field.column) < i);
    if (twice) throw new UsageError(`The field '${twice.name}' is there twice.`);

    const migrations = fs.readdirSync(inProject('migrations')).filter((file) => file.endsWith('.sql'));
    const owner = migrations.find((file) => tablesIn(fs.readFileSync(inProject('migrations', file), 'utf8')).includes(module.table));
    if (owner || module.table === 'migrations') {
        throw new UsageError(`The database already has a table ${module.table}${owner ? `, from migrations/${owner}` : ''}. Choose another name.`);
    }

    const app = fs.readFileSync(inProject('src/app.js'), 'utf8');
    if (app.match(/\w+/g)?.includes(module.factory)) {
        throw new UsageError(`src/app.js already has ${module.factory}. Choose another name.`);
    }

    const files = {
        [`migrations/${nextNumber(migrations)}_${module.table}.sql`]: migration(module, fields),
        [`src/modules/${module.slug}/${module.slug}.store.js`]: store(module, fields),
        [`src/modules/${module.slug}/${module.slug}.routes.js`]: routes(module, fields),
        [`tests/${module.slug}.test.js`]: tests(module, fields),
    };
    const created = Object.keys(files);
    const existing = created.find((file) => fs.existsSync(inProject(file)));
    if (existing) throw new UsageError(`${existing} already exists. Choose another name.`);

    for (const file of created) {
        fs.mkdirSync(path.dirname(inProject(file)), { recursive: true });
        fs.writeFileSync(inProject(file), files[file], { flag: 'wx' });
    }
    // The last one, because "npm run dev" restarts when it changes, and then needs the others.
    const lines = [
        `const { ${module.factory} } = require('./modules/${module.slug}/${module.slug}.routes');`,
        `app.use('/api', ${module.factory}({ auth }));`,
    ];
    const changed = addToApp(app, ...lines);
    if (changed === undefined) return { name: module.slug, created, byHand: lines };
    fs.writeFileSync(inProject('src/app.js'), changed);
    return { name: module.slug, created };
}

module.exports = { addModule, UsageError };
