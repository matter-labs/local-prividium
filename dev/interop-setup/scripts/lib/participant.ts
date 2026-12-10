import {
    type Address,
    type Chain,
    createPublicClient,
    createWalletClient,
    defineChain,
    encodeFunctionData,
    type Hex,
    http,
    type PublicClient,
    parseUnits,
    type WalletClient
} from 'viem';
import { type PrivateKeyAccount, privateKeyToAccount } from 'viem/accounts';
import { ERC20Abi, NativeTokenVaultAbi } from './abis';
import { waitForSuccess } from './chain';
import { tokenAddress } from './env-file';
import { computeAssetId, L2_NATIVE_TOKEN_VAULT_ADDRESS } from './protocol';

export interface Side {
    label: string;
    apiUrl: string;
    // Must be in the instance's SIWE_VALID_DOMAINS.
    siweDomain: string;
    // The RPC proxy, not the sequencer: a Prividium user has no route to the sequencer.
    rpcUrl: string;
    // The sequencer, used only for the unpoliced `debug_traceCall` the proxy forbids.
    nodeRpcUrl: string;
    chainId: bigint;
    privateKey: string;
    token: string;
}

export const A: Side = {
    label: 'Alice',
    apiUrl: process.env.A_API_URL ?? 'http://localhost:8000/api',
    siweDomain: process.env.A_SIWE_DOMAIN ?? 'localhost:3000',
    rpcUrl: process.env.A_RPC_URL ?? 'http://localhost:8000/rpc',
    nodeRpcUrl: process.env.A_NODE_RPC_URL ?? 'http://127.0.0.1:3050',
    chainId: BigInt(process.env.A_CHAIN_ID ?? 6565),
    // Not anvil #0: docker-compose-dual.yaml makes it the instance's interop and faucet operator, so
    // Alice would be indistinguishable from the worker.
    privateKey: process.env.ALICE_PRIVATE_KEY ?? '0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a',
    token: tokenAddress('TOKEN_A')
};

export const B: Side = {
    label: 'Bob',
    apiUrl: process.env.B_API_URL ?? 'http://localhost:8300/api',
    siweDomain: process.env.B_SIWE_DOMAIN ?? 'localhost:3300',
    rpcUrl: process.env.B_RPC_URL ?? 'http://localhost:8300/rpc',
    nodeRpcUrl: process.env.B_NODE_RPC_URL ?? 'http://127.0.0.1:3051',
    chainId: BigInt(process.env.B_CHAIN_ID ?? 6566),
    privateKey: process.env.BOB_PRIVATE_KEY ?? '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d',
    token: tokenAddress('TOKEN_B')
};

export const AMOUNT = parseUnits(process.env.AMOUNT ?? '100', 18);
const POLL_INTERVAL_MS = 3_000;
const POLL_TIMEOUT_MS = 15 * 60_000;

// Mirrors the API's routes/schemas/interop.ts.
export interface CommitTx {
    legIndex: number;
    to: string;
    data: string;
    value: string;
    chainId: string;
}

// A `transfer` is compared field by field against the delivered bundle; a `call` is held to the
// exact bytes agreed.
export interface ProposalCall {
    callIndex: number;
    kind: 'transfer' | 'call';
    assetId: string | null;
    amount: string | null;
    recipient: string | null;
    to: string | null;
    data: string | null;
    value: string | null;
}

export interface ProposalLeg {
    legIndex: number;
    sourceChainId: string;
    destinationChainId: string;
    // Matched positionally against the delivered bundle.
    calls: ProposalCall[];
    senderAddress: string;
    // The destination-side principal whose permissions gate the whole delivery, and who approves it.
    subject: string;
    // Approval is two-sided, per leg: `senderApproved` (source side) gates the commit,
    // `subjectApproved` (destination side, the subject) gates the execution.
    senderApproved: boolean;
    subjectApproved: boolean;
}

export interface Proposal {
    proposalId: string;
    status: string;
    flowId: string | null;
    deadline: string;
    settlementLayerChainId: string;
    // Derived per chain: whether this chain's committed legs were refunded, or can be.
    refunded: boolean;
    refundable: boolean;
    legs: ProposalLeg[];
}

// Signed verbatim in the order returned: `authorize` first, since a `claim` before it reverts.
export interface RefundTx {
    kind: 'authorize' | 'claim';
    legIndex: number | null;
    to: string;
    data: string;
    value: string;
    chainId: string;
}

export class Participant {
    // Null until `login()`: the proxy needs the session token on every request.
    private clients: { public: PublicClient; wallet: WalletClient } | null = null;
    private readonly account: PrivateKeyAccount;
    private readonly chain: Chain;
    private token: string | null = null;

    constructor(readonly side: Side) {
        this.account = privateKeyToAccount(side.privateKey as Hex);
        this.chain = defineChain({
            id: Number(side.chainId),
            name: side.label,
            nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
            rpcUrls: { default: { http: [side.rpcUrl] } }
        });
    }

    private get publicClient(): PublicClient {
        if (!this.clients) throw new Error(`[${this.side.label}] not authenticated`);
        return this.clients.public;
    }

