'use strict';

// One scenario of the comparison with RapidfyJS: node rapidfy.js <scenario> <folder of static files>
const rapidfyJs = require(process.env.RAPIDFY || '..');
const { list, resources } = require('./data');

const [scenario, folder] = process.argv.slice(2);
const app = rapidfyJs();

const items = { items: 'required|array', 'items.*.sku': 'required|string', 'items.*.qty': 'required|integer|min:1' };
const user = { name: 'required|string|max:100', email: 'required|email', age: 'required|integer|min:18', ...items };

const scenarios = {
    json: () => app.get('/json', (req, res) => res.json({ hello: 'world' })),
    param: () => app.get('/users/:id', (req, res) => res.json({ id: req.params.id, q: req.query.q })),
    middleware() {
        for (let i = 0; i < 10; i++) app.use((req, res, next) => { req[`m${i}`] = i; next(); });
        app.get('/json', (req, res) => res.json({ hello: 'world' }));
    },
    routes() {
        for (const name of resources) {
            const router = rapidfyJs.Router();
            const answer = (req, res) => res.json({ name, id: req.params.id });
            router.get('/', answer);
            router.post('/', answer);
            router.get('/:id', answer);
            router.put('/:id', answer);
            router.delete('/:id', answer);
            app.use(`/api/${name}`, router);
        }
    },
    post() {
        app.use(rapidfyJs.json());
        app.post('/users', (req, res) => res.status(201).json(req.body));
    },
    validate() {
        app.use(rapidfyJs.json());
        app.post('/users', { schema: { body: user } }, (req, res) => res.status(201).json(req.valid.body));
    },
    longlist() {
        app.use(rapidfyJs.json());
        app.post('/list', { schema: { body: items } }, (req, res) => res.json({ count: req.valid.body.items.length }));
    },
    large: () => app.get('/list', (req, res) => res.json(list)),
    file: () => app.use('/assets', rapidfyJs.static(folder)),
    upload: () => app.post('/upload', rapidfyJs.formData({ storage: 'memory' }), (req, res) => res.json({ size: req.files.file.size })),
};
scenarios[scenario]();
app.listen(3000, '127.0.0.1');
