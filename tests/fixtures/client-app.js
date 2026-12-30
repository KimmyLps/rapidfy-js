'use strict';

const rapidfyJs = require('../..');

/** The API behind tests/types/client. Run `node tests/fixtures/client-app.js` after a change of the generator. */
module.exports = function createApp() {
    const app = rapidfyJs({ logErrors: false });
    app.use(rapidfyJs.json(), rapidfyJs.urlencoded(), rapidfyJs.text());
    app.use('/photos', rapidfyJs.formData({ storage: 'memory', maxFiles: 5 }));
    const echo = (req, res) => res.json({ params: req.params, query: req.query, valid: req.valid, type: req.get('content-type'), token: req.get('x-token') });

    app.get('/orders', {
        summary: 'List orders',
        schema: { query: { status: 'in:open,paid', page: 'integer|min:1', tags: 'array|in:a,b' } },
        responses: { 200: { schema: { 'data.*.id': 'required|integer', 'data.*.note': 'nullable|string', total: 'required|integer' } } },
    }, (req, res) => res.json({ data: [{ id: 1, note: null }], total: 1, valid: req.valid.query }));
    app.post('/orders', {
        summary: 'Create an order',
        description: 'Ends the comment? */ No.',
        schema: { body: { 'customer.email': 'required|email', items: 'required|array', 'items.*.sku': 'required|string', 'items.*.quantity': 'integer', password: 'string|confirmed' } },
        responses: { 201: { schema: { id: 'required|integer' } }, 409: 'Exists' },
    }, (req, res) => res.status(201).json({ id: 7, valid: req.valid.body }));
    app.delete('/orders/:id(\\d+)', { schema: { params: { id: 'required|integer' } }, responses: { 204: 'Deleted' } }, (req, res) => res.sendStatus(204));
    app.get('/files/:name', echo);
    app.get('/tree/*', echo);
    app.put('/photos/:id', { schema: { body: { title: 'required|string', files: 'required|array|file', count: 'integer' } } }, (req, res) => {
        const { files, ...body } = req.valid.body;
        res.json({ ...body, names: files.map((file) => file.filename) });
    });
    app.patch('/text', { requestBody: { content: { 'text/plain': { schema: { type: 'string' } } } }, responses: { 200: { content: { 'text/plain': { schema: { type: 'string' } } } } } }, (req, res) => res.type('txt').send(`${req.body}!`));
    app.post('/payments', { schema: { body: { amount: 'required|integer:32' } } }, rapidfyJs.idempotency(), (req, res) => res.json({ key: req.idempotencyKey }));
    app.post('/drafts', rapidfyJs.idempotency({ required: false }), echo);
    app.get('/pets', { responses: { 200: { schema: { $ref: '#/components/schemas/Pet' } } } }, (req, res) => res.json({ name: 'a', parent: null }));
    app.get('/picture', (req, res) => res.type('png').send(Buffer.from([1, 2, 3])));
    app.get('/secret', { hidden: true }, echo);
    app.docs({
        info: { title: 'Client\ntest' },
        definition: { components: { schemas: {
            Pet: { type: 'object', required: ['name'], properties: { name: { type: 'string' }, parent: { anyOf: [{ $ref: '#/components/schemas/Pet' }, { type: 'null' }] }, 'fur-color': { enum: ['black', "cat's", 3] } } },
            'Strict.Pet': { allOf: [{ $ref: '#/components/schemas/Pet' }, { type: 'object', properties: { age: { type: 'number', nullable: true } } }], description: 'With an age' },
        } } },
    });
    return app;
};

if (require.main === module) module.exports().client(require('path').join(__dirname, '../types/client/api.js')).ready();
