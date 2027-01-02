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

const cache = rapidfyJs.cache({ store: rapidfyJs.redisCache(createClient(), { prefix: 'a:' }), expiresIn: '10m', maxSize: '2mb' });
app.get('/products/:id', cache.route({ expiresIn: 60, groups: (req) => ['products', req.params.id], user: false }), (req, res) => res.json(req.params.id));
app.get('/orders', cache.route({ groups: 'orders', user: (req) => req.user.sub, key: (req) => req.get('accept-language') }), (req, res) => res.json(null));
cache.clear('products', 7).then(() => cache.clearAll());
rapidfyJs.cache({ store: rapidfyJs.redisCache(new IORedis.Redis()) }).route();
rapidfyJs.cache({ store: rapidfyJs.memoryCache({ maxSize: '10mb' }) });
// @ts-expect-error Unknown option.
cache.route({ ttl: 5 });

const sessions = rapidfyJs.auth({ secret: 'a', sessions: { store: rapidfyJs.redisSessions(createClient(), { prefix: 'a:' }), expiresIn: '7d', reuseWindow: 5, instantLogout: false } });
rapidfyJs.auth({ secret: 'a', sessions: { store: rapidfyJs.redisSessions(new IORedis.Redis()) } });
rapidfyJs.auth({ secret: 'a', sessions: { store: rapidfyJs.memorySessions() } });
app.post('/login', async (req, res) => {
    const { token: access, refreshToken, refreshExpiresIn } = await sessions.login({ sub: 1, roles: ['admin'] });
    res.cookie('refresh', refreshToken, { maxAge: refreshExpiresIn }).json({ access: access.trim() });
});
app.post('/refresh', async (req, res) => res.json(await sessions.refresh(req.cookies.refresh, async ({ sub }) => (sub === 1 ? { roles: [] } : null))));
sessions.logout(undefined).then(() => sessions.logoutAll(1));
// @ts-expect-error The user is missing.
sessions.login({ roles: [] });

app.ws('/chat/:room', (socket, req) => {
    const room: string = req.params.room;
    // @ts-expect-error The path has no such parameter.
    req.params.missing;
    socket.join(room).onMessage((text) => socket.broadcast(room, { text })).onClose((code, reason) => reason.repeat(code));
});
const google = rapidfyJs.oauth({ provider: 'google', clientId: 'a', clientSecret: 'b', callbackUrl: 'https://a.com/callback', secret: 'a', params: { prompt: 'select_account' } });
app.get('/login/google', (req, res) => google.start(req, res, { data: { to: '/' } }));
app.get('/callback', async (req, res) => { const { id, email, data } = await google.finish<{ to: string }>(req, res); res.json({ id: id.trim(), email: email?.trim() }).redirect(data.to); });
app.post('/callback/:name', { schema: { body: { code: 'string', state: 'required|string' } } }, async (req, res) => { res.json((await google.finish(req, res, req.valid.body)).emailAuthoritative); });
rapidfyJs.oauth({ provider: { name: 'line', authorizeUrl: 'https://a.com', tokenUrl: 'https://a.com', getProfile: async ({ get }) => ({ id: (await get('https://a.com/me')).userId }) }, clientId: 'a', clientSecret: 'b', callbackUrl: 'https://a.com', secret: 'a' });
// @ts-expect-error Unknown provider.
rapidfyJs.oauth({ provider: 'gogle', clientId: 'a', clientSecret: 'b', callbackUrl: 'https://a.com', secret: 'a' });
const secondStep = rapidfyJs.twoFactor({ issuer: 'My App', secret: ['a', 'b'], challengeExpiresIn: '5m' });
app.post('/login/code', { schema: { body: { challenge: 'required|string', code: 'required|string' } } }, (req, res) => {
    const { userId } = secondStep.readChallenge<{ userId: string }>(req.valid.body.challenge);
    const { encryptedKey, qrCode } = secondStep.create(userId);
    const step: number | null = secondStep.verify(req.valid.body.code, encryptedKey);
    res.json({ step, qrCode: qrCode.length, hash: secondStep.hashRecoveryCode(secondStep.createRecoveryCodes(8).codes[0]!) });
});
// @ts-expect-error the issuer is missing
rapidfyJs.twoFactor({ secret: 'a' });
const storage: rapidfyJs.FileStorage = process.env.S3_BUCKET
    ? rapidfyJs.s3Files({ bucket: 'a', endpoint: 'https://a.com', credentials: async () => ({ accessKeyId: 'a', secretAccessKey: 'b' }) })
    : rapidfyJs.diskFiles('files');
