# Update the board live

Passengers look at a page, not at JSON. This step adds the board itself. When the staff change a train, every open page shows it at once.

## Tell everyone about a change

A WebSocket is a connection that stays open, so the server can send something without being asked. In `app.js`, serve the files of a folder, open `/live`, and broadcast after each change:

```javascript title=app.js
const path = require('path');
const rapidfyJs = require('rapidfy-js');
const { auth, router: loginRoutes } = require('./auth');
const { departures } = require('./database');

const app = rapidfyJs();
app.use(rapidfyJs.static(path.join(__dirname, 'public')));
app.use(rapidfyJs.json());
app.use(loginRoutes);

const id = 'required|integer:32';
const tellEveryone = (departure) => app.sockets.broadcast('board', departure);

app.ws('/live', (socket) => socket.join('board'));

app.get('/departures', {
  summary: 'List departures',
  schema: { query: { platform: 'integer|between:1,12' } },
}, async (req, res) => {
  res.json({ data: await departures.find({ where: req.valid.query, orderBy: { time: 'asc' } }) });
});

app.get('/departures/:id', {
  summary: 'Get a departure',
  schema: { params: { id } },
}, async (req, res) => {
  const departure = await departures.first({ id: req.valid.params.id });
  if (!departure) throw new rapidfyJs.HttpError(404, 'No such departure');
  res.json({ data: departure });
});

app.post('/departures', {
  summary: 'Add a departure',
  schema: {
    body: {
      time: 'required|date_format:HH:mm',
      destination: 'required|string|max:100',
      platform: 'required|integer|between:1,12',
    },
  },
}, auth.requireLogin, async (req, res) => {
  const departure = await departures.insert(req.valid.body);
  tellEveryone(departure);
  res.status(201).json({ data: departure });
});

app.patch('/departures/:id', {
  summary: 'Change a departure',
  schema: {
    params: { id },
    body: { platform: 'integer|between:1,12', delay: 'integer|between:0,600' },
  },
}, auth.requireLogin, async (req, res) => {
  const departure = await departures.updateOne({ id: req.valid.params.id }, req.valid.body);
  if (!departure) throw new rapidfyJs.HttpError(404, 'No such departure');
  tellEveryone(departure);
  res.json({ data: departure });
});

app.docs({ info: { title: 'Departures', version: '1.0.0' } });

module.exports = app;
```

`join('board')` puts a connection into a room, and `broadcast('board', …)` sends to everyone in it. An object is sent as JSON.

## Draw the board

The page is in the folder `public`:

```html title=public/index.html
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Departures</title>
  <link rel="stylesheet" href="board.css">
  <script src="board.js" defer></script>
</head>
<body>
  <h1>Departures</h1>
  <table>
    <thead><tr><th>Time</th><th>Destination</th><th>Platform</th><th>Status</th></tr></thead>
    <tbody></tbody>
  </table>
</body>
</html>
```

```css title=public/board.css
body { margin: 0; padding: 2rem; background: #111a2e; color: #eaeffa; font: 1.25rem/1.5 monospace; }
table { width: 100%; max-width: 60rem; border-collapse: collapse; text-align: left; }
th { color: #a0adc8; font-weight: normal; }
th, td { padding: .6rem 1rem .6rem 0; border-bottom: 1px solid #33415f; }
.late { color: #f4b968; }
```

```javascript title=public/board.js
const trains = new Map();

function draw() {
  const rows = [...trains.values()].sort((a, b) => a.time.localeCompare(b.time)).map((train) => {
    const row = document.createElement('tr');
    const status = train.delay ? `${train.delay} min late` : 'On time';
    for (const text of [train.time, train.destination, train.platform, status]) {
      row.insertCell().textContent = text;
    }
    row.classList.toggle('late', train.delay > 0);
    return row;
  });
  document.querySelector('tbody').replaceChildren(...rows);
}

function connect() {
  const socket = new WebSocket(`${location.origin.replace('http', 'ws')}/live`);
  socket.onopen = async () => {
    const { data } = await (await fetch('/departures')).json();
    for (const train of data) trains.set(train.id, train);
    draw();
  };
  socket.onmessage = (event) => {
    const train = JSON.parse(event.data);
    trains.set(train.id, train);
    draw();
  };
  socket.onclose = () => setTimeout(connect, 2000);
}

connect();
```

The page connects first and then asks for the list, so it misses nothing in between. If the connection breaks, it tries again after two seconds and loads the list once more.

Use `textContent` for what comes from others, as here, and never `innerHTML`. Otherwise a destination could contain a script.

## Watch it change

Open http://localhost:3000 in two windows. Then announce a delay:

```bash
curl -X PATCH http://localhost:3000/departures/1 \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{ "delay": 20 }'
```

Both windows show "20 min late" at the same moment.

---

Next: [Work in the background](background-work.md)

More about this: [WebSocket](../websocket.md), also for several servers
