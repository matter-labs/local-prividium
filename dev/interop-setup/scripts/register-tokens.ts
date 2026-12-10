// Registers the wrapped tokens the NTV CREATE2-deploys during deliveries and grants their holder-facing
// reads. Judge waives the registered-contract check only for an address created by the transaction it
// judges, so without this every delivery after the first fails `permission.missing`.
// Bridged tokens only: auto-registering arbitrary deployments would dissolve judge's allowlist.
// Idempotent. Usage: pnpm --filter @repo/interop-setup register:tokens

import { type Address, createPublicClient, getAddress, http, parseAbi, toFunctionSelector, zeroAddress } from 'viem';
import { wrappedTokenAddress } from './lib/bridged-token';
import { tokenAddress } from './lib/env-file';
import { computeAssetId, L2_NATIVE_TOKEN_VAULT_ADDRESS } from './lib/protocol';
import { siweLogin } from './lib/siwe';

interface Side {
    label: string;
    apiUrl: string;
    siweDomain: string;
    privateKey: string;
    rpcUrl: string;
    peerChainId: number;
    peerToken: string;
}

const ADMIN_KEY = process.env.ADMIN_PRIVATE_KEY ?? '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';

const A: Side = {
    label: 'instance A (6565)',
    apiUrl: process.env.A_API_URL ?? 'http://localhost:8000/api',
    siweDomain: process.env.A_SIWE_DOMAIN ?? 'localhost:3000',
    privateKey: ADMIN_KEY,
    rpcUrl: process.env.A_CHAIN_RPC_URL ?? 'http://localhost:3050',
    peerChainId: Number(process.env.B_CHAIN_ID ?? 6566),
    peerToken: tokenAddress('TOKEN_B')
};

const B: Side = {
    label: 'instance B (6566)',
    apiUrl: process.env.B_API_URL ?? 'http://localhost:8300/api',
    siweDomain: process.env.B_SIWE_DOMAIN ?? 'localhost:3300',
    privateKey: ADMIN_KEY,
    rpcUrl: process.env.B_CHAIN_RPC_URL ?? 'http://localhost:3051',
    peerChainId: Number(process.env.A_CHAIN_ID ?? 6565),
    peerToken: tokenAddress('TOKEN_A')
};

const WRAPPED_TOKEN_ABI = [
    'function balanceOf(address) view returns (uint256)',
    'function allowance(address,address) view returns (uint256)',
    'function name() view returns (string)',
    'function symbol() view returns (string)',
    'function decimals() view returns (uint8)',
    'function transfer(address,uint256) returns (bool)',
    'function approve(address,uint256) returns (bool)'
];

// Registration only satisfies judge's umbrella path; a holder calling the token directly makes a
// top-level call that admit gates on a matching row. Mirrors the native-token rows in setup-policy.ts.
const WRAPPED_TOKEN_ROWS: { signature: string; accessType: 'read' | 'write' }[] = [
    { signature: 'function balanceOf(address)', accessType: 'read' },
    { signature: 'function allowance(address,address)', accessType: 'read' },
    { signature: 'function name()', accessType: 'read' },
    { signature: 'function symbol()', accessType: 'read' },
    { signature: 'function decimals()', accessType: 'read' },
    { signature: 'function transfer(address,uint256)', accessType: 'write' },
    { signature: 'function approve(address,uint256)', accessType: 'write' }
];

async function createRow(
    side: Side,
    bearer: string,
    contractAddress: string,
    row: { signature: string; accessType: 'read' | 'write' }
): Promise<'created' | 'exists' | string> {
    const res = await fetch(`${side.apiUrl}/contract-permissions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${bearer}` },
        body: JSON.stringify({
            contractAddress,
            functionSignature: row.signature,
            methodSelector: toFunctionSelector(row.signature.replace(/^function\s+/, '')),
            accessType: row.accessType,
            ruleType: 'public',
            isUmbrella: false
        })
    });
    if (res.status === 201) return 'created';
    const text = await res.text();
    if (res.status === 409 || /already exists/i.test(text)) return 'exists';
    return `${res.status}: ${text.slice(0, 160)}`;
}

const assetIdFor = (originChainId: number, originToken: string) =>
    computeAssetId(BigInt(originChainId), L2_NATIVE_TOKEN_VAULT_ADDRESS, originToken as Address);

function contractBody(side: Side, wrapped: string) {
    return {
        contractAddress: wrapped,
        abi: JSON.stringify(parseAbi(WRAPPED_TOKEN_ABI)),
        name: 'BridgedToken',
        description: `Wrapped ${side.peerToken} from chain ${side.peerChainId}, deployed by the Native Token Vault`,
        organizationId: null,
        discloseErc20TotalSupply: false,
        discloseBytecode: false,
        disclosedAddresses: [],
        disclosureStartBlock: '0x0'
    };
}

