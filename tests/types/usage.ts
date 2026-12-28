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

const auth = rapidfyJs.auth<{ id: number; level: string }>({
    secret: ['a', Buffer.from('b')], expiresIn: '15m', loadUser: async (claims) => (claims.sub ? { id: 1, level: 'admin' } : null), getRoles: (user) => user.level,
});
app.get('/me/:id', auth.requireLogin, auth.requireRole('admin'), (req, res) => res.json(req.params.id));
app.group('/staff', auth.requireRole('admin', 'editor'), (staff) => { staff.get('/', (req, res) => res.json(req.user)); });
const token: string = auth.sign({ sub: 1, roles: ['admin'] }, { expiresIn: 60 });
auth.verify(token).exp?.toFixed();
rapidfyJs.hashPassword('x').then((hash) => rapidfyJs.verifyPassword('x', hash)).then((ok: boolean) => ok);
// @ts-expect-error A secret is required.
rapidfyJs.auth({});

import { createClient } from 'redis';
import IORedis = require('ioredis');
app.use(rapidfyJs.rateLimit({ store: rapidfyJs.redisStore(createClient()), passOnStoreError: true }));
app.use(rapidfyJs.rateLimit({ store: rapidfyJs.redisStore(new IORedis.Redis(), { prefix: 'a:', timeout: 500 }) }));
