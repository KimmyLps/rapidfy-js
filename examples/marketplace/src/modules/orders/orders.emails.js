'use strict';

const { sql } = require('rapidfy-js');

const retries = { attempts: 5, backoff: '30s' };

const baht = (satang) => `${(satang / 100).toLocaleString('en', { minimumFractionDigits: 2 })} baht`;

const findOrders = (ids) => sql`
    SELECT orders.number::int, shop_name AS "shopName", total, tracking_number AS "trackingNumber", cancel_reason AS "cancelReason", users.email
    FROM orders JOIN users ON users.id = buyer_id WHERE orders.id = ANY(${ids}::uuid[]) ORDER BY number`;

/** Emails to the buyer. */
function orderEmails({ jobs, mailer, config }) {
    const define = (name, write) => jobs.define(name, retries, async ({ orderIds }) => {
        const orders = await findOrders(orderIds);
        if (orders.length === 0) return; // The account is gone.
        const { subject, text } = write(orders);
        await mailer.send({ to: orders[0].email, subject, text: `${text}\n\nYour orders: ${config.appUrl}/#/orders` });
    });

    return {
        paid: define('email-order-paid', (orders) => ({
            subject: 'We have received your payment',
            text: `Thank you. These shops prepare your order now:\n\n${orders.map(({ number, shopName, total }) => `#${number}  ${shopName}  ${baht(total)}`).join('\n')}`,
        })),
        shipped: define('email-order-shipped', ([{ number, shopName, trackingNumber }]) => ({
            subject: `Order #${number} is on its way`,
            text: `${shopName} has sent your order.\nTracking number: ${trackingNumber}`,
        })),
        cancelled: define('email-order-cancelled', ([{ number, shopName, total, cancelReason }]) => ({
            subject: `Order #${number} was cancelled`,
            text: `${shopName} cannot send your order: ${cancelReason}\n\nYou get ${baht(total)} back.`,
        })),
    };
}

module.exports = { orderEmails };
