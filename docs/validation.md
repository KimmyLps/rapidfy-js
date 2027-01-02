# Validation

Put rules in a route's `schema`. The checked values are in `req.valid`, which holds only fields that have a rule. Text from the path, the query and forms is converted for `integer`, `numeric`, `boolean` and `array`.

```javascript
app.get('/orders', {
  schema: { query: { page: 'integer|min:1', status: 'in:open,paid' } },
}, (req, res) => res.json(req.valid.query));

app.post('/orders', {
  schema: {
    body: {
      'customer.email': 'required|email',
      items: 'required|array|max:50',
      'items.*.sku': 'required|string|size:8',
      'items.*.quantity': 'required|integer|between:1,99',
    },
  },
}, createOrder);
```

Optional fields that were left empty, such as `?page=` for an `integer` or `null` without `nullable`, are not in `req.valid`. A list of choices needs both rules: `array|in:a,b`.

To handle the result yourself, call `req.validate()` in a handler:

```javascript
const result = req.validate('body', { name: 'required|string' }, {
  messages: { 'name.required': 'Tell us your name.' },
});
if (result.error) return res.status(400).json({ errors: result.errors });
```

| Kind | Rules |
| --- | --- |
| Presence | `required`, `required_if:field,a,b`, `filled`, `nullable` |
| Type | `string`, `numeric`, `integer`, `integer:32`, `boolean`, `array`, `object`, `file` |
| Size | `min:n`, `max:n`, `size:n`, `between:a,b` (length of text and lists, value of numbers, `5mb` for files) |
| Format | `email`, `url`, `uuid`, `ip`, `alpha`, `alpha_num`, `date`, `date_format:DD/MM/YYYY HH:mm`, `regex:/^a/i`, `mimes:image/png,image/*` |
| Comparison | `in:a,b`, `not_in:a,b`, `same:other`, `confirmed` (needs a matching `<field>_confirmation`) |

`filled` is for changes: the field can be left out, but if it was sent, it must not be empty. Without it, an optional text field accepts `""`, also with rules such as `email` or `date`:

```javascript
app.patch('/orders/:id', { schema: { body: { title: 'filled|string|max:200', dueDate: 'nullable|filled|date' } } }, changeOrder);
```

With `nullable`, `null` is still accepted, so a client can remove the date.

`required_if` makes a field required when another one has one of the values:

```javascript
{
  type: 'required|in:company,person',
  taxId: 'required_if:type,company|string|size:13',
  'items.*.gift': 'boolean',
  'items.*.message': 'required_if:items.*.gift,true|string', // The gift field of the same entry
}
```

The other field needs rules in the same section, and its full name. If the field is missing, the message is that of `required`. If the condition does not apply, a value that was sent is still checked and kept.

`integer` accepts whole numbers of any size, but a database column does not: a larger number makes the query fail, and the client gets status 500. For values that go into a database, name the size of the column:

| Rule | Column | Largest number |
| --- | --- | --- |
| `integer:16` | `SMALLINT` | 32,767 |
| `integer:32` | `INTEGER`, `SERIAL`, `INT` | 2,147,483,647 |
| `integer:64` | `BIGINT` | 9,007,199,254,740,991, because JavaScript rounds larger ones |

Write an array when a rule contains `|`. Arrays also take regular expressions and functions:

```javascript
{ code: ['required', /^(A|B)\d+$/, (value) => value !== 'A0' || 'This code is reserved.'] }
```

Add your own rules, or switch the messages to Thai:

```javascript
rapidfyJs.addRule('slug', (value) => /^[a-z0-9-]+$/.test(value), '{field} may only contain a-z, 0-9 and "-".');
const app = rapidfyJs({ locale: 'th' }); // กรุณาระบุ Name
```

### Checks that have to wait

Rules cannot be `async`; RapidfyJS reports an error if one is. Ask the database in the handler, where the other fields have already been checked:

```javascript
app.post('/users', { schema: { body: { email: 'required|email' } } }, async (req, res) => {
  if (await findUser(req.valid.body.email)) {
    throw new rapidfyJs.HttpError(400, 'Validation failed', { details: { email: ['This email is taken.'] } });
  }
  // ...
});
```

Two requests at the same moment can both pass such a check, so also give the column a unique index.

## Types from the rules

TypeScript reads the rules, so you do not write the types a second time:

```typescript
app.post('/orders', {
  schema: {
    query: { notify: 'boolean' },
    body: { 'customer.email': 'required|email', kind: 'required|in:gift,normal', 'items.*.quantity': 'required|integer' },
  },
}, (req, res) => {
  req.valid.query.notify;  // boolean | undefined
  req.valid.body;          // { customer: { email: string }; kind: 'gift' | 'normal'; items?: { quantity: number }[] }
  req.valid.body.knid;     // Error: no such field
});
```

It works the same in `app.ws()` and `req.validate()`. If the rules are in a constant, add `as const`. `Infer` gives the type a name:

```typescript
const orderRules = { id: 'required|integer', note: 'nullable|string' } as const;
type Order = rapidfyJs.Infer<typeof orderRules>; // { id: number; note?: string | null }
```

A field with `required_if` is optional in the type, because TypeScript cannot see the condition. Fields without a rule for their type, such as `required` alone or only a function, are `any`. A `file` field is one file or a list, because a client can send several; with `array|file` it is always a list.

---

[All guides](README.md)