app.post('/files', { schema: { body: { file: 'required|file' } } }, async (req, res) => {
    const { file } = req.valid.body;
    const { key, size } = await storage.save(Array.isArray(file) ? file[0]! : file);
    const link: string | null = await storage.link(key, { expiresIn: '1h', filename: 'a.pdf', inline: true });
    res.json({ size: size.toFixed(), link });
    (await storage.read(key)).destroy();
    await storage.remove(key);
});
app.get('/files/:key', (req, res) => storage.send(res, req.params.key, { type: 'image/png', inline: true }));
// @ts-expect-error the credentials are missing
rapidfyJs.s3Files({ bucket: 'a', region: 'eu-central-1' });
const keys = rapidfyJs.apiKeys({ prefix: 'shop', find: async (hash) => (hash ? { id: 1, scopes: ['a'], expiresAt: new Date() } : null) });
app.get('/keys/:id', keys.requireKey, keys.requireScope('a', { or: auth.requireLogin }), keys.requireScope((req) => (req.method === 'GET' ? 'a:read' : 'a:write')), (req, res) => res.json({ start: keys.create().start, shop: req.apiKey.shopId }));
// @ts-expect-error find is missing
rapidfyJs.apiKeys({ prefix: 'shop' });
app.post('/hooks/:shop', rapidfyJs.receiveWebhook({ provider: 'stripe', secret: async (req) => (req.params.shop ? ['a', 'b'] : null), tolerance: '1m' }), (req, res) => res.json({ id: req.webhook?.id, at: req.webhook?.timestamp?.getTime() }));
rapidfyJs.receiveWebhook({ secret: 'a', provider: { encoding: 'hex', read: (req) => ({ id: req.get('x-id'), signatures: [req.get('x-signature') ?? ''] }) } });
// @ts-expect-error Unknown provider.
rapidfyJs.receiveWebhook({ secret: 'a', provider: 'strip' });
const outgoing = rapidfyJs.webhooks({ secret: 'a', timeout: 5000, allowLocal: true });
outgoing.send({ url: 'https://a.com', id: 'a', secret: outgoing.secretOf('a'), body: { type: 'a' } }).then(({ status }) => status.toFixed(), (err: rapidfyJs.WebhookError) => err.answerStatus?.toFixed());
// @ts-expect-error the id is missing
outgoing.send({ url: 'https://a.com', secret: 'a', body: {} });
app.ws('/a/:id', { json: true, maxPayload: '64kb', origin: ['https://a.com'] }, auth.requireLogin, (socket, req) => { auth.closeOnExpiry(socket); socket.join(7).send(req.params.id); });
app.ws('/b', auth.requireLogin, auth.requireRole('admin'), (socket) => socket.close(4000, 'bye'));
app.ws('/c', { heartbeat: 0 }, (socket) => { socket.send(Buffer.from('a')); });
// @ts-expect-error Unknown option.
app.ws('/d', { jsn: true }, () => {});
for (const socket of app.sockets) socket.terminate();
const online: number = app.sockets.onCount((room, count) => room.repeat(count)).count(7);
const reached: number = app.sockets.broadcast('news', [1], { except: app.sockets.in('news')[0] });
const closed: number = app.sockets.closeRoom(7, 4004, 'Room deleted') + app.sockets.closeRoom('news');
app.sockets.use(rapidfyJs.redisBroker(createClient())).broadcast('news', 1);
rapidfyJs().sockets.use(rapidfyJs.redisBroker(new IORedis.Redis(), { channel: 'shop', timeout: 500 }));
rapidfyJs().sockets.use({ publish: (message) => message.byteLength, subscribe: (onMessage) => { onMessage(new Uint8Array(1)); } });
// @ts-expect-error A broker needs both methods.
rapidfyJs().sockets.use({ publish() {} });
require('http').createServer(app.handleRequest).on('upgrade', app.handleUpgrade);

const mailer: rapidfyJs.Plugin<{ from: string }> = {
    name: 'mailer',
    register(target, options) {
        target.onStart(async () => options.from.trim());
        target.extend({
            request: { get isThai() { return this.accepts('th'); } },
            response: { ok(data: unknown) { return this.status(200).json(data); } },
        });
    },
};
app.register(mailer, { from: 'a@b.com' }).register((target) => { target.get('/health', (req, res) => res.send('ok')); });
// @ts-expect-error An option is missing.
app.register(mailer, {});
app.ready().then(() => app.hasPlugin('mailer'));

