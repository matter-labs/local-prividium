// Creates the permission rows the atomic-swap drivers need when the chain's policy service is on
// (`sequencer.tx_validator.policy_service`). Both instances need the same rows: each chain sends its
// own leg and executes the incoming one.
// Usage, once setup:chain has deployed the tokens: pnpm --filter @repo/interop-setup setup:policy

import { type Hex, parseAbi, toFunctionSelector } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { tokenAddress } from './lib/env-file';
import { siweLogin } from './lib/siwe';

interface Side {
    label: string;
    apiUrl: string;
    siweDomain: string;
    privateKey: string;
    // Deployed natively on this chain: the token this side sells.
    token: string;
}

const ADMIN_KEY = process.env.ADMIN_PRIVATE_KEY ?? '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';

const A: Side = {
    label: 'instance A (6565)',
    apiUrl: process.env.A_API_URL ?? 'http://localhost:8000/api',
    siweDomain: process.env.A_SIWE_DOMAIN ?? 'localhost:3000',
    privateKey: ADMIN_KEY,
    token: tokenAddress('TOKEN_A')
};

const B: Side = {
    label: 'instance B (6566)',
    apiUrl: process.env.B_API_URL ?? 'http://localhost:8300/api',
    siweDomain: process.env.B_SIWE_DOMAIN ?? 'localhost:3300',
    privateKey: ADMIN_KEY,
    token: tokenAddress('TOKEN_B')
};

// System-contract layout (era-contracts atomic-imt-interop).
const L2_BRIDGEHUB = '0x0000000000000000000000000000000000010002';
const L2_ASSET_ROUTER = '0x0000000000000000000000000000000000010003';
const L2_NATIVE_TOKEN_VAULT = '0x0000000000000000000000000000000000010004';
const INTEROP_CENTER = '0x000000000000000000000000000000000001000d';
const INTEROP_HANDLER = '0x000000000000000000000000000000000001000e';
const ATOMIC_FLOW_MANAGER = '0x0000000000000000000000000000000000010014';
const L2_ASSET_TRACKER = '0x000000000000000000000000000000000001000f';
const L2_INTEROP_ROOT_STORAGE = '0x0000000000000000000000000000000000010008';
const INTEROP_ATTRIBUTE_PARSER = '0x0000000000000000000000000000000000010015';
const L2_MESSAGE_VERIFICATION = '0x0000000000000000000000000000000000010009';

interface Row {
    contractAddress: string;
    functionSignature: string;
    // `eth_call` asks as `read`, a transaction as `write`; a `write` row also satisfies `read`.
    accessType: 'read' | 'write';
    isUmbrella?: boolean;
    why: string;
}

