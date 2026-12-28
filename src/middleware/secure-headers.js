'use strict';

const DEFAULTS = {
    'Content-Security-Policy': "default-src 'self'; base-uri 'self'; font-src 'self' https: data:; form-action 'self'; frame-ancestors 'self'; img-src 'self' data:; object-src 'none'; script-src 'self'; script-src-attr 'none'; style-src 'self' https: 'unsafe-inline'",
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Origin-Agent-Cluster': '?1',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'X-DNS-Prefetch-Control': 'off',
    'X-Frame-Options': 'SAMEORIGIN',
    'X-Permitted-Cross-Domain-Policies': 'none',
    'X-XSS-Protection': '0',
};
const HSTS = 'max-age=31536000; includeSubDomains';

/**
 * Sets security headers. Pass a header name with a new value to change it, or false to leave it out:
 * secureHeaders({ 'Content-Security-Policy': false })
 * Strict-Transport-Security is only sent over HTTPS (set `trustProxy` behind a proxy).
 */
function secureHeaders(overrides = {}) {
    const names = new Map(Object.keys({ ...DEFAULTS, 'Strict-Transport-Security': HSTS }).map((name) => [name.toLowerCase(), name]));
    const headers = { ...DEFAULTS, 'Strict-Transport-Security': HSTS };
    for (const [name, value] of Object.entries(overrides)) headers[names.get(name.toLowerCase()) || name] = value;
    const { 'Strict-Transport-Security': hsts, ...rest } = headers;
    const entries = Object.entries(rest).filter(([, value]) => value !== false);

    return (req, res, next) => {
        for (const [name, value] of entries) res.setHeader(name, value);
        if (hsts && req.secure) res.setHeader('Strict-Transport-Security', hsts);
        return next();
    };
}

module.exports = secureHeaders;
