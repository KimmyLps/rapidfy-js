'use strict';

const rapidfyJs = require('..');
const validate = require('../src/core/Validator');
const { start, stopAll } = require('./helpers');

afterEach(async () => {
    rapidfyJs.setLocale('en');
    await stopAll();
});

const check = (value, rule, options) => validate({ body: { x: value } }, ['body'], { x: rule }, options);
const passes = (value, rule) => !check(value, rule).error;

test.each([
    ['required', [1, 0, false, 'a', ['a']], ['', '  ', null, undefined, [], {}]],
    ['string', ['a'], [1, ['a'], [], {}]],
    ['numeric', [1, 1.5], ['1', true]],
    ['integer', [1], [1.5, '1']],
    ['boolean', [false], ['false', 0]],
    ['array|min:1|max:2', [[1]], ['a', [], [1, 2, 3]]],
    ['min:2|max:3', ['ab', 3, [1, 2]], ['a', 1, 4, 'abcd', [1]]],
    ['between:1,3', [2, 'ab'], [4, 'abcd']],
    ['email', ['a@b.co'], ['a@b', 'a b@c.co', 'a@b..co', 5]],
    ['url', ['https://a.b/c'], ['javascript:alert(1)', 'nope']],
    ['uuid', ['3f2b8c1e-5d4a-4c7b-9a1f-2e6d8b0c4f17'], ['3f2b']],
    ['ip', ['::1', '1.2.3.4'], ['1.2.3']],
    ['alpha', ['กำ', 'abc'], ['a1']],
    ['in:a,b', ['a'], ['c', ['a'], ['a', 'b']]],
    ['array|in:a,b', [['a', 'b']], ['a', ['a', 'c'], [['a']]]],
    ['not_in:a,b', ['c'], ['a']],
    ['date', ['2024-02-29', '2024-01-01T10:00:00Z'], ['2023-02-29', '01/01/2024']],
    ['date_format:YYYY-MM-DD', ['2024-02-29'], ['2023-02-30', '2023-13-01', '2023-1-1']],
    ['date_format:DD/MM/YYYY', ['31/12/2024'], ['31/11/2024']],
    ['date_format:YYYY-MM-DD HH:mm', ['2024-01-01 23:59'], ['2024-01-01 24:00']],
])('%s', (rule, good, bad) => {
    for (const value of good) expect([value, passes(value, rule)]).toEqual([value, true]);
    for (const value of bad) expect([value, passes(value, `required|${rule}`)]).toEqual([value, false]);
});

test('arrays of rules, regular expressions, functions and nullable', () => {
    expect(passes('a|b', ['required', /^a\|b$/g])).toBe(true);
    expect(passes('a|c', ['regex:/^a\\|b$/'])).toBe(false);
    expect(check('x', [(value) => value === 'y' || 'Say y']).errors.x).toEqual(['Say y']);
    expect(check(null, 'nullable|string').validated).toEqual({ x: null });
    expect(check('', 'email').error).toBe(false);
});

test('nested fields return only what has a rule', () => {
    const result = validate({
        body: { name: 'a', admin: true, address: { city: 'BKK', hidden: 1 }, items: [{ qty: 1, price: 0 }, { qty: 2 }] },
    }, 'body', { name: 'required', address: 'required|object', 'address.city': 'string', items: 'required|array', 'items.*.qty': 'required|integer' });
    expect(result.validated).toEqual({ name: 'a', address: { city: 'BKK' }, items: [{ qty: 1 }, { qty: 2 }] });
    const failed = validate({ body: { items: [{ qty: 1 }, {}] } }, 'body', { 'items.*.qty': 'required' });
    expect(failed.errors).toEqual({ 'items.1.qty': ['Items 1 qty is required.'] });
});

test('fields that were left empty are not in the result', () => {
    const rules = { page: 'integer', kind: 'in:a,b', note: 'string', memo: 'nullable|string' };
    expect(validate({ body: { page: '', kind: ' ', note: null, memo: null } }, 'body', rules).validated).toEqual({ memo: null });
    expect(validate({ body: { note: '' } }, 'body', rules).validated).toEqual({ note: '' });
    expect(Object.keys(validate({ body: { ids: [1, null, ''] } }, 'body', { 'ids.*': 'integer' }).errors)).toEqual(['ids.1', 'ids.2']);
});

