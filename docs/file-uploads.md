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

## Keep the files

A folder is enough for one server. Several servers do not see each other's files, and many hosts empty the disk with every new version. Then keep the files in a bucket of Amazon S3, Cloudflare R2, or another service with the same API. Both ways have the same methods, so you can use a folder during development:

```javascript
const files = process.env.S3_BUCKET
  ? rapidfyJs.s3Files({
    bucket: process.env.S3_BUCKET,
    endpoint: process.env.S3_ENDPOINT,   // For R2: https://<account id>.r2.cloudflarestorage.com
    region: process.env.S3_REGION,       // For Amazon S3, in place of the endpoint, such as 'eu-central-1'
    credentials: { accessKeyId: process.env.S3_ACCESS_KEY_ID, secretAccessKey: process.env.S3_SECRET_ACCESS_KEY },
  })
  : rapidfyJs.diskFiles('.files');

app.use('/photos', auth.requireLogin, rapidfyJs.formData({ autoCleanup: true })); // Deletes the temporary file afterwards

app.post('/photos', { schema: { body: { photo: 'required|file' } } }, async (req, res) => {
  const { key, size, type } = await files.save(req.valid.body.photo);
  res.status(201).json(await photos.insert({ key, size, type, owner: req.user.sub }));
});

app.get('/photos/:id', async (req, res) => {
  const photo = await photos.first({ id: req.params.id, owner: req.user.sub });
  if (!photo) throw new rapidfyJs.HttpError(404, 'Photo not found');
  await files.send(res, photo.key, { type: photo.type, inline: true });
});
```

| | |
| --- | --- |
| `save(file, { key, type, filename })` | Keeps a file of `formData()`, or a `Buffer`. The key is a random name, unless you pass one such as `'reports/2027.pdf'`. A file with the same key is replaced |
| `send(res, key, { type, filename, inline })` | Answers with the file. Browsers can ask for a part of it, as they do for videos, and get status 304 if it has not changed |
| `link(key, { expiresIn, type, filename, inline })` | An address of the bucket that opens the file without a login, for 5 minutes unless you say something else. `diskFiles()` always gives `null` |
| `read(key)` | The content as a stream |
| `remove(key)` | Deletes the file |

`send()` and `read()` fail with status 404 if there is no such file.

* **Files are downloads**, unless you pass `inline: true`. Then browsers show images, PDF, audio, video and plain text. Everything else stays a download, because an HTML or SVG file can contain scripts, which would run as a part of your site.
* **Access is up to you.** Keep the bucket private, store the key in your database, and look up who may open the file, as above.
* **Shared files:** if several people manage something, such as the products of a shop, store the key with it and check their role, and not who uploaded the file: [an example](shared-pictures.md).
* **Large files:** with `send()`, they pass through your server. To spare it that, send people to the bucket:

```javascript
const link = await files.link(photo.key, { type: photo.type, inline: true });
if (link) res.redirect(link);
else await files.send(res, photo.key, { type: photo.type, inline: true });
```

A link works for everyone who has it, until it expires. If a page opens it with `fetch()`, the bucket needs a [CORS rule](https://developers.cloudflare.com/r2/buckets/cors/) for your site; links, images and videos do not.

| Option of `s3Files()` | |
| --- | --- |
| `bucket`, `credentials` | Required. `credentials` can be a function, for keys that change, such as [`fromNodeProviderChain()`](https://www.npmjs.com/package/@aws-sdk/credential-providers) of the AWS SDK on a server with an IAM role |
| `endpoint` | The address of the service, if it is not Amazon S3 |
| `region` | Needed for Amazon S3. Some other services have one too |
| `pathStyle` | `false` if your service wants the bucket in the host name; with an `endpoint`, it is in the path |
| `timeout` | Milliseconds without progress until a request is tried again; 30 seconds by default |

If the service is busy or the connection breaks, a request is tried up to 3 times. After that, the client gets status 503. Wrong keys or a wrong bucket give status 500, and the log says what the service has answered. A file can have up to 5 GB, the limit of S3 for one upload.

---

[All guides](README.md)
