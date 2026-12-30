'use strict';

/**
 * Counts and measures requests. It runs for every request, so it keeps the series it has already looked up
 * instead of putting their labels together again.
 */
class RequestMetrics {
    constructor(metrics) {
        this.duration = metrics.histogram('http_server_request_duration_seconds', { help: 'Duration of HTTP server requests.' });
        this.active = metrics.gauge('http_server_active_requests', { help: 'Requests that are being answered.' });
        this.groups = new Map();
    }

    /** @returns {object} What end() needs. */
    begin(method, scheme) {
        const key = `${scheme} ${method}`;
        let group = this.groups.get(key);
        if (!group) {
            const labels = { http_request_method: method, url_scheme: scheme };
            group = { labels, active: this.active.series(labels), routes: new Map() };
            this.groups.set(key, group);
        }
        group.active.value++;
        return group;
    }

    end(group, seconds, route, status, errorType) {
        group.active.value--;
        const createLabels = () => ({ ...group.labels, http_route: route, http_response_status_code: status, error_type: errorType });
        // The names of errors have no limit, so only the series of other answers are kept.
        if (errorType !== undefined) {
            this.duration.record(seconds, createLabels());
            return;
        }
        let statuses = group.routes.get(route);
        if (!statuses) group.routes.set(route, statuses = new Map());
        let series = statuses.get(status);
        if (!series) statuses.set(status, series = this.duration.series(createLabels()));
        this.duration.recordIn(series, seconds);
    }
}

module.exports = RequestMetrics;
