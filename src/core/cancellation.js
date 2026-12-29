'use strict';

const REASON = Symbol('reason');
const CONTROLLER = Symbol('controller');
const OUTLIVES_CLIENT = Symbol('outlivesClient');

const MAX_TIMEOUT = 2 ** 31 - 1; // The longest that setTimeout() can wait.

function assertTimeout(value, where) {
    if (value === undefined || (Number.isInteger(value) && value >= 0 && value <= MAX_TIMEOUT)) return;
    throw new TypeError(`${where}: 'timeout' must be a whole number of milliseconds, or 0 for no limit; received ${value}`);
}

/** Tells the work of a request to stop. */
function cancel(req, reason) {
    if (req[REASON]) return;
    req[REASON] = reason;
    if (req[CONTROLLER]) req[CONTROLLER].abort(reason);
}

/** Creates `req.signal`. Only requests that read it pay for it. */
function createSignal(req) {
    const { res } = req;
    const controller = new AbortController();
    req[CONTROLLER] = controller;
    const clientLeft = () => {
        if (res.writableFinished || req[OUTLIVES_CLIENT]) return;
        cancel(req, new DOMException('The connection was closed before the answer was complete', 'AbortError'));
    };
    if (req[REASON]) controller.abort(req[REASON]);
    else if (res && res.destroyed) clientLeft();
    else if (res) res.once('close', clientLeft);
    return controller.signal;
}

/** Lets the work go on without the client; a time limit still ends it. */
function outliveClient(req) {
    req[OUTLIVES_CLIENT] = true;
}

const isCancelled = (req) => Boolean(req[REASON]);

/** Whether an error only says that the work was stopped by `req.signal`. */
function isCancellation(req, err) {
    const reason = req[REASON];
    return Boolean(reason && err) && (err === reason || err.cause === reason || err.name === 'AbortError');
}

module.exports = { assertTimeout, cancel, createSignal, outliveClient, isCancelled, isCancellation };
