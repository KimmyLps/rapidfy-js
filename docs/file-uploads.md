# File uploads

```javascript
app.use('/photos', rapidfyJs.formData({
  uploadDir: path.join(__dirname, 'uploads'),
  maxFileSize: '10mb',
  maxFiles: 5,
  allowedTypes: ['image/*'],
}));

app.post('/photos', {
  schema: { body: { title: 'string', photo: 'required|file|mimes:image/png,image/jpeg' } },
}, (req, res) => {
  const { photo } = req.valid.body; // { filename, mimetype, size, tempFilePath }
  res.status(201).json({ name: photo.filename, size: photo.size });
});
```

A route checks its `schema` before its own middleware runs, so `formData()` has to come first, as above. If only users may upload, check the login before the files are read:

```javascript
app.use('/photos', auth.requireLogin, rapidfyJs.formData({ uploadDir }));
```

If the request is answered with an error, or repeats one that [`idempotency()`](time-limits.md#repeated-requests) has answered, its files are deleted. Several files in one field arrive as an array. Use `storage: 'memory'` to get `file.buffer` instead of a file on disk, and `autoCleanup: true` to delete the files after the response. The sender decides what `mimetype` says, so check the content too if it matters.

---

[All guides](README.md)
