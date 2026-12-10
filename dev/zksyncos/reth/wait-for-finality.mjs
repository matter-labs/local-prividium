// Waits until the L1's finalized block reaches its current head, so every block replayed before this call is final.
// An L2 reads only finalized L1 blocks, so one started earlier misses its chain's setup and builds a broken block 1.
// Usage: node wait-for-finality.mjs <rpc-url>

const [, , rpcUrl] = process.argv;
if (!rpcUrl) {
    console.error('usage: wait-for-finality.mjs <rpc-url>');
    process.exit(1);
}

const TIMEOUT_MS = 10 * 60 * 1000;

async function rpc(method, params) {
    const res = await fetch(rpcUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
    });
    const body = await res.json();
    if (body.error) throw new Error(`${method}: ${body.error.message}`);
    return body.result;
}

const target = Number(await rpc('eth_blockNumber', []));
const deadline = Date.now() + TIMEOUT_MS;
for (;;) {
    const finalized = await rpc('eth_getBlockByNumber', ['finalized', false]);
    const reached = finalized === null ? 0 : Number(finalized.number);
    if (reached >= target) {
        console.log(`L1 finalized block ${reached} reached head ${target}`);
        break;
    }
    if (Date.now() > deadline) {
        console.error(`L1 finalized block ${reached} did not reach ${target} in time`);
        process.exit(1);
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
}
