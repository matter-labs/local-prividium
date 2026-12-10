// Loads the wallet-auth seed (admin, Alice and Bob with their wallets) into one instance database.
// The seed skips rows that exist, so a re-run changes nothing.
// Usage: DATABASE_URL=postgres://…/prividium_api_l2a pnpm --filter @repo/interop-setup seed:users

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';

const SEED_FILE =
    process.env.SEED_FILE ?? join(dirname(fileURLToPath(import.meta.url)), '../../wallet-auth/seed-wallet-auth.sql');

async function main() {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) throw new Error('DATABASE_URL is required — the instance database to seed');

    const client = new Client({ connectionString });
    await client.connect();
    try {
        await client.query('BEGIN');
        await client.query(readFileSync(SEED_FILE, 'utf8'));
        await client.query('COMMIT');
        console.log(`  seeded ${new URL(connectionString).pathname.slice(1)}`);
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        await client.end();
    }
}

main().catch((e) => {
    console.error('Error:', e instanceof Error ? e.message : e);
    process.exit(1);
});