test('lists keep every entry, also those without any of the declared fields', () => {
    const rules = { 'items.*.qty': 'integer', 'orders.*.lines.*.sku': 'string', 'address.city': 'string' };
    const body = { items: [{}, { qty: 1 }, 'x'], orders: [{ lines: [] }, { lines: [{ sku: 'a' }] }], address: { other: 1 } };
    const { validated } = validate({ body }, 'body', rules);
    expect(validated).toStrictEqual({ items: [{}, { qty: 1 }, {}], orders: [{}, { lines: [{ sku: 'a' }] }], address: {} });
});

test('one file of a list is a list too', () => {
    const file = { mimetype: 'image/png', size: 1 };
    const rules = { photos: 'required|array|file' };
    expect(validate({ body: {}, files: { photos: file } }, 'body', rules).validated).toEqual({ photos: [file] });
    expect(validate({ body: {}, files: { photos: [file, file] } }, 'body', rules).validated).toEqual({ photos: [file, file] });
});

test('a file is only what came as an upload, and not an object in the body', () => {
    const file = { mimetype: 'image/png', size: 1, filename: 'a.png', tempFilePath: '/tmp/a' };
    for (const rule of ['file', 'required|file', 'mimes:image/*', 'required|file|mimes:image/png']) {
        expect(Object.keys(validate({ body: { photo: file } }, 'body', { photo: rule }).errors)).toEqual(['photo']);
        expect(validate({ body: {}, files: { photo: file } }, 'body', { photo: rule }).validated).toEqual({ photo: file });
    }
    expect(Object.keys(validate({ body: { photos: [file] } }, 'body', { photos: 'array|file' }).errors)).toEqual(['photos']);
    expect(Object.keys(validate({ body: { photos: [file] } }, 'body', { 'photos.*': 'file' }).errors)).toEqual(['photos.0']);
    expect(Object.keys(validate({ body: { a: { photo: file } }, files: { b: file } }, 'body', { b: 'file', 'a.photo': 'file' }).errors)).toEqual(['a.photo']);
});

test('messages: defaults, custom text, labels and Thai', () => {
    expect(check('a', 'min:3').errors.x).toEqual(['X must be at least 3 characters.']);
    expect(check('a', 'min:3', { messages: { 'x.min': 'Too short: {param}' } }).errors.x).toEqual(['Too short: 3']);
    expect(check('', 'required', { locale: 'th', labels: { x: 'ชื่อ' } }).errors.x).toEqual(['กรุณาระบุ ชื่อ']);
    rapidfyJs.setLocale('th');
    expect(check(5, 'min:9').errors.x).toEqual(['X ต้องไม่น้อยกว่า 9']);
});

test('custom rules in nested lists get the full name of each field', () => {
    const fields = [];
    const note = (value, { field, data }) => {
        fields.push(`${field}=${value}`);
        return data.orders.length === 2;
    };
    const body = { orders: [{ code: 'a', items: [{ qty: 1 }, { qty: 2 }] }, { code: 'b', items: [{ qty: 3 }] }] };
    const result = validate({ body }, 'body', { 'orders.*.code': [note], 'orders.*.items.*.qty': [note] });
    expect(result.validated).toEqual(body);
    expect(fields).toEqual(['orders.0.code=a', 'orders.1.code=b', 'orders.0.items.0.qty=1', 'orders.0.items.1.qty=2', 'orders.1.items.0.qty=3']);
});

test('a custom rule can keep its context, and replacing an added rule also changes compiled rules', () => {
    const { runRules, compileRules } = validate;
    const seen = [];
    rapidfyJs.addRule('kept', (value, param, context) => seen.push([param, context]) > 0);
    const compiled = compileRules({ 'items.*.tags.*': 'kept:a' });
    const req = { body: { items: [{ tags: ['x', 'y'] }, { tags: ['z'] }] } };
    expect(runRules(req, ['body'], compiled).error).toBe(false);
    expect(seen.map(([param, { field }]) => `${param} ${field}`)).toEqual(['a items.0.tags.0', 'a items.0.tags.1', 'a items.1.tags.0']);
    rapidfyJs.addRule('kept', (value) => value !== 'z');
    expect(Object.keys(runRules(req, ['body'], compiled).errors)).toEqual(['items.1.tags.0']);
});

test('rules of the same list give one result in any order, and leave the data alone', () => {
    const body = { items: [{ sku: 'a', size: { w: 1, h: 2 }, x: 1 }, { size: null }, null] };
    const before = structuredClone(body);
    const expected = { items: [{ sku: 'a', size: { w: 1 } }, { size: null }, {}] };
    const rules = [['items.*.size.w', 'integer'], ['items.*.size', 'nullable|object'], ['items', 'required|array'], ['items.*.sku', 'string']];
    for (const list of [rules, [...rules].reverse()]) {
        expect(validate({ body }, 'body', Object.fromEntries(list)).validated).toStrictEqual(expected);
    }
    expect(body).toEqual(before);
});

