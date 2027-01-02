/** Creates an element. Text never becomes HTML, so the name of a product cannot bring a script along. */
export function h(tag, options = {}, ...children) {
    const element = document.createElement(tag);
    for (const [name, value] of Object.entries(options)) {
        if (name.startsWith('on')) element.addEventListener(name.slice(2), value);
        else if (value === true) element.setAttribute(name, '');
        else if (value !== false && value !== null && value !== undefined) element.setAttribute(name, value);
    }
    element.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));
    return element;
}

const number = new Intl.NumberFormat('en', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
/** Prices are in satang: 100 is 1 baht. */
export const baht = (satang) => `฿${satang % 100 === 0 ? number.format(satang / 100) : (satang / 100).toLocaleString('en', { minimumFractionDigits: 2 })}`;
export const toSatang = (text) => Math.round(Number(text) * 100);

export const day = (text) => new Date(text).toLocaleDateString('en', { day: 'numeric', month: 'short', year: 'numeric' });

let timer;
export function toast(message) {
    const element = document.getElementById('toast');
    element.textContent = message;
    element.classList.add('shown');
    clearTimeout(timer);
    timer = setTimeout(() => element.classList.remove('shown'), 5000);
}

/** A button or form that does one thing at a time, and shows what went wrong. */
async function busy(element, work) {
    if (element.ariaBusy === 'true') return;
    element.ariaBusy = 'true';
    try {
        await work();
    } catch (err) {
        toast(err.message);
    } finally {
        element.ariaBusy = null;
    }
}

export const button = (text, work, options = {}) => h('button', { type: 'button', ...options, onclick: (event) => busy(event.currentTarget, work) }, text);

/** `work` gets the values of the fields. */
export const form = (options, work, ...children) => h('form', {
    ...options,
    onsubmit: (event) => {
        event.preventDefault();
        const element = event.currentTarget;
        busy(element, () => work(Object.fromEntries(new FormData(element)), element));
    },
}, ...children);

export const field = (label, options = {}, hint) => h('label', {}, label,
    options.rows ? h('textarea', options, options.value || '') : h('input', options), hint && h('small', {}, hint));

export const picture = (url, size = '') => (url
    ? h('img', { class: `picture ${size}`, src: url, alt: '', loading: 'lazy' })
    : h('span', { class: `picture none ${size}` }, 'No picture'));

const STATUS = { awaiting_payment: 'Waiting for payment', paid: 'Paid, not sent yet', shipped: 'On its way', completed: 'Received', cancelled: 'Cancelled' };
export const status = (value) => h('span', { class: `status ${value}` }, STATUS[value]);

/** The items of one shop, as on a paper slip. */
export const slip = (title, items, total, ...more) => h('section', { class: 'slip' },
    h('header', {}, title),
    h('ul', {}, items),
    h('p', { class: 'total' }, h('span', {}, 'Total'), h('b', {}, baht(total))),
    ...more);

export const line = ({ name, price, quantity }) => h('li', {}, h('span', { class: 'count' }, `${quantity} ×`), h('span', { class: 'name' }, name), h('span', { class: 'price' }, baht(price * quantity)));

export function pages(page, limit, total, link) {
    if (total <= limit) return null;
    return h('nav', { class: 'pages', 'aria-label': 'Pages' },
        page > 1 && h('a', { href: link(page - 1) }, 'Back'),
        h('span', {}, `Page ${page} of ${Math.ceil(total / limit)}`),
        page * limit < total && h('a', { href: link(page + 1) }, 'Next'));
}
