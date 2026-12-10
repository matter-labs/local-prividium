// Moves each demo token's supply from the admin deployer to the party that will swap it.
// Runs after `setup:policy`: the move is a policed ERC20 `transfer`, and its permission row cannot
// exist until the admin has deployed the token. Idempotent.
// Usage: pnpm --filter @repo/interop-setup fund:tokens
import { type Address, createPublicClient, createWalletClient, formatUnits, type Hex, http, parseAbi } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { waitForSuccess } from './lib/chain';
import { tokenAddress } from './lib/env-file';

const ADMIN = privateKeyToAccount(
    (process.env.ADMIN_PRIVATE_KEY ?? '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80') as Hex
);

const SIDES = [
    {
        label: 'TOKEN_A',
        rpc: process.env.A_NODE_RPC_URL ?? 'http://127.0.0.1:3050',
        token: tokenAddress('TOKEN_A') as Address,
        holder: (process.env.ALICE_ADDRESS ?? '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC') as Address
    },
    {
        label: 'TOKEN_B',
        rpc: process.env.B_NODE_RPC_URL ?? 'http://127.0.0.1:3051',
        token: tokenAddress('TOKEN_B') as Address,
        holder: (process.env.BOB_ADDRESS ?? '0x70997970C51812dc3A010C7d01b50e0d17dc79C8') as Address
    }
];

const ERC20 = parseAbi([
    'function transfer(address,uint256) returns (bool)',
    'function balanceOf(address) view returns (uint256)'
]);

async function main() {
    for (const side of SIDES) {
        const client = createPublicClient({ transport: http(side.rpc) });
        const wallet = createWalletClient({ account: ADMIN, transport: http(side.rpc) });
        const balanceOf = (owner: Address) =>
            client.readContract({
                account: ADMIN,
                address: side.token,
                abi: ERC20,
                functionName: 'balanceOf',
                args: [owner]
            });

        const held = await balanceOf(ADMIN.address);
        if (held === 0n) {
            const holderBalance = await balanceOf(side.holder);
            console.log(
                `${side.label}: deployer holds nothing — ${side.holder} already has ${formatUnits(holderBalance, 18)}`
            );
            continue;
        }

        const hash = await wallet.writeContract({
            address: side.token,
            abi: ERC20,
            functionName: 'transfer',
            args: [side.holder, held],
            chain: null
        });
        await waitForSuccess(client, hash);
        console.log(`${side.label}: moved ${formatUnits(held, 18)} to ${side.holder}`);
    }
}

main().catch((e) => {
    console.error('Error:', e instanceof Error ? e.message : e);
    process.exit(1);
});