    private get walletClient(): WalletClient {
        if (!this.clients) throw new Error(`[${this.side.label}] not authenticated`);
        return this.clients.wallet;
    }

    get address(): Address {
        return this.account.address;
    }

    async login(): Promise<void> {
        const challenge = await this.api<{ msg: string; nonceToken: string }>(
            'POST',
            '/siwe-messages',
            { address: this.address, domain: this.side.siweDomain },
            { anonymous: true }
        );
        const signature = await this.account.signMessage({ message: challenge.msg });
        const auth = await this.api<{ token?: string }>(
            'POST',
            '/auth/login/crypto-native',
            { message: challenge.msg, signature, nonceToken: challenge.nonceToken },
            { anonymous: true }
        );
        if (!auth.token) throw new Error(`[${this.side.label}] login returned no token — MFA required for this user?`);
        this.token = auth.token;

        const transport = http(this.side.rpcUrl, {
            fetchOptions: { headers: { authorization: `Bearer ${this.token}` } }
        });
        this.clients = {
            public: createPublicClient({ chain: this.chain, transport }),
            wallet: createWalletClient({ account: this.account, chain: this.chain, transport })
        };

        const proxied = await this.publicClient.getChainId();
        if (BigInt(proxied) !== this.side.chainId) {
            throw new Error(
                `[${this.side.label}] proxy at ${this.side.rpcUrl} serves chain ${proxied}, expected ${this.side.chainId}`
            );
        }
        console.log(`[${this.side.label}] signed in as ${this.address} (rpc ${this.side.rpcUrl})`);
    }

    async api<T>(method: string, path: string, body?: unknown, opts: { anonymous?: boolean } = {}): Promise<T> {
        const headers: Record<string, string> = { 'content-type': 'application/json' };
        if (!opts.anonymous) {
            if (!this.token) throw new Error(`[${this.side.label}] not authenticated`);
            headers.authorization = `Bearer ${this.token}`;
        }
        const res = await fetch(`${this.side.apiUrl}${path}`, {
            method,
            headers,
            body: body === undefined ? undefined : JSON.stringify(body)
        });
        const text = await res.text();
        if (!res.ok) {
            throw new Error(`[${this.side.label}] ${method} ${path} -> ${res.status}: ${text.slice(0, 400)}`);
        }
        return (text ? JSON.parse(text) : undefined) as T;
    }

    // The instance builds a leg by simulating the real send, which runs the burn path, so the token
    // must be registered and approved before then.
    async prepareToken(): Promise<Hex> {
        const token = this.side.token as Address;
        await this.send({
            to: L2_NATIVE_TOKEN_VAULT_ADDRESS,
            data: encodeFunctionData({
                abi: NativeTokenVaultAbi,
                functionName: 'ensureTokenIsRegistered',
                args: [token]
            })
        });
        // Approve above AMOUNT: the send is re-simulated after the leg commits, and a spent exact approval
        // reverts it ("is the destination chain registered?"), wedging the flow in 'committing'.
        await this.send({
            to: token,
            data: encodeFunctionData({
                abi: ERC20Abi,
                functionName: 'approve',
                args: [L2_NATIVE_TOKEN_VAULT_ADDRESS, AMOUNT * 10n]
            })
        });

        // Read the id the vault assigned rather than deriving it: this is the value that ends up in the
        // bundle, and the counterparty checks it against the agreed terms.
        const assetId = await this.publicClient.readContract({
            account: this.account,
            address: L2_NATIVE_TOKEN_VAULT_ADDRESS,
            abi: NativeTokenVaultAbi,
            functionName: 'assetId',
            args: [token]
        });
        const derived = computeAssetId(this.side.chainId, L2_NATIVE_TOKEN_VAULT_ADDRESS, token);
        if (assetId.toLowerCase() !== derived.toLowerCase()) {
            // Expected when the token is bridged rather than native here — the id encodes its origin.
            console.warn(`[${this.side.label}] vault assetId ${assetId} != locally derived ${derived}`);
        }
        console.log(`[${this.side.label}] ${token} registered + approved, assetId ${assetId}`);
        return assetId;
    }

    // A 404 means not relayed here yet or none of its legs are yours; the API does not distinguish,
    // so others' proposals stay undisclosed.
    async find(proposalId: string): Promise<Proposal | null> {
        try {
            return await this.api<Proposal>('GET', `/interop/proposals/${proposalId}`);
        } catch (err) {
            if (err instanceof Error && err.message.includes('-> 404')) return null;
            throw err;
        }
    }

    async commit(commits: CommitTx[]): Promise<void> {
        for (const commit of commits) {
            // Verbatim matters: rebuilding any part (the salt above all) changes the bundle hash, which
            // is then absent from legBundleHashes, and the commit reverts.
            const hash = await this.sendBuilt(commit);
            console.log(`[${this.side.label}] committed leg ${commit.legIndex} (${hash})`);
        }
    }

    async refund(refunds: RefundTx[]): Promise<void> {
        for (const refund of refunds) {
            const hash = await this.sendBuilt(refund);
            console.log(
                `[${this.side.label}] sent refund ${refund.kind}${refund.legIndex === null ? '' : ` for leg ${refund.legIndex}`} (${hash})`
            );
        }
    }

