import rapidfyJs = require('../..');

type Same<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
/** Compiles only if the value has exactly the type T. */
const exactly = <T>() => <V>(value: V & (Same<V, T> extends true ? unknown : never)) => value;

const app = rapidfyJs();
const { UploadedFile } = {} as { UploadedFile: rapidfyJs.UploadedFile };

app.post('/orders/:id', {
    schema: {
        params: { id: 'required|integer' },
        query: { status: 'in:open,paid', page: 'integer|min:1', draft: 'boolean', level: 'integer|in:1,2', tags: 'array|in:a, b' },
        body: {
            'customer.email': 'required|email',
            'customer.phone': 'string',
            'shipping.note': 'nullable|string',
            items: 'required|array|max:50',
            'items.*.sku': 'required|string|size:8',
            'items.*.sizes.*': 'numeric',
            'labels.*': 'string',
            code: ['required', /^(A|B)\d+$/],
            meta: 'object',
            own: [(value: any) => value !== 1],
            photos: 'array|file',
        },
    },
}, (req, res) => {
    exactly<{ id: number }>()(req.valid.params);
    exactly<{ status?: 'open' | 'paid'; page?: number; draft?: boolean; level?: 1 | 2; tags?: Array<'a' | 'b'> }>()(req.valid.query);
    const { body } = req.valid;
    exactly<{ email: string; phone?: string }>()(body.customer);
    exactly<{ note?: string | null } | undefined>()(body.shipping);
    exactly<Array<{ sku: string; sizes?: number[] }>>()(body.items);
    exactly<string[] | undefined>()(body.labels);
    exactly<string>()(body.code);
    exactly<Record<string, any> | undefined>()(body.meta);
    exactly<any>()(body.own);
    exactly<Array<typeof UploadedFile> | undefined>()(body.photos);
    const id: string = req.params.id;
    // @ts-expect-error No such field.
    body.custmer;
    // @ts-expect-error It may be missing.
    req.valid.query.page.toFixed();
    res.json(id);
});

// Middleware and handlers that are written elsewhere still fit.
const middleware = (req: rapidfyJs.Request, res: rapidfyJs.Response, next: rapidfyJs.Next) => next();
const create: rapidfyJs.Handler = (req, res) => res.json(req.valid.body.name.length);
app.post('/a', { schema: { body: { name: 'required|string' } } }, middleware, [middleware], create);
app.get('/b', { schema: { query: { q: 'string' } } }, async (req) => {
    // @ts-expect-error The schema has no body.
    req.valid.body;
});
// @ts-expect-error Unknown schema section, next to a known one.
app.post('/c', { schema: { body: { a: 'string' }, headers: {} } }, middleware);

const orderRules = { id: 'required|integer', kind: ['required', 'in:a,b'] } as const;
type Order = rapidfyJs.Infer<typeof orderRules>;
exactly<{ id: number; kind: 'a' | 'b' }>()({} as Order);

const company: rapidfyJs.Infer<{ type: 'required|in:company,person'; taxId: 'required_if:type,company|string' }> = { type: 'company' };
const taxId: string | undefined = company.taxId;
// @ts-expect-error Rules cannot be async.
rapidfyJs.addRule('free', async () => true);
app.put('/d', { schema: { body: orderRules } }, (req) => exactly<Order>()(req.valid.body));

// Without `as const` the texts are not known.
const plainRules = { id: 'required|integer' };
app.put('/e', { schema: { body: plainRules } }, (req) => exactly<any>()(req.valid.body.id));
const options: rapidfyJs.RouteOptions = { schema: { body: { id: 'integer' } } };
app.put('/f', options, (req) => exactly<any>()(req.valid.body));
app.put('/g', { summary: 'No schema' }, (req) => exactly<any>()(req.valid.body));

app.put('/g2', { schema: { body: { id: 'required|integer:32', kind: 'integer:16|in:1,2' } } }, (req) => exactly<{ id: number; kind?: 1 | 2 }>()(req.valid.body));
app.route('/h').post({ schema: { body: { on: 'required|boolean' } } }, (req) => exactly<boolean>()(req.valid.body.on));
app.ws('/i/:room', { schema: { params: { room: 'required|integer' } } }, (socket, req) => { exactly<number>()(req.valid.params.room); });
app.ws('/j', { schema: { query: { since: 'integer' } } }, middleware, (socket, req) => { exactly<number | undefined>()(req.valid.query.since); });

app.get('/k', (req) => {
    const result = req.validate('query', { page: 'required|integer' });
    if (!result.error) exactly<{ page: number }>()(result.validated);
});
