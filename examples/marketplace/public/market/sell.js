// The pages for the teams of shops, and for those who run the marketplace.
import { call, get, loadImage, post } from './api.js';
import { baht, button, day, field, form, h, line, pages, picture, slip, status, toast, toSatang } from './ui.js';

export async function account(params, { go, reload }) {
    const [me, shops, invitations] = await Promise.all([get('api/auth/me'), get('api/organizations'), get('api/invitations')]);
    const runsMarketplace = await get('api/admin/shops?limit=1').then(() => true, () => false);
    const accept = ({ id }) => async () => { await post(`api/invitations/${id}/accept`); await reload(); };
    const create = async ({ name }) => { const { id } = await post('api/organizations', { name }); go(`/sell/${id}`); };
    return [
        h('h1', {}, 'My shops'),
        h('p', { class: 'soft' }, `${me.email} `, !me.emailVerifiedAt && '(not confirmed yet: open the link in the email) ', h('a', { href: 'login.html' }, 'Password, two-step login and other settings')),
        runsMarketplace && h('p', {}, h('a', { class: 'button', href: '#/marketplace' }, 'Run the marketplace')),
        ...invitations.map((invitation) => h('p', { class: 'note' }, `${invitation.organizationName} invites you as ${invitation.role}. `, button('Join', accept(invitation)))),
        shops.length > 0 && h('ul', { class: 'rows' }, shops.map((shop) => h('li', {}, h('a', { href: `#/sell/${shop.id}` }, shop.name), h('span', { class: 'soft' }, shop.role)))),
        form({ class: 'panel narrow' }, create,
            h('h2', {}, 'Open a shop'), field('Name of the shop', { name: 'name', maxlength: 100, required: true }), h('button', {}, 'Create')),
    ];
}

const TABS = { products: 'Products', orders: 'Orders', team: 'Team', settings: 'Settings' };

export async function shop({ id, tab = 'products', page = 1 }, tools) {
    const settings = await get(`api/shops/${id}/settings`);
    const may = (permission) => !settings.permissions || settings.permissions.includes(permission);
    const shown = Object.keys(TABS).filter((name) => may({ products: 'products:read', orders: 'orders:read', team: 'members:read', settings: 'shop:read' }[name]) && !(name === 'team' && !settings.permissions));
    const context = { ...tools, id, settings, may, page: Number(page) };
    return [
        h('h1', {}, settings.name),
        settings.suspendedAt && h('p', { class: 'note' }, `The marketplace has hidden this shop: ${settings.suspendedReason}`),
        !settings.suspendedAt && !settings.isOpen && h('p', { class: 'note' }, 'This shop is closed, so nobody sees its products. ',
            may('shop:write') && button('Open it', async () => { await call('PATCH', `api/shops/${id}/settings`, { body: { isOpen: true } }); await tools.reload(); })),
        h('nav', { class: 'tabs', 'aria-label': settings.name }, shown.map((name) => h('a', { href: `#/sell/${id}/${name}`, 'aria-current': name === tab && 'page' }, TABS[name]))),
        await { products, orders, team, settings: editSettings }[tab](context),
    ];
}

// ----------------------------------------------------
// Products
// ----------------------------------------------------

const productFields = (product = {}) => [
    field('Name', { name: 'name', maxlength: 200, required: true, value: product.name }),
    field('Price in baht', { name: 'price', type: 'number', min: 0.01, max: 1000000, step: 0.01, required: true, value: product.price && product.price / 100 }),
    field('Description', { name: 'description', maxlength: 5000, rows: 3, value: product.description }),
];

