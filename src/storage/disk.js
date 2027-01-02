'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { sendFile } = require('../utils/send-file');
const { checkKey, readSource, describe, notFound } = require('./common');

const isMissing = (err) => ['ENOENT', 'ENOTDIR', 'EISDIR', 'ENAMETOOLONG'].includes(err.code);

/**
 * Keeps files in a folder of this computer. For development, and for applications with one server.
 * s3Files() has the same methods.
 * @param {string} folder - Created with the first file.
 */
function diskFiles(folder) {
    if (typeof folder !== 'string' || !folder) throw new TypeError('diskFiles() needs a folder');
    const root = path.resolve(folder);
    const locate = (key) => path.join(root, ...checkKey(key).split('/'));

    return {
        async save(file, options) {
            const { buffer, filePath, key, type } = readSource(file, options);
            const target = locate(key);
            await fs.promises.mkdir(path.dirname(target), { recursive: true });
            // Under another name until it is complete, so that nobody reads half a file. Keys cannot start with a dot.
            const unfinished = path.join(path.dirname(target), `.${crypto.randomUUID()}`);
            try {
                if (buffer) await fs.promises.writeFile(unfinished, buffer);
                else await fs.promises.copyFile(filePath, unfinished, fs.constants.COPYFILE_FICLONE);
                const { size } = await fs.promises.stat(unfinished);
                await fs.promises.rename(unfinished, target);
                return { key, size, type };
            } catch (err) {
                await fs.promises.rm(unfinished, { force: true });
                throw err;
            }
        },

        async send(res, key, options) {
            checkKey(key);
            const { type, disposition } = describe(key, options);
            await sendFile(res.req, res, key, {
                root,
                headers: {
                    'Content-Type': type,
                    'Content-Disposition': disposition,
                    'X-Content-Type-Options': 'nosniff',
                    'Cache-Control': res.getHeader('Cache-Control') || 'private, no-cache',
                },
            });
        },

        async read(key) {
            const location = locate(key);
            let handle;
            try {
                handle = await fs.promises.open(location, 'r');
                if ((await handle.stat()).isFile()) return handle.createReadStream();
            } catch (err) {
                if (handle) await handle.close();
                throw isMissing(err) ? notFound(err) : err;
            }
            await handle.close();
            throw notFound();
        },

        async remove(key) {
            try {
                await fs.promises.unlink(locate(key));
            } catch (err) {
                if (!isMissing(err)) throw err;
            }
        },

        /** A file on a disk has no address of its own, so send() has to answer. */
        async link(key) {
            checkKey(key);
            return null;
        },
    };
}

module.exports = diskFiles;
