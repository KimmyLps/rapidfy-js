'use strict';

/**
 * What a field of a module can be: its column, its rule, and two values for the tests.
 * With refusesEmpty, "" is an error for an optional field too, because it is no value of this type.
 */
const TYPES = {
    string: { column: 'text', rule: 'string|max:200', examples: ["'First'", "'Second'"] },
    text: { column: 'text', rule: 'string|max:5000', examples: ["'A longer text'", "'Another text'"] },
    integer: { column: 'integer', rule: 'integer:32', examples: ['1', '2'] },
    number: { column: 'double precision', rule: 'numeric', examples: ['1.5', '2.5'] },
    boolean: { column: 'boolean', rule: 'boolean', examples: ['false', 'true'] },
    date: { column: 'date', rule: 'date_format:YYYY-MM-DD', examples: ["'2027-01-31'", "'2027-02-28'"], refusesEmpty: true },
    email: { column: 'text', rule: 'email', examples: ["'ann@example.com'", "'bob@example.com'"], refusesEmpty: true },
    url: { column: 'text', rule: 'url|max:2000', examples: ["'https://example.com/1'", "'https://example.com/2'"], refusesEmpty: true },
    uuid: {
        column: 'uuid',
        rule: 'uuid',
        examples: ["'7f0c2a52-3f0e-4b7e-9d5c-1a2b3c4d5e6f'", "'0b9e6c1d-8a47-4f3b-a2d1-6f5e4d3c2b1a'"],
        refusesEmpty: true,
    },
};

/** Words that PostgreSQL accepts as a name only in quotes. */
const RESERVED = new Set(`all analyse analyze and any array as asc asymmetric authorization binary both case cast check
    collate collation column concurrently constraint create cross current_catalog current_date current_role current_schema
    current_time current_timestamp current_user default deferrable desc distinct do else end except false fetch for foreign
    freeze from full grant group having ilike in initially inner intersect into is isnull join lateral leading left like
    limit localtime localtimestamp natural not notnull null offset on only or order outer overlaps placing primary
    references returning right select session_user similar some symmetric system_user table tablesample then to trailing
    true union unique user using variadic verbose when where window with`.split(/\s+/));
const quoteName = (name) => (RESERVED.has(name) ? `"${name}"` : name);

/** Every module has the first ones, and PostgreSQL every table the others. */
const TAKEN_COLUMNS = new Set(['id', 'user_id', 'created_at', 'updated_at', 'ctid', 'xmin', 'xmax', 'cmin', 'cmax', 'tableoid']);

const IRREGULAR = {
    people: 'person', children: 'child', quizzes: 'quiz', movies: 'movie', cookies: 'cookie', caches: 'cache', niches: 'niche', series: 'series', news: 'news',
};

/** 'categories' becomes 'category'. A word that is not a plural stays as it is. */
function singular(word) {
    if (Object.hasOwn(IRREGULAR, word)) return IRREGULAR[word];
    if (/[^aeiou]ies$/.test(word)) return word.replace(/ies$/, 'y');
    if (/(ss|sh|ch|x|zz|[^h]o|(^b|stat|bon|vir|camp)us)es$/.test(word)) return word.slice(0, -2);
    return /[^siu]s$/.test(word) ? word.slice(0, -1) : word;
}

const article = (word) => (/^([aeio]|u[mnp](?!i)|hour)/.test(word) ? 'an' : 'a');

/** 'orderItems', 'order_items' and 'Order Items' have the same words. */
const toWords = (name) => name.replace(/([a-z\d])([A-Z])/g, '$1 $2').toLowerCase().split(/[\s_-]+/).filter(Boolean);
const toCamel = (words) => words.map((word, i) => (i === 0 ? word : word[0].toUpperCase() + word.slice(1))).join('');

/** The names that belong to a module, or { error }. */
function readModuleName(name) {
    const words = toWords(name);
    const slug = words.join('-');
    if (!/^[a-z][a-z0-9-]*$/.test(slug) || slug.length > 40) {
        return { error: `'${name}' cannot be the name of a module. Use up to 40 English letters, digits and -, such as orders or order-items.` };
    }
    const one = [...words.slice(0, -1), singular(words.at(-1))];
    return {
        slug,
        table: words.join('_'),
        factory: `${toCamel(one)}Routes`,
        many: words.join(' '),
        one: one.join(' '),
        aOne: `${article(one[0])} ${one.join(' ')}`,
    };
}

/** Reads 'price:integer' or 'note:text:optional'. Returns { name, column, type, optional }, or { error }. */
function readField(definition) {
    const [given, ...parts] = definition.split(':');
    const name = toCamel(toWords(given));
    if (!/^[a-z][a-zA-Z0-9]*$/.test(name) || name.length > 40) {
        return { error: `'${given}' cannot be the name of a field. Use up to 40 English letters and digits, such as price or dueDate.` };
    }
    const optional = parts.at(-1) === 'optional';
    const [type = 'string', ...rest] = optional ? parts.slice(0, -1) : parts;
    if (!Object.hasOwn(TYPES, type) || rest.length > 0) {
        return { error: `'${definition}' is not a field. Write it like price:integer or note:text:optional, with one of these types: ${Object.keys(TYPES).join(', ')}.` };
    }
    // The same way as table() with camelCase, which looks for the column.
    const column = name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
    if (TAKEN_COLUMNS.has(column)) return { error: `The field '${name}' is there already, or PostgreSQL uses its name. Choose another name.` };
    return { name, column, type: TYPES[type], isDate: type === 'date', optional };
}

module.exports = { FIELD_TYPES: Object.keys(TYPES), readField, readModuleName, quoteName };
