'use strict';

/*
 * Runs node with a PostgreSQL database, for "npm run dev" and "npm test":
 *
 * - dev uses DATABASE_URL, or else a small PostgreSQL that keeps its data in .data
 * - test uses TEST_DATABASE_URL, or else a new one in memory, and never the database of dev
 *
 * The small one is PGlite, a development dependency. In production, set DATABASE_URL.
 */
const { spawn } = require('child_process');
const fs = require('fs');

async function startDatabase(folder) {
    const { PGlite } = await import('@electric-sql/pglite');
    const { PGLiteSocketServer } = await import('@electric-sql/pglite-socket');
    const db = await PGlite.create(folder);
    const server = new PGLiteSocketServer({ db, host: '127.0.0.1', port: 0, maxConnections: 100 });
    await server.start();
    return {
        url: `postgres://postgres@${server.getServerConn()}/postgres`,
        stop: async () => {
            await server.stop();
            await db.close();
        },
    };
}

async function main() {
    if (fs.existsSync('.env')) process.loadEnvFile('.env');
    const args = process.argv.slice(2);
    const isTest = args.includes('--test');

    const url = isTest ? process.env.TEST_DATABASE_URL : process.env.DATABASE_URL;
    const usesPGlite = !url;
    const database = url ? { url, stop() {} } : await startDatabase(isTest ? undefined : '.data');

    const env = { ...process.env, DATABASE_URL: database.url };
    if (usesPGlite) {
        // All its connections share one session, and queries of two at the same time can get mixed up.
        Object.assign(env, { DATABASE_POOL_SIZE: '1', DATABASE_PREPARE: 'false' });
        if (isTest) args.unshift('--test-concurrency=1'); // One file after the other.
    }
    const child = spawn(process.execPath, args, { stdio: 'inherit', env });
    // The database stops last. Ctrl+C reaches the child by itself.
    process.on('SIGINT', () => {});
    process.on('SIGTERM', () => child.kill('SIGTERM'));
    child.on('exit', async (code) => {
        await database.stop();
        process.exit(code ?? 1);
    });
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