test('files inside a list are found by their place in the list', () => {
    const file = { mimetype: 'image/png', size: 1 };
    const req = { body: { items: [{ name: 'a' }, { name: 'b' }] }, files: { items: [{ photo: file }, {}] } };
    const rules = { 'items.*.name': 'string', 'items.*.photo': 'file|mimes:image/*' };
    expect(validate(req, 'body', rules).validated).toEqual({ items: [{ name: 'a', photo: file }, { name: 'b' }] });
    expect(Object.keys(validate(req, 'body', { ...rules, 'items.*.photo': 'required|file' }).errors)).toEqual(['items.1.photo']);
});

test('messages list the options with a space after each comma', () => {
    expect(check('x', 'in:admin,member').errors.x).toEqual(['X must be one of: admin, member.']);
    expect(check('a', 'not_in:a, b').errors.x).toEqual(['X must not be one of: a, b.']);
    expect(check({ mimetype: 'text/plain', size: 1 }, 'mimes:image/png,image/jpeg').errors.x).toEqual(['X must be a file of type: image/png, image/jpeg.']);
    expect(check('x', 'in:a,b', { messages: { 'x.in': 'Choose {param}' } }).errors.x).toEqual(['Choose a, b']);
});

test('integer:bits keeps numbers within an integer column', () => {
    for (const [bits, max] of [[16, 32767], [32, 2147483647], [64, Number.MAX_SAFE_INTEGER]]) {
        const rule = `required|integer:${bits}`;
        const min = bits === 64 ? -max : -max - 1;
        expect([max, min, max + 1, min - 1].map((value) => passes(value, rule))).toEqual([true, true, false, false]);
    }
    expect(passes(2147483648, 'integer')).toBe(true); // Without a size nothing changes.
    expect(check(2147483648, 'integer:32').errors.x).toEqual(['X must be between -2147483648 - 2147483647.']);
    expect(check('a', 'integer:32').errors.x).toEqual(['X must be a whole number.']);
    expect(validate({ query: { id: '7', big: '9007199254740993' } }, 'query', { id: 'integer:32', big: 'integer:64' }).errors).toEqual({ big: [expect.any(String)] });
    expect(() => check(1, 'integer:5')).toThrow("Validation rule 'integer:5' for 'x' is unknown, expected integer:16, integer:32 or integer:64");
});

test('custom rules, and mistakes in rules fail loudly', () => {
    rapidfyJs.addRule('even', (value) => value % 2 === 0, '{field} must be even.');
    expect(check(3, 'even').errors.x).toEqual(['X must be even.']);
    expect(() => check(1, 'evn')).toThrow("Unknown validation rule 'evn'");
    expect(() => check(1, 'constructor')).toThrow('Unknown validation rule');
    expect(() => check(1, 'min')).toThrow('needs a value');
    expect(() => rapidfyJs.addRule('email', () => true)).toThrow('built in');
});

test('filled refuses an empty value, but only if the field was sent', () => {
    const rules = { title: 'filled|string', due: 'nullable|filled|date', count: 'filled|integer' };
    const run = (body) => validate({ body }, 'body', rules);
    expect(run({})).toEqual({ error: false, validated: {} });
    expect(run({ title: 'A', due: null, count: 0 })).toEqual({ error: false, validated: { title: 'A', due: null, count: 0 } });
    expect(Object.keys(run({ title: ' ', due: '', count: '' }).errors)).toEqual(['title', 'due', 'count']);
    expect(run({ title: null }).errors).toEqual({ title: ['Title is required.'] });
});

test('required_if looks at the value of another field', () => {
    const rules = { type: 'in:company,shop,person', taxId: 'required_if:type,company,shop|string|size:3' };
    const run = (body, own = rules) => validate({ body }, 'body', own);
    for (const body of [{ type: 'company' }, { type: 'shop', taxId: ' ' }, { type: 'company', taxId: null }]) {
        expect(run(body).errors).toEqual({ taxId: ['Tax id is required.'] });
    }
    for (const body of [{}, { type: 'person' }, { type: null }, { type: 'company', taxId: '123' }]) expect(run(body).error).toBe(false);
    expect(Object.keys(run({ type: 'person', taxId: '1' }).errors)).toEqual(['taxId']); // Still checked when it is there.

    const several = { a: 'boolean', b: 'array|in:x,y', c: 'required_if:a,true|required_if:b,y' };
    expect([{ a: false, b: ['x'] }, { a: true }, { b: ['x', 'y'] }].map((body) => run(body, several).error)).toEqual([false, true, true]);
    // Text is compared after it was converted, so every way to write "true" counts.
    expect(['a=1', 'a=true', 'b=y', 'a=0'].map((text) => validate({ query: Object.fromEntries(new URLSearchParams(text)) }, 'query', several).error))
        .toEqual([true, true, true, false]);

    expect(validate({ body: { type: 'shop' } }, 'body', rules, { messages: { 'taxId.required': 'Tax id, please.' } }).errors).toEqual({ taxId: ['Tax id, please.'] });
});

