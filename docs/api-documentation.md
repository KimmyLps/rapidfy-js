# API documentation

`app.docs()` serves an interactive page at `/docs` and the OpenAPI 3.1 document at `/openapi.json`. Both are created from your routes and their schemas.

```javascript
app.docs({
  path: '/docs',
  info: { title: 'Shop API', version: '1.2.0', description: 'Orders and products.' },
  securitySchemes: { token: { type: 'http', scheme: 'bearer' } },
  apis: ['./routes/**/*.js'],          // Also read @openapi comments and YAML files
  guard: requireAdmin,                 // Middleware that protects the documentation
});

app.delete('/orders/:id', {
  summary: 'Cancel an order',
  description: 'Paid orders are refunded.',
  tags: ['Orders'],
  responses: { 204: 'Cancelled', 404: 'No order has this id' },
}, auth.requireLogin, cancelOrder);
```

Routes behind `requireLogin` or `requireRole()` of [`auth()`](login.md) get a lock by themselves, also when the login was added to a router or with `app.use()`. The lock uses the bearer scheme in `securitySchemes`, or a new one named `bearerAuth`. If your `getToken` reads the token from another place, declare only that scheme, e.g. `{ cookie: { type: 'apiKey', in: 'cookie', name: 'token' } }`.

For a login of your own, write `security: [{ token: [] }]` in the options of the route, or in `app.docs()` for all routes. It replaces the automatic lock, and `security: []` removes it. `security` describes a route; it does not protect it.

Set `hidden: true` to leave a route out. If you prefer Swagger UI, pass `ui: 'swagger'`.

---

[All guides](README.md)
