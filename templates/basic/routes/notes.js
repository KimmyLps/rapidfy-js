'use strict';

const rapidfyJs = require('rapidfy-js');

const router = rapidfyJs.Router({ prefix: '/notes', tags: ['Notes'] });

// Kept in memory, so notes are gone after a restart. For databases, see
// https://github.com/KimmyLps/rapidfy-js/blob/main/docs/databases.md
const notes = new Map();
let nextId = 1;

router.get('/', { summary: 'List notes' }, (req, res) => {
    res.json({ data: [...notes.values()] });
});

router.post('/', {
    summary: 'Add a note',
    schema: { body: { text: 'required|string|max:500' } },
    responses: { 201: 'The new note' },
}, (req, res) => {
    const note = { id: nextId++, text: req.valid.body.text };
    notes.set(note.id, note);
    res.status(201).json({ data: note });
});

router.delete('/:id', {
    summary: 'Delete a note',
    schema: { params: { id: 'required|integer' } },
    responses: { 204: 'Deleted', 404: 'No note has this id' },
}, (req, res) => {
    if (!notes.delete(req.valid.params.id)) throw new rapidfyJs.HttpError(404, 'Note not found');
    res.sendStatus(204);
});

module.exports = router;
