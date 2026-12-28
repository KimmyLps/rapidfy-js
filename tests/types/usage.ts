import rapidfyJs = require('../..');

const app = rapidfyJs({ trustProxy: 1 });
app.use(rapidfyJs.json({ limit: '2mb' }), rapidfyJs.static('public', { spa: true }));
app.use('/api', rapidfyJs.rateLimit({ max: 10 }));

app.get('/users/:id/posts/:postId', (req, res) => {
    const id: string = req.params.id + req.params.postId;
    // @ts-expect-error The path has no such parameter.
    req.params.missing;
    res.status(200).json({ id });
});
app.post('/users', { summary: 'Create', schema: { body: { name: 'required|string', tag: ['string', /^a|b$/] } } }, async (req, res) => {
    res.status(201).json(req.valid.body);
});
// @ts-expect-error Unknown schema section.
app.post('/x', { schema: { headers: {} } }, (req, res) => res.json(1));

const router = rapidfyJs.Router({ prefix: '/v1' });
router.route('/a').get((req, res) => res.send('a')).post((req, res) => res.sendStatus(204));
router.use((err: Error, req: rapidfyJs.Request, res: rapidfyJs.Response, next: rapidfyJs.Next) => next(err));
app.use('/admin', (req, res, next) => next(), router);
app.group('/g', (req, res, next) => next(), (group) => { group.get('/', (req, res) => res.json(null)); });
app.docs({ ui: 'rapidfy', info: { title: 'T' } }).onClose(() => rapidfyJs.disconnectDB());

const result = app.get('/v', (req) => {
    const checked = req.validate<{ a: string }>('body', { a: 'required' });
    if (checked.error) throw new rapidfyJs.HttpError(400, 'Bad', { details: checked.errors });
    const a: string = checked.validated.a;
    return a;
});
const server = result.listen(3000, () => {});
server.close();
