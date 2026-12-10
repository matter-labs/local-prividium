// Sets `oidc_sub` on the seeded wallet users so a Keycloak login adopts them instead of creating a
// wallet-less duplicate: the seed leaves the sub NULL, and OIDC login matches on it. A set sub with a
// NULL `oidc_issuer` is the state the first login adopts. SIWE login needs none of this.
// Kept out of the wallet-auth seed, which other setups share.
// Usage: DATABASE_URL=postgres://…/prividium_api_l2a pnpm --filter @repo/interop-setup link:oidc

import { Client } from 'pg';

// Keyed by wallet: a renamed seed user id would make an id-keyed update match nothing and report
// success. Subs are the Keycloak ids pinned in dev/keycloak/realm-export.json.
const LINKS = [
    {
        wallet: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266',
        sub: '00000000-0000-0000-0000-000000000001',
        who: 'admin@local.dev'
    },
    {
        wallet: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
        sub: '00000000-0000-0000-0000-000000000002',
        who: 'user@local.dev'
    },
    {
        wallet: '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC',
        sub: '00000000-0000-0000-0000-000000000003',
        who: 'test@local.dev'
    }
];

async function main() {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) throw new Error('DATABASE_URL is required — the instance database to link');

    const client = new Client({ connectionString });
    await client.connect();
    try {
        for (const { wallet, sub, who } of LINKS) {
            const owner = await client.query<{ id: string; display_name: string; oidc_sub: string | null }>(
                `select u.id, u.display_name, u.oidc_sub
                 from users u join user_wallets w on w.user_id = u.id and w.deleted_at is null
                 where w.wallet_address = decode($1, 'hex')`,
                [wallet.replace(/^0x/, '').toLowerCase()]
            );
            if (owner.rowCount === 0) {
                throw new Error(`no user owns ${wallet} — run db:seed:wallet-auth first`);
            }

            // `oidc_issuer is null` keeps this off an account that has already completed a login;
            // `is distinct from` makes a re-run a no-op rather than a pointless write.
            const { rows } = await client.query<{ display_name: string }>(
                `update users set oidc_sub = $1
                 where id = $2 and oidc_issuer is null and oidc_sub is distinct from $1
                 returning display_name`,
                [sub, owner.rows[0].id]
            );
            console.log(
                rows.length > 0
                    ? `  ${owner.rows[0].display_name} (${wallet}) -> ${who}`
                    : `  ${owner.rows[0].display_name}: already linked, or has logged in already — left alone`
            );
        }
    } finally {
        await client.end();
    }
}

main().catch((e) => {
    console.error('Error:', e instanceof Error ? e.message : e);
    process.exit(1);
});
