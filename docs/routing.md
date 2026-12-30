# Routing

```javascript
app.get('/users/:id', (req, res) => res.json({ id: req.params.id }));
app.get('/orders/:id(\\d+)', handler);   // Digits only
app.get('/posts/:page?', handler);       // Optional parameter
app.get('/files/*', handler);            // The rest of the path is in req.params['*']
app.route('/notes').get(list).post(create);
```

If several routes match, the one registered first runs. It can call `next()` to continue with the following one.

Routers keep related routes together. Their middleware applies to all of their routes and to no others:

```javascript
const router = rapidfyJs.Router({ prefix: '/api/v1' });
router.use(requireLogin);
router.get('/profile', (req, res) => res.json(req.user));
app.use(router);

app.group('/admin', requireAdmin, (admin) => {
  admin.get('/stats', showStats);
});
```

---

[All guides](README.md)
