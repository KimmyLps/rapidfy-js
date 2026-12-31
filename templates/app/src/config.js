'use strict';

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

    const config = {
        isProduction,
        port: number('PORT', 3000),
        logLevel: choice('LOG_LEVEL', 'info', ['debug', 'info', 'warn', 'error', 'silent']),
        databaseUrl: required('DATABASE_URL', 'It looks like postgres://user:password@host:5432/name. For development, "npm run dev" brings its own.'),
        databasePoolSize: number('DATABASE_POOL_SIZE', 10, 1),
        databasePrepare: choice('DATABASE_PREPARE', 'true', ['true', 'false']) === 'true',
        redisUrl: env.REDIS_URL || null,
        jwtSecret: required('JWT_SECRET', 'Create one: node -p "crypto.randomBytes(32).toString(\'hex\')"'),
        trustProxy: number('TRUST_PROXY', 0),
        corsOrigins: (env.CORS_ORIGINS || '').split(',').map((origin) => origin.trim()).filter(Boolean),
        docs: choice('DOCS', String(!isProduction), ['true', 'false']) === 'true',
        rateLimit: number('RATE_LIMIT', 300, 1),
        loginRateLimit: number('LOGIN_RATE_LIMIT', 10, 1),
    };
    if (config.jwtSecret && Buffer.byteLength(config.jwtSecret) < 32) problems.push('JWT_SECRET is too short. It needs at least 32 bytes.');

    if (problems.length > 0) throw new ConfigError(`The server cannot start:\n- ${problems.join('\n- ')}`);
    return config;
}

module.exports = { readConfig };
