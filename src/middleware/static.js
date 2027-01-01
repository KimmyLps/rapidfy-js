'use strict';

const fs = require('fs');
const path = require('path');
const { sendFile, resolveFile, isSpelledExactly } = require('../utils/send-file');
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

    /** @returns {Promise<boolean>} false when there is no such file. */
    async function trySend(req, res, relative, isGuess = false) {
        try {
            await sendFile(req, res, relative, { ...fileOptions, root: base });
            return true;
        } catch (err) {
            if (err.status === 404) return false;
            // Some systems and permissions allow to look into a folder but not to open it.
            if (isGuess && ['EACCES', 'EPERM'].includes(err.code)) return false;
            throw err;
        }
    }

    return async (req, res, next) => {
        if (req.isWebSocket || (req.method !== 'GET' && req.method !== 'HEAD')) return next();

        const segments = splitPath(req.pathname).slice(req.mountDepth || 0);
        // A segment that contains a separator after decoding is not a file name.
        if (segments.some((segment) => segment === '..' || /[/\\\0]/.test(segment))) return next();
        if (fileOptions.dotfiles !== 'allow' && segments.some((segment) => segment.length > 1 && segment.startsWith('.'))) return next();
        let relative = segments.join('/');

        // A path such as "app.js" is nearly always a file, so there is no need to look first whether it is a folder.
        if (path.extname(relative) && !req.pathname.endsWith('/') && await trySend(req, res, relative, true)) return undefined;

        const absolute = resolveFile(relative, base);
        const stats = await fs.promises.stat(absolute).catch(() => null);
        if (stats && stats.isDirectory()) {
            if (!await isSpelledExactly(absolute, base)) return next();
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

        return await trySend(req, res, relative) ? undefined : next();
    };
}

module.exports = serveStatic;