async function attachRows(side: Side, bearer: string, wrapped: string): Promise<void> {
    let created = 0;
    let existed = 0;
    for (const row of WRAPPED_TOKEN_ROWS) {
        const outcome = await createRow(side, bearer, wrapped, row);
        if (outcome === 'created') created += 1;
        else if (outcome === 'exists') existed += 1;
        else console.log(`    ! ${row.signature} -> ${outcome}`);
    }
    console.log(`    rows: ${created} created, ${existed} already present`);
}

// ERC-1967 beacon slot: `keccak256('eip1967.proxy.beacon') - 1`.
const ERC1967_BEACON_SLOT = '0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50';

// A bridged token is a BeaconProxy, so every call to it staticcalls the beacon first. A delivery is
// umbrella-covered, but a holder's plain `eth_call` is not, so judge needs this row for reads.
async function grantBeaconRead(side: Side, bearer: string, wrapped: string): Promise<void> {
    const client = createPublicClient({ transport: http(side.rpcUrl) });
    const slot = await client.getStorageAt({ address: wrapped as Address, slot: ERC1967_BEACON_SLOT });
    const beacon = getAddress(`0x${(slot ?? '0x').slice(-40).padStart(40, '0')}`);
    if (beacon === zeroAddress) {
        console.log('    no beacon in the proxy slot — skipping the implementation() grant');
        return;
    }

    const headers = { 'content-type': 'application/json', authorization: `Bearer ${bearer}` };
    const body = {
        contractAddress: beacon,
        abi: JSON.stringify(parseAbi(['function implementation() view returns (address)'])),
        name: 'BridgedTokenBeacon',
        description: 'Beacon every bridged token proxies through; its implementation() is read on each call',
        organizationId: null,
        discloseErc20TotalSupply: false,
        discloseBytecode: false,
        disclosedAddresses: [],
        disclosureStartBlock: '0x0'
    };
    // PUT first: `register-contracts` may already have registered it with an empty ABI, and a row
    // can only name a method present in the stored ABI.
    let res = await fetch(`${side.apiUrl}/contracts/${beacon}`, { method: 'PUT', headers, body: JSON.stringify(body) });
    if (!res.ok) {
        res = await fetch(`${side.apiUrl}/contracts`, { method: 'POST', headers, body: JSON.stringify(body) });
    }

    const outcome = await createRow(side, bearer, beacon, {
        signature: 'function implementation()',
        accessType: 'read'
    });
    console.log(`    beacon ${beacon}: implementation() ${outcome}`);
}

async function main() {
    for (const side of [A, B]) {
        console.log(`\n=== ${side.label} ===`);

        const assetId = assetIdFor(side.peerChainId, side.peerToken);
        const wrapped = await wrappedTokenAddress(side.rpcUrl, assetId);
        if (!wrapped) {
            console.log(`  no wrapped token yet for asset ${assetId.slice(0, 12)}… — first delivery will create it`);
            continue;
        }

        const client = createPublicClient({ transport: http(side.rpcUrl) });
        const code = await client.getCode({ address: wrapped as Address });
        if (!code || code === '0x') {
            console.log(`  ${wrapped} has no code yet — skipping`);
            continue;
        }

        const bearer = await siweLogin(side);
        const headers = { 'content-type': 'application/json', authorization: `Bearer ${bearer}` };
        const existing = await fetch(`${side.apiUrl}/contracts/${wrapped}`, {
            headers: { authorization: headers.authorization }
        });
        if (existing.ok) {
            // Refresh the ABI first: an earlier run may have stored a narrower one, and a row can only
            // name a method in the stored ABI.
            const put = await fetch(`${side.apiUrl}/contracts/${wrapped}`, {
                method: 'PUT',
                headers,
                body: JSON.stringify(contractBody(side, wrapped))
            });
            console.log(
                put.ok
                    ? `  already registered ${wrapped} (ABI refreshed)`
                    : `  already registered ${wrapped} (! ABI refresh -> ${put.status})`
            );
            await attachRows(side, bearer, wrapped);
            await grantBeaconRead(side, bearer, wrapped);
            continue;
        }

        const res = await fetch(`${side.apiUrl}/contracts`, {
            method: 'POST',
            headers,
            body: JSON.stringify(contractBody(side, wrapped))
        });
        if (!res.ok) {
            console.log(`  ! ${wrapped} -> ${res.status} ${(await res.text()).slice(0, 160)}`);
            continue;
        }
        console.log(`  registered ${wrapped} (wrapped ${side.peerToken.slice(0, 10)}… from chain ${side.peerChainId})`);
        await attachRows(side, bearer, wrapped);
        await grantBeaconRead(side, bearer, wrapped);
    }

    console.log('\nEach bridged token is registered and carries the holder-facing rows, so a received');
    console.log('balance behaves like a native one. Parked legs keep their failed attempt count —');
    console.log('reset a proposal with POST /api/interop/proposals/<id>/retry before the worker retries.');
}

main().catch((err) => {
    console.error('Error:', err instanceof Error ? err.message : err);
    process.exit(1);
});
