'use strict';

// Creates .env with new secrets, if there is none. "npm run dev" and "npm run demo" run this first.
const { randomBytes } = require('crypto');
const fs = require('fs');

if (!fs.existsSync('.env')) {
    const settings = fs.readFileSync('.env.example', 'utf8')
        .replace(/^(JWT_SECRET|TWO_FACTOR_SECRET|WEBHOOK_SECRET)=\r?$/gm, (line) => line.trim() + randomBytes(32).toString('hex'));
    fs.writeFileSync('.env', settings, { mode: 0o600 });
}
