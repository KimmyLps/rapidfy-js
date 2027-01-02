'use strict';

/** 'attachment' downloads a file and 'inline' shows it. Names in any script work: old clients read `filename`, all others `filename*`. */
function contentDisposition(kind, fileName) {
    if (!fileName) return kind;
    const ascii = fileName.replace(/[^\x20-\x7e]|["\\%]/g, '_');
    const encoded = encodeURIComponent(fileName.toWellFormed())
        .replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
    return `${kind}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

module.exports = contentDisposition;
