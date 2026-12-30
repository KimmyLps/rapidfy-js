# Plugins

A plugin is a function that receives the application, so it can add anything you can: routes, middleware, WebSockets, or methods of its own.

```javascript
// rapidfy-plugin-mailer
module.exports = {
  name: 'mailer',
  requires: [],                       // Names of plugins that must be registered before
  register(app, options) {
    const mailer = createMailer(options);
    app.onStart(() => mailer.connect());  // listen() waits for this
    app.onClose(() => mailer.disconnect());
    app.extend({
      app: { mailer },
      request: { get language() { return this.get('accept-language') || 'en'; } },
      response: { ok(data) { return this.json({ status: 'success', data }); } },
    });
    app.get('/mail/status', (req, res) => res.ok({ connected: mailer.connected }));
  },
};
```

```javascript
app.register(require('rapidfy-plugin-mailer'), { from: 'shop@example.com' });
```

* `register` must not be `async`, so that middleware always runs in the order it was added. Slow work goes in `app.onStart()`. If that fails, the server reports an `error` and does not start.
* `extend()` refuses names that already exist, so two plugins cannot overwrite each other without notice. Check for an optional plugin with `app.hasPlugin('mailer')`.
* A plugin can also be just a function: `app.register((app, options) => { ... })`.
* To publish one on npm, call it `rapidfy-plugin-<name>` and list `rapidfy-js` in its `peerDependencies`.

---

[All guides](README.md)
