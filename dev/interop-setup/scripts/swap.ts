// Two-party atomic swap driven entirely through the Prividium interop API. The script performs only
// the user steps (propose, approve, commit, watch), so a green run proves the instances' workers relay
// terms, share bundles, derive the same flowId, exchange proofs and execute.
// Usage: pnpm --filter @repo/interop-setup swap
// Optional DEADLINE_SECONDS must cover both commits settling on L1, not merely landing on L2.
import { formatUnits } from 'viem';
import { A, AMOUNT, approveSenderSides, B, commitParams, Participant, proposeSwap, waitFor } from './lib/participant';

// A leg is in time only if the batch carrying its commit is executed on L1 by the deadline; unset,
// the instance applies its own floor.
const DEADLINE_SECONDS = process.env.DEADLINE_SECONDS ? Number(process.env.DEADLINE_SECONDS) : undefined;
const TERMINAL_FAILURES: readonly string[] = ['aborted', 'refunded'];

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
    // The instance sets proposalId and the settlement chain. It clamps a named deadline to its own
    // window, and every peer re-checks it on receipt.
    const created = await proposeSwap(alice, bob, { a: assetIdA, b: assetIdB }, DEADLINE_SECONDS);
    const id = created.proposalId;
    console.log(`proposal ${id} created (status ${created.status})`);

    console.log('\n=== 2. APPROVE, SENDER SIDE (each user, own leg) ===');
    await approveSenderSides(alice, bob, id);

    console.log('\n=== 3. COMMIT (each user signs their own leg) ===');
    for (const participant of [alice, bob]) {
        await participant.commit(await commitParams(participant, id));
    }

    console.log('\n=== 4. APPROVE, SUBJECT SIDE (each user, the leg they receive) ===');
    // Without subject approval the flow sits in `committing` with nothing logged. The instance answers
    // 400 until the counterparty's bundle arrives, so retry.
    for (const [party, legIndex] of [
        [bob, 0],
        [alice, 1]
    ] as const) {
        await waitFor(`${party.side.label}'s subject approval of leg ${legIndex}`, async () => {
            try {
                await party.api('POST', `/interop/proposals/${id}/approve`, { legIndex });
                return true;
            } catch (err) {
                if (err instanceof Error && err.message.includes('-> 400')) return null;
                throw err;
            }
        });
        console.log(`[${party.side.label}] approved leg ${legIndex} (subject — they receive it)`);
    }

    console.log('\n=== 5. WATCH (workers prove, wait for roots, execute) ===');
    // Poll both instances: each executes only its own incoming leg, and one whose operator cannot pay
    // gas retries forever, so a single view could report success while a party is unpaid.
    const final = await waitFor('both instances to execute the flow', async () => {
        const seen = await Promise.all(
            [alice, bob].map(async (p) => ({ label: p.side.label, proposal: await p.find(id) }))
        );
        for (const { label, proposal } of seen) {
            if (!proposal) throw new Error(`[${label}] lost sight of proposal ${id}`);
            if (TERMINAL_FAILURES.includes(proposal.status)) {
                throw new Error(`[${label}] flow ended in status '${proposal.status}'`);
            }
        }
        console.log(`  ${seen.map((s) => `${s.label}: ${s.proposal!.status}`).join('   ')}`);
        // `executed` is the terminal success status; there is no `completed`.
        return seen.every((s) => s.proposal!.status === 'executed') ? seen[0].proposal : null;
    });
    console.log(`flow ${final.flowId} executed on both instances`);

    console.log('\n=== VERIFY MINTS ===');
    for (const [receiver, assetId, from] of [
        [bob, assetIdA, 'Alice'],
        [alice, assetIdB, 'Bob']
    ] as const) {
        const { token, balance } = await receiver.wrappedBalance(assetId);
        console.log(`[${receiver.side.label}] holds ${formatUnits(balance, 18)} of ${from}'s asset (${token})`);
        if (balance < AMOUNT) {
            throw new Error(
                `${receiver.side.label} received ${formatUnits(balance, 18)}, expected ${formatUnits(AMOUNT, 18)}`
            );
        }
    }

    console.log('\nAtomic swap complete — driven entirely through the Prividium interop API.');
}

main().catch((err) => {
    console.error('Error:', err instanceof Error ? err.message : err);
    process.exit(1);
});
