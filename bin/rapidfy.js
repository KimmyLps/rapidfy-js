#!/usr/bin/env node
'use strict';

const { randomBytes } = require('crypto');
const fs = require('fs');
const path = require('path');
const { version } = require('../package.json');
const { addModule, UsageError } = require('../src/cli/add-module');
const { FIELD_TYPES } = require('../src/cli/module-names');
const { writeClient } = require('../src/client');

const HELP = `RapidfyJS ${version}

Create a project with login, PostgreSQL, tests and Docker:
  npx rapidfy-js new <folder>

Or a small one, without a database:
  npx rapidfy-js new <folder> --minimal

Add a module to a project with a database: routes, rules, a table and tests:
  npx rapidfy-js add orders title:string price:integer note:text:optional
  Types: ${FIELD_TYPES.join(', ')}

Write a typed client for web pages, from a running API or a saved document:
  npx rapidfy-js client http://localhost:3000/openapi.json public/api.js

Other commands:
  rapidfy-js --version
  rapidfy-js --help`;

function fail(message) {
    console.error(message);
    process.exitCode = 1;
}

/** npm package names are lower case and allow few characters. */
const toPackageName = (folder) => path.basename(folder).toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[._-]+|-+$/g, '') || 'my-app';

function createProject(args) {
    const unknown = args.find((arg) => arg.startsWith('-') && arg !== '--minimal');
    if (unknown) return fail(`Unknown option '${unknown}'.\n\n${HELP}`);
    const minimal = args.includes('--minimal');
    const folder = args.find((arg) => !arg.startsWith('-'));
    if (!folder) return fail('Name the folder for the project, e.g. npx rapidfy-js new my-app');
    const target = path.resolve(folder);
    if (fs.existsSync(target) && (!fs.statSync(target).isDirectory() || fs.readdirSync(target).length > 0)) {
        return fail(`${target} already exists and is not empty. Choose another name.`);
    }

    fs.cpSync(path.join(__dirname, '../templates', minimal ? 'basic' : 'app'), target, { recursive: true });
    // npm leaves .gitignore files out of packages, so the template carries it under another name.
    fs.renameSync(path.join(target, 'gitignore'), path.join(target, '.gitignore'));
    const name = toPackageName(target);
    for (const entry of fs.readdirSync(target, { recursive: true, withFileTypes: true })) {
        if (!entry.isFile()) continue;
        const location = path.join(entry.parentPath || entry.path, entry.name);
        const content = fs.readFileSync(location, 'utf8');
        const filled = content.replaceAll('{{name}}', name).replaceAll('{{version}}', version);
        if (filled !== content) fs.writeFileSync(location, filled);
    }
    if (!minimal) {
        const settings = fs.readFileSync(path.join(target, '.env.example'), 'utf8')
            .replace(/^(JWT_SECRET|TWO_FACTOR_SECRET|WEBHOOK_SECRET|POSTGRES_PASSWORD)=$/gm, (line) => line + randomBytes(32).toString('hex'));
        fs.writeFileSync(path.join(target, '.env'), settings, { mode: 0o600 });
    }

    const shown = path.relative(process.cwd(), target) || '.';
    console.log(`Created ${name}. Start it with:

  cd ${/\s/.test(shown) ? `"${shown}"` : shown}
  npm install
  npm run dev`);
    return undefined;
}

function createModule([name, ...fields]) {
    const option = [name, ...fields].find((arg) => arg?.startsWith('-'));
    if (option) return fail(`Unknown option '${option}'.\n\n${HELP}`);
    if (!name) return fail('Name the module and its fields, e.g. npx rapidfy-js add orders title:string price:integer');
    let result;
    try {
        result = addModule(process.cwd(), name, fields);
    } catch (err) {
        if (!(err instanceof UsageError)) throw err;
        return fail(err.message);
    }
    const { created, byHand } = result;
    console.log(`Added ${result.name}:

${created.map((file) => `  ${file}`).join('\n')}

${byHand ? `Could not find the place for it in src/app.js. Add these lines there:\n\n${byHand.map((line) => `  ${line}`).join('\n')}` : 'Its routes are in src/app.js.'}

The server creates the table when it starts the next time. Test it with npm test.`);
    return undefined;
}

async function readSpec(source) {
    if (!/^https?:\/\//i.test(source)) return JSON.parse(fs.readFileSync(source, 'utf8'));
    const response = await fetch(source);
    if (!response.ok) throw new Error(`the server answered with status ${response.status}`);
    return response.json();
}

async function createClient(source, file) {
    if (!source || !file) return fail('Name the OpenAPI document and the new file, e.g. npx rapidfy-js client http://localhost:3000/openapi.json public/api.js');
    let spec;
    try {
        spec = await readSpec(source);
    } catch (err) {
        return fail(`Could not read ${source}: ${(err.cause && err.cause.message) || err.message}`);
    }
    try {
        console.log(`Wrote ${writeClient(spec, file).join(' and ')}`);
    } catch (err) {
        return fail(err.message);
    }
    return undefined;
}

const [command, ...args] = process.argv.slice(2);
if (command === 'new') createProject(args);
else if (command === 'add') createModule(args);
else if (command === 'client') createClient(...args);
else if (command === '--version' || command === '-v') console.log(version);
else if (!command || command === '--help' || command === '-h') console.log(HELP);
else fail(`Unknown command '${command}'.\n\n${HELP}`);