test('required_if in a list looks at the same entry, or at a field outside', () => {
    const rules = { kind: 'string', 'items.*.gift': 'boolean', 'items.*.note': 'required_if:items.*.gift,true', 'items.*.sku': 'required_if:kind,shop' };
    const items = [{ gift: true }, { gift: false }, { gift: true, note: 'a' }];
    expect(Object.keys(validate({ body: { items } }, 'body', rules).errors)).toEqual(['items.0.note']);
    expect(Object.keys(validate({ body: { kind: 'shop', items: [{}, { sku: 'a' }] } }, 'body', rules).errors)).toEqual(['items.0.sku']);
});

test('mistakes in required_if fail at start-up', () => {
    const compile = (definition) => () => validate.compileRules(definition);
    expect(compile({ a: 'required_if' })).toThrow('needs a value');
    expect(compile({ a: 'required_if:b', b: 'string' })).toThrow('needs a field and its values');
    expect(compile({ a: 'required_if:typ,x', type: 'string' })).toThrow("refers to 'typ', which has no rules here");
    expect(compile({ a: 'required_if:items.*.b,x', 'items.*.b': 'string' })).toThrow('which is in another list');
});

test('async rules are refused instead of accepting everything', async () => {
    expect(() => rapidfyJs.addRule('free', async () => false)).toThrow("Rule 'free' cannot be async");
    expect(() => check('a', [async () => true])).toThrow("The rule function for 'x' cannot be async");
    // Without the word "async" it only shows when the rule runs.
    rapidfyJs.addRule('later', () => Promise.reject(new Error('database')));
    expect(() => check('a', 'later')).toThrow("Rule 'later' cannot be async");
    expect(() => check('a', [() => Promise.resolve(true)])).toThrow("The rule function for 'x' cannot be async");
    await new Promise(setImmediate); // A rejection nobody handles would fail here.
});

test('route schemas validate, convert text and reject with 400', async () => {
    const app = rapidfyJs();
    app.use(rapidfyJs.json());
    app.use(rapidfyJs.urlencoded());
    const schema = { params: { id: 'integer' }, query: { page: 'integer|min:1', draft: 'boolean', tags: 'array' }, body: { qty: 'required|integer' } };
    app.post('/x/:id', { schema }, (req, res) => res.json(req.valid));
    const { post } = await start(app);
    const ok = await post('/x/5?page=2&draft=false&tags=a', { qty: 3, role: 'admin' });
    expect(await ok.json()).toEqual({ params: { id: 5 }, query: { page: 2, draft: false, tags: ['a'] }, body: { qty: 3 } });
    expect((await post('/x/5', 'qty=3', { 'content-type': 'application/x-www-form-urlencoded' })).status).toBe(200);
    const bad = await post('/x/a?page=0', { qty: '3' });
    expect([bad.status, Object.keys((await bad.json()).errors)]).toEqual([400, ['id', 'page', 'qty']]);
});

test('route schemas answer in the language of the application', async () => {
    const app = rapidfyJs({ locale: 'th' });
    app.use(rapidfyJs.json());
    app.post('/', { schema: { body: { name: 'required' } } }, (req, res) => res.json(null));
    const { post } = await start(app);
    const { message, errors } = await (await post('/', {})).json();
    expect([message, errors]).toEqual(['ข้อมูลที่ส่งมาไม่ผ่านการตรวจสอบ', { name: ['กรุณาระบุ Name'] }]);
});

test('a list with very many mistakes gets a short answer', () => {
    const { runRules, compileRules } = require('../src/core/Validator');
    const result = runRules({ body: { items: new Array(5000).fill(1) } }, ['body'], compileRules({ items: 'array', 'items.*': 'string' }));
    expect(result.error).toBe(true);
    expect(Object.keys(result.errors)).toHaveLength(100);
});
