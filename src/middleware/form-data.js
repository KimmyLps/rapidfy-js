'use strict';

const Busboy = require('busboy');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pipeline } = require('stream/promises');
const HttpError = require('../core/HttpError');
const parseBytes = require('../utils/bytes');

/** A name nobody else uses, so that two uploads called "photo.jpg" never overwrite each other. */
function uniqueName(info) {
    const extension = path.extname(info.filename || '').toLowerCase();
    return crypto.randomUUID() + (/^\.[a-z0-9]{1,10}$/.test(extension) ? extension : '');
}

function append(target, name, value) {
    const key = name.endsWith('[]') && name.length > 2 ? name.slice(0, -2) : name;
    if (key === '__proto__') return;
    const exists = Object.prototype.hasOwnProperty.call(target, key);
    if (!exists) target[key] = key === name ? value : [value];
    else if (Array.isArray(target[key])) target[key].push(value);
    else target[key] = [target[key], value];
}

async function readStream(stream) {
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    return Buffer.concat(chunks);
}

/**
 * Parse multipart/form-data body (file uploads). Text fields go to req.body and files to req.files.
 * @param {object} [options]
 * @param {string} [options.uploadDir] - Defaults to the system's temporary folder.
 * @param {'disk'|'memory'} [options.storage='disk'] - 'memory' puts the content in file.buffer.
 * @param {number|string} [options.maxFileSize='5mb']
 * @param {number} [options.maxFiles=1]
 * @param {string[]} [options.allowedTypes] - e.g. ['image/png', 'image/*']. The browser reports the type, so
 *   check the content as well when it matters.
 * @param {(info: object) => string} [options.filename] - Chooses the stored name; default is a random one.
 * @param {boolean} [options.autoCleanup=false] - Delete the files when the response is done. Files of a request
 *   that is answered with an error are always deleted.
 */
function formData(options = {}) {
    const config = { uploadDir: os.tmpdir(), storage: 'disk', maxFiles: 1, filename: uniqueName, ...options };
    const limits = {
        fieldNameSize: config.fieldNameSize || 100,
        fieldSize: parseBytes(config.fieldSize || '1mb'),
        fileSize: parseBytes(config.maxFileSize || '5mb'),
        files: config.maxFiles,
        fields: config.fields || 1000,
        parts: config.parts || 2000,
    };
    const isAllowed = (type) => !config.allowedTypes || config.allowedTypes.some((allowed) => (
        allowed.endsWith('/*') ? type.startsWith(allowed.slice(0, -1)) : allowed === type));

    return async (req, res, next) => {
        const contentType = req.headers['content-type'] || '';
        if (req.method === 'GET' || req.method === 'HEAD' || !/^multipart\/form-data/i.test(contentType)) return next();

        let busboy;
        try {
            busboy = Busboy({
                headers: req.headers,
                limits,
                defParamCharset: 'utf8', // File names in Thai and other scripts arrive as UTF-8.
                highWaterMark: config.highWaterMark,
                fileHwm: config.fileHwm,
                preservePath: config.preservePath || false,
            });
        } catch (err) {
            throw new HttpError(400, 'Invalid multipart body', { cause: err });
        }
        if (config.storage === 'disk') await fs.promises.mkdir(config.uploadDir, { recursive: true });

        const body = {};
        const files = {};
        const saved = [];
        const writes = [];
        const removeFiles = () => Promise.all(saved.map((file) => fs.promises.rm(file, { force: true })));

        async function store(name, stream, info) {
            const file = { fieldName: name, filename: info.filename, mimetype: info.mimeType, size: 0 };
            stream.on('data', (chunk) => { file.size += chunk.length; });
            stream.pause();
            if (config.storage === 'memory') {
                file.buffer = await readStream(stream);
            } else {
                file.tempFilePath = path.join(config.uploadDir, path.basename(config.filename(info)));
                saved.push(file.tempFilePath);
                await pipeline(stream, fs.createWriteStream(file.tempFilePath));
            }
            if (stream.truncated) throw new HttpError(413, `File '${info.filename}' is larger than ${limits.fileSize} bytes`);
            return file;
        }

        try {
            await new Promise((resolve, reject) => {
                const limitReached = (what) => () => reject(new HttpError(413, `Too many ${what} in the form`));
                busboy.on('field', (name, value, info) => {
                    if (info.valueTruncated) reject(new HttpError(413, `Field '${name}' is too large`));
                    else append(body, name, value);
                });
                busboy.on('file', (name, stream, info) => {
                    if (!name || (!info.filename && info.mimeType === 'application/octet-stream')) {
                        stream.resume(); // A file input that was left empty.
                        return;
                    }
                    if (!isAllowed(info.mimeType)) {
                        stream.resume();
                        reject(new HttpError(415, `File type ${info.mimeType} is not allowed`));
                        return;
                    }
                    const position = {};
                    append(files, name, position); // Keeps the order of the form.
                    const write = store(name, stream, info).then((file) => Object.assign(position, file));
                    write.catch(reject);
                    writes.push(write);
                });
                busboy.on('filesLimit', limitReached('files'));
                busboy.on('fieldsLimit', limitReached('fields'));
                busboy.on('partsLimit', limitReached('parts'));
                busboy.on('error', (err) => reject(new HttpError(400, 'Invalid multipart body', { cause: err })));
                busboy.on('close', () => Promise.all(writes).then(resolve, reject));
                const aborted = () => { if (!req.complete) reject(new HttpError(400, 'Upload was aborted')); };
                req.on('error', aborted);
                req.on('close', aborted);
                req.pipe(busboy);
            });
        } catch (err) {
            req.unpipe(busboy);
            busboy.destroy();
            await Promise.allSettled(writes);
            await removeFiles();
            throw err;
        }

        let work;
        res.on('close', async () => {
            // After a refusal, e.g. by the validation or a login, nobody knows about the files any more.
            if (!config.autoCleanup && res.statusCode < 400 && !req._isRepeated) return;
            try {
                await work; // It can go on after a time limit, or without the client.
                await removeFiles();
            } catch (err) {
                if (!req._observation || !req._observation.logError(err, 'Could not delete uploads')) console.error('[RapidfyJS] Could not delete uploads:', err);
            }
        });
        req.body = body;
        req.files = files;
        work = next();
        return work;
    };
}

module.exports = formData;
