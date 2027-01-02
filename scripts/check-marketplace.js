'use strict';

/*
 * The example in examples/marketplace started as a project from `npx rapidfy-js new`. This says which of their common files
 * are no longer the same, so that a fix in the template also reaches the example:
 *
 *   npm run test:marketplace             compares them
 *   npm run test:marketplace -- --copy   copies the files that are different from the template
 */
const fs = require('fs');
const path = require('path');

const TEMPLATE = path.join(__dirname, '../templates/app');
const EXAMPLE = path.join(__dirname, '../examples/marketplace');

// Changed for the marketplace on purpose. If the template changes one of these, look whether the example needs it too.
const OWN = new Set([
    '.env.example', 'README.md', 'gitignore', 'package.json', 'public/index.html', 'public/style.css', 'src/app.js', 'src/config.js',
    'src/limits.js', 'src/permissions.js', 'src/modules/webhooks/webhooks.sender.js', 'tests/helpers.js',
]);
// Not in the example.
const LEFT_OUT = [/^\.dockerignore$/, /^Dockerfile$/, /^compose\.yaml$/, /^\.github\//, /^src\/modules\/notes\//, /^tests\/.+\.test\.js$/];

const read = (file) => fs.readFileSync(file, 'utf8').replaceAll('\r\n', '\n').replaceAll('{{name}}', 'marketplace');

const files = fs.readdirSync(TEMPLATE, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(TEMPLATE, path.join(entry.parentPath || entry.path, entry.name)).split(path.sep).join('/'))
    .filter((file) => !OWN.has(file) && !LEFT_OUT.some((pattern) => pattern.test(file)));

const different = files.filter((file) => {
    const copy = path.join(EXAMPLE, file);
    return !fs.existsSync(copy) || read(copy) !== read(path.join(TEMPLATE, file));
});

if (process.argv.includes('--copy')) {
    for (const file of different) {
        fs.mkdirSync(path.dirname(path.join(EXAMPLE, file)), { recursive: true });
        fs.writeFileSync(path.join(EXAMPLE, file), read(path.join(TEMPLATE, file)));
    }
    console.log(`Copied ${different.length} files`);
} else if (different.length > 0) {
    console.error(`These files of examples/marketplace are not as in templates/app:\n\n  ${different.join('\n  ')}\n\nRun "npm run test:marketplace -- --copy", or add a file to OWN in scripts/check-marketplace.js if it has to be different.`);
    process.exitCode = 1;
} else {
    console.log(`${files.length} files of examples/marketplace are as in templates/app`);
}