    private async sendBuilt(tx: { to: string; data: string; value: string; chainId: string }): Promise<Hex> {
        if (BigInt(tx.chainId) !== this.side.chainId) {
            throw new Error(`[${this.side.label}] transaction targets chain ${tx.chainId}, not ${this.side.chainId}`);
        }
        return this.send({ to: tx.to as Address, data: tx.data as Hex, value: BigInt(tx.value) });
    }

    async wrappedBalance(assetId: string): Promise<{ token: Address; balance: bigint }> {
        // Reads carry `from`: a `from`-less call is one the policy service cannot resolve to a user, and
        // it is denied with `user.not_found` before any permission row is consulted.
        const token = await this.publicClient.readContract({
            account: this.account,
            address: L2_NATIVE_TOKEN_VAULT_ADDRESS,
            abi: NativeTokenVaultAbi,
            functionName: 'tokenAddress',
            args: [assetId as Hex]
        });

        return { token, balance: await this.balanceOf(token) };
    }

    async balanceOf(token: Address): Promise<bigint> {
        // On a first bridge the wrapped token has no rows until `register:tokens` runs after this swap,
        // so the policed read is denied; the unpoliced `debug_traceCall` still verifies the mint.
        try {
            const balance = await this.publicClient.readContract({
                account: this.account,
                address: token,
                abi: ERC20Abi,
                functionName: 'balanceOf',
                args: [this.address]
            });
            return balance;
        } catch {
            const data = encodeFunctionData({ abi: ERC20Abi, functionName: 'balanceOf', args: [this.address] });
            const node = createPublicClient({ transport: http(this.side.nodeRpcUrl) });
            const trace = (await node.request({
                method: 'debug_traceCall',
                params: [{ to: token, data }, 'latest', { tracer: 'callTracer' }]
            } as never)) as { output?: Hex };
            return BigInt(trace.output ?? '0x0');
        }
    }

    private async send(tx: { to: Address; data: Hex; value?: bigint }): Promise<Hex> {
        const hash = await this.walletClient.sendTransaction({ ...tx, account: this.account, chain: this.chain });
        await waitForSuccess(this.publicClient, hash);
        return hash;
    }
}

export async function waitFor<T>(what: string, fn: () => Promise<T | null>): Promise<T> {
    const deadline = Date.now() + POLL_TIMEOUT_MS;
    while (Date.now() < deadline) {
        const result = await fn();
        if (result !== null) return result;
        await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
    }
    throw new Error(`timed out waiting for ${what}`);
}

// Alice sends her token to Bob on B; Bob sends his to Alice on A.
export function proposeSwap(
    alice: Participant,
    bob: Participant,
    assets: { a: Hex; b: Hex },
    deadlineSeconds?: number
) {
    return alice.api<Proposal>('POST', '/interop/proposals', {
        ...(deadlineSeconds === undefined ? {} : { deadlineSeconds }),
        legs: [
            {
                sourceChainId: A.chainId.toString(),
                destinationChainId: B.chainId.toString(),
                // One transfer is the plain swap; add calls to move several assets in one leg.
                calls: [{ kind: 'transfer', assetId: assets.a, amount: AMOUNT.toString(), recipient: bob.address }],
                // Always explicit: several calls have no single recipient to infer it from.
                subject: bob.address,
                // Must be a wallet linked on the leg's source instance: ownership derives from it, so an
                // unlinked one makes the proposal 404 for its own participant.
                senderAddress: alice.address
            },
            {
                sourceChainId: B.chainId.toString(),
                destinationChainId: A.chainId.toString(),
                calls: [{ kind: 'transfer', assetId: assets.b, amount: AMOUNT.toString(), recipient: alice.address }],
                subject: alice.address,
                // Required on the counterparty's leg too: it binds that leg's salt as its msg.sender.
                senderAddress: bob.address
            }
        ]
    });
}

// The endpoint infers which side of the leg the caller owns; instance B 404s until A relays the terms.
export async function approveSenderSides(alice: Participant, bob: Participant, proposalId: string): Promise<void> {
    await alice.api('POST', `/interop/proposals/${proposalId}/approve`, { legIndex: 0 });
    console.log('[Alice] approved leg 0 (sender)');
    await waitFor('the terms to reach instance B', () => bob.find(proposalId));
    await bob.api('POST', `/interop/proposals/${proposalId}/approve`, { legIndex: 1 });
    console.log('[Bob] approved leg 1 (sender)');
}

// Until this side's leg is built the endpoint answers 400 `not ready to commit` or an empty list.
export function commitParams(participant: Participant, proposalId: string): Promise<CommitTx[]> {
    return waitFor(`${participant.side.label}'s commit params`, async () => {
        try {
            const res = await participant.api<{ commits: CommitTx[] }>(
                'GET',
                `/interop/proposals/${proposalId}/commit-params`
            );
            return res.commits.length > 0 ? res.commits : null;
        } catch (err) {
            if (err instanceof Error && err.message.includes('not ready to commit')) return null;
            throw err;
        }
    });
}
