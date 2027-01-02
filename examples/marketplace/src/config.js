'use strict';

const { createHmac } = require('crypto');

class ConfigError extends Error {
    name = 'ConfigError';
}

/**
 * Reads every setting from the environment, so that a wrong one stops the server at the start
 * and not in the middle of a request. The other files never touch process.env.
 */
function readConfig(env) {
    const problems = [];
    const isProduction = env.NODE_ENV === 'production';

    const required = (name, hint) => {
        if (!env[name]) problems.push(`${name} is missing. ${hint}`);
        return env[name];
    };
    const number = (name, fallback, min = 0) => {
        const value = env[name] ? Number(env[name]) : fallback;
        if (!Number.isInteger(value) || value < min) problems.push(`${name} must be a whole number from ${min}, not "${env[name]}".`);
        return value;
    };
    const choice = (name, fallback, choices) => {
        const value = env[name] || fallback;
        if (!choices.includes(value)) problems.push(`${name} must be one of ${choices.join(', ')}, not "${value}".`);
        return value;
    };

    const url = (name, protocols, fallback) => {
        const value = env[name] || fallback;
        // The value itself can contain a password, so the message leaves it out.
        if (value && !protocols.includes(URL.canParse(value) && new URL(value).protocol)) {
            problems.push(`${name} must be an address that starts with ${protocols.map((protocol) => `${protocol}//`).join(' or ')}.`);
        }
        return value;
    };

    /** A payment service, or else the simulated one in this server. */
    const readPayments = () => {
        const isSimulated = !env.PAYMENT_URL;
        if (isProduction && isSimulated && choice('SIMULATED_PAYMENTS', 'false', ['true', 'false']) === 'false') {
            problems.push('PAYMENT_URL is missing. It is the address of the payment service. To try the marketplace without money, set SIMULATED_PAYMENTS=true: everybody can "pay" then.');
        }
        if (isSimulated) {
            const derive = (purpose) => createHmac('sha256', config.webhookSecret || '').update(purpose).digest('base64');
            const own = `http://127.0.0.1:${config.port}`;
            return { isSimulated, url: `${own}/simulated-payments`, returnTo: own, key: derive('payment key'), webhookSecret: `whsec_${derive('payment webhook')}` };
        }
        const hint = 'The payment service shows it.';
        return { isSimulated, url: url('PAYMENT_URL', ['http:', 'https:']).replace(/\/+$/, ''), returnTo: config.appUrl, key: required('PAYMENT_KEY', hint), webhookSecret: required('PAYMENT_WEBHOOK_SECRET', hint) };
    };

    const config = {
        isProduction,
        port: number('PORT', 3000),
        logLevel: choice('LOG_LEVEL', 'info', ['debug', 'info', 'warn', 'error', 'silent']),
        databaseUrl: required('DATABASE_URL', 'It looks like postgres://user:password@host:5432/name. For development, "npm run dev" brings its own.'),
        databasePoolSize: number('DATABASE_POOL_SIZE', 10, 1),
        databasePrepare: choice('DATABASE_PREPARE', 'true', ['true', 'false']) === 'true',
        redisUrl: env.REDIS_URL || null,
        jwtSecret: required('JWT_SECRET', 'Create one: node -p "crypto.randomBytes(32).toString(\'hex\')"'),
        twoFactorSecret: required('TWO_FACTOR_SECRET', 'Create one like JWT_SECRET, and never change it: without it, nobody can log in with a code from an app.'),
        webhookSecret: required('WEBHOOK_SECRET', 'Create one like JWT_SECRET, and never change it: the secrets of all webhooks come from it.'),
        smtpUrl: url('SMTP_URL', ['smtp:', 'smtps:'], null),
        mailFrom: env.MAIL_FROM || null,
        appUrl: url('APP_URL', ['http:', 'https:'], `http://localhost:${env.PORT || 3000}`).replace(/\/+$/, ''),
        socialLogins: {},
        payments: null,
        adminEmails: (env.ADMIN_EMAILS || '').split(',').map((email) => email.trim().toLowerCase()).filter(Boolean),
        filesFolder: env.FILES_FOLDER || '.files',
        s3: null,
        trustProxy: number('TRUST_PROXY', 0),
        corsOrigins: (env.CORS_ORIGINS || '').split(',').map((origin) => origin.trim()).filter(Boolean),
        docs: choice('DOCS', String(!isProduction), ['true', 'false']) === 'true',
        rateLimit: number('RATE_LIMIT', 300, 1),
        loginRateLimit: number('LOGIN_RATE_LIMIT', 10, 1),
    };
    for (const [name, secret] of [['JWT_SECRET', config.jwtSecret], ['TWO_FACTOR_SECRET', config.twoFactorSecret], ['WEBHOOK_SECRET', config.webhookSecret]]) {
        if (secret && Buffer.byteLength(secret) < 32) problems.push(`${name} is too short. It needs at least 32 bytes.`);
    }
    config.payments = readPayments();
    if (config.smtpUrl) required('MAIL_FROM', 'It is the sender of the emails, such as no-reply@example.com.');
    for (const provider of ['google', 'github']) {
        const [id, secret] = [`${provider.toUpperCase()}_CLIENT_ID`, `${provider.toUpperCase()}_CLIENT_SECRET`];
        if (!env[id] && !env[secret]) continue;
        const hint = 'The provider shows both when you register your application there.';
        config.socialLogins[provider] = { clientId: required(id, hint), clientSecret: required(secret, hint) };
    }
    const s3Settings = ['S3_BUCKET', 'S3_ENDPOINT', 'S3_REGION', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY'];
    if (s3Settings.some((name) => env[name])) {
        const hint = 'The service shows it when you create a key for the bucket. Without all S3_ settings, files are in a folder.';
        if (!env.S3_ENDPOINT) required('S3_REGION', 'Amazon S3 needs the region of the bucket, such as eu-central-1. Other services need S3_ENDPOINT.');
        config.s3 = {
            bucket: required('S3_BUCKET', 'It is the name of the bucket for uploaded files.'),
            endpoint: url('S3_ENDPOINT', ['http:', 'https:'], undefined),
            region: env.S3_REGION || undefined,
            credentials: { accessKeyId: required('S3_ACCESS_KEY_ID', hint), secretAccessKey: required('S3_SECRET_ACCESS_KEY', hint) },
        };
    }
    if (isProduction && (config.smtpUrl || Object.keys(config.socialLogins).length > 0)) {
        required('APP_URL', 'The links in emails start with it, and logins with Google and GitHub return to it, such as https://www.example.com.');
    }

    if (problems.length > 0) throw new ConfigError(`The server cannot start:\n- ${problems.join('\n- ')}`);
    return config;
}

module.exports = { readConfig };
