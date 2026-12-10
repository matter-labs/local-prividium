// Registers the contracts an interop delivery touches but nobody deploys through Prividium: the
// bridged-token beacon and the wrapped token the NTV CREATE2-deploys on first delivery. Judge
// denies a delivery with `permission.missing` if any callee under its umbrella is unregistered.
// Usage: pnpm --filter @repo/interop-setup register:contracts   (A_WRAPPED_TOKEN / B_WRAPPED_TOKEN / BEACON override)

import { encodeFunctionData, getAddress, parseAbi } from 'viem';
import { tokenAddress } from './lib/env-file';
import { L2_NATIVE_TOKEN_VAULT_ADDRESS } from './lib/protocol';
import { siweLogin } from './lib/siwe';

interface Side {
    label: string;
    apiUrl: string;
    siweDomain: string;
    privateKey: string;
    rpcUrl: string;
    // The peer's native token, which arrives here as a wrapped token.
    peerChainId: number;
    peerToken: string;
    wrappedTokenOverride?: string;
    beaconOverride?: string;
}

const ADMIN_KEY = process.env.ADMIN_PRIVATE_KEY ?? '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';

const SIDES: Side[] = [
    {
        label: 'instance A (6565)',
        apiUrl: process.env.A_API_URL ?? 'http://localhost:8000/api',
        siweDomain: process.env.A_SIWE_DOMAIN ?? 'localhost:3000',
        privateKey: ADMIN_KEY,
        rpcUrl: process.env.A_CHAIN_RPC_URL ?? 'http://localhost:3050',
        peerChainId: Number(process.env.B_CHAIN_ID ?? 6566),
        peerToken: tokenAddress('TOKEN_B'),
        wrappedTokenOverride: process.env.A_WRAPPED_TOKEN,
        beaconOverride: process.env.BEACON
    },
    {
        label: 'instance B (6566)',
        apiUrl: process.env.B_API_URL ?? 'http://localhost:8300/api',
        siweDomain: process.env.B_SIWE_DOMAIN ?? 'localhost:3300',
        privateKey: ADMIN_KEY,
        rpcUrl: process.env.B_CHAIN_RPC_URL ?? 'http://localhost:3051',
        peerChainId: Number(process.env.A_CHAIN_ID ?? 6565),
        peerToken: tokenAddress('TOKEN_A'),
        wrappedTokenOverride: process.env.B_WRAPPED_TOKEN,
        beaconOverride: process.env.BEACON
    }
];

// Not `eth_call`: a `from`-less call is denied `user.not_found`, and these NTV methods can have no row
// because the system contract's ABI is fixed to the shipped registry. `debug_traceCall` is not policed.
async function ntvAddress(side: Side, signature: string, args: unknown[]): Promise<string> {
    const abi = parseAbi([`function ${signature} view returns (address)`] as string[]);
    const name = signature.slice(0, signature.indexOf('('));
    const res = await fetch(side.rpcUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'debug_traceCall',
            params: [
                { to: L2_NATIVE_TOKEN_VAULT_ADDRESS, data: encodeFunctionData({ abi, functionName: name, args }) },
                'latest',
                { tracer: 'callTracer' }
            ]
        })
    });
    const body = (await res.json()) as { result?: { output?: string }; error?: { message?: string } };
    if (body.error) throw new Error(`${name}: ${body.error.message ?? 'trace failed'}`);
    const output = body.result?.output;
    if (!output || output === '0x') throw new Error(`${name}: no output`);
    return getAddress(`0x${output.slice(-40)}`);
}

// Both addresses are deployment-specific, so they are read from the chain; the CREATE2 derivation
// answers before the wrapped token exists, which is when this must run.
async function targetsFor(side: Side): Promise<{ address: string; name: string }[]> {
    const beacon = side.beaconOverride ?? (await ntvAddress(side, 'bridgedTokenBeacon()', []));
    // The bridged-token implementation is absent on purpose: judge resolves a DELEGATECALL against
    // the calling proxy, never the callee.
    const targets = [{ address: beacon, name: 'Bridged token beacon' }];

    const wrapped =
        side.wrappedTokenOverride ??
        (await ntvAddress(side, 'calculateCreate2TokenAddress(uint256,address)', [side.peerChainId, side.peerToken]));
    targets.push({ address: wrapped, name: 'Bridged wrapped token' });
    return targets;
}

async function main() {
    for (const side of SIDES) {
        console.log(`\n=== ${side.label} ===`);
        const bearer = await siweLogin(side);
        const headers = { 'content-type': 'application/json', authorization: `Bearer ${bearer}` };

        for (const { address, name } of await targetsFor(side)) {
            const existing = await fetch(`${side.apiUrl}/contracts/${address}`, {
                headers: { authorization: headers.authorization }
            });
            if (existing.ok) {
                console.log(`  already registered ${address}`);
                continue;
            }

            const res = await fetch(`${side.apiUrl}/contracts`, {
                method: 'POST',
                headers,
                body: JSON.stringify({
                    contractAddress: address,
                    // Empty ABI: judge needs the row to exist, not to decode anything. No permission
                    // rows either — coverage comes from the umbrella above these frames.
                    abi: '[]',
                    name,
                    description: 'Registered so judge can walk interop delivery frames under an umbrella',
                    // null = zone-level, reachable by every organization. An org-owned row would only
                    // move the denial to the organization-isolation check.
                    organizationId: null,
                    disclosureStartBlock: '0x0'
                })
            });
            if (res.ok) {
                console.log(`  registered ${address} (${name})`);
                continue;
            }
            const body = await res.text();
            console.log(`  ! ${address} -> ${res.status} ${body.slice(0, 160)}`);
            if (body.includes('No contract is deployed')) {
                console.log('    expected — the NTV creates it during the first delivery, which judge');
                console.log('    allows unregistered. Run `register:tokens` after that first swap.');
            }
        }
    }

    console.log('\nDone. Parked legs still hold their failed attempt count — reset each proposal with');
    console.log('POST /api/interop/proposals/<id>/retry before the worker will try again.');
}

main().catch((err) => {
    console.error('Error:', err instanceof Error ? err.message : err);
    process.exit(1);
});
