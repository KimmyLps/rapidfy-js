'use strict';

const isWebSocketRequest = (req) => String(req.headers.upgrade).toLowerCase() === 'websocket';

const UPGRADE_ONLY = ['upgrade', 'http2-settings'];

/**
 * Gives a request with an unknown upgrade, such as the "h2c" that Java clients ask for, back to the server as
 * a normal one. Only needed before Node.js 22.21 and 24.9, which can decide this before they stop reading.
 */
function replayWithoutUpgrade(req, socket, head, server) {
    if (!server) {
        socket.destroy();
        return;
    }
    const lines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const name = req.rawHeaders[i];
        let value = req.rawHeaders[i + 1];
        if (UPGRADE_ONLY.includes(name.toLowerCase())) continue;
        if (name.toLowerCase() === 'connection') {
            value = value.split(',').filter((item) => !UPGRADE_ONLY.includes(item.trim().toLowerCase())).join(',');
            if (!value.trim()) continue;
        }
        lines.push(`${name}: ${value}`);
    }
    socket.unshift(Buffer.concat([Buffer.from(`${lines.join('\r\n')}\r\n\r\n`, 'latin1'), head]));
    server.emit(socket.encrypted ? 'secureConnection' : 'connection', socket);
}

module.exports = { isWebSocketRequest, replayWithoutUpgrade };
