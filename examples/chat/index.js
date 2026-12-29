'use strict';

const path = require('path');
const rapidfyJs = require('../..');

const app = rapidfyJs();

// Start it twice with REDIS_URL=redis://localhost and different PORTs: both servers share the rooms.
if (process.env.REDIS_URL) {
    const redis = require('redis').createClient({ url: process.env.REDIS_URL });
    redis.on('error', (err) => console.error('Redis:', err.message));
    app.onStart(() => redis.connect());
    app.sockets.use(rapidfyJs.redisBroker(redis));
    app.onClose(() => redis.close());
}

/** A plugin: counts what happens and shows it at the path you choose. */
const stats = {
    name: 'stats',
    register(target, { path: statsPath = '/stats' } = {}) {
        const counts = { messages: 0 };
        target.extend({ app: { countMessage: () => { counts.messages++; } } });
        target.get(statsPath, (req, res) => res.json({ ...counts, connections: target.sockets.size }));
    },
};

app.use(rapidfyJs.logger());
app.use(rapidfyJs.secureHeaders());
app.use(rapidfyJs.static(path.join(__dirname, 'public')));
app.register(stats, { path: '/stats' });

app.ws('/chat/:room', {
    json: true,
    maxPayload: '4kb',
    schema: { params: { room: 'required|string|max:50' }, query: { name: 'required|string|max:30' } },
}, (socket, req) => {
    const { params: { room }, query: { name } } = req.valid;
    const announce = (text) => app.sockets.broadcast(room, { text });

    socket.join(room);
    announce(`${name} joined`);
    socket.onMessage((message) => {
        if (!message || typeof message.text !== 'string') throw new rapidfyJs.HttpError(400, 'Send { "text": "..." }');
        app.countMessage();
        app.sockets.broadcast(room, { from: name, text: message.text });
    });
    socket.onClose(() => announce(`${name} left`));
});

// Every server tells its own clients how many people are in the room, on all servers together.
app.sockets.onCount((room, people) => {
    for (const socket of app.sockets.in(room)) socket.send({ people });
});

app.enableGracefulShutdown();

const port = process.env.PORT || 3000;
app.listen(port, () => console.log(`Open http://localhost:${port} in two windows`));
