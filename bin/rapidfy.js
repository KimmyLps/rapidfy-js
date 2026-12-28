#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const { version } = require('../package.json');

const HELP = `RapidfyJS ${version}

Create a project:
  npx rapidfy-js new <folder>

Other commands:
  rapidfy-js --version
  rapidfy-js --help`;

function fail(message) {
    console.error(message);
    process.exitCode = 1;
}

/** npm package names are lower case and allow few characters. */
const toPackageName = (folder) => path.basename(folder).toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[._-]+|-+$/g, '') || 'my-app';

function createProject(folder) {
    if (!folder) return fail('Name the folder for the project, e.g. npx rapidfy-js new my-app');
    const target = path.resolve(folder);
    if (fs.existsSync(target) && (!fs.statSync(target).isDirectory() || fs.readdirSync(target).length > 0)) {
        return fail(`${target} already exists and is not empty. Choose another name.`);
    }

    fs.cpSync(path.join(__dirname, '../templates/basic'), target, { recursive: true });
    // npm leaves .gitignore files out of packages, so the template carries it under another name.
    fs.renameSync(path.join(target, 'gitignore'), path.join(target, '.gitignore'));
    const name = toPackageName(target);
    for (const file of ['package.json', 'index.js', 'public/index.html']) {
        const location = path.join(target, file);
        fs.writeFileSync(location, fs.readFileSync(location, 'utf8').replaceAll('{{name}}', name).replaceAll('{{version}}', version));
    }

    console.log(`Created ${name}. Start it with:

  cd ${path.relative(process.cwd(), target) || '.'}
  npm install
  npm run dev`);
    return undefined;
}

const [command, argument] = process.argv.slice(2);
if (command === 'new') createProject(argument);
else if (command === '--version' || command === '-v') console.log(version);
else if (!command || command === '--help' || command === '-h') console.log(HELP);
else fail(`Unknown command '${command}'.\n\n${HELP}`);
