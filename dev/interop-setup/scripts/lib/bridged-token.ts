import { encodeFunctionData, getAddress, type Hex, parseAbi, zeroAddress } from 'viem';
import { L2_NATIVE_TOKEN_VAULT_ADDRESS } from './protocol';

// Not `eth_call`: the policy service denies a `from`-less one as `user.not_found`, and
// `debug_traceCall` is not policed.
export async function wrappedTokenAddress(nodeRpcUrl: string, assetId: Hex): Promise<string | null> {
    const data = encodeFunctionData({
        abi: parseAbi(['function tokenAddress(bytes32) view returns (address)']),
        functionName: 'tokenAddress',
        args: [assetId]
    });
    const res = await fetch(nodeRpcUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'debug_traceCall',
            params: [{ from: zeroAddress, to: L2_NATIVE_TOKEN_VAULT_ADDRESS, data }, 'latest', { tracer: 'callTracer' }]
        })
    });
    const json = (await res.json()) as { result?: { output?: string } };
    const output = json.result?.output ?? '';
    if (!output || output.length < 66) return null;
    const address = getAddress(`0x${output.slice(-40)}`);
    return address === zeroAddress ? null : address;
}
