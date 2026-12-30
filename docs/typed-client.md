# Typed client

Web pages can call the API with functions that know every route. `app.client()` writes them from your routes when the application starts:

```javascript
app.client('public/api.js'); // And its types: public/api.d.ts
```

```javascript
import { createClient, ApiError } from './api.js';

const api = createClient();
const { data } = await api.get('/orders', { query: { status: 'open' } });
await api.delete('/orders/:id', { params: { id: 7 } });

try {
  await api.post('/orders', { body: { items: [] } });
} catch (err) {
  if (err instanceof ApiError) console.log(err.status, err.errors); // 400 { 'customer.email': ['Customer email is required.'] }
}
```

The editor completes paths and fields, also in JavaScript, and TypeScript refuses a wrong one. The file needs no other package and no build step: `<script type="module">` can import it. If your pages have their own project, write it there, e.g. `app.client('../web/src/api.js')`.

* The answer has a type if the route describes it: `responses: { 200: { schema: { 'data.*.id': 'required|integer' } } }`. Otherwise it is `any`. The description is not compared with what the handler sends.
* Fields that take files accept a `File` or `Blob`, and the client then sends a form. You can also pass a `FormData`.
* Routes with [`idempotency()`](time-limits.md#repeated-requests) need a key in each call: `api.post('/payments', { body, headers: { 'Idempotency-Key': key } })`. Create it once per operation, and use it again when you repeat the call.
* Commit both files, or write them before you deploy: nothing is written when `NODE_ENV=production`. Routes with `hidden: true` are left out.
* Without access to the code, use the address or a copy of the OpenAPI document: `npx rapidfy-js client http://localhost:3000/openapi.json src/api.js`.

| Option of `createClient()` | |
| --- | --- |
| `baseUrl` | Address of the API; by default the site of the page. Another site needs [`cors()`](middleware.md) |
| `headers` | An object, or a function for values that change: ``() => ({ authorization: `Bearer ${token}` })`` |
| `credentials` | `'include'` sends cookies to another site |
| `fetch` | Your own function in place of `fetch()`, e.g. to refresh a login and try again |

Each call also takes `headers` and `signal`, e.g. `signal: AbortSignal.timeout(5000)`. `Input<'post', '/orders'>` and `Output<'post', '/orders'>` are the types of a route.

---

[All guides](README.md)
