// Deploys one ERC20 per side, or reuses the one in `.env.tokens` while it still has code, so a chain
// reset is the only thing that deploys again. Writes the addresses there and VITE_TOKENS into
// `.env.a` / `.env.b`. The admin deploys because `contract_deployment` is admin-only: a deploy
// signed by Alice or Bob is denied, reported as `user.not_found`.

import {
    type Address,
    concatHex,
    createPublicClient,
    createWalletClient,
    encodeAbiParameters,
    type Hex,
    http,
    parseUnits
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { waitForSuccess } from './lib/chain';
import { readEnvFile, setEnvVar, TOKENS_FILE } from './lib/env-file';
import { computeAssetId, L2_NATIVE_TOKEN_VAULT_ADDRESS } from './lib/protocol';
import { TOKEN_BYTECODE } from './lib/test-token';

const SUPPLY = parseUnits('1000000', 18);

const ADMIN = privateKeyToAccount(
    (process.env.ADMIN_PRIVATE_KEY ?? '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80') as Hex
);
// Holders must match swap.ts exactly.
const ALICE = process.env.ALICE_ADDRESS ?? '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC';
const BOB = process.env.BOB_ADDRESS ?? '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';

const SIDES = [
    { label: 'TOKEN_A' as const, rpc: process.env.A_NODE_RPC_URL ?? 'http://127.0.0.1:3050', holder: ALICE },
    { label: 'TOKEN_B' as const, rpc: process.env.B_NODE_RPC_URL ?? 'http://127.0.0.1:3051', holder: BOB }
];

async function main() {
    const ctorArgs = encodeAbiParameters([{ type: 'uint256' }], [SUPPLY]);

    const saved = readEnvFile(TOKENS_FILE);
    const out: string[] = [];
    const assets: string[] = [];
    for (const side of SIDES) {
        const client = createPublicClient({ transport: http(side.rpc) });
        const known = (saved[side.label] || process.env[side.label]) as Address | undefined;
        const knownCode = known ? await client.getCode({ address: known }) : undefined;

        let token: Address;
        if (known && knownCode && knownCode !== '0x') {
            token = known;
            console.log(`${side.label}: ${token} (reused, ${side.rpc})`);
        } else {
            const wallet = createWalletClient({ account: ADMIN, transport: http(side.rpc) });
            // `eth_estimateGas` omits a deploy's pubdata cost here, so the tx would revert with
            // "insufficient gas to cover pubdata cost". The contract needs ~2.5M.
            const hash = await wallet.sendTransaction({
                data: concatHex([TOKEN_BYTECODE as Hex, ctorArgs]),
                gas: BigInt(process.env.DEPLOY_GAS_LIMIT ?? 8_000_000),
                chain: null
            });
            token = (await waitForSuccess(client, hash)).contractAddress!;
            // The supply stays with the deployer until `fund:tokens`, which must run after `setup:policy`.
            console.log(`${side.label}: ${token} (deployed by ${ADMIN.address}, supply still here, ${side.rpc})`);
            setEnvVar(TOKENS_FILE, side.label, token);
        }
        out.push(`${side.label}=${token}`);

        const chainId = await client.getChainId();
        // `originChainId:label:assetId` — the chain scopes which legs may spend it.
        assets.push(
            `${chainId}:${side.label.replace('TOKEN_', 'TK')}:${computeAssetId(BigInt(chainId), L2_NATIVE_TOKEN_VAULT_ADDRESS, token)}`
        );
    }
    console.log(`\nexport ${out.join(' ')}`);
    console.log("\nwriting the app's asset dropdown:");
    for (const file of ['.env.a', '.env.b']) {
        setEnvVar(file, 'VITE_TOKENS', assets.join(','));
    }
}

main().catch((e) => {
    console.error(e);
    process.exit(1);
});
