'use strict';

const CHECK_INTERVAL = 60000;
const CODE = 4002;
const REASON = 'Session ended';

/**
 * Closes the WebSockets of sessions that end. Other servers learn about it through the messages of the store.
 * Whatever does not arrive, e.g. because the store has no messages, is found by a check every minute.
 * @param {object} store
 * @param {(id: string) => Promise<object|null>} find - Loads a session that has not ended.
 */
function createSessionSockets(store, find) {
    const hasMessages = typeof store.publish === 'function' && typeof store.subscribe === 'function';
    const watches = new Set(); // WebSockets that are open or being opened: { sid, user, req, ended }
    const apps = new Set();
    const hooked = new WeakSet();
    let subscription = null;
    let timer;

    function end(watch) {
        watch.ended = true;
        if (watch.req._webSocket) watch.req._webSocket.close(CODE, REASON);
    }

    function remove(watch) {
        watches.delete(watch);
        if (watches.size === 0) {
            clearInterval(timer);
            timer = undefined;
        }
    }

    /** Asks the store instead of trusting a message: the user may have logged in again, or the message may be forged. */
    async function check(isAffected = () => true) {
        const affected = [...watches].filter(isAffected);
        for (const sid of new Set(affected.map((watch) => watch.sid))) {
            try {
                if (!await find(sid)) affected.filter((watch) => watch.sid === sid).forEach(end);
            } catch {
                return; // The store is down. The next check tries again.
            }
        }
    }

    const checkSessions = ({ sid, user }) => check((watch) => (sid !== undefined && watch.sid === sid) || (user !== undefined && watch.user === user));

    function receive(message) {
        let ended;
        try {
            ended = JSON.parse(Buffer.from(message).toString());
        } catch {
            return;
        }
        if (ended) checkSessions(ended);
    }

    function subscribe(app) {
        apps.add(app);
        if (!hooked.has(app)) {
            hooked.add(app);
            app.onClose(async () => {
                apps.delete(app);
                if (apps.size > 0 || !subscription) return;
                const stopping = subscription;
                subscription = null;
                const stop = await stopping.catch(() => {});
                if (typeof stop === 'function') await stop();
            });
        }
        if (!subscription) {
            // Missed messages are found by the check every minute, so later errors need no action.
            const started = (async () => store.subscribe(receive, () => {}))();
            subscription = started;
            started.catch(() => { if (subscription === started) subscription = null; });
        }
        return subscription;
    }

    return {
        /** Call it before the session is checked, so that a logout in between is noticed. */
        async watch(req, { sid, sub }) {
            const { socket } = req.res;
            if (!socket || socket.destroyed) return; // The client has left, so nothing will be opened.
            const watch = { sid, user: String(sub), req, ended: false };
            watches.add(watch);
            if (!timer) {
                timer = setInterval(check, CHECK_INTERVAL);
                timer.unref();
            }
            socket.once('close', () => remove(watch));
            // The WebSocket is open now, unless the request was refused.
            req.res.once('close', () => { if (watch.ended) end(watch); });
            if (hasMessages) await subscribe(req.app);
        },

        /** Tells every server that sessions have ended: { sid } or { user }. */
        announce(ended) {
            checkSessions(ended);
            if (hasMessages) (async () => store.publish(Buffer.from(JSON.stringify(ended))))().catch(() => {});
        },
    };
}

module.exports = createSessionSockets;
