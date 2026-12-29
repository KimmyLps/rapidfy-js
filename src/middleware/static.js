'use strict';

const fs = require('fs');
const path = require('path');
const { sendFile, resolveFile } = require('../utils/send-file');
const { splitPath } = require('../core/path-pattern');

/**
 * Serves files from a folder: app.use('/assets', rapidfyJs.static('public')).
 * Requests without a matching file continue to the next handler.
 * @param {string} root
 * @param {object} [options]
 * @param {string|false} [options.index='index.html']
 * @param {number} [options.maxAge=0] - Cache time in seconds.
 * @param {boolean} [options.immutable=false] - For file names that contain a hash.
 * @param {'ignore'|'allow'} [options.dotfiles='ignore']
 * @param {boolean} [options.spa=false] - Answer unknown page requests with the index file.
 */
function serveStatic(root, options = {}) {
    if (!root) throw new TypeError('static() needs a folder');
    const base = path.resolve(root);
    const { index = 'index.html', spa = false, ...fileOptions } = options;

    return async (req, res, next) => {
        if (req.isWebSocket || (req.method !== 'GET' && req.method !== 'HEAD')) return next();

        const segments = splitPath(req.pathname).slice(req.mountDepth || 0);
        // A segment that contains a separator after decoding is not a file name.
        if (segments.some((segment) => segment === '..' || /[/\\\0]/.test(segment))) return next();
        if (fileOptions.dotfiles !== 'allow' && segments.some((segment) => segment.length > 1 && segment.startsWith('.'))) return next();
        let relative = segments.join('/');

        const stats = await fs.promises.stat(resolveFile(relative, base)).catch(() => null);
        if (stats && stats.isDirectory()) {
            if (!index) return next();
            if (segments.length > 0 && !req.pathname.endsWith('/')) {
                // Relative links on the page only work when the address ends with "/".
                const query = req.url.slice(req.pathname.length);
                return res.redirect(`${req.pathname.replace(/^\/{2,}/, '/')}/${query}`, 301);
            }
            relative = path.posix.join(relative, index);
        } else if (!stats && spa && index && req.accepts('text/html') && !path.extname(relative)) {
            relative = index;
        }

        try {
            await sendFile(req, res, relative, { ...fileOptions, root: base });
        } catch (err) {
            if (err.status === 404) return next();
            throw err;
        }
        return undefined;
    };
}

module.exports = serveStatic;
