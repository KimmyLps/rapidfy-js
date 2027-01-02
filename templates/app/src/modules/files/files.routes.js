'use strict';

const rapidfyJs = require('rapidfy-js');
const { limitsOf } = require('../../limits');
const { lockOwner } = require('../../owner');
const audit = require('../audit-log/audit-log.store');
const files = require('./files.store');

const MAX_FILE = 10 * 1024 ** 2;

const params = { id: 'required|uuid' };
const notFound = { 404: 'There is no such file' };

/** Uploaded files. `guards` from src/access.js say who gets in, and whose files they are. */
function fileRoutes({ prefix = '/files', guards, limit, storage, webhooks }) {
    const router = rapidfyJs.Router({ prefix, tags: ['Files'] });
    router.use(guards);
    router.use(limit('upload', 30, { key: (req) => req.actor.id, skip: (req) => req.method !== 'POST' }));
    // The upload waits in a temporary folder until the request has been checked. It is deleted after the answer.
    router.use(rapidfyJs.formData({ maxFileSize: MAX_FILE, autoCleanup: true }));

    router.get('/', {
        summary: 'List the files',
        schema: { query: { page: 'integer|between:1,10000', limit: 'integer|between:1,100' } },
    }, async (req, res) => {
        const { page = 1, limit: perPage = 20 } = req.valid.query;
        const { rows, total } = await files.list(req.owner, { page, limit: perPage });
        res.json({ data: rows.map(show), page, limit: perPage, total });
    });

    router.post('/', {
        summary: 'Upload a file',
        description: 'As multipart/form-data, up to 10 MB. With isPublic, everyone can open it at its publicUrl.',
        schema: { body: { file: 'required|file', isPublic: 'boolean' } },
        responses: { 201: 'The new file', 413: 'The file is too large, or there is no space left' },
        timeout: 120_000, // For slow connections.
    }, async (req, res) => {
        const { file, isPublic } = req.valid.body;
        if (Array.isArray(file)) throw new rapidfyJs.HttpError(400, 'Send one file at a time');
        const { fileBytes } = await limitsOf(req.owner);
        const checkSpace = async (tx) => {
            if (await files.usedBytes(req.owner, tx) + file.size > fileBytes) throw new rapidfyJs.HttpError(413, 'There is no space left for files. Delete some first.');
        };
        await checkSpace();
        const { key, size, type } = await storage.save(file);
        let data;
        try {
            data = show(await rapidfyJs.transaction(async (client, tx) => {
                await lockOwner(tx, req.owner);
                await checkSpace(tx); // Again, because others can have arrived during the upload.
                return files.create(req.owner, { name: file.filename || 'file', type, size, isPublic, storageKey: key, createdBy: req.user?.sub }, tx);
            }));
        } catch (err) {
            await storage.remove(key); // Otherwise nobody would know about it.
            throw err;
        }
        await webhooks.emit(req.owner, 'file.created', data);
        res.status(201).json({ data });
    });

    router.get('/:id', { summary: 'Show what is known about a file', schema: { params }, responses: notFound }, async (req, res) => {
        res.json({ data: show(found(await files.find(req.owner, req.valid.params.id))) });
    });

    router.get('/:id/content', {
        summary: 'Open a file',
        description: 'Images, PDF, audio, video and plain text can be shown by a browser. Everything else is a download.',
        schema: { params },
        responses: { 200: 'The content', ...notFound },
    }, async (req, res) => {
        const { name, type, storageKey } = found(await files.findStored(req.owner, req.valid.params.id));
        await storage.send(res, storageKey, { type, filename: name, inline: true });
    });

    router.patch('/:id', {
        summary: 'Make a file public or private',
        schema: { params, body: { isPublic: 'required|boolean' } },
        responses: { 403: 'Somebody else has uploaded it', ...notFound },
    }, async (req, res) => {
        const { id, name } = mayChange(req, found(await files.findStored(req.owner, req.valid.params.id)));
        const { isPublic } = req.valid.body;
        const data = await audit.record(req, isPublic ? 'file.published' : 'file.unpublished', (tx) => files.update(req.owner, id, { isPublic }, tx), () => ({ targetId: id, details: { name } }));
        res.json({ data: show(found(data)) });
    });

    router.delete('/:id', {
        summary: 'Delete a file',
        schema: { params },
        responses: { 204: 'Deleted', 403: 'Somebody else has uploaded it', ...notFound },
    }, async (req, res) => {
        const { id, name, storageKey } = mayChange(req, found(await files.findStored(req.owner, req.valid.params.id)));
        await audit.record(req, 'file.deleted', (tx) => files.remove(req.owner, id, tx), () => ({ targetId: id, details: { name } }));
        await files.removeContent(storageKey, storage).catch(() => {}); // If the storage does not answer, a job tries again later.
        await webhooks.emit(req.owner, 'file.deleted', { id });
        res.sendStatus(204);
    });

    return router;
}

/** Public files of all owners, for everyone who has the address, such as <img src="...">. */
function publicFileRoutes({ storage }) {
    const router = rapidfyJs.Router({ prefix: '/public-files', tags: ['Files'] });

    router.get('/:id', {
        summary: 'Open a public file',
        description: 'Needs no login. Images, PDF, audio, video and plain text can be shown by a browser. Everything else is a download.',
        schema: { params },
        responses: { 200: 'The content', 404: 'There is no such file, or it is private' },
    }, async (req, res) => {
        const { name, type, storageKey } = found(await files.findPublic(req.valid.params.id));
        // Browsers and proxies can keep it for an hour, also after it became private.
        res.set('Cache-Control', 'public, max-age=3600');
        await storage.send(res, storageKey, { type, filename: name, inline: true });
    });

    return router;
}

/** Among several people, each changes the files they have uploaded. For those of others, a role or key needs files:manage. */
function mayChange(req, file) {
    const isOwn = req.user && file.createdBy === req.user.sub;
    if (req.permissions && req.owner.type !== 'user' && !isOwn && !req.permissions.includes('files:manage')) {
        throw new rapidfyJs.HttpError(403, 'Somebody else has uploaded this file. You need the permission files:manage');
    }
    return file;
}

function found(file) {
    if (!file) throw new rapidfyJs.HttpError(404, 'File not found');
    return file;
}

const show = (file) => ({ ...file, publicUrl: file.isPublic ? `/api/public-files/${file.id}` : null });

module.exports = { fileRoutes, publicFileRoutes };
