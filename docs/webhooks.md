# Webhooks

A webhook is a request that one system sends to another when something happens, such as a payment service that reports that an order is paid. Both directions need a signature, because anybody can send a request to an address.

## Receive webhooks

`receiveWebhook()` lets only requests through that the other service has signed:

```javascript
app.use(rapidfyJs.json({ rawBody: true }));       // The signature is for the body as it was sent

app.post('/webhooks/payments', rapidfyJs.receiveWebhook({
  provider: 'omise',
  secret: process.env.OMISE_WEBHOOK_SECRET,
}), async (req, res) => {
  await rapidfyJs.transaction(async (client, tx) => {
    // The service sends a webhook again if it is not sure that it arrived. Its id makes sure that the work is done once.
    const isNew = await tx.sql`INSERT INTO received_webhooks (id) VALUES (${req.webhook.id}) ON CONFLICT DO NOTHING RETURNING id`;
    if (isNew.length > 0) await markAsPaid(req.body, tx);
  });
  res.sendStatus(204);
});
```

```sql
CREATE TABLE received_webhooks (id text PRIMARY KEY, received_at timestamptz NOT NULL DEFAULT now());
```

`req.body` is the content, and `req.webhook` has the `id` and, except for GitHub, the `timestamp`. A wrong signature, or a webhook that is older than 5 minutes, gets status 401.

| `provider` | |
| --- | --- |
| `'standard'` | The default. Services that follow [Standard Webhooks](https://www.standardwebhooks.com), and your own applications with `webhooks()` below |
| `'stripe'`, `'omise'`, `'github'` | These services |
| An object | Any other service with HMAC SHA-256, as below |

| Option | |
| --- | --- |
| `secret` | What the service shows for your address. A list, while you change from one to the next. Or `async (req) => secret`, if every shop has its own; without a result, the request is refused |
| `tolerance` | How old a webhook may be; `'5m'` by default |
| `limit` | The largest body; `'1mb'` by default. If `json()` has read it, the limit of `json()` counts |

```javascript
const bank = {
  encoding: 'hex',                                 // Or 'base64'
  read: (req) => ({
    id: req.get('x-event-id'),
    timestamp: req.get('x-timestamp'),             // In seconds. If there is none, add `hasNoTimestamp: true` above
    prefix: `${req.get('x-timestamp')}.`,          // What is signed in front of the body
    signatures: [req.get('x-signature') || ''],
  }),
};
app.post('/webhooks/bank', rapidfyJs.receiveWebhook({ provider: bank, secret: process.env.BANK_SECRET }), handleBank);
```

* **Answer fast.** Services wait only a few seconds. Put slow work into a [background job](background-jobs.md).
* **Compare the amount** and the currency with the order before you mark it as paid.
* The signature of GitHub does not cover the id, and there is no time in it. So somebody who got hold of a whole webhook could send it again with another id.
* Not every service tries again. Omise [does not promise to](https://docs.omise.co/api-webhooks), so also ask its API about payments that stay open.

## Send webhooks

A project from `npx rapidfy-js new` has everything for this: users add addresses, and events are kept in the database and sent again when the receiver fails. [How it works there](project-structure.md#api-keys-and-webhooks)

In an application of your own, `webhooks()` signs and sends, and a [job](background-jobs.md) repeats it:

```javascript
const webhooks = rapidfyJs.webhooks({ secret: process.env.WEBHOOK_SECRET });   // At least 32 bytes

const sendWebhook = jobs.define('send-webhook', { attempts: 10, backoff: '1m' }, async ({ url, receiverId, body }, job) => {
  await webhooks.send({ url, id: job.id, secret: webhooks.secretOf(receiverId), body, signal: job.signal });
});

await sendWebhook.add({ url, receiverId: 'shop-7', body: { type: 'order.paid', timestamp: new Date(), data: order } });
```

Receivers check the signature with `receiveWebhook()`, or with a [library of Standard Webhooks](https://github.com/standard-webhooks/standard-webhooks) for their language. Show them the result of `secretOf()` once.

| | |
| --- | --- |
| `webhooks.send({ url, id, secret, body, signal })` | Sends once. Succeeds with any status from 200 to 299, and otherwise throws an error with `answerStatus`, or without if there was no answer |
| `webhooks.secretOf(name)` | The secret for one receiver. It is calculated from your secret and the name, so you do not have to store it. For a new one, use another name, such as `shop-7:2` |
| `webhooks.checkUrl(url)` | What is wrong with an address, or `null`. Use it when somebody enters one |

| Option | |
| --- | --- |
| `secret` | For `secretOf()`. If you change it, all receivers need new secrets |
| `timeout` | Milliseconds for one request (`10000`) |
| `allowLocal` | Also sends without HTTPS and to private addresses. Only for development |

* **Use the same `id` for every attempt**, so that the receiver notices a repetition. The `id` of a job stays the same.
* **Only public addresses.** People could enter an address inside your network, such as the one where a cloud provider hands out keys. `send()` checks where a name leads each time it connects, and does not follow redirects.
* The error has `retry: false` if the receiver answers 410, "Gone", or if the address is not allowed. Jobs then stop at once.
* To change a secret without a gap, pass both as a list: `secret: [next, previous]`. The webhook has a signature for each.

---

[All guides](README.md)
