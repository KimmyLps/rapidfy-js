// The page of the simulated payment service. A real service has its own, at another address.
import { baht, button, h } from './ui.js';

const path = `simulated-payments/pages/${encodeURIComponent(location.hash.slice(1))}`;

async function send(answer) {
    const response = await fetch(path, answer && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ answer }) });
    const { data, message } = await response.json();
    if (!response.ok) throw new Error(message);
    return data;
}

const show = (...children) => document.getElementById('payment').replaceChildren(...children);

try {
    const { amount, description, status, returnUrl } = await send();
    const back = h('a', { href: returnUrl }, 'Back to the marketplace');
    if (status !== 'pending') show(h('h1', {}, status === 'paid' ? 'This is paid already' : 'This payment was cancelled'), back);
    else {
        show(h('p', {}, description), h('h1', { class: 'price big' }, baht(amount)),
            h('div', { class: 'actions' },
                button('Pay', async () => { await send('pay'); location.assign(returnUrl); }),
                button('Let the bank refuse it', () => send('refuse'), { class: 'quiet' })), back);
    }
} catch (err) {
    show(h('h1', {}, err.message));
}
