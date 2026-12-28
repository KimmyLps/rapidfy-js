'use strict';

const path = require('path');
const rapidfyJs = require('../..');

const app = rapidfyJs();

app.use(rapidfyJs.requestId());
app.use(rapidfyJs.logger());
app.use(rapidfyJs.secureHeaders());
app.use(rapidfyJs.cors({ origin: ['http://example.com', 'http://anotherdomain.com'] }));
app.use(rapidfyJs.compress());
app.use(rapidfyJs.json());
app.use(rapidfyJs.urlencoded());
app.use(rapidfyJs.xml());
app.use(rapidfyJs.static(path.join(__dirname, '../public')));

const users = new Map([[1, { id: 1, name: 'Kimmy', email: 'kimmy@example.com', role: 'admin' }]]);
let nextId = 2;

const requireToken = (req, res, next) => {
    if (req.bearerToken() !== 'demo-token') throw new rapidfyJs.HttpError(401, 'Send the token "demo-token"');
    next();
};

// Everything in this router shares the prefix and appears under "Users" in the documentation.
const api = rapidfyJs.Router({ prefix: '/api/v1', tags: ['Users'] });

api.get('/users', {
    summary: 'List users',
    schema: { query: { search: 'string|max:100', role: 'in:admin,member', limit: 'integer|between:1,100' } },
}, (req, res) => {
    const { search = '', role, limit = 20 } = req.valid.query;
    const found = [...users.values()].filter((user) => user.name.toLowerCase().includes(search.toLowerCase()) && (!role || user.role === role));
    res.json({ data: found.slice(0, limit), total: found.length });
});

api.get('/users/:id', {
    summary: 'Get a user',
    schema: { params: { id: 'required|integer' } },
    responses: { 200: 'The user', 404: 'No user has this id' },
}, (req, res) => {
    const user = users.get(req.valid.params.id);
    if (!user) throw new rapidfyJs.HttpError(404, 'User not found');
    res.json({ data: user });
});

api.post('/users', {
    summary: 'Create a user',
    description: 'The password is checked but never sent back.',
    schema: {
        body: {
            name: 'required|string|max:255',
            email: 'required|email',
            password: 'required|string|min:8',
            role: 'in:admin,member',
            birthday: 'date_format:YYYY-MM-DD',
        },
    },
    responses: { 201: { description: 'Created', schema: { 'data.id': 'required|integer', 'data.name': 'required|string', 'data.email': 'required|email' } } },
}, (req, res) => {
    const { password, ...input } = req.valid.body;
    const user = { id: nextId++, role: 'member', ...input };
    users.set(user.id, user);
    res.status(201).json({ data: user });
});

api.delete('/users/:id', {
    summary: 'Delete a user',
    security: [{ token: [] }],
    schema: { params: { id: 'required|integer' } },
    responses: { 204: 'Deleted', 401: 'The token is missing or wrong', 404: 'No user has this id' },
}, requireToken, (req, res) => {
    if (!users.delete(req.valid.params.id)) throw new rapidfyJs.HttpError(404, 'User not found');
    res.sendStatus(204);
});

api.post('/upload', {
    summary: 'Upload images',
    tags: ['Files'],
    schema: { body: { title: 'string|max:100', image: 'required|file|mimes:image/png,image/jpeg|max:5mb' } },
}, (req, res) => {
    const { title, image } = req.valid.body;
    res.status(201).json({ title, fileName: image.filename, size: image.size });
});

api.get('/clock', { summary: 'Stream the time', tags: ['Realtime'], description: 'Server-Sent Events, one per second. Open it with `EventSource`.' }, (req, res) => {
    const stream = res.sse();
    const timer = setInterval(() => stream.send({ time: new Date().toISOString() }), 1000);
    stream.onClose(() => clearInterval(timer));
});

app.use('/api/v1/upload', rapidfyJs.formData({
    uploadDir: path.join(__dirname, 'uploads'),
    maxFileSize: '10mb',
    maxFiles: 5,
    autoCleanup: true,
}));
app.use(api);

app.docs({
    info: { title: 'RapidfyJS example API', version: '1.0.0', description: 'A small API that shows what the framework does. Delete a user with the token `demo-token`.' },
    securitySchemes: { token: { type: 'http', scheme: 'bearer' } },
});

app.enableGracefulShutdown();

const port = process.env.PORT || 3000;
app.listen(port, () => {
    console.log(`Server is running on http://localhost:${port}, documentation on http://localhost:${port}/docs`);
});
