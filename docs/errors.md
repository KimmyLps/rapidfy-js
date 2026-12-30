# Errors

Throw an error anywhere, also in async handlers:

```javascript
throw new rapidfyJs.HttpError(404, 'Order not found');
```

```json
{ "status": "error", "code": 404, "message": "Order not found", "data": null, "metadata": null }
```

Other errors become status 500 and are logged. Their message is hidden when `NODE_ENV=production`. With `NODE_ENV=development`, browsers get a page that shows the failing line.

```javascript
app.onNotFound((req, res) => res.status(404).json({ message: 'Nothing here' }));
app.onError((err, req, res) => res.status(err.status || 500).json({ message: 'Something went wrong' }));
router.use((err, req, res, next) => next(err)); // Four parameters: handles errors of this router
```

---

[All guides](README.md)