const jobs = rapidfyJs.jobs({ store: rapidfyJs.redisJobs(createClient(), { prefix: 'shop:' }), onError: (err, job, next) => { if (job && !next) job.name.trim(); } });
const receipt = jobs.define('receipt', { attempts: 5, backoff: '10s', timeout: 60000 }, async ({ orderId }: { orderId: number }, { signal, attempt }) => fetch(`/${orderId.toFixed()}`, { signal }).then(() => attempt.toFixed()));
receipt.add({ orderId: 1 }, { delay: '10m', id: 1 }).then(({ id, added }) => (added ? receipt.remove(id) : receipt.retry(id)));
receipt.failed({ limit: 5 }).then(([job]) => job.data.orderId.toFixed() + job.error.message);
// @ts-expect-error The data has the wrong type.
receipt.add({ orderId: 'a' });
// @ts-expect-error The data is missing.
receipt.add();
jobs.define('report', { schedule: '0 8 * * *', timezone: 'Asia/Bangkok', catchUp: false }, (data, job) => job.scheduledFor?.getTime()).add();
// @ts-expect-error Unknown option.
jobs.define('a', { retries: 5 }, () => {});
rapidfyJs.jobs({ store: rapidfyJs.redisJobs(new IORedis.Redis()) }).start();
rapidfyJs.jobs({ store: rapidfyJs.memoryJobs() }).stop({ timeout: 5 });
app.register(jobs);
app.observe({ service: 'shop', traces: { endpoint: 'http://localhost:4318', sampleRate: 0.1 }, metrics: { guard: auth.requireLogin }, logs: { level: 'debug' }, skip: (req) => req.pathname === '/health' });
app.get('/price', async (req, res) => {
    const price: number = await req.trace('price', { items: 2 }, async (span) => { span.set('currency', 'THB'); return 7; });
    const same: string = app.trace('text', (span) => span.traceparent);
    req.log.info('Price', { price, same });
    req.log.error('Failed', new Error(req.traceId));
    res.json(price);
});
app.metrics.counter('orders_total', { help: 'Orders' }).add(1, { method: 'card' });
app.metrics.histogram('size', { buckets: [1, 2] }).record(1);
app.metrics.onCollect(() => app.metrics.gauge('jobs').set(1)).text().then((text: string) => app.log.debug(text));
// @ts-expect-error Unknown option.
app.observe({ trace: true });
// @ts-expect-error Unknown log level.
app.observe({ logs: { level: 'loud' } });

app.get('/report', { timeout: 5000 }, async (req, res) => { res.json(await (await fetch('https://a.com', { signal: req.signal })).json()); });
app.post('/pay', rapidfyJs.idempotency({ expiresIn: '7d', user: (req) => req.user.id, keepAnswer: (status) => status < 400 }), (req, res) => { res.json(req.idempotencyKey?.length); });
app.use(rapidfyJs.idempotency({ required: false, store: rapidfyJs.redisIdempotency(createClient(), { prefix: 'pay:' }) }));
rapidfyJs.idempotency({ store: rapidfyJs.redisIdempotency(new IORedis.Redis()) });
rapidfyJs({ timeout: 30_000 });
// @ts-expect-error A store needs all methods.
rapidfyJs.idempotency({ store: { start: () => null } });

// ------------------------------------------------------------ sql and table()
interface Note { id: string; userId: string; text: string; createdAt: Date }
async function queries(id: string) {
    const notes = rapidfyJs.table<Note>('notes', { camelCase: true, columns: ['id', 'text'] });
    const found: Note | undefined = await notes.first({ id, userId: ['a', 'b'] });
    const { rows, total }: { rows: Note[]; total: number } = await notes.paginate({ where: [{ id }, rapidfyJs.sql`text <> ''`], orderBy: { createdAt: 'desc' } });
    await notes.update({ id }, { text: rapidfyJs.sql`upper(text)` });
    const result = await rapidfyJs.sql<{ total: number }>`SELECT count(*) AS total FROM ${rapidfyJs.sql.name('notes')}`;
    const count: number = result[0].total + result.count;
    await rapidfyJs.transaction(async (client, tx) => {
        const inserted: Note = await tx.table(notes).insert({ text: 'a' });
        await tx.sql`SELECT ${inserted.id}`;
    });
    // @ts-expect-error A column that does not exist
    await notes.first({ title: 'a' });
    // @ts-expect-error The wrong type
    await notes.insert({ text: 1 });
    // @ts-expect-error A direction that does not exist
    await notes.find({ orderBy: { text: 'up' } });
    const untyped = await rapidfyJs.table('anything').first({ a: 1 });
    return [found, rows, total, count, untyped.b];
}
void queries;
