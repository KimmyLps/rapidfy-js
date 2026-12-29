'use strict';

const { performance } = require('perf_hooks');

/** Adds the state of the process, under the names that dashboards for Prometheus expect. */
function addProcessMetrics(metrics, app) {
    const gauge = (name, help) => metrics.gauge(name, { help });
    const cpu = metrics.counter('process_cpu_seconds_total', { help: 'CPU time of the process.' });
    const memory = gauge('process_resident_memory_bytes', 'Memory of the process.');
    const heap = gauge('nodejs_heap_size_used_bytes', 'Memory used by JavaScript objects.');
    const started = gauge('process_start_time_seconds', 'Start of the process, as a Unix time.');
    const loop = metrics.counter('nodejs_eventloop_time_seconds_total', { help: 'Time the event loop was active or idle. Always active means that the process is overloaded.' });
    const sockets = gauge('websocket_connections', 'Open WebSocket connections.');

    // These counters are kept by Node.js, so they only grow by the difference.
    const last = { cpu: 0, active: 0, idle: 0 };
    const advance = (counter, key, total, labels) => {
        counter.add(Math.max(total - last[key], 0), labels);
        last[key] = total;
    };
    started.set(Math.round(performance.timeOrigin) / 1000);
    metrics.onCollect(() => {
        const { user, system } = process.cpuUsage();
        const { active, idle } = performance.eventLoopUtilization();
        const usage = process.memoryUsage();
        advance(cpu, 'cpu', (user + system) / 1e6);
        advance(loop, 'active', active / 1e3, { state: 'active' });
        advance(loop, 'idle', idle / 1e3, { state: 'idle' });
        memory.set(usage.rss);
        heap.set(usage.heapUsed);
        sockets.set(app.sockets.size);
    });
}

module.exports = addProcessMetrics;
