'use strict';

const Application = require('./Application');
const HttpError = require('./HttpError');
const dbManager = require('./DatabaseManager');
const { Router } = require('./Router');
const { addRule, setLocale } = require('./Validator');
const { hashPassword, verifyPassword } = require('../auth/password');
const MemorySessions = require('../auth/memory-sessions');
const MemoryIdempotency = require('../idempotency/memory-store');
const MemoryCache = require('../cache/memory-store');
const bodyParsers = require('../middleware/body-parsers');

/**
 * Creates an application.
 * @param {object} [options] - { trustProxy, cookieSecret, etag, locale, timeout, logErrors, devErrors }
 */
function createApplication(options) {
    return new Application(options);
}

module.exports = Object.assign(createApplication, {
    Router,
    HttpError,

    // Middleware
    json: bodyParsers.json,
    urlencoded: bodyParsers.urlencoded,
    xml: bodyParsers.xml,
    text: bodyParsers.text,
    raw: bodyParsers.raw,
    formData: require('../middleware/form-data'),
    cors: require('../middleware/cors'),
    static: require('../middleware/static'),
    logger: require('../middleware/logger'),
    requestId: require('../middleware/request-id'),
    secureHeaders: require('../middleware/secure-headers'),
    rateLimit: require('../middleware/rate-limit'),
    redisStore: require('../middleware/redis-store'),
    compress: require('../middleware/compress'),
    idempotency: require('../idempotency'),
    memoryIdempotency: () => new MemoryIdempotency(),
    redisIdempotency: require('../idempotency/redis-store'),

    // Cache
    cache: require('../cache'),
    memoryCache: (options) => new MemoryCache(options),
    redisCache: require('../cache/redis-store'),

    // WebSocket
    redisBroker: require('../websocket/redis-broker'),

    // Background jobs
    jobs: require('../jobs'),
    memoryJobs: require('../jobs/memory-store'),
    redisJobs: require('../jobs/redis-store'),

    // Files
    diskFiles: require('../storage/disk'),
    s3Files: require('../storage/s3'),

    // Login
    auth: require('../auth'),
    memorySessions: () => new MemorySessions(),
    redisSessions: require('../auth/redis-sessions'),
    oauth: require('../auth/oauth'),
    twoFactor: require('../auth/two-factor'),
    apiKeys: require('../auth/api-keys'),
    hashPassword,
    verifyPassword,

    // Webhooks
    webhooks: require('../webhooks'),
    receiveWebhook: require('../webhooks/receive'),

    // Validation
    addRule,
    setLocale,

    // Databases
    db: dbManager,
    connectDB: (name, type, config) => dbManager.connect(name, type, config),
    disconnectDB: (name) => (name === undefined ? dbManager.disconnectAll() : dbManager.disconnect(name)),
    query: (sql, values, name) => dbManager.query(sql, values, name), // For MySQL/MariaDB
    pgQuery: (text, values, name) => dbManager.pgQuery(text, values, name), // For PostgreSQL
    sql: Object.assign(dbManager.sql(), { on: (name) => dbManager.sql(name) }),
    table: (name, options) => dbManager.table(name, options),
    mongoDB: (dbName, name) => dbManager.getMongoDb(dbName, name),
    transaction: (callback, name) => dbManager.transaction(callback, name),
});
