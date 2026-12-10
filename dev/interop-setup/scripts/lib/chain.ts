import type { Hash, PublicClient, TransactionReceipt } from 'viem';

// A reverted transaction still yields a receipt, so a caller that only awaits it would carry on.
export async function waitForSuccess(client: PublicClient, hash: Hash): Promise<TransactionReceipt> {
    const receipt = await client.waitForTransactionReceipt({ hash });
    if (receipt.status !== 'success') {
        throw new Error(`Transaction ${hash} reverted`);
    }
    return receipt;
}
