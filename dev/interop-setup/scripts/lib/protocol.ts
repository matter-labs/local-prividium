import { type Address, encodeAbiParameters, type Hex, keccak256 } from 'viem';

// A copy of the protocol's NTV address and assetId encoding: these scripts also install standalone,
// without the workspace package. A test in the source repo fails when the copy drifts.
export const L2_NATIVE_TOKEN_VAULT_ADDRESS: Address = '0x0000000000000000000000000000000000010004';

export function computeAssetId(chainId: bigint, ntv: Address, token: Address): Hex {
    return keccak256(
        encodeAbiParameters([{ type: 'uint256' }, { type: 'address' }, { type: 'address' }], [chainId, ntv, token])
    );
}
