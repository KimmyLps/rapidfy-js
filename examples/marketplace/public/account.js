// For verify-email.html and reset-password.html, which the links in emails open. The secret of a link comes after the #.
const token = location.hash.slice(1);
addEventListener('hashchange', () => location.reload());

const needsLink = (form) => !('withoutLink' in form.dataset);

async function send(form) {
    const response = await fetch(form.dataset.send, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...Object.fromEntries(new FormData(form)), ...(needsLink(form) && { token }) }),
    });
    if (response.ok) return;
    const { message, errors } = await response.json();
    throw new Error(Object.values(errors || {}).flat()[0] || message);
}

for (const form of document.forms) {
    const status = form.querySelector('[role=status]');
    const button = form.querySelector('button');
    if (document.forms.length > 1) form.hidden = needsLink(form) !== Boolean(token);

    form.addEventListener('submit', async (event) => {
        event.preventDefault();
        button.disabled = true;
        status.textContent = '';
        try {
            await send(form);
            form.replaceChildren(status);
            status.textContent = form.dataset.done;
        } catch (err) {
            status.textContent = err instanceof TypeError ? 'The server does not answer. Try again.' : err.message;
            button.disabled = false;
        }
    });
}
