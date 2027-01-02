'use strict';

const fs = require('fs');
const { createApp } = require('./app');
const { readConfig } = require('./config');
const database = require('./database');
const { createMailer } = require('./mailer');
const { connectRedis } = require('./redis');

async function main() {
    if (fs.existsSync('.env')) process.loadEnvFile('.env');
    const config = readConfig(process.env);

    const redis = config.redisUrl ? await connectRedis(config.redisUrl) : null;
    const app = createApp({ config, redis, mailer: createMailer(config) });
    app.onStart(() => database.connect(config));
    app.onClose(() => database.disconnect());
    if (redis) app.onClose(() => redis.close());
    app.enableGracefulShutdown(); // On SIGTERM, running requests finish first.

    if (config.isProduction && !redis) {
        app.log.warn('REDIS_URL is not set: logins end when this server stops, and other servers do not know them');
    }
    if (config.isProduction && !config.smtpUrl) {
        app.log.warn('SMTP_URL is not set: nobody can confirm an email address or reset a password');
    }
    if (config.isProduction && !config.s3) {
        app.log.warn('S3_BUCKET is not set: uploaded files are only on this server, and other servers do not have them');
    }
    app.listen(config.port, () => {
        app.log.info(`Open http://localhost:${config.port}${config.docs ? ' or the API documentation at /docs' : ''}`);
    });
}

main().catch((err) => {
    console.error(err.name === 'ConfigError' ? err.message : err);
    process.exit(1);
});
