// Brings a dual stack from zero to a working swap. Every step skips what is already done, so it runs on
// each `up` of the interop-bootstrap service. The first swap creates the bridged tokens; registering them
// after it lets every later swap through.
// Usage: pnpm --filter @repo/interop-setup setup:all

import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { type Address, createPublicClient, http } from 'viem';
import { wrappedTokenAddress } from './lib/bridged-token';
import { tokenAddress } from './lib/env-file';
import { computeAssetId, L2_NATIVE_TOKEN_VAULT_ADDRESS } from './lib/protocol';
import { SHARED_SESSIONS_ENV, type SiweSide, sharedSessions, siweLogin } from './lib/siwe';

const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPTS: Record<string, string> = JSON.parse(readFileSync(join(PACKAGE_ROOT, 'package.json'), 'utf8')).scripts;

const DATABASES = [
    process.env.A_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/prividium_api_l2a',
    process.env.B_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/prividium_api_l2b'
];

const ADMIN_KEY = process.env.ADMIN_PRIVATE_KEY ?? '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';

const INSTANCES: SiweSide[] = [
    {
        label: 'instance A',
        apiUrl: process.env.A_API_URL ?? 'http://localhost:8000/api',
        siweDomain: process.env.A_SIWE_DOMAIN ?? 'localhost:3000',
        privateKey: ADMIN_KEY
    },
    {
        label: 'instance B',
        apiUrl: process.env.B_API_URL ?? 'http://localhost:8300/api',
        siweDomain: process.env.B_SIWE_DOMAIN ?? 'localhost:3300',
        privateKey: ADMIN_KEY
    }
];

const RECEIVERS = [
    {
        label: 'A',
        nodeRpcUrl: process.env.A_CHAIN_RPC_URL ?? 'http://localhost:3050',
        originChainId: BigInt(process.env.B_CHAIN_ID ?? 6566),
        token: 'TOKEN_B' as const
    },
    {
        label: 'B',
        nodeRpcUrl: process.env.B_CHAIN_RPC_URL ?? 'http://localhost:3051',
        originChainId: BigInt(process.env.A_CHAIN_ID ?? 6565),
        token: 'TOKEN_A' as const
    }
];

function run(script: string, env: Record<string, string> = {}): Promise<void> {
    const child = spawn('sh', ['-c', SCRIPTS[script]], {
        cwd: PACKAGE_ROOT,
        env: { ...process.env, ...env },
        stdio: ['ignore', 'pipe', 'pipe']
    });
    for (const [stream, write] of [
        [child.stdout, console.log],
        [child.stderr, console.error]
    ] as const) {
        createInterface({ input: stream }).on('line', (line) => {
            if (line.trim() !== '') write(`      ${line}`);
        });
    }
    return new Promise((resolve, reject) => {
        child.on('error', reject);
        child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`${script} exited with code ${code}`))));
    });
}

async function receiversWithoutBridgedToken(): Promise<string[]> {
    const missing: string[] = [];
    for (const receiver of RECEIVERS) {
        const assetId = computeAssetId(
            receiver.originChainId,
            L2_NATIVE_TOKEN_VAULT_ADDRESS,
            tokenAddress(receiver.token) as Address
        );
        const wrapped = await wrappedTokenAddress(receiver.nodeRpcUrl, assetId);
        const code = wrapped
            ? await createPublicClient({ transport: http(receiver.nodeRpcUrl) }).getCode({
                  address: wrapped as Address
              })
            : undefined;
        if (!code || code === '0x') missing.push(receiver.label);
    }
    return missing;
}

const STEPS: { title: string; run: () => Promise<void> }[] = [
    {
        title: 'Users: seed both instances and link them to Keycloak',
        run: async () => {
            for (const DATABASE_URL of DATABASES) {
                await run('seed:users', { DATABASE_URL });
                await run('link:oidc', { DATABASE_URL });
            }
        }
    },
    {
        title: 'Sign in: the admin on both instances, shared by every step below',
        run: async () => {
            const sessions = [];
            for (const side of INSTANCES) sessions.push({ side, token: await siweLogin(side) });
            process.env[SHARED_SESSIONS_ENV] = sharedSessions(sessions);
        }
    },
    { title: 'Peers: signing keys and mutual trust', run: () => run('setup:peers') },
    { title: 'Chain: fund wallets, deploy or reuse the demo tokens', run: () => run('setup:chain') },
    { title: 'Policy: permissions for the demo tokens', run: () => run('setup:policy') },
    { title: 'Token balances: give Alice and Bob their tokens', run: () => run('fund:tokens') },
    { title: 'Contracts: register the interop contracts', run: () => run('register:contracts') },
    { title: 'Demo apps: register them for sign-in', run: () => run('register:clients') },
    {
        title: 'Bridged tokens: first swap if needed, then register them',
        run: async () => {
            const missing = await receiversWithoutBridgedToken();
            if (missing.length > 0) {
                console.log(`      no bridged token yet on ${missing.join(' and ')}: running the first swap,`);
                console.log('      which waits about a minute per leg for the L1 to finalize');
                await run('swap', { DEADLINE_SECONDS: process.env.DEADLINE_SECONDS ?? '600' });
            }
            await run('register:tokens');
        }
    }
];

async function main() {
    const started = Date.now();
    const seconds = (since: number) => `${((Date.now() - since) / 1000).toFixed(1)}s`;
    for (const [index, step] of STEPS.entries()) {
        console.log(`\n[${index + 1}/${STEPS.length}] ${step.title}`);
        const stepStarted = Date.now();
        try {
            await step.run();
        } catch (err) {
            console.error(`  ✗ failed after ${seconds(stepStarted)}: ${err instanceof Error ? err.message : err}`);
            console.error('  Fix the cause and start again: finished steps are skipped.');
            process.exit(1);
        }
        console.log(`  ✓ ${seconds(stepStarted)}`);
    }
    console.log(`\nInterop setup done in ${seconds(started)}.`);
}

main();
