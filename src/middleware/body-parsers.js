'use strict';

const zlib = require('zlib');
const { XMLParser } = require('fast-xml-parser');
const HttpError = require('../core/HttpError');
const { toObject } = require('../core/Request');
const parseBytes = require('../utils/bytes');

const xmlParser = new XMLParser({
    ignoreDeclaration: true,
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    attributesGroupName: 'attributes',
    textNodeName: '#text',
    trimValues: true,
    parseTagValue: true,
    parseAttributeValue: true,
    allowBooleanAttributes: true,
});

const DECODERS = {
    gzip: zlib.createGunzip,
    'x-gzip': zlib.createGunzip,
    deflate: zlib.createInflate,
    br: zlib.createBrotliDecompress,
};

/** Reads the whole body, unpacking it if needed. The limit counts unpacked bytes. */
function readBody(req, limit) {
    return new Promise((resolve, reject) => {
        const tooLarge = () => new HttpError(413, `Request body is larger than ${limit} bytes`);
        const encoding = (req.headers['content-encoding'] || 'identity').toLowerCase();
        if (encoding !== 'identity' && !Object.prototype.hasOwnProperty.call(DECODERS, encoding)) {
            reject(new HttpError(415, `Unsupported content encoding: ${encoding}`));
            return;
        }
        if (encoding === 'identity' && Number(req.headers['content-length']) > limit) {
            reject(tooLarge());
            return;
        }

        const source = encoding === 'identity' ? req : req.pipe(DECODERS[encoding]());
        const chunks = [];
        let size = 0;
        const fail = (err) => {
            source.removeListener('data', onData);
            if (source !== req) {
                req.unpipe(source);
                source.destroy();
            }
            reject(err);
        };
        function onData(chunk) {
            size += chunk.length;
            if (size > limit) fail(tooLarge());
            else chunks.push(chunk);
        }
        source.on('data', onData);
        source.on('end', () => resolve(Buffer.concat(chunks)));
        source.on('error', (err) => {
            if (source !== req) fail(new HttpError(400, 'Invalid compressed body', { cause: err }));
        });
        const aborted = () => { if (!req.complete) fail(new HttpError(400, 'Request was aborted')); };
        req.on('error', aborted);
        req.on('close', aborted);
    });
}

/**
 * Creates a body parser.
 * @param {RegExp} types - Media types the parser is for.
 * @param {(buffer: Buffer) => any} parse
 * @param {string} errorMessage
 */
function createParser(types, parse, errorMessage) {
    return (options = {}) => {
        const limit = parseBytes(options.limit === undefined ? '1mb' : options.limit);
        const accepted = options.type || types;

        return async (req, res, next) => {
            const contentType = (req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
            if (req.method === 'GET' || req.method === 'HEAD' || req.bodyParsed || !contentType || !accepted.test(contentType)) {
                return next();
            }
            const buffer = await readBody(req, limit);
            req.bodyParsed = true;
            if (options.rawBody) req.rawBody = buffer; // For checking webhook signatures.
            try {
                req.body = parse(buffer);
            } catch (err) {
                throw new HttpError(400, errorMessage, { cause: err });
            }
            return next();
        };
    };
}

function parseJson(buffer) {
    if (buffer.length === 0) return {};
    const text = buffer.toString('utf-8');
    // A "__proto__" key could change an object's prototype once the body is merged somewhere.
    return /__proto__|\\u/i.test(text)
        ? JSON.parse(text, (key, value) => (key === '__proto__' ? undefined : value))
        : JSON.parse(text);
}

function parseXml(buffer) {
    if (buffer.length === 0) return {};
    const text = buffer.toString('utf-8');
    // Document types allow entity tricks such as "billion laughs"; API payloads do not need them.
    if (/<!DOCTYPE/i.test(text)) throw new Error('DOCTYPE is not allowed');
    return xmlParser.parse(text, true);
}

module.exports = {
    parseJson,
    readBody,
    /** Parse JSON body. @param {object} [options] - { limit: '1mb', rawBody: false, type: RegExp } */
    json: createParser(/^application\/(.+\+)?json$/, parseJson, 'Invalid JSON format'),
    /** Parse URL-encoded body. */
    urlencoded: createParser(/^application\/x-www-form-urlencoded$/, (buffer) => toObject(new URLSearchParams(buffer.toString('utf-8'))), 'Invalid URL-encoded format'),
    /** Parse XML body. */
    xml: createParser(/[/+]xml$/, parseXml, 'Invalid XML body format'),
    /** Read a plain text body as a string. */
    text: createParser(/^text\/plain$/, (buffer) => buffer.toString('utf-8'), 'Invalid text body'),
    /** Read any other body as a Buffer. */
    raw: createParser(/^application\/octet-stream$/, (buffer) => buffer, 'Invalid body'),
};