async function products({ id, page, may, reload }) {
    const path = `api/shops/${id}/products`;
    const { data, total, limit } = await call('GET', `${path}?page=${page}`);
    const sendPicture = async (productId, file) => {
        const body = new FormData();
        body.append('image', file);
        await call('PUT', `${path}/${productId}/image`, { body });
    };
    const add = async ({ name, price, description, stock, image }) => {
        const { id: productId } = await post(path, { name, price: toSatang(price), description, stock: Number(stock) });
        if (image.size > 0) await sendPicture(productId, image);
        await reload();
    };
    const row = (product) => {
        const preview = picture(null, 'small');
        const shownPicture = product.teamImageUrl ? h('img', { class: 'picture small', alt: '' }) : preview;
        if (product.teamImageUrl) loadImage(product.teamImageUrl.slice(1)).then((url) => { shownPicture.src = url; }, () => {});
        const change = (body) => call('PATCH', `${path}/${product.id}`, { body });
        const editor = h('dialog', {},
            form({}, async ({ name, price, description, image }) => {
                await change({ name, price: toSatang(price), description });
                if (image.size > 0) await sendPicture(product.id, image);
                editor.close();
                await reload();
            }, h('h2', {}, product.name), productFields(product), field('New picture', { name: 'image', type: 'file', accept: 'image/png,image/jpeg,image/webp' }),
            h('div', { class: 'actions' }, h('button', {}, 'Save'), button('Close', () => editor.close(), { class: 'quiet' }),
                button('Delete', async () => {
                    const deleteButton = editor.querySelector('.danger');
                    if (deleteButton.textContent === 'Delete') {
                        deleteButton.textContent = 'Delete for good?'; // The second click does it.
                        return;
                    }
                    await call('DELETE', `${path}/${product.id}`);
                    editor.close();
                    toast(`${product.name} is deleted`);
                    await reload();
                }, { class: 'quiet danger' }))));
        return h('li', {}, shownPicture,
            h('div', { class: 'name' }, product.name, !product.isListed && h('small', {}, 'Hidden')),
            h('span', { class: 'price' }, baht(product.price)),
            h('span', { class: 'stock' }, `${product.stock} in stock`),
            may('products:write') && h('div', { class: 'actions' },
                form({ class: 'inline' }, async ({ change: by }) => { await post(`${path}/${product.id}/stock`, { change: Number(by) }); await reload(); },
                    h('input', { type: 'number', name: 'change', placeholder: '+10', required: true, 'aria-label': `Add to the stock of ${product.name}, or take from it` }), h('button', { class: 'quiet' }, 'Change stock')),
                button(product.isListed ? 'Hide' : 'Show', async () => { await change({ isListed: !product.isListed }); await reload(); }, { class: 'quiet' }),
                button('Edit', () => editor.showModal(), { class: 'quiet' }), editor));
    };
    return [
        data.length === 0 ? h('p', { class: 'empty' }, 'Add the first product below.') : h('ul', { class: 'rows products' }, data.map(row)),
        pages(page, limit, total, (next) => `#/sell/${id}/products?page=${next}`),
        may('products:write') && form({ class: 'panel narrow' }, add, h('h2', {}, 'Add a product'), productFields(),
            field('In stock', { name: 'stock', type: 'number', min: 0, max: 1000000, value: 1, required: true }),
            field('Picture', { name: 'image', type: 'file', accept: 'image/png,image/jpeg,image/webp' }), h('button', {}, 'Add')),
    ];
}

// ----------------------------------------------------
// Orders
// ----------------------------------------------------

async function orders({ id, page, may, reload }) {
    const path = `api/shops/${id}/orders`;
    const { data, total, limit } = await call('GET', `${path}?page=${page}`);
    if (data.length === 0) return h('p', { class: 'empty' }, 'No orders yet.');
    const act = (order, action) => async (values) => { await post(`${path}/${order.id}/${action}`, values); await reload(); };
    return [
        h('div', { class: 'slips' }, data.map((order) => slip(`#${order.number}`, order.items.map(line), order.total,
            h('p', { class: 'meta' }, status(order.status), h('span', { class: 'soft' }, day(order.createdAt))),
            h('address', {}, order.recipient, h('br'), order.address, h('br'), order.phone),
            order.trackingNumber && h('p', {}, 'Tracking number ', h('code', {}, order.trackingNumber)),
            order.cancelReason && h('p', {}, order.cancelReason),
            order.status === 'paid' && may('orders:write') && [
                form({ class: 'inline' }, act(order, 'ship'), field('Tracking number', { name: 'trackingNumber', maxlength: 100, required: true }), h('button', {}, 'Sent')),
                h('details', {}, h('summary', {}, 'Cannot send it?'),
                    form({ class: 'inline' }, act(order, 'cancel'), field('Reason, for the buyer', { name: 'reason', maxlength: 500, required: true }), h('button', { class: 'quiet danger' }, 'Cancel and refund'))),
            ]))),
        pages(page, limit, total, (next) => `#/sell/${id}/orders?page=${next}`),
    ];
}

