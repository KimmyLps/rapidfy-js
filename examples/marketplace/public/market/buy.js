// The pages for buyers.
import { call, get, isLoggedIn, post } from './api.js';
import { baht, button, day, field, form, h, line, pages, picture, slip, status, toast } from './ui.js';

const card = (product) => h('li', {}, h('a', { class: 'card', href: `#/products/${product.id}` },
    picture(product.imageUrl),
    h('span', { class: 'name' }, product.name),
    h('span', { class: 'shop' }, product.shopName),
    h('span', { class: 'price' }, product.stock === 0 ? 'Sold out' : baht(product.price))));

async function grid({ page = 1, search, shopId }, link) {
    const query = new URLSearchParams({ page, limit: 24, ...(search && { search }), ...(shopId && { shopId }) });
    const { data, total, limit } = await call('GET', `api/products?${query}`);
    if (data.length === 0) return h('p', { class: 'empty' }, search ? `Nothing here is called "${search}".` : 'There is nothing for sale yet.');
    return [h('ul', { class: 'grid' }, data.map(card)), pages(Number(page), limit, total, link)];
}

export async function home({ page, search }) {
    const shops = search ? [] : await get('api/shops?limit=12');
    return [
        h('h1', {}, search ? `Results for "${search}"` : 'Everything, from every shop'),
        shops.length > 0 && h('ul', { class: 'shops' }, shops.map((shop) => h('li', {}, h('a', { href: `#/shops/${shop.id}` }, shop.name)))),
        await grid({ page, search }, (next) => `#/?${new URLSearchParams({ ...(search && { search }), page: next })}`),
    ];
}

export async function shop({ id, page }) {
    const found = await get(`api/shops/${id}`);
    return [h('h1', {}, found.name), h('p', { class: 'lead' }, found.description), await grid({ page, shopId: id }, (next) => `#/shops/${id}?page=${next}`)];
}

export async function product({ id }, { go, refreshMenu }) {
    const found = await get(`api/products/${id}`);
    const add = async ({ quantity }) => {
        if (!isLoggedIn()) return go(`/login?next=${encodeURIComponent(`/products/${id}`)}`);
        const inCart = (await get('api/cart')).items.find((item) => item.productId === id)?.quantity ?? 0;
        await call('PUT', `api/cart/${id}`, { body: { quantity: inCart + Number(quantity) } });
        toast('It is in your cart');
        return refreshMenu();
    };
    return h('article', { class: 'product' },
        picture(found.imageUrl, 'large'),
        h('div', {},
            h('h1', {}, found.name),
            h('p', {}, 'From ', h('a', { href: `#/shops/${found.shopId}` }, found.shopName)),
            h('p', { class: 'price big' }, baht(found.price)),
            h('p', { class: 'text' }, found.description),
            found.stock === 0
                ? h('p', { class: 'empty' }, 'Sold out')
                : form({ class: 'inline' }, add,
                    field('How many', { type: 'number', name: 'quantity', min: 1, max: Math.min(99, found.stock), value: 1, required: true }),
                    h('button', {}, 'Add to cart')),
            found.stock > 0 && found.stock <= 5 && h('p', { class: 'soft' }, `Only ${found.stock} left`)));
}