// Admit/judge run on every transaction, `eth_call` and `eth_estimateGas` with no admin short-circuit,
// so a call without a matching row is denied `permission.missing`.
// Umbrellas sit one level below an entry point, never on it: an entry point lets the caller pick the
// target, while below it the callee is fixed and its subtree cannot be enumerated in advance.
function rows(tokens: string[]): Row[] {
    const list: Row[] = [
        {
            contractAddress: L2_BRIDGEHUB,
            functionSignature: 'function baseTokenAssetId(uint256)',
            accessType: 'read',
            why: 'setup script polls this to detect chain registration'
        },
        {
            contractAddress: L2_NATIVE_TOKEN_VAULT,
            functionSignature: 'function assetId(address)',
            accessType: 'read',
            why: 'drivers read the vault-assigned assetId that goes into the terms'
        },
        {
            contractAddress: L2_NATIVE_TOKEN_VAULT,
            functionSignature: 'function tokenAddress(bytes32)',
            accessType: 'read',
            why: 'mint verification resolves the wrapped token'
        },
        {
            contractAddress: INTEROP_CENTER,
            functionSignature: 'function interopProtocolFee()',
            accessType: 'read',
            why: 'fee lookup before sending'
        },
        {
            contractAddress: INTEROP_CENTER,
            functionSignature: 'function previewBundleHash(bytes,(bytes,bytes,bytes[])[],bytes[])',
            accessType: 'read',
            isUmbrella: true,
            why: 'quoter; simulates the whole burn path, so the subtree must collapse'
        },
        {
            contractAddress: ATOMIC_FLOW_MANAGER,
            functionSignature: 'function legState(bytes32,bytes32)',
            accessType: 'read',
            why: 'drivers poll per-leg commit state'
        },
        {
            contractAddress: INTEROP_HANDLER,
            functionSignature: 'function bundleStatus(bytes32)',
            accessType: 'read',
            why: 'operator waits for FullyExecuted'
        },
        {
            contractAddress: L2_INTEROP_ROOT_STORAGE,
            functionSignature: 'function interopRoots(uint256,uint256)',
            accessType: 'read',
            why: 'operator waits for the interop root covering its leg to land'
        },

        {
            contractAddress: L2_NATIVE_TOKEN_VAULT,
            functionSignature: 'function ensureTokenIsRegistered(address)',
            accessType: 'write',
            why: 'prerequisite before a token can be bridged'
        },
        // Nested frames of `ensureTokenIsRegistered`: judge evaluates them against the top-level signer.
        // Delegatecalls resolve to the proxy's row, so the implementations need none.
        {
            contractAddress: L2_ASSET_TRACKER,
            functionSignature: 'function registerNewTokenIfNeeded(bytes32,uint256)',
            accessType: 'write',
            why: 'called by the NTV while registering a token'
        },
        {
            contractAddress: L2_ASSET_ROUTER,
            functionSignature: 'function setAssetHandlerAddressThisChain(bytes32,address)',
            accessType: 'write',
            why: 'called by the NTV while registering a token'
        },
        {
            contractAddress: INTEROP_CENTER,
            functionSignature: 'function sendBundle(bytes,(bytes,bytes,bytes[])[],bytes[])',
            accessType: 'write',
            why: 'entry point — NO umbrella, so the indirect target stays an explicit grant'
        },
        // Nested frames of `sendBundle`, from tracing a real commit.
        {
            contractAddress: INTEROP_ATTRIBUTE_PARSER,
            functionSignature: 'function parseAttributes(bytes[],uint8)',
            accessType: 'read',
            why: 'the InteropCenter parses attributes through this system contract'
        },
        {
            contractAddress: INTEROP_ATTRIBUTE_PARSER,
            functionSignature: 'function parseAtomicSend(bytes[])',
            accessType: 'read',
            why: 'reads the atomicBundle attribute out of the bundle attributes'
        },
        {
            contractAddress: L2_NATIVE_TOKEN_VAULT,
            functionSignature: 'function BASE_TOKEN_ASSET_ID()',
            accessType: 'read',
            why: 'value accounting compares the destination base token against this chain’s'
        },
        {
            contractAddress: L2_INTEROP_ROOT_STORAGE,
            functionSignature: 'function latestInteropRootTimestamp(uint256)',
            accessType: 'read',
            why: 'deadline check against the settlement layer’s latest root timestamp'
        },
        {
            contractAddress: ATOMIC_FLOW_MANAGER,
            functionSignature: 'function append(bytes32,uint256,(bytes1,uint64,uint256,bytes32[],uint256[]))',
            accessType: 'write',
            isUmbrella: true,
            // MUST be umbrella: beneath it the tree calls the 0x…7004 hook with raw, selector-less
            // calldata that differs per leaf, so no row could ever match it.
            why: 'IMT insert + the selector-less leaf hook beneath it cannot be expressed as rows'
        },
        {
            contractAddress: L2_ASSET_ROUTER,
            functionSignature: 'function initiateIndirectCall(uint256,address,uint256,bytes)',
            accessType: 'write',
            isUmbrella: true,
            why: 'collapses the NTV burn + token transferFrom beneath it'
        },
        {
            contractAddress: L2_ASSET_ROUTER,
            functionSignature: 'function receiveMessage(bytes32,bytes,bytes)',
            accessType: 'write',
            why: 'one row per recipient; this is the only shipped one'
        },
        // Nested frames of `executeAtomicBundle`, from tracing a real execution.
        {
            contractAddress: ATOMIC_FLOW_MANAGER,
            functionSignature:
                'function requireFlowFinalized(bytes32,((bytes32,(bytes1,uint64,uint256,bytes32[],uint256[])),(uint256,uint256,bytes32,bool,bytes32[],(uint256,uint256,uint256),uint256,bytes32[])[]))',
            accessType: 'read',
            why: 'the handler’s atomicity gate — proves every leg committed before executing'
        },
        {
            contractAddress: L2_MESSAGE_VERIFICATION,
            functionSignature: 'function proveL2LeafInclusionShared(uint256,uint256,uint256,bytes32,bytes32[])',
            accessType: 'read',
            why: 'per-leg IMT inclusion proof verification'
        },
        {
            contractAddress: L2_MESSAGE_VERIFICATION,
            functionSignature:
                'function proveL2LeafInclusionSharedRecursive(uint256,uint256,uint256,bytes32,bytes32[],uint256)',
            accessType: 'read',
            why: 'recursive half of the inclusion proof walk'
        },
        {
            contractAddress: L2_ASSET_ROUTER,
            functionSignature: 'function finalizeDeposit(uint256,bytes32,bytes)',
            accessType: 'write',
            isUmbrella: true,
            why: 'collapses bridgeMint + the wrapped-token mint, which cannot be enumerated in advance'
        },

        // Safe to grant broadly: `authorizeRefund` needs a genuine absence witness past the deadline,
        // and `claimRefund` credits the bundle's recorded sender, never the caller.
        {
            contractAddress: ATOMIC_FLOW_MANAGER,
            functionSignature:
                'function authorizeRefund((bytes32,(bytes1,uint64,uint256,bytes32[],uint256[])),uint256,(uint256,uint256,bytes32,bool,bytes32[],(uint256,uint256,uint256),uint256,bytes32[]))',
            accessType: 'write',
            why: 'proves one leg absent so the flow becomes refundable'
        },
        {
            contractAddress: ATOMIC_FLOW_MANAGER,
            functionSignature: 'function claimRefund(bytes32,bytes)',
            accessType: 'write',
            // Mirror of the `finalizeDeposit` umbrella: the refund walks the same unenumerable
            // subtree, and the bundle is fixed by the flow rather than caller-chosen.
            isUmbrella: true,
            why: 'timeout recovery; collapses the un-burn subtree (router/NTV/tracker/token transfer)'
        },
        {
            contractAddress: ATOMIC_FLOW_MANAGER,
            functionSignature: 'function legState(bytes32,bytes32)',
            accessType: 'read',
            why: 'refund idempotency — distinguishes Committed / Revertable / Reverted before re-sending'
        }
    ];

    for (const token of tokens) {
        list.push(
            {
                contractAddress: token,
                functionSignature: 'function approve(address,uint256)',
                accessType: 'write',
                why: 'the NTV allowance the burn path spends'
            },
            {
                contractAddress: token,
                functionSignature: 'function balanceOf(address)',
                accessType: 'read',
                why: 'driver balance checks'
            },
            {
                contractAddress: token,
                functionSignature: 'function allowance(address,address)',
                accessType: 'read',
                why: 'driver allowance checks'
            },
            // Nested frames, not driver calls: the NTV reads the metadata while registering the token
            // and building the bridge-mint payload, and judge evaluates those against the top-level signer.
            {
                contractAddress: token,
                functionSignature: 'function name()',
                accessType: 'read',
                why: 'read by ensureTokenIsRegistered / the burn path'
            },
            {
                contractAddress: token,
                functionSignature: 'function symbol()',
                accessType: 'read',
                why: 'read by ensureTokenIsRegistered / the burn path'
            },
            {
                contractAddress: token,
                functionSignature: 'function decimals()',
                accessType: 'read',
                why: 'read by ensureTokenIsRegistered / the burn path'
            },
            {
                contractAddress: token,
                functionSignature: 'function transfer(address,uint256)',
                accessType: 'write',
                why: 'seeds the party balance from the admin deployer, and lets a holder move a received balance'
            },
            {
                contractAddress: token,
                functionSignature: 'function transferFrom(address,address,uint256)',
                accessType: 'write',
                why: 'the actual lock performed by the NTV burn path'
            }
        );
    }
    return list;
}

