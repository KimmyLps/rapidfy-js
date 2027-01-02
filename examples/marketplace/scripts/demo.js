'use strict';

// Fills an empty database with shops, products and people, and starts the server: npm run demo
const fs = require('fs');
const path = require('path');
const rapidfyJs = require('rapidfy-js');
const { readConfig } = require('../src/config');
const database = require('../src/database');
const organizations = require('../src/modules/organizations/organizations.store');
const { createStorage } = require('../src/storage');

const { sql } = rapidfyJs;
const PASSWORD = 'marketplace';
const ADMIN = 'admin@example.com';

// The price is in baht.
const SHOPS = [
    { name: 'Clay & Co', team: ['kim', 'ann'], description: 'Stoneware, thrown by hand in Lampang.', products: [
        ['mug', 'Green mug', 390, 12, 'Holds 350 ml. Goes into the dishwasher.'],
        ['teapot', 'Clay teapot', 1250, 3, 'For four cups, with a strainer that you can take out.'],
        ['bowl', 'Noodle bowl', 480, 20, 'Wide enough for boat noodles, deep enough for the soup.'],
    ] },
    { name: 'Paper House', team: ['ann'], description: 'Everything to write on, and to write with.', products: [
        ['notebook', 'Linen notebook', 290, 40, '160 dotted pages that lie flat.'],
        ['pencils', 'Four pencils', 120, 65, 'Cedar wood, soft lead.'],
        ['letters', 'Letter set', 180, 1, 'Ten sheets and ten envelopes.'],
    ] },
    { name: 'Green Corner', team: ['bo'], description: 'Plants that survive an office.', products: [
        ['plant', 'Rubber plant', 650, 8, 'Water it once a week. It likes a bright place without sun.'],
        ['can', 'Watering can', 420, 15, '1.5 litres, with a long neck.'],
        ['cactus', 'Desk cactus', 150, 0, 'Needs almost nothing from you.'],
    ] },
    { name: 'Home Light', team: ['bo', 'kim'], description: 'Light for the evening.', products: [
        ['lamp', 'Desk lamp', 1890, 6, 'Warm light in three steps.'],
        ['candle', 'Lemongrass candle', 350, 30, 'Soy wax. Burns for 40 hours.'],
        ['clock', 'Wall clock', 890, 9, 'Runs without ticking.'],
    ] },
];

async function fill(storage) {
    const passwordHash = await rapidfyJs.hashPassword(PASSWORD);
    const users = {};
    for (const name of ['admin', 'kim', 'ann', 'bo', 'buyer']) {
        const [{ id }] = await sql`
            INSERT INTO users (name, email, password_hash, email_verified_at) VALUES (${name[0].toUpperCase() + name.slice(1)}, ${`${name}@example.com`}, ${passwordHash}, now())
            ON CONFLICT (email) DO UPDATE SET email = EXCLUDED.email RETURNING id`;
        users[name] = id;
    }
    for (const { name, team: [owner, ...others], description, products } of SHOPS) {
        const { id } = await organizations.create(users[owner], { name });
        await sql`UPDATE shops SET is_open = true, description = ${description} WHERE id = ${id}`;
        for (const other of others) await sql`INSERT INTO organization_members (organization_id, user_id, role) VALUES (${id}, ${users[other]}, 'member')`;
        for (const [file, product, price, stock, text] of products) {
            const { key, type } = await storage.save(fs.readFileSync(path.join(__dirname, 'demo', `${file}.webp`)), { type: 'image/webp' });
            await sql`
                INSERT INTO products (shop_id, created_by, name, description, price, stock, image_key, image_type)
                VALUES (${id}, ${users[owner]}, ${product}, ${text}, ${price * 100}, ${stock}, ${key}, ${type})`;
        }
    }
}

async function main() {
    if (fs.existsSync('.env')) process.loadEnvFile('.env');
    if (process.env.NODE_ENV === 'production') throw new Error('The people of the demo have a password that everybody knows, so it does not run in production.');
    process.env.ADMIN_EMAILS ||= ADMIN;
    const config = readConfig(process.env);
    await database.connect(config);
    const [{ isEmpty }] = await sql`SELECT NOT EXISTS (SELECT 1 FROM shops) AS "isEmpty"`;
    if (isEmpty) await fill(createStorage(config));
    await database.disconnect();

    console.log(`
Log in with the password "${PASSWORD}" as

  buyer@example.com   to buy something
  kim@example.com     owner of Clay & Co, in the team of Home Light
  ann@example.com     owner of Paper House, in the team of Clay & Co
  ${process.env.ADMIN_EMAILS}   to run the marketplace
`);
    require('../src/server');
}

main().catch((err) => {
    console.error(err.name === 'ConfigError' ? err.message : err);
    process.exit(1);
});
