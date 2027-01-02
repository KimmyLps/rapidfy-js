// The part of login.html that turns codes from an authenticator app on and off. It uses the functions of login.js.
let setup = null; // The new key, until its first code.
let recoveryCodes = null; // Until the user has saved them.

function forgetSetup() {
    setup = null;
    recoveryCodes = null;
}

async function renderTwoFactor() {
    const { isEnabled, hasPassword, recoveryCodesLeft } = await send('GET', 'two-factor');
    byId('recovery').hidden = !recoveryCodes;
    byId('recovery-codes').textContent = recoveryCodes?.join('\n') ?? '';
    byId('recovery-left').textContent = recoveryCodesLeft;
    byId('two-factor-on').hidden = Boolean(recoveryCodes) || !isEnabled;
    byId('two-factor-off').hidden = isEnabled || Boolean(setup);
    byId('two-factor-setup').hidden = isEnabled || !setup;
    byId('setup-password').hidden = !hasPassword;
    byId('setup-password').querySelector('input').disabled = !hasPassword;
    if (setup) {
        byId('setup-qr').src = setup.qrCode;
        byId('setup-link').href = setup.uri;
        byId('setup-key').textContent = setup.key.match(/.{4}/g).join(' ');
    }
}

/** Calls work(fields, name of the button) when a form is sent, and shows what has changed. */
function onSubmit(id, work) {
    byId(id).addEventListener('submit', (event) => {
        event.preventDefault();
        const form = event.target;
        run(async () => {
            const fields = Object.fromEntries(new FormData(form));
            form.reset();
            await refresh();
            await work(fields, event.submitter?.value);
            await render();
        });
    });
}

onSubmit('two-factor-off', async (fields) => { setup = await send('POST', 'two-factor/setup', fields); });

onSubmit('two-factor-setup', async (fields) => {
    const answer = await send('POST', 'two-factor/enable', fields);
    tokens.write(answer); // The old ones have ended.
    setup = null;
    recoveryCodes = answer.recoveryCodes;
});

onSubmit('two-factor-on', async (fields, action) => {
    recoveryCodes = (await send('POST', `two-factor/${action}`, fields))?.recoveryCodes ?? null;
});

byId('recovery-saved').addEventListener('click', () => run(async () => {
    recoveryCodes = null;
    await render();
}));
