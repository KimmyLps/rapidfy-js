# Check what comes in

Until now everyone can only read. In this step the station adds departures. Whatever a client sends, only complete and correct data gets through.

## Describe the data

Change `server.js`:

```javascript title=server.js
const rapidfyJs = require('rapidfy-js');

const departures = [
  { id: 1, time: '18:10', destination: 'Chiang Mai', platform: 3 },
  { id: 2, time: '18:45', destination: 'Nong Khai', platform: 1 },
];

const app = rapidfyJs();
app.use(rapidfyJs.json());

app.get('/departures', {
  summary: 'List departures',
  schema: { query: { platform: 'integer|between:1,12' } },
}, (req, res) => {
  const { platform } = req.valid.query;
  res.json({ data: departures.filter((departure) => !platform || departure.platform === platform) });
});

app.get('/departures/:id', { summary: 'Get a departure' }, (req, res) => {
  const departure = departures.find(({ id }) => id === Number(req.params.id));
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
}, (req, res) => {
  const departure = { id: departures.length + 1, ...req.valid.body };
  departures.push(departure);
  res.status(201).json({ data: departure });
});

app.docs({ info: { title: 'Departures', version: '1.0.0' } });

app.listen(3000, () => console.log('Open http://localhost:3000/docs'));
```

`rapidfyJs.json()` reads JSON bodies. The `schema` of a route says what its data must look like, and the handler only runs if everything fits.

## Send something wrong

```bash
curl -X POST http://localhost:3000/departures \
  -H 'Content-Type: application/json' \
  -d '{ "time": "25:00", "platform": 40 }'
```

```json
{
  "status": "error",
  "code": 400,
  "message": "Validation failed",
  "data": null,
  "metadata": null,
  "errors": {
    "time": ["Time must be a date in the format HH:mm."],
    "destination": ["Destination is required."],
    "platform": ["Platform must be between 1 - 12."]
  }
}
```

The client sees every problem at once. Your handler did not run, so there is nothing to check in it.

## Send it right

```bash
curl -X POST http://localhost:3000/departures \
  -H 'Content-Type: application/json' \
  -d '{ "time": "19:20", "destination": "Hua Hin", "platform": 3, "price": 1 }'
```

```json
{ "data": { "id": 3, "time": "19:20", "destination": "Hua Hin", "platform": 3 } }
```

The `price` is gone, because `req.valid` only holds fields that have a rule. That is why the code uses `req.valid.body` and not `req.body`.

The rules also work for the query. There they turn text into the right type, so `platform` is a number in the handler:

```bash
curl 'http://localhost:3000/departures?platform=1'
```

```json
{ "data": [{ "id": 2, "time": "18:45", "destination": "Nong Khai", "platform": 1 }] }
```

Look at http://localhost:3000/docs again: the page now shows the fields, their rules, and a form to try them.

---

Next: [Keep data in a database](database.md)

More about this: [Validation](../validation.md), [Middleware](../middleware.md)