// ----------------------------------------------------
// Team and settings
// ----------------------------------------------------

async function team({ id, may, reload }) {
    const path = `api/organizations/${id}`;
    const [members, invitations, roles] = await Promise.all([get(`${path}/members`), get(`${path}/invitations`), get(`${path}/roles`)]);
    const invite = async (values) => { await post(`${path}/invitations`, values); toast('The invitation is on its way'); await reload(); };
    const remove = (address) => async () => { await call('DELETE', address); await reload(); };
    return [
        h('ul', { class: 'rows' },
            members.map((member) => h('li', {}, h('div', { class: 'name' }, member.name, h('small', {}, member.email)), h('span', { class: 'soft' }, member.role),
                may('members:write') && button('Remove', remove(`${path}/members/${member.id}`), { class: 'quiet' }))),
            invitations.map((invitation) => h('li', {}, h('div', { class: 'name' }, invitation.email, h('small', {}, 'Invited')), h('span', { class: 'soft' }, invitation.role),
                may('members:write') && button('Withdraw', remove(`${path}/invitations/${invitation.id}`), { class: 'quiet' })))),
        may('members:write') && form({ class: 'panel narrow' }, invite, h('h2', {}, 'Invite somebody'),
            field('Email address', { type: 'email', name: 'email', maxlength: 255, required: true }),
            h('label', {}, 'Role', h('select', { name: 'role' }, roles.map(({ name }) => h('option', { value: name, selected: name === 'member' }, name)))),
            h('button', {}, 'Invite')),
    ];
}

function editSettings({ id, settings, may, reload }) {
    const save = async ({ description, isOpen }) => {
        await call('PATCH', `api/shops/${id}/settings`, { body: { description, isOpen: isOpen === 'on' } });
        toast('Saved');
        await reload();
    };
    return form({ class: 'panel narrow' }, save,
        field('About the shop', { name: 'description', maxlength: 2000, rows: 4, value: settings.description }),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'isOpen', checked: settings.isOpen }), 'Open for everybody'),
        may('shop:write') && h('button', {}, 'Save'));
}

// ----------------------------------------------------
// For those who run the marketplace
// ----------------------------------------------------

export async function marketplace({ page = 1 }, { reload }) {
    const { data, total, limit } = await call('GET', `api/admin/shops?page=${page}`);
    const state = (shop) => (shop.deletedAt ? 'Deleted' : shop.suspendedAt ? `Hidden: ${shop.suspendedReason}` : shop.isOpen ? 'Open' : 'Closed');
    return [
        h('h1', {}, 'All shops'),
        h('ul', { class: 'rows' }, data.map((shop) => h('li', {},
            h('div', { class: 'name' }, h('a', { href: `#/sell/${shop.id}` }, shop.name), h('small', {}, `Since ${day(shop.createdAt)}`)),
            h('span', { class: 'soft' }, state(shop)),
            !shop.deletedAt && (shop.suspendedAt
                ? button('Show again', async () => { await post(`api/admin/shops/${shop.id}/resume`); await reload(); }, { class: 'quiet' })
                : form({ class: 'inline' }, async (values) => { await post(`api/admin/shops/${shop.id}/suspend`, values); await reload(); },
                    h('input', { name: 'reason', maxlength: 500, required: true, placeholder: 'Reason', 'aria-label': `Why to hide ${shop.name}` }), h('button', { class: 'quiet danger' }, 'Hide')))))),
        pages(Number(page), limit, total, (next) => `#/marketplace?page=${next}`),
    ];
}
