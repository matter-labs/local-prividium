// Replays the recorded L1 deployment txs onto a fresh L1 node (Besu or Reth), regenerating the contracts + event logs.
// Pure Node built-ins: RLP re-serialization of the already-signed txs + fetch.
// Usage: node replay-l1-deployment.mjs <l1-state.json.gz> <rpc-url>

import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

const [, , statePath, rpcUrl] = process.argv;
if (!statePath || !rpcUrl) {
    console.error('usage: replay-l1-deployment.mjs <l1-state.json.gz> <rpc-url>');
    process.exit(1);
}

const concat = (arrays) => Buffer.concat(arrays);

function encodeLength(len, offset) {
    if (len < 56) return Buffer.from([offset + len]);
    let hex = len.toString(16);
    if (hex.length % 2) hex = `0${hex}`;
    const lenBytes = Buffer.from(hex, 'hex');
    return concat([Buffer.from([offset + 55 + lenBytes.length]), lenBytes]);
}

function rlp(item) {
    if (Array.isArray(item)) {
        const body = concat(item.map(rlp));
        return concat([encodeLength(body.length, 0xc0), body]);
    }
    const b = item; // Buffer
    if (b.length === 1 && b[0] < 0x80) return b;
    return concat([encodeLength(b.length, 0x80), b]);
}

function scalar(hexQuantity) {
    let h = (hexQuantity ?? '0x0').replace(/^0x/, '').replace(/^0+/, '');
    if (h.length % 2) h = `0${h}`;
    return Buffer.from(h, 'hex');
}
function bytes(hex) {
    if (!hex || hex === '0x') return Buffer.alloc(0);
    const h = hex.replace(/^0x/, '');
    return Buffer.from(h.length % 2 ? `0${h}` : h, 'hex');
}
function accessListRlp(list) {
    return (list || []).map((e) => [bytes(e.address), (e.storageKeys || []).map(bytes)]);
}

// Older anvil dumps nest each tx under its type name ({ Legacy: {...} }) and store the bare yParity as v.
function normalize(tx) {
    if (tx.type) return tx;
    const [[kind, body]] = Object.entries(tx);
    if (kind === 'Legacy') {
        const v = BigInt(body.chainId) * 2n + 35n + BigInt(body.yParity);
        return { ...body, type: '0x0', v: `0x${v.toString(16)}` };
    }
    if (kind === 'EIP1559') return { ...body, type: '0x2' };
    throw new Error(`unsupported tx type: ${kind}`);
}

function serialize(tx) {
    if (tx.type === '0x0') {
        return `0x${rlp([
            scalar(tx.nonce),
            scalar(tx.gasPrice),
            scalar(tx.gas),
            bytes(tx.to),
            scalar(tx.value),
            bytes(tx.input),
            scalar(tx.v),
            scalar(tx.r),
            scalar(tx.s)
        ]).toString('hex')}`;
    }
    if (tx.type === '0x2') {
        const body = rlp([
            scalar(tx.chainId),
            scalar(tx.nonce),
            scalar(tx.maxPriorityFeePerGas),
            scalar(tx.maxFeePerGas),
            scalar(tx.gas),
            bytes(tx.to),
            scalar(tx.value),
            bytes(tx.input),
            accessListRlp(tx.accessList),
            scalar(tx.yParity ?? tx.v),
            scalar(tx.r),
            scalar(tx.s)
        ]);
        return `0x02${body.toString('hex')}`;
    }
    throw new Error(`unsupported tx type: ${tx.type}`);
}

let rpcId = 0;
async function call(method, params) {
    const res = await fetch(rpcUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params })
    });
    const json = await res.json();
    if (json.error) throw new Error(`${method}: ${JSON.stringify(json.error)}`);
    return json.result;
}

async function waitReceipt(hash, tries = 60) {
    for (let i = 0; i < tries; i++) {
        // Geth returns this error instead of null until its transaction index reaches the new block.
        const r = await call('eth_getTransactionReceipt', [hash]).catch((err) => {
            if (err.message.includes('transaction indexing is in progress')) return null;
            throw err;
        });
        if (r) return r;
        await new Promise((res) => setTimeout(res, 500));
    }
    throw new Error(`timeout waiting for receipt ${hash}`);
}

async function waitForRpc(tries = 60) {
    for (let i = 0; i < tries; i++) {
        try {
            await call('eth_chainId', []);
            return;
        } catch {
            await new Promise((res) => setTimeout(res, 1000));
        }
    }
    throw new Error(`timeout waiting for RPC at ${rpcUrl}`);
}

async function main() {
    await waitForRpc();
    const dump = JSON.parse(gunzipSync(readFileSync(statePath)).toString('utf8'));

    const blocks = [...dump.blocks].sort((a, b) => parseInt(a.header.number, 16) - parseInt(b.header.number, 16));
    const ordered = [];
    for (const b of blocks) for (const tx of b.transactions || []) ordered.push(normalize(tx.transaction));
    console.log(`Replaying ${ordered.length} recorded L1 txs to ${rpcUrl}`);

    for (let i = 0; i < ordered.length; i++) {
        const raw = serialize(ordered[i]);
        const hash = await call('eth_sendRawTransaction', [raw]);
        const receipt = await waitReceipt(hash);
        if (receipt.status !== '0x1') throw new Error(`tx ${i} (${hash}) reverted: status=${receipt.status}`);
        if ((i + 1) % 20 === 0 || i === ordered.length - 1) console.log(`  ${i + 1}/${ordered.length} confirmed`);
    }
    console.log('L1 deployment replay complete');
}

main().catch((err) => {
    console.error('L1 replay failed:', err.message);
    process.exit(1);
});
