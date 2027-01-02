'use strict';

const store = require('./files.store');

/** Removes the content of files that went away with their owner, such as a deleted account. */
function defineFileJobs({ jobs, storage }) {
    jobs.define('remove-content', { schedule: '10m' }, async () => {
        for (const storageKey of await store.findContentToRemove()) await store.removeContent(storageKey, storage);
    });
}

module.exports = { defineFileJobs };
