'use strict';

const path = require('path');

const TYPES = {
    html: 'text/html', htm: 'text/html', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript',
    json: 'application/json', map: 'application/json', webmanifest: 'application/manifest+json',
    txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', xml: 'application/xml', yaml: 'application/yaml', yml: 'application/yaml',
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif',
    svg: 'image/svg+xml', ico: 'image/x-icon', bmp: 'image/bmp',
    mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4',
    mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime',
    woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf',
    pdf: 'application/pdf', zip: 'application/zip', gz: 'application/gzip', wasm: 'application/wasm',
    doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

const isText = (type) => /^text\/|^application\/(json|xml|yaml|manifest\+json)$|\+(json|xml)$/.test(type);

function withCharset(type) {
    return isText(type) && !type.includes(';') ? `${type}; charset=utf-8` : type;
}

/** Content-Type for a file name, with a charset for text formats. */
function mimeType(fileName) {
    return withCharset(TYPES[path.extname(fileName).slice(1).toLowerCase()] || 'application/octet-stream');
}

/** 'json' -> 'application/json; charset=utf-8'; full types are kept as they are. */
function resolveType(type) {
    return type.includes('/') ? type : withCharset(TYPES[type.replace(/^\./, '').toLowerCase()] || 'application/octet-stream');
}

module.exports = { mimeType, resolveType, withCharset };
