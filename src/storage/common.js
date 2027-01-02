'use strict';

const crypto = require('crypto');
const path = require('path');
const HttpError = require('../core/HttpError');
const contentDisposition = require('../utils/content-disposition');
const { mimeType, withCharset } = require('../utils/mime');

/** Types that a browser can show without running anything in them. HTML and SVG can contain scripts. */
const SAFE_TO_SHOW = /^(image\/(png|jpeg|gif|webp|avif|bmp|x-icon)|(audio|video)\/[\w.+-]+|application\/pdf|text\/plain)$/;

/** One type, with parameters or without. Browsers read "image/png;,text/html" as two, and use the last one. */
const ONE_TYPE = /^[\w!#$&^.+-]+\/[\w!#$&^.+-]+(\s*;\s*[\w-]+=("[^"\\,]*"|[^\s;,"]+))*$/;
const readType = (type) => (typeof type === 'string' && ONE_TYPE.test(type) ? type : 'application/octet-stream');

/**
 * Keys follow the rules of Windows too, so that one that works on a disk works in a bucket, and the other way round.
 * @returns {string} The same key.
 */
function checkKey(key) {
    const isValid = typeof key === 'string' && key.length > 0 && Buffer.byteLength(key) <= 1024
        // eslint-disable-next-line no-control-regex
        && !/[\x00-\x1f\x7f\\<>:"|?*]/.test(key) && Buffer.from(key).toString() === key
        && key.split('/').every((part) => part !== '' && !part.startsWith('.') && !/[. ]$/.test(part));
    if (!isValid) throw new HttpError(400, 'Invalid file key');
    return key;
}

/** What save() stores: an uploaded file of formData(), or the bytes themselves. */
function readSource(file, options = {}) {
    const isBytes = file instanceof Uint8Array;
    const buffer = isBytes ? file : file && file.buffer;
    const filePath = isBytes || buffer ? undefined : file && file.tempFilePath;
    if (!(buffer instanceof Uint8Array) && typeof filePath !== 'string') {
        throw new TypeError('save() needs a file of formData() or a Buffer. If a form can have several files in one field, save each of them');
    }
    const filename = options.filename || (isBytes ? undefined : file.filename);
    // A name nobody else uses. The ending of the original one says what it is.
    const extension = path.extname(filename || '').toLowerCase();
    const key = checkKey(options.key || crypto.randomUUID() + (/^\.[a-z0-9]{1,10}$/.test(extension) ? extension : ''));
    const type = readType(options.type || (isBytes ? undefined : file.mimetype) || mimeType(filename || key));
    return { buffer, filePath, filename, key, type };
}

/** How a browser should treat a file. Whoever uploaded it chose its type, so it must never run as a page of this site. */
function describe(key, { type: given = mimeType(key), filename, inline = false } = {}) {
    const type = readType(given);
    const isShown = inline && SAFE_TO_SHOW.test(type.split(';')[0].trim().toLowerCase());
    return { type: withCharset(type), disposition: contentDisposition(isShown ? 'inline' : 'attachment', filename) };
}

const notFound = (cause) => new HttpError(404, 'File Not Found', { cause });

module.exports = { checkKey, readSource, describe, notFound };
