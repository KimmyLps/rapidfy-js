'use strict';

const oneLine = (value) => String(value).replace(/[\r\n\0]/g, '');

/** A Server-Sent Events connection. */
class EventStream {
    /**
     * @param {object} [options]
     * @param {number} [options.heartbeat=15000] - Milliseconds between keep-alive comments; 0 turns them off.
     */
    constructor(req, res, options = {}) {
        const { heartbeat = 15000 } = options;
        this.res = res;
        /** Id of the last event the client saw before it reconnected. */
        this.lastEventId = req.headers['last-event-id'] || null;

        res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            'X-Accel-Buffering': 'no', // Stops nginx from holding events back.
        });
        res.flushHeaders();

        if (heartbeat > 0) {
            const timer = setInterval(() => res.write(':\n\n'), heartbeat);
            timer.unref();
            res.on('close', () => clearInterval(timer));
        }
    }

    get closed() {
        return this.res.writableEnded || this.res.destroyed;
    }

    /**
     * Sends one event; objects become JSON.
     * @param {*} data
     * @param {object} [meta] - { event, id, retry }
     * @returns {boolean} false when the client is gone or reads too slowly.
     */
    send(data, meta = {}) {
        if (this.closed) return false;
        let message = '';
        if (meta.event !== undefined) message += `event: ${oneLine(meta.event)}\n`;
        if (meta.id !== undefined) message += `id: ${oneLine(meta.id)}\n`;
        if (meta.retry !== undefined) message += `retry: ${Number(meta.retry)}\n`;
        const text = typeof data === 'string' ? data : JSON.stringify(data === undefined ? null : data);
        for (const line of text.split(/\r\n|\r|\n/)) message += `data: ${line}\n`;
        return this.res.write(`${message}\n`);
    }

    /** Runs when either side ends the connection. */
    onClose(callback) {
        this.res.on('close', callback);
        return this;
    }

    close() {
        this.res.end();
    }
}

module.exports = EventStream;
