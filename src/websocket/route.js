'use strict';

const HttpError = require('../core/HttpError');
const parseBytes = require('../utils/bytes');
const createOriginCheck = require('../utils/origin');

const OPTIONS = ['schema', 'origin', 'protocols', 'json', 'maxPayload', 'maxBuffer', 'heartbeat'];
// The handshake writes these itself; the rest of what middleware set, such as cookies, is passed on.
const HANDSHAKE_HEADER = /^(connection|upgrade|transfer-encoding|content-.*|sec-websocket-.*)$/i;

function isSameHost(origin, req) {
    try {
        return new URL(origin).host === String(req.headers.host).toLowerCase();
    } catch {
        return false; // "null", from sandboxed pages and files.
    }
}

/**
 * Creates the first and the last step of a WebSocket route. Between them run the validation and the
 * middleware of the route, which can still refuse with a normal HTTP answer.
 * @param {string} where - Name of the route, for error messages.
 * @param {object} options
 * @param {Function} handler - (socket, req) => any
 */
function createSocketLayers(where, options, handler) {
    for (const name of Object.keys(options)) {
        if (!OPTIONS.includes(name)) throw new TypeError(`${where}: unknown option '${name}', expected ${OPTIONS.join(', ')}`);
    }
    if (options.schema && options.schema.body) throw new TypeError(`${where}: a WebSocket request has no body; check messages in the handler`);

    const { WebSocketServer } = require('ws');
    const SocketConnection = require('./SocketConnection');
    const { protocols, json = false, heartbeat = 30000 } = options;
    const maxPayload = parseBytes(options.maxPayload === undefined ? '1mb' : options.maxPayload);
    const maxBuffer = parseBytes(options.maxBuffer === undefined ? '16mb' : options.maxBuffer);
    // Browsers send cookies along but do not apply CORS here, so other websites are refused by default.
    const isAllowed = options.origin === undefined ? isSameHost : createOriginCheck(options.origin === '*' ? true : options.origin);

    const wss = new WebSocketServer({
        noServer: true,
        clientTracking: false,
        maxPayload,
        ...(protocols ? { handleProtocols: (offered) => [].concat(protocols).find((name) => offered.has(name)) || false } : {}),
    });
    wss.on('headers', (lines, req) => {
        for (const [name, value] of Object.entries(req.res.getHeaders())) {
            if (HANDSHAKE_HEADER.test(name)) continue;
            for (const item of [].concat(value)) lines.push(`${name}: ${item}`);
        }
    });

    async function checkHandshake(req, res, next) {
        // Older versions carry the origin in another header, which would get around the check below.
        if (req.headers['sec-websocket-version'] !== '13') {
            throw new HttpError(426, 'Only WebSocket version 13 is supported', { headers: { 'Sec-WebSocket-Version': '13' } });
        }
        if (!/^[+/0-9a-z]{22}==$/i.test(req.headers['sec-websocket-key'] || '')) throw new HttpError(400, 'Invalid Sec-WebSocket-Key header');
        const { origin } = req.headers; // Only browsers send it.
        if (origin !== undefined && !await isAllowed(origin, req)) {
            throw new HttpError(403, `WebSocket connections from ${origin} are not allowed. Add it to the 'origin' option of the route`);
        }
        return next();
    }

    function accept(req, res) {
        const { app } = req;
        if (app._closing) throw new HttpError(503, 'Server is shutting down');
        const { socket } = res;
        if (!socket || socket.destroyed) return; // The client left while the middleware was running.

        res.statusCode = 101;
        res.detachSocket(socket);
        res.finished = true; // The connection belongs to the WebSocket now, so nothing may write a response.
        app.sockets._handshakes.delete(socket);
        wss.handleUpgrade(req, socket, res.upgradeHead, (ws) => {
            new SocketConnection(ws, req, { json, heartbeat, maxPayload, maxBuffer })._start(handler);
        });
        process.nextTick(() => res.emit('close')); // For middleware that waits for the end, e.g. logger().
    }

    return { first: checkHandshake, last: accept };
}

module.exports = createSocketLayers;
