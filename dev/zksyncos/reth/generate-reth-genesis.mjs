// Builds the Reth dev-node genesis from the anvil L1 dump; the deployment itself is replayed afterwards.
// Usage: node generate-reth-genesis.mjs <l1-state.json.gz> <out-genesis.json>

import { writeFileSync } from 'node:fs';
import { readGenesisAlloc } from '../l1-genesis-alloc.mjs';

const [, , statePath, outPath] = process.argv;
if (!statePath || !outPath) {
    console.error('usage: generate-reth-genesis.mjs <l1-state.json.gz> <out-genesis.json>');
    process.exit(1);
}

const { dump, alloc } = readGenesisAlloc(statePath);

// Taken from the dump, not the clock: a changed genesis would stop Reth from reopening its persisted datadir.
const genesisHeader = dump.blocks.find((b) => parseInt(b.header.number, 16) === 0).header;

const genesis = {
    config: {
        chainId: 31337,
        homesteadBlock: 0,
        eip150Block: 0,
        eip155Block: 0,
        eip158Block: 0,
        byzantiumBlock: 0,
        constantinopleBlock: 0,
        petersburgBlock: 0,
        istanbulBlock: 0,
        berlinBlock: 0,
        londonBlock: 0,
        mergeNetsplitBlock: 0,
        terminalTotalDifficulty: 0,
        terminalTotalDifficultyPassed: true,
        shanghaiTime: 0,
        cancunTime: 0, // EIP-4844 blobs
        blobSchedule: {
            cancun: { target: 3, max: 6, baseFeeUpdateFraction: 3338477 }
        }
    },
    nonce: '0x0',
    timestamp: genesisHeader.timestamp,
    extraData: '0x',
    gasLimit: genesisHeader.gasLimit,
    difficulty: '0x0',
    mixHash: `0x${'0'.repeat(64)}`,
    coinbase: '0x0000000000000000000000000000000000000000',
    // Far below the replayed txs' legacy gasPrice, so a rising base fee can't strand one in the pool.
    baseFeePerGas: '0x7',
    alloc
};

writeFileSync(outPath, `${JSON.stringify(genesis, null, 2)}\n`);
const contracts = Object.values(alloc).filter((a) => a.code).length;
console.log(`Wrote ${outPath}: ${Object.keys(alloc).length} alloc entries (${contracts} predeploy), chainId 31337`);
