import { parseAbi } from 'viem';

export const NativeTokenVaultAbi = parseAbi([
    'function assetId(address _tokenAddress) view returns (bytes32)',
    'function tokenAddress(bytes32 _assetId) view returns (address)',
    'function ensureTokenIsRegistered(address _nativeToken) returns (bytes32)'
]);

export const ERC20Abi = parseAbi([
    'function balanceOf(address account) view returns (uint256)',
    'function transfer(address to, uint256 value) returns (bool)',
    'function approve(address spender, uint256 value) returns (bool)',
    'function name() view returns (string)',
    'function symbol() view returns (string)',
    'function decimals() view returns (uint8)'
]);