export async function cart(params, { go, reload, refreshMenu }) {
    const { items, total } = await get('api/cart');
    if (items.length === 0) return [h('h1', {}, 'Cart'), h('p', { class: 'empty' }, 'Your cart is empty. ', h('a', { href: '#/' }, 'Look at the products'))];

    const change = async (item, quantity) => {
        if (quantity > 0) await call('PUT', `api/cart/${item.productId}`, { body: { quantity } });
        else await call('DELETE', `api/cart/${item.productId}`);
        await Promise.all([reload(), refreshMenu()]);
    };
    const row = (item) => h('li', { class: item.isAvailable && item.stock >= item.quantity ? 'editable' : 'editable problem' },
        picture(item.imageUrl, 'small'),
        h('div', { class: 'name' }, h('a', { href: `#/products/${item.productId}` }, item.name),
            !item.isAvailable ? h('small', {}, 'No longer for sale') : item.stock < item.quantity && h('small', {}, item.stock === 0 ? 'Sold out' : `Only ${item.stock} left`)),
        h('div', { class: 'stepper' },
            button('−', () => change(item, item.quantity - 1), { 'aria-label': `One ${item.name} less` }),
            h('span', {}, String(item.quantity)),
            button('+', () => change(item, item.quantity + 1), { 'aria-label': `One ${item.name} more`, disabled: !item.isAvailable || item.quantity >= Math.min(99, item.stock) })),
        h('span', { class: 'price' }, baht(item.price * item.quantity)));

    const shops = Map.groupBy ? Map.groupBy(items, (item) => item.shopId) : items.reduce((map, item) => map.set(item.shopId, [...(map.get(item.shopId) || []), item]), new Map());
    const canPay = (item) => item.isAvailable;
    const key = crypto.randomUUID(); // One for this cart. Whoever clicks twice orders once.
    const order = async (values) => {
        const payment = await post('api/checkout', { ...values, expectedTotal: total }, { 'Idempotency-Key': key });
        await refreshMenu();
        go(`/payments/${payment.id}`);
        if (payment.payUrl) location.assign(payment.payUrl);
    };
    return [
        h('h1', {}, 'Cart'),
        h('div', { class: 'checkout' },
            h('div', { class: 'slips' }, [...shops.values()].map((list) => slip(list[0].shopName, list.map(row), list.filter(canPay).reduce((sum, item) => sum + item.price * item.quantity, 0)))),
            form({ class: 'panel' }, order,
                h('h2', {}, 'Where should it go?'),
                field('Name', { name: 'recipient', autocomplete: 'name', maxlength: 200, required: true }),
                field('Phone', { name: 'phone', type: 'tel', autocomplete: 'tel', maxlength: 30, pattern: '[0-9+\\(\\) \\-]{6,30}', required: true }),
                field('Address', { name: 'address', autocomplete: 'street-address', maxlength: 1000, rows: 3, required: true }),
                h('p', { class: 'total' }, h('span', {}, shops.size > 1 ? `One payment, ${shops.size} shops` : 'To pay'), h('b', {}, baht(total))),
                h('button', { disabled: items.some((item) => !item.isAvailable) }, 'Order and pay'))),
    ];
}

export async function payment({ id }, { reload, after }) {
    const found = await get(`api/payments/${id}`);
    const orders = (await get('api/orders?limit=100')).filter(({ paymentId }) => paymentId === id);
    if (found.status === 'pending') after(3000, reload); // The payment service tells the server, and not this page.
    const title = { pending: 'Waiting for your payment', paid: 'Thank you, it is paid', cancelled: 'This order was cancelled' }[found.status];
    const pay = async () => location.assign(found.payUrl || (await post(`api/payments/${id}/start`)).payUrl);
    const cancel = async () => { await post(`api/payments/${id}/cancel`); await reload(); };
    return [
        h('h1', {}, title),
        found.status === 'pending' && h('div', { class: 'actions' },
            button(`Pay ${baht(found.amount)}`, pay), button('Cancel the order', cancel, { class: 'quiet' })),
        found.status === 'pending' && h('p', { class: 'soft' }, `The shops keep everything for you until ${new Date(found.expiresAt).toLocaleTimeString('en', { hour: '2-digit', minute: '2-digit' })}.`),
        h('div', { class: 'slips' }, orders.map((order) => slip(`#${order.number}  ${order.shopName}`, order.items.map(line), order.total))),
        h('p', {}, h('a', { href: '#/orders' }, 'All my orders')),
    ];
}

const progress = (order) => [
    h('p', { class: 'meta' }, status(order.status), h('span', { class: 'soft' }, day(order.createdAt))),
    order.trackingNumber && h('p', {}, 'Tracking number ', h('code', {}, order.trackingNumber)),
    order.cancelReason && h('p', {}, order.cancelReason),
    order.refund && h('p', { class: 'soft' }, `Your money is ${order.refund === 'done' ? 'on its way back to your bank' : 'being sent back'}.`),
];

export async function orders({ page = 1 }, { reload }) {
    const { data, total, limit } = await call('GET', `api/orders?page=${page}`);
    if (data.length === 0) return [h('h1', {}, 'My orders'), h('p', { class: 'empty' }, 'You have not ordered anything yet.')];
    const receive = (order) => async () => { await post(`api/orders/${order.id}/received`); await reload(); };
    return [
        h('h1', {}, 'My orders'),
        h('div', { class: 'slips' }, data.map((order) => slip(`#${order.number}  ${order.shopName}`, order.items.map(line), order.total, ...progress(order),
            order.status === 'awaiting_payment' && h('a', { class: 'button', href: `#/payments/${order.paymentId}` }, 'Pay or cancel'),
            order.status === 'shipped' && button('It has arrived', receive(order))))),
        pages(Number(page), limit, total, (next) => `#/orders?page=${next}`),
    ];
}
