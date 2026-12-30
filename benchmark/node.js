'use strict';

// Node.js without a framework: the most that this machine can do for the scenario "json".
require('http').createServer((req, res) => {
    const body = JSON.stringify({ hello: 'world' });
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Length', Buffer.byteLength(body));
    res.end(body);
}).listen(3000, '127.0.0.1');
