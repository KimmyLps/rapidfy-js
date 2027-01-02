'use strict';

const { quoteName } = require('./module-names');

// The files follow the "notes" module of templates/app, so that all modules of a project look the same.

const capitalize = (text) => text[0].toUpperCase() + text.slice(1);
const lines = (list, indent) => list.map((line) => `${indent}${line}`).join('\n');

const migration = ({ table, many }, fields) => `\
CREATE TABLE ${quoteName(table)} (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
${lines(fields.map(({ column, type, optional }) => `${quoteName(column)} ${type.column}${optional ? '' : ' NOT NULL'},`), '    ')}
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

-- For the list, which shows the newest ${many} of a user first.
CREATE INDEX ${table}_of_user ON ${quoteName(table)} (user_id, created_at DESC);
`;

const store = ({ table, many }, fields) => `\
'use strict';

${fields.some((field) => field.isDate) ? `const { types } = require('pg');
const { sql, table } = require('rapidfy-js');

// A day has no time zone. Without this line, pg turns it into a moment, which can be the day before in JSON.
// It counts for the date columns of all tables.
types.setTypeParser(types.builtins.DATE, (day) => day);
` : "const { sql, table } = require('rapidfy-js');\n"}
const rows = table('${table}', {
    camelCase: true,
    columns: [${['id', ...fields.map(({ name }) => name), 'createdAt', 'updatedAt'].map((name) => `'${name}'`).join(', ')}],
});

// Every query names the owner, so nobody can reach the ${many} of someone else.

/** Returns { rows, total, page, limit }. */
const list = (userId, { page, limit }) => rows.paginate({ where: { userId }, orderBy: { createdAt: 'desc' }, page, limit });

const find = (userId, id) => rows.first({ id, userId });

const create = (userId, values) => rows.insert({ ...values, userId });

/** Changes only the fields that are in values. */
const update = (userId, id, values) => rows.updateOne({ id, userId }, { ...values, updatedAt: sql\`now()\` });

/** Returns how many were deleted: 1 or 0. */
const remove = (userId, id) => rows.delete({ id, userId });

module.exports = { list, find, create, update, remove };
`;

/** The rules for a new entry, or for a change, which can leave out every field. */
function rule({ type, optional }, isChange) {
    const needs = optional ? ['nullable', ...(type.refusesEmpty ? ['filled'] : [])] : [isChange ? 'filled' : 'required'];
    return `'${[...needs, type.rule].join('|')}'`;
}
const rules = (fields, isChange) => lines(fields.map((field) => `${field.name}: ${rule(field, isChange)},`), '    ');

const routes = ({ slug, factory, many, one, aOne }, fields) => `\
'use strict';

const rapidfyJs = require('rapidfy-js');
const store = require('./${slug}.store');

const params = { id: 'required|uuid' };
const newRules = {
${rules(fields, false)}
};
// A change can leave out every field, but cannot empty one that is required.
const changeRules = {
${rules(fields, true)}
};

function ${factory}({ auth }) {
    const router = rapidfyJs.Router({ prefix: '/${slug}', tags: ['${capitalize(many)}'] });
    router.use(auth.requireLogin);

    router.get('/', {
        summary: 'List my ${many}',
        schema: { query: { page: 'integer|between:1,10000', limit: 'integer|between:1,100' } },
    }, async (req, res) => {
        const { page = 1, limit = 20 } = req.valid.query;
        const { rows, total } = await store.list(req.user.sub, { page, limit });
        res.json({ data: rows, page, limit, total });
    });

    router.post('/', {
        summary: 'Add ${aOne}',
        schema: { body: newRules },
        responses: { 201: 'The new ${one}' },
    }, async (req, res) => {
        res.status(201).json({ data: await store.create(req.user.sub, req.valid.body) });
    });

    router.get('/:id', {
        summary: 'Show ${aOne}',
        schema: { params },
        responses: { 404: 'No ${one} of yours has this id' },
    }, async (req, res) => {
        res.json({ data: found(await store.find(req.user.sub, req.valid.params.id)) });
    });

    router.patch('/:id', {
        summary: 'Change ${aOne}',
        schema: { params, body: changeRules },
        responses: { 404: 'No ${one} of yours has this id' },
    }, async (req, res) => {
        res.json({ data: found(await store.update(req.user.sub, req.valid.params.id, req.valid.body)) });
    });

    router.delete('/:id', {
        summary: 'Delete ${aOne}',
        schema: { params },
        responses: { 204: 'Deleted', 404: 'No ${one} of yours has this id' },
    }, async (req, res) => {
        found(await store.remove(req.user.sub, req.valid.params.id));
        res.sendStatus(204);
    });

    return router;
}

function found(row) {
    if (!row) throw new rapidfyJs.HttpError(404, '${capitalize(one)} not found');
    return row;
}

module.exports = { ${factory} };
`;

function tests({ slug, many }, fields) {
    const [first] = fields;
    const required = fields.filter((field) => !field.optional);
    return `\
'use strict';

const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');
const { startApp } = require('./helpers');

const example = {
${lines(fields.map(({ name, type }) => `${name}: ${type.examples[0]},`), '    ')}
};
const change = { ${first.name}: ${first.type.examples[1]} };

let app;
before(async () => { app = await startApp(); });
after(() => app.stop());

test('adds, changes, lists and deletes ${many}', async () => {
    const { token } = await app.register();
    const { status, body } = await app.call('POST', '/api/${slug}', { token, body: example });
    assert.equal(status, 201);
    const { id, createdAt, updatedAt, ...values } = body.data;
    assert.deepEqual(values, example);
    const path = \`/api/${slug}/\${id}\`;

    const changed = await app.call('PATCH', path, { token, body: change });
    assert.deepEqual(changed.body.data, { ...body.data, ...change, updatedAt: changed.body.data.updatedAt });
    await app.call('POST', '/api/${slug}', { token, body: example });
    const list = await app.call('GET', '/api/${slug}?limit=1', { token });
    assert.deepEqual([list.body.data.length, list.body.total], [1, 2]);

    assert.equal((await app.call('DELETE', path, { token })).status, 204);
    assert.equal((await app.call('GET', path, { token })).status, 404);
});

test('nobody reaches the ${many} of someone else', async () => {
    const owner = await app.register();
    const other = await app.register();
    const { body } = await app.call('POST', '/api/${slug}', { token: owner.token, body: example });
    const path = \`/api/${slug}/\${body.data.id}\`;

    assert.equal((await app.call('GET', path)).status, 401);
    assert.equal((await app.call('GET', path, { token: other.token })).status, 404);
    assert.equal((await app.call('PATCH', path, { token: other.token, body: change })).status, 404);
    assert.equal((await app.call('DELETE', path, { token: other.token })).status, 404);
    assert.deepEqual((await app.call('GET', path, { token: owner.token })).body.data, body.data);
});
${required.length === 0 ? '' : `
test('says which fields are missing', async () => {
    const { token } = await app.register();
    const { status, body } = await app.call('POST', '/api/${slug}', { token, body: {} });
    assert.equal(status, 400);
    assert.deepEqual(Object.keys(body.errors), [${required.map(({ name }) => `'${name}'`).join(', ')}]);
});
`}`;
}

module.exports = { migration, store, routes, tests };
