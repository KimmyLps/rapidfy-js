'use strict';

const queues = new WeakMap(); // Connection -> responses that wait for their turn.

function closeAll(responses) {
    for (const res of responses) {
        if (res.socket || res.writableFinished || res.closed) continue; // Node.js takes care of these.
        res.destroyed = true;
        res._closed = true; // What Node.js sets as well; streams look at it.
        res.emit('close');
    }
}

/**
 * A client can send its next request before the answer to the last one is out. Node.js then keeps the new response
 * waiting, and never tells it when the connection closes. Files would stay open and the request would count as running
 * forever, so this announces it.
 */
function watchQueued(req, res) {
    const { socket } = req;
    let responses = queues.get(socket);
    if (!responses) {
        responses = new Set();
        queues.set(socket, responses);
        socket.once('close', () => closeAll(responses));
    }
    responses.add(res);
    // Our listener must not use up the number after which Node.js warns about a leak. 0 means no limit.
    const limit = res.getMaxListeners();
    if (limit > 0) res.setMaxListeners(limit + 1);
    res.once('close', () => responses.delete(res));
}

module.exports = watchQueued;