const ERC20_ABI = [
    'function approve(address,uint256) returns (bool)',
    'function balanceOf(address) view returns (uint256)',
    'function allowance(address,address) view returns (uint256)',
    'function transfer(address,uint256) returns (bool)',
    'function transferFrom(address,address,uint256) returns (bool)',
    'function totalSupply() view returns (uint256)',
    'function decimals() view returns (uint8)',
    'function symbol() view returns (string)',
    'function name() view returns (string)'
];

// A token deployed straight to the chain is unknown to Prividium; registering it lets rows attach.
async function ensureContract(side: Side, bearer: string, address: string): Promise<string> {
    const spec =
        address.toLowerCase() === side.token?.toLowerCase() ? { name: 'TestToken', abi: ERC20_ABI } : undefined;
    if (!spec) return 'no-abi-spec';
    const abiJson = JSON.stringify(parseAbi(spec.abi));
    const headers = { 'content-type': 'application/json', authorization: `Bearer ${bearer}` };
    const body = {
        contractAddress: address,
        abi: abiJson,
        name: spec.name,
        description: 'Registered by setup-policy.ts for atomic-interop testing',
        organizationId: null,
        discloseErc20TotalSupply: false,
        discloseBytecode: false,
        disclosedAddresses: [],
        disclosureStartBlock: '0x0'
    };
    let res = await fetch(`${side.apiUrl}/contracts`, { method: 'POST', headers, body: JSON.stringify(body) });
    if (res.status === 201 || res.status === 200) return 'registered';
    // Already there — replace the ABI so the added methods become permissionable.
    res = await fetch(`${side.apiUrl}/contracts/${address}`, { method: 'PUT', headers, body: JSON.stringify(body) });
    if (res.ok) return 'abi-updated';
    return `${res.status}: ${(await res.text()).slice(0, 140)}`;
}

