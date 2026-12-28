'use strict';

const COLORS = { 2: 32, 3: 36, 4: 33, 5: 31 };

const FORMATS = {
    dev: (log, color) => `${log.method} ${log.url} ${color(log.status)} ${log.responseTime} ms - ${log.contentLength}`,
    short: (log) => `${log.ip} ${log.method} ${log.url} ${log.status} ${log.contentLength} - ${log.responseTime} ms`,
    tiny: (log) => `${log.method} ${log.url} ${log.status} - ${log.responseTime} ms`,
    combined: (log) => `${log.ip} - - [${log.date}] "${log.method} ${log.url} HTTP/${log.httpVersion}" ${log.status} ${log.contentLength} "${log.referrer}" "${log.userAgent}"`,
    json: (log) => JSON.stringify(log),
};

/**
 * Logs one line per request.
 * @param {object} [options]
 * @param {'dev'|'short'|'tiny'|'combined'|'json'|Function} [options.format='dev'] - Or (log) => string.
 * @param {{ write(line: string): any }} [options.stream=process.stdout] - e.g. fs.createWriteStream('access.log', { flags: 'a' })
 * @param {(req, res) => boolean} [options.skip] - Return true to leave a request out.
 */
function logger(options = {}) {
    const { format = 'dev', stream = process.stdout, skip } = options;
    const render = typeof format === 'function' ? format : FORMATS[format];
    if (!render) throw new TypeError(`Unknown log format '${format}', expected ${Object.keys(FORMATS).join(', ')} or a function`);
    const color = (status) => (stream.isTTY ? `\x1b[${COLORS[Math.floor(status / 100)] || 0}m${status}\x1b[0m` : status);

    return (req, res, next) => {
        const start = process.hrtime.bigint();
        const { ip } = req; // The address is gone once the connection closes.
        res.once('close', () => {
            if (skip && skip(req, res)) return;
            const log = {
                date: new Date().toISOString(),
                id: req.id,
                ip,
                method: req.method,
                url: req.url,
                httpVersion: req.httpVersion,
                status: res.statusCode,
                aborted: res.writableFinished || res.statusCode === 101 ? undefined : true, // 101: now a WebSocket
                responseTime: Number((Number(process.hrtime.bigint() - start) / 1e6).toFixed(3)),
                contentLength: Number(res.getHeader('Content-Length')) || '-',
                referrer: req.headers.referer || '-',
                userAgent: req.headers['user-agent'] || '-',
            };
            stream.write(`${render(log, color)}\n`);
        });
        return next();
    };
}

module.exports = logger;
