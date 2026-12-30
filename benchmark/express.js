'use strict';

// One scenario of the comparison with Express: node express.js <scenario> <folder of static files>
const express = require('express');
const multer = require('multer');
const { z } = require('zod');
const { list, resources } = require('./data');

const [scenario, folder] = process.argv.slice(2);
const app = express();
// RapidfyJS sends neither by default, so Express does not have to do this work either.
app.set('etag', false);
app.disable('x-powered-by');

const items = z.array(z.object({ sku: z.string().min(1), qty: z.int().min(1) })).min(1);
const user = z.object({ name: z.string().min(1).max(100), email: z.email(), age: z.int().min(18), items });

function validate(schema) {
    return (req, res, next) => {
        const result = schema.safeParse(req.body);
        if (!result.success) return res.status(400).json(result.error.issues);
        req.data = result.data;
        return next();
    };
}

const scenarios = {
    json: () => app.get('/json', (req, res) => res.json({ hello: 'world' })),
    param: () => app.get('/users/:id', (req, res) => res.json({ id: req.params.id, q: req.query.q })),
    middleware() {
        for (let i = 0; i < 10; i++) app.use((req, res, next) => { req[`m${i}`] = i; next(); });
        app.get('/json', (req, res) => res.json({ hello: 'world' }));
    },
    routes() {
        for (const name of resources) {
            const router = express.Router();
            const answer = (req, res) => res.json({ name, id: req.params.id });
            router.get('/', answer).post('/', answer).get('/:id', answer).put('/:id', answer).delete('/:id', answer);
            app.use(`/api/${name}`, router);
        }
    },
    post: () => app.use(express.json()).post('/users', (req, res) => res.status(201).json(req.body)),
    validate: () => app.use(express.json()).post('/users', validate(user), (req, res) => res.status(201).json(req.data)),
    longlist: () => app.use(express.json({ limit: '1mb' })).post('/list', validate(z.object({ items })), (req, res) => res.json({ count: req.data.items.length })),
    large: () => app.get('/list', (req, res) => res.json(list)),
    file: () => app.use('/assets', express.static(folder)),
    upload: () => app.post('/upload', multer({ storage: multer.memoryStorage() }).single('file'), (req, res) => res.json({ size: req.file.size })),
};
scenarios[scenario]();
app.listen(3000, '127.0.0.1');