async function createRow(side: Side, bearer: string, row: Row): Promise<'created' | 'exists' | string> {
    const res = await fetch(`${side.apiUrl}/contract-permissions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${bearer}` },
        body: JSON.stringify({
            contractAddress: row.contractAddress,
            functionSignature: row.functionSignature,
            // The API parses `functionSignature` with abitype's `parseAbiItem`, which requires the
            // `function ` prefix — but the selector is keccak over the bare `name(types)` form.
            methodSelector: toFunctionSelector(row.functionSignature.replace(/^function\s+/, '')),
            accessType: row.accessType,
            // `public` = any authenticated user: enough for a dev fixture, as admit and judge still deny
            // anything without a row. A deployment that distinguishes users needs `checkRole`.
            ruleType: 'public',
            isUmbrella: row.isUmbrella ?? false
        })
    });
    if (res.status === 201) return 'created';
    const text = await res.text();
    if (res.status === 409 || /already exists/i.test(text)) return 'exists';
    return `${res.status}: ${text.slice(0, 160)}`;
}

async function main() {
    for (const side of [A, B]) {
        console.log(`\n=== ${side.label} ===`);
        const bearer = await siweLogin(side);
        console.log(`[${side.label}] signed in as ${privateKeyToAccount(side.privateKey as Hex).address}`);

        // Only the test token: every interop system contract it attaches rows to is registered by
        // permissions-api's own startup sync, with the ABI fragments those rows name.
        const addresses = side.token ? [side.token] : [];
        for (const address of addresses) {
            const outcome = await ensureContract(side, bearer, address);
            const label = `token ${address.slice(0, 10)}…`;
            if (outcome === 'registered' || outcome === 'abi-updated') {
                console.log(`  contract ${label} ${outcome}`);
            } else {
                console.error(`  ! contract ${label}: ${outcome}`);
            }
        }

        let created = 0;
        let existed = 0;
        const failures: string[] = [];
        for (const row of rows([side.token])) {
            const outcome = await createRow(side, bearer, row);
            const name = row.functionSignature.split('(')[0];
            if (outcome === 'created') {
                created++;
                console.log(`  + ${name} (${row.accessType}${row.isUmbrella ? ', umbrella' : ''}) — ${row.why}`);
            } else if (outcome === 'exists') {
                existed++;
            } else {
                failures.push(`${name}: ${outcome}`);
            }
        }
        console.log(`  ${created} created, ${existed} already present, ${failures.length} failed`);
        for (const f of failures) console.error(`  ! ${f}`);
    }
    console.log('\nDone. A denial now reports the exact missing rule — check the node log for');
    console.log('`policy denied rule_id=...`, or the instance log for the from/to/ruleId triple.');
}

main().catch((err) => {
    console.error('Error:', err instanceof Error ? err.message : err);
    process.exit(1);
});
