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
  security: [{ token: [] }],
  responses: { 204: 'Cancelled', 404: 'No order has this id' },
}, auth.requireLogin, cancelOrder);
```

`security` describes a route; it does not protect it. Add middleware for that, like `auth.requireLogin` above. Set `hidden: true` to leave a route out. If you prefer Swagger UI, pass `ui: 'swagger'`.

---

[All guides](README.md)
