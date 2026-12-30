# Traces, metrics and logs

`app.observe()` shows what happens inside your application: which requests are slow, which step takes the time, and what was logged on the way. It needs no extra packages.

```javascript
app.observe({
  service: 'shop',
  traces: { endpoint: 'http://localhost:4318' },     // An OpenTelemetry collector
  metrics: { guard: auth.requireRole('monitor') },   // For Prometheus, at /metrics
  skip: (req) => req.url === '/health',              // Not in traces and logs
});

app.post('/orders', async (req, res) => {
  const price = await req.trace('calculate price', () => calculatePrice(req.body));
  req.log.info('Order created', { price });
  res.status(201).json({ price });
});
```

**Traces** show each request as a line of steps with their duration. SQL queries, MongoDB commands and calls with `fetch()` become steps by themselves; wrap anything else in `req.trace(name, fn)`. `fetch()` also passes the trace on, so that other services appear in it.

* Spans go to `endpoint` as OTLP over HTTP with JSON, usually port 4318. Jaeger, Grafana Tempo and the OpenTelemetry Collector accept it. Without an endpoint nothing is sent, but logs still have trace ids.
* Queries are sent without their values, and addresses without the part after `?`, because both can contain personal data. Traces and logs do contain the IP address of the visitor, and the full path.
* `sampleRate: 0.1` sends one in ten traces. A caller that sends a `traceparent` header decides for its own trace; `trustHeader: false` ignores the header, for a service that strangers call directly.
* Call `observe()` before `connectDB()` to see MongoDB commands. Queries only become steps inside a request or `app.trace()`.

**Logs** are lines of JSON, or text when you look at them in a terminal. Each has the `trace_id` of its request, and `request_id` with `requestId()`. Every request also gets a line, so you do not need `logger()`, and errors with status 500 and above are logged here with their stack. In code that has no `req`, use `app.log`: it finds the running request.

**Metrics** count requests by route and status, and measure database queries, `fetch()`, open WebSockets, memory, CPU and the event loop. Add your own:

```javascript
const orders = app.metrics.counter('orders_total', { help: 'Paid orders' });
orders.add(1, { method: 'card' });   // Labels need few different values: no user ids
```

`/metrics` only exists if you set `metrics`; `metrics: true` opens it to everyone who can reach the server. If you run several processes, each has its own numbers.

| | |
| --- | --- |
| `req.log.info(message, fields)`, also `debug`, `warn`, `error` | Writes a line. Pass an error as `fields` to log its stack |
| `req.trace(name, attributes, fn)`, `app.trace(...)` | Times a step and returns the result of `fn`. `attributes` is optional. `fn` receives the span, with `span.set(name, value)` and `span.fail(err)` |
| `req.traceId` | To find the request again, e.g. in an error message for the user |
| `span.traceparent` | Header that passes the trace on, for HTTP clients other than `fetch()` |
| `app.metrics.counter()`, `gauge()`, `histogram()` | `counter.add(n, labels)`, `gauge.set(n, labels)`, `histogram.record(n, labels)` |
| `app.metrics.text()` | All metrics, to serve them on another port |

| Option | |
| --- | --- |
| `service` | Name of the application in traces and logs |
| `traces` | `endpoint`, `headers`, `sampleRate`, `trustHeader`; `false` turns them off |
| `metrics` | `path` (`'/metrics'`), `guard` |
| `logs` | `level` (`'info'`), `format` (`'json'` or `'text'`), `stream`, `requests: false` for no line per request; `false` turns them off |
| `skip` | `(req) => boolean`, requests to leave out of traces and logs |

The usual variables work too: `OTEL_SERVICE_NAME`, `OTEL_RESOURCE_ATTRIBUTES`, `OTEL_EXPORTER_OTLP_ENDPOINT` and `OTEL_EXPORTER_OTLP_HEADERS`. Options win over them.

---

[All guides](README.md)
