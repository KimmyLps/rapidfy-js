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
| Presence | `required`, `nullable` |
| Type | `string`, `numeric`, `integer`, `boolean`, `array`, `object`, `file` |
| Size | `min:n`, `max:n`, `size:n`, `between:a,b` (length of text and lists, value of numbers, `5mb` for files) |
| Format | `email`, `url`, `uuid`, `ip`, `alpha`, `alpha_num`, `date`, `date_format:DD/MM/YYYY HH:mm`, `regex:/^a/i`, `mimes:image/png,image/*` |
| Comparison | `in:a,b`, `not_in:a,b`, `same:other`, `confirmed` (needs a matching `<field>_confirmation`) |

Write an array when a rule contains `|`. Arrays also take regular expressions and functions:

```javascript
{ code: ['required', /^(A|B)\d+$/, (value) => value !== 'A0' || 'This code is reserved.'] }
```

Add your own rules, or switch the messages to Thai:

```javascript
rapidfyJs.addRule('slug', (value) => /^[a-z0-9-]+$/.test(value), '{field} may only contain a-z, 0-9 and "-".');
const app = rapidfyJs({ locale: 'th' }); // กรุณาระบุ Name
```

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

Fields without a rule for their type, such as `required` alone or only a function, are `any`. A `file` field is one file or a list, because a client can send several; with `array|file` it is always a list.

---

[All guides](README.md)
