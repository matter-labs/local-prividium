// The refund path of the two-party swap: both users approve, but only Alice commits, so the flow can
// never execute. Once the deadline passes and a batch settles past it, Alice recovers her locked leg
// through the interop API.
// Usage: pnpm --filter @repo/interop-setup swap:refund
// DEADLINE_SECONDS must still leave time for Alice's commit to land before it.
import { type Address, formatUnits } from 'viem';
import {
    A,
    approveSenderSides,
    B,
    commitParams,
    Participant,
    proposeSwap,
    type RefundTx,
    waitFor
} from './lib/participant';

const DEADLINE_SECONDS = Number(process.env.DEADLINE_SECONDS ?? '90');
const TOKEN_A = A.token as Address;

async function main() {
    const alice = new Participant(A);
    const bob = new Participant(B);

    console.log('=== SIGN IN ===');
    await alice.login();
    await bob.login();

    console.log('\n=== ON-CHAIN PREREQUISITES (each user, own chain) ===');
    const assetIdA = await alice.prepareToken();
    const assetIdB = await bob.prepareToken();

    console.log('\n=== 1. PROPOSE (Alice, instance A) ===');
    const created = await proposeSwap(alice, bob, { a: assetIdA, b: assetIdB }, DEADLINE_SECONDS);
    const id = created.proposalId;
    console.log(`proposal ${id} created, deadline ${new Date(Number(created.deadline) * 1000).toISOString()}`);

    console.log('\n=== 2. APPROVE, SENDER SIDE (each user, own leg) ===');
    // Bob's approval still matters: the refund re-forms the flow from every leg's bundle, his included.
    await approveSenderSides(alice, bob, id);

    console.log('\n=== 3. COMMIT (Alice only — Bob walks away) ===');
    const before = await alice.balanceOf(TOKEN_A);
    await alice.commit(await commitParams(alice, id));
    const locked = await alice.balanceOf(TOKEN_A);
    console.log(`[Alice] ${formatUnits(before - locked, 18)} locked in the flow`);

    console.log('\n=== 4. WAIT FOR REFUND PARAMS (deadline, then a batch settled past it) ===');
    let lastReason = '';
    const refunds = await waitFor('the refund to become available', async () => {
        try {
            const res = await alice.api<{ refunds: RefundTx[] }>('GET', `/interop/proposals/${id}/refund-params`);
            return res.refunds.length > 0 ? res.refunds : null;
        } catch (err) {
            if (!(err instanceof Error && err.message.includes('-> 400'))) throw err;
            if (err.message !== lastReason) console.log(`  not yet: ${err.message}`);
            lastReason = err.message;
            return null;
        }
    });

    console.log('\n=== 5. REFUND (Alice signs in the order given) ===');
    await alice.refund(refunds);

    console.log('\n=== VERIFY ===');
    const after = await alice.balanceOf(TOKEN_A);
    console.log(`[Alice] balance ${formatUnits(after, 18)} (before commit ${formatUnits(before, 18)})`);
    if (after !== before) {
        throw new Error(`Alice holds ${formatUnits(after, 18)}, expected ${formatUnits(before, 18)} back`);
    }
    // The claim bypasses the instance, which learns of it only when its worker scans the refund event.
    const proposal = await waitFor('instance A to record the refund', async () => {
        const seen = await alice.find(id);
        if (!seen) throw new Error(`[Alice] lost sight of proposal ${id}`);
        return seen.refunded ? seen : null;
    });
    console.log(`instance A reports the flow refunded (status ${proposal.status})`);

    console.log('\nRefund complete — the uncommitted counterparty left Alice whole.');
}

main().catch((err) => {
    console.error('Error:', err instanceof Error ? err.message : err);
    process.exit(1);
});
