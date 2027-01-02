'use strict';

const crypto = require('crypto');
const http = require('http');
const https = require('https');
const net = require('net');
const readSecrets = require('../auth/secrets');
const { isPublic, lookupPublic } = require('./addresses');
const { decodeSecret } = require('./schemes');

const OPTIONS = ['secret', 'timeout', 'allowLocal'];
const MAX_ANSWER = 64 * 1024; // Bytes to read, so that the other side can finish its answer. Nobody looks at them.

const hostOf = (url) => url.hostname.replace(/^\[|\]$/g, '');

/** A failure that says whether trying again can help. */
const failure = (message, details) => Object.assign(new Error(message), { name: 'WebhookError', ...details });

/**
 * Sends webhooks that are signed as on https://www.standardwebhooks.com, so receivers can check them with a library
 * for their language, or with receiveWebhook().
 *
 * @param {object} [options]
 * @param {string|Buffer} [options.secret] - At least 32 bytes, for secretOf().
 * @param {number} [options.timeout=10000] - Milliseconds for the whole request.
 * @param {boolean} [options.allowLocal=false] - Also send to private addresses and without HTTPS, for development.
 */
function webhooks(options = {}) {
    for (const name of Object.keys(options)) {
        if (!OPTIONS.includes(name)) throw new TypeError(`Unknown webhooks option '${name}'`);
    }
    const { timeout = 10_000, allowLocal = false } = options;
    if (!Number.isInteger(timeout) || timeout <= 0) throw new TypeError("webhooks(): 'timeout' must be a number of milliseconds");
    if (Array.isArray(options.secret)) throw new TypeError('The secret of webhooks() cannot be a list, because every receiver has to know its own');
    const secret = options.secret === undefined ? null : readSecrets(options.secret, 'webhooks()')[0];

    /**
     * The secret for one receiver, always the same for the same name. So the database does not need to hold it.
     * @param {string} name - Such as the id of the receiver. For a new secret, add a number that you count up.
     */
    function secretOf(name) {
        if (!secret) throw new TypeError("secretOf() needs the option 'secret' of webhooks()");
        if (typeof name !== 'string' || !name) throw new TypeError('secretOf() needs a name, such as the id of the receiver');
        return `whsec_${Buffer.from(crypto.hkdfSync('sha256', secret, '', `rapidfy-js webhook ${name}`, 32)).toString('base64')}`;
    }

    /** Says what is wrong with an address, or null. Names are looked up later, for each request, and IP addresses only need this check. */
    function checkUrl(address) {
        if (!URL.canParse(address)) return 'This is not an address';
        const url = new URL(address);
        if (url.protocol !== 'https:' && !(allowLocal && url.protocol === 'http:')) return 'The address must start with https://';
        if (url.username || url.password) return 'The address must not contain a password';
        const host = hostOf(url);
        if (!allowLocal && (net.isIP(host) ? !isPublic(host) : /(^|\.)localhost\.?$/i.test(host))) return 'The address must be public';
        return null;
    }

    /** One signature for each secret, so that a receiver can change from one to the next. */
    function createHeaders(id, body, secrets) {
        const timestamp = Math.floor(Date.now() / 1000);
        const signatures = secrets.map((item) => `v1,${crypto.createHmac('sha256', decodeSecret(item)).update(`${id}.${timestamp}.${body}`).digest('base64')}`);
        return { 'webhook-id': id, 'webhook-timestamp': String(timestamp), 'webhook-signature': signatures.join(' ') };
    }

    /** Resolves with the status of any answer. */
    function post(url, headers, body, signal) {
        return new Promise((resolve, reject) => {
            const request = (url.protocol === 'https:' ? https : http).request(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), 'User-Agent': 'rapidfy-js', ...headers },
                agent: false, // A connection of its own: one that other code has opened was not checked.
                signal,
                ...(!allowLocal && { lookup: lookupPublic }),
            });
            const timer = setTimeout(() => request.destroy(new Error(`No answer within ${timeout} ms`)), timeout);
            request.on('error', reject);
            request.on('close', () => { clearTimeout(timer); reject(new Error('The connection was closed without an answer')); });
            request.on('response', (response) => {
                let size = 0;
                response.on('data', (chunk) => { size += chunk.length; if (size > MAX_ANSWER) response.destroy(); });
                response.on('error', () => {}); // The status is all that counts.
                response.on('close', () => resolve(response.statusCode));
            });
            request.end(body);
        });
    }

    /**
     * Sends one webhook, once. Jobs or a table of your own repeat it with the same id.
     * @param {object} webhook
     * @param {string} webhook.url
     * @param {string} webhook.id - The same for every attempt, so that the receiver notices a repetition.
     * @param {string|string[]} webhook.secret - Of this receiver. With several, the webhook has a signature for each.
     * @param {*} webhook.body - Becomes JSON. A text is sent as it is.
     * @param {AbortSignal} [webhook.signal]
     * @returns {Promise<{ status: number, duration: number }>} Rejects unless the status is 2xx, with `answerStatus`, and
     *   `retry: false` if there is no point in trying again.
     */
    async function send({ url: address, id, secret: given, body, signal } = {}) {
        if (typeof id !== 'string' || !/^[\w-]+$/.test(id)) throw new TypeError('send() needs an id of letters, digits, _ and -');
        const secrets = [].concat(given);
        if (secrets.length === 0 || !secrets.every((item) => typeof item === 'string')) throw new TypeError('send() needs the secret of the receiver');
        const text = typeof body === 'string' ? body : JSON.stringify(body);
        if (text === undefined) throw new TypeError('send() needs a body');
        const problem = checkUrl(address);
        if (problem) throw failure(problem, { retry: false });

        const started = performance.now();
        const url = new URL(address);
        let status;
        try {
            status = await post(url, createHeaders(id, text, secrets), text, signal);
        } catch (err) {
            throw failure(err.message || err.code, { cause: err, ...(err.retry === false && { retry: false }) });
        }
        if (status >= 200 && status < 300) return { status, duration: Math.round(performance.now() - started) };
        // A redirect is a failure too. Following it would skip the checks, and the receiver should enter the right address.
        throw failure(`The receiver answered with status ${status}`, { answerStatus: status, ...(status === 410 && { retry: false }) });
    }

    return { secretOf, checkUrl, send };
}

module.exports = webhooks;
