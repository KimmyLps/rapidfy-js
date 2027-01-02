# A marketplace with many shops

An example that goes further than the guides: shops with teams, products with pictures, a cart across shops, one payment for several orders, stock that stays right when many people buy at once, and a payment service that answers with signed webhooks. It started as a project from `npx rapidfy-js new`, so everything from there works too: two-step login, Google and GitHub, API keys, webhooks, organizations and the audit log.

```bash
git clone https://github.com/KimmyLps/rapidfy-js.git
cd rapidfy-js/examples/marketplace
npm install
npm run demo   # http://localhost:3000, with shops, products and people
```

You need Node.js 20.12 or newer, and no database. The demo prints whom you can log in as. `npm run dev` starts without the demo, and the API documentation is at `/docs`.

The example uses the code of this repository. For a project of your own, copy the folder, delete `.npmrc`, and write the version of `rapidfy-js` into `package.json` in place of `file:../..`. It needs a version after 2.5.0.

## Who may do what

| | Products and orders of a shop | Its team and keys | Other shops |
| --- | --- | --- | --- |
| Visitor | Sees what is listed in open shops | | The same |
| Buyer | Sees only their own orders | | The same |
| `member` of a shop | Changes all of them, whoever has added them | Sees the team | Nothing |
| `admin`, `owner` of a shop | The same | Yes | Nothing |
| A role that the shop makes, such as `packer` | What the role allows, such as only orders | What the role allows | Nothing |
| API key of a shop | Its scopes, such as `products:write` for a warehouse system | No | Nothing |
| People in `ADMIN_EMAILS` | Changes all of them | No | The same in every shop. Hides a shop, and shows it again |

* A shop is an [organization](https://github.com/KimmyLps/rapidfy-js/blob/main/docs/organizations.md), so invitations, roles, keys, webhooks and the audit log were there already. A new one starts closed.
* The rule for all of this is one function in [`shop-access.js`](src/modules/shops/shop-access.js). Every query of a shop has the id of the shop as well, so a wrong id finds nothing.
* A change of a role counts for the next request. Whoever leaves a shop is out at once.
* The log of a shop also shows what those who run the marketplace have done there.

## From the cart to the payment

1. `POST /api/checkout` turns the cart into one payment and one order for each shop, and takes the products from the stock. All of it happens, or nothing.
2. The marketplace creates a charge at the payment service and sends the buyer there.
3. The payment service sends a signed webhook. Only this makes an order paid, never the browser.
4. The shops hear about it with their own webhooks (`order.paid`), and send the orders.

| What can go wrong | What happens |
| --- | --- |
| Many people buy the last one | The rows of the products are locked in the same order, so one gets it and the others hear that it is sold out |
| Somebody clicks twice, or the connection breaks | `idempotency()` gives the first answer again. There is one order |
| A price changes while the cart is open | The checkout compares the total with the one that the buyer has seen, and refuses |
| Nobody pays | After 30 minutes, the order ends and the products go back to the stock |
| The webhook does not arrive | A job asks the payment service every minute about payments that stay open |
| The webhook arrives twice | Its id is kept, so the work is done once |
| The money comes after the order has ended | It goes back by itself |
| The webhook has another amount than the order | It is refused, and the order stays open |
| One of two shops cannot send | It cancels its order. This part of the money goes back, and the other order stays |
| The payment service does not answer | Orders and refunds wait in the database, and the next minute tries again |
| Somebody wants to delete a shop with open orders | Not before they are sent or cancelled |
| A product, shop or account is deleted | Orders keep the names and prices as they were |

Team members change the stock by a number, such as `+10`, and do not set it. Otherwise a sale between counting and saving would be lost.

## Where things are

| | |
| --- | --- |
| [`src/modules/shops`](src/modules/shops) | Open, close and hide shops, and who gets in |
| [`src/modules/products`](src/modules/products) | For visitors, and for the teams |
| [`src/modules/cart`](src/modules/cart) | The cart |
| [`src/modules/orders`](src/modules/orders) | The checkout, and orders from both sides |
| [`src/modules/payments`](src/modules/payments) | Payments, refunds, and the webhook |
| [`src/modules/simulated-payments`](src/modules/simulated-payments) | The payment service for development |
| [`migrations`](migrations) | `010` to `012` are those of the marketplace |
| [`public/market`](public/market) | The pages, without a framework |
| [`tests`](tests), [`scripts/many-buyers.js`](scripts/many-buyers.js) | See below |

Everything else is as in a new project, without its example notes and its files for Docker.

## Tests

`npm test` needs nothing else. With `TEST_DATABASE_URL`, it uses a real PostgreSQL.

`npm run test:load` lets many people shop at the same time on two servers, while the teams change prices and stock, send orders and cancel some. Then it checks that every stock, order and payment adds up:

```bash
TEST_DATABASE_URL=postgres://... REDIS_URL=redis://... npm run test:load -- --buyers=1000 --shops=20
```

With these numbers, on one computer with 4 cores that also ran the database and the buyers, 2,000 rounds of shopping without a break made 1,885 payments with 3,451 orders in 15.5 seconds: 2,200 requests per second. Half of the checkouts took less than 0.4 seconds, and 99 of 100 less than 2. Nothing was sold that was not there, and every amount was right.

## A real payment service

The simulated one only runs in development, because everybody can "pay" there. A server with `NODE_ENV=production` does not start without `PAYMENT_URL`, unless you set `SIMULATED_PAYMENTS=true` to show it to somebody.

For Omise, Stripe or another service, change two places: [`payments.client.js`](src/modules/payments/payments.client.js) has the four requests that the marketplace sends, and the webhook in [`payments.routes.js`](src/modules/payments/payments.routes.js) needs the [`provider`](https://github.com/KimmyLps/rapidfy-js/blob/main/docs/webhooks.md#receive-webhooks) and the names of its events. Neither was tried with a real service.

## What is not there

The share that the marketplace keeps and the transfer of money to the shops, shipping costs, taxes and invoices, sizes and colors of a product, reviews, coupons, and returns after an order was sent. Before you take real money, also look at the laws on selling and on personal data: the addresses of buyers are in the orders.
