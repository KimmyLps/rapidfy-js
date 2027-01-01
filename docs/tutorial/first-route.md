# Your first route

In this tutorial you build the departure board of a railway station. It begins with one file. At the end it has a database, a login for the staff, and a page that changes by itself when a train is late.

Every step works on its own, so you can stop after any of them. You need [Node.js](https://nodejs.org) 20 or newer. The commands are for macOS, Linux, and Git Bash on Windows.

## Create the project

```bash
mkdir departures
cd departures
npm init -y
npm install rapidfy-js
```

Create a file named `server.js`:

```javascript title=server.js
const rapidfyJs = require('rapidfy-js');

const departures = [
  { id: 1, time: '18:10', destination: 'Chiang Mai', platform: 3 },
  { id: 2, time: '18:45', destination: 'Nong Khai', platform: 1 },
];

const app = rapidfyJs();

app.get('/departures', (req, res) => {
  res.json({ data: departures });
});

app.get('/departures/:id', (req, res) => {
  const departure = departures.find(({ id }) => id === Number(req.params.id));
  if (!departure) throw new rapidfyJs.HttpError(404, 'No such departure');
  res.json({ data: departure });
});

app.docs({ info: { title: 'Departures', version: '1.0.0' } });

app.listen(3000, () => console.log('Open http://localhost:3000/docs'));
```

Start it. With `--watch`, Node.js starts it again when you save a file, so you can leave it running:

```bash
node --watch server.js
```

## Ask for a departure

Open a second terminal and send a request:

```bash
curl http://localhost:3000/departures/1
```

```json
{ "data": { "id": 1, "time": "18:10", "destination": "Chiang Mai", "platform": 3 } }
```

`:id` in the path is a parameter. Its value is in `req.params.id`, always as text, which is why the code turns it into a number.

Now ask for one that does not exist:

```bash
curl http://localhost:3000/departures/99
```

```json
{ "status": "error", "code": 404, "message": "No such departure", "data": null, "metadata": null }
```

You can throw an `HttpError` anywhere, also in `async` code, and the client gets an answer like this one.

## Look at the documentation

Open http://localhost:3000/docs in a browser. Both routes are there already, and you can try them on the page. `app.docs()` reads the routes when the application starts, so the page is never out of date.

---

Next: [Check what comes in](check-requests.md)

More about this: [Routing](../routing.md), [Errors](../errors.md), [API documentation](../api-documentation.md)
