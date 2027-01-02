'use strict';

const rapidfyJs = require('rapidfy-js');
const files = require('./files.store');

const MB = 1024 ** 2;
const MAX_FILE = 10 * MB;
const MAX_PER_USER = 500 * MB;

const params = { id: 'required|uuid' };

/** Files of users. Everyone can open those that their owner made public, and only the owner all others. */
function fileRoutes({ auth, limit, storage }) {
    const router = rapidfyJs.Router({ prefix: '/files', tags: ['Files'] });

    // Without requireLogin, because visitors see public files too.
    router.get('/:id/content', {
        summary: 'Open a file',
        description: 'A public file needs no login. Images, PDF, audio, video and plain text can be shown by a browser. Everything else is a download.',
        schema: { params },
        responses: { 200: 'The content', 404: 'There is no such file, or it is private and not yours' },
    }, auth.optionalLogin, async (req, res) => {
        const { name, type, isPublic, storageKey } = found(await files.findOpen(req.user?.sub, req.valid.params.id));
        // Browsers and proxies can keep a public file for an hour, also after it became private.
        if (isPublic) res.set('Cache-Control', 'public, max-age=3600');
        await storage.send(res, storageKey, { type, filename: name, inline: true });
    });

    // The middleware of a router runs for all of its routes, so those for the owner have one of their own.
    const own = rapidfyJs.Router();
    own.use(auth.requireLogin);
    own.use(limit('upload', 30, { key: (req) => req.user.sub, skip: (req) => req.method !== 'POST' }));
    // The upload waits in a temporary folder until the request has been checked. It is deleted after the answer.
    own.use(rapidfyJs.formData({ maxFileSize: MAX_FILE, autoCleanup: true }));

    own.get('/', {
        summary: 'List my files',
        schema: { query: { page: 'integer|between:1,10000', limit: 'integer|between:1,100' } },
    }, async (req, res) => {
        const { page = 1, limit: perPage = 20 } = req.valid.query;
        const { rows, total } = await files.list(req.user.sub, { page, limit: perPage });
        res.json({ data: rows, page, limit: perPage, total });
    });

    own.post('/', {
        summary: 'Upload a file',
        description: 'As multipart/form-data, up to 10 MB. Only you can open it, unless isPublic is true.',
        schema: { body: { file: 'required|file', isPublic: 'boolean' } },
        responses: { 201: 'The new file', 413: 'The file is too large, or there is no space left for your files' },
        timeout: 120_000, // For slow connections.
    }, async (req, res) => {
        const { file, isPublic } = req.valid.body;
        if (Array.isArray(file)) throw new rapidfyJs.HttpError(400, 'Send one file at a time');
        if (await files.usedBytes(req.user.sub) + file.size > MAX_PER_USER) {
            throw new rapidfyJs.HttpError(413, 'There is no space left for your files. Delete some first.');
        }
        const { key, size, type } = await storage.save(file);
        try {
            const data = await files.create(req.user.sub, { name: file.filename || 'file', type, size, isPublic, storageKey: key });
            res.status(201).json({ data });
        } catch (err) {
            await storage.remove(key); // Otherwise nobody would know about it.
            throw err;
        }
    });

    own.get('/:id', {
        summary: 'Show what is known about a file',
        schema: { params },
        responses: { 404: 'No file of yours has this id' },
    }, async (req, res) => {
        res.json({ data: found(await files.find(req.user.sub, req.valid.params.id)) });
    });

    own.patch('/:id', {
        summary: 'Make a file public or private',
        schema: { params, body: { isPublic: 'required|boolean' } },
        responses: { 404: 'No file of yours has this id' },
    }, async (req, res) => {
        res.json({ data: found(await files.update(req.user.sub, req.valid.params.id, req.valid.body)) });
    });

    own.delete('/:id', {
        summary: 'Delete a file',
        schema: { params },
        responses: { 204: 'Deleted', 404: 'No file of yours has this id' },
    }, async (req, res) => {
        const { id, storageKey } = found(await files.findStored(req.user.sub, req.valid.params.id));
        // The content first: if this fails, the file is still in the list and can be deleted again.
        await storage.remove(storageKey);
        await files.remove(req.user.sub, id);
        res.sendStatus(204);
    });

    router.use(own);
    return router;
}

function found(file) {
    if (!file) throw new rapidfyJs.HttpError(404, 'File not found');
    return file;
}

module.exports = { fileRoutes };
