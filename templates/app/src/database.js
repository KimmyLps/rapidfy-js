'use strict';

const fs = require('fs');
const path = require('path');
const rapidfyJs = require('rapidfy-js');

const MIGRATIONS = path.join(__dirname, '../migrations');

/** Connects and brings the tables up to date. */
async function connect(config) {
    await rapidfyJs.connectDB('default', 'postgres', {
        connectionString: config.databaseUrl,
        max: config.databasePoolSize,
        prepare: config.databasePrepare,
        connectionTimeoutMillis: 5000,
    });
    await migrate();
}

/**
 * Runs the files in migrations/ that this database has not seen yet, in the order of their names.
 * They run in one transaction, so if one fails, nothing has changed.
 */
async function migrate() {
    await rapidfyJs.transaction(async (client) => {
        // Servers that start at the same time wait here for the first one.
        await client.query("SELECT pg_advisory_xact_lock(hashtext('migrations'))");
        await client.query('CREATE TABLE IF NOT EXISTS migrations (name text PRIMARY KEY, run_at timestamptz NOT NULL DEFAULT now())');
        const { rows } = await client.query('SELECT name FROM migrations');
        const done = new Set(rows.map((row) => row.name));

        const files = fs.readdirSync(MIGRATIONS).filter((file) => file.endsWith('.sql')).sort();
        for (const file of files) {
            if (done.has(file)) continue;
            try {
                await client.query(fs.readFileSync(path.join(MIGRATIONS, file), 'utf8'));
            } catch (err) {
                throw new Error(`Migration ${file} failed: ${err.message}`, { cause: err });
            }
            await client.query('INSERT INTO migrations (name) VALUES ($1)', [file]);
        }
    });
}

const disconnect = () => rapidfyJs.disconnectDB();

module.exports = { connect, disconnect };
