'use strict';

const rapidfyJs = require('rapidfy-js');
const notes = require('./notes.store');

const params = { id: 'required|uuid' };
const text = 'required|string|max:5000';

/** Example module. "npx rapidfy-js add" creates one like it for your own data. */
function noteRoutes({ access, webhooks }) {
    const router = rapidfyJs.Router({ prefix: '/notes', tags: ['Notes'] });
    router.use(access.allow('notes')); // A login, or an API key with the scope notes:read or notes:write.

    router.get('/', {
        summary: 'List my notes',
        schema: { query: { page: 'integer|between:1,10000', limit: 'integer|between:1,100' } },
    }, async (req, res) => {
        const { page = 1, limit = 20 } = req.valid.query;
        const { rows, total } = await notes.list(req.user.sub, { page, limit });
        res.json({ data: rows, page, limit, total });
    });

    router.post('/', {
        summary: 'Add a note',
        schema: { body: { text } },
        responses: { 201: 'The new note' },
    }, async (req, res) => {
        const data = await notes.create(req.user.sub, req.valid.body);
        await webhooks.emit({ userId: req.user.sub }, 'note.created', data);
        res.status(201).json({ data });
    });

    router.get('/:id', {
        summary: 'Show a note',
        schema: { params },
        responses: { 404: 'No note of yours has this id' },
    }, async (req, res) => {
        res.json({ data: found(await notes.find(req.user.sub, req.valid.params.id)) });
    });

    router.patch('/:id', {
        summary: 'Change a note',
        schema: { params, body: { text } },
        responses: { 404: 'No note of yours has this id' },
    }, async (req, res) => {
        const data = found(await notes.update(req.user.sub, req.valid.params.id, req.valid.body));
        await webhooks.emit({ userId: req.user.sub }, 'note.updated', data);
        res.json({ data });
    });

    router.delete('/:id', {
        summary: 'Delete a note',
        schema: { params },
        responses: { 204: 'Deleted', 404: 'No note of yours has this id' },
    }, async (req, res) => {
        found(await notes.remove(req.user.sub, req.valid.params.id));
        await webhooks.emit({ userId: req.user.sub }, 'note.deleted', { id: req.valid.params.id });
        res.sendStatus(204);
    });

    return router;
}

function found(note) {
    if (!note) throw new rapidfyJs.HttpError(404, 'Note not found');
    return note;
}

module.exports = { noteRoutes };
