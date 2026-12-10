// Gives each instance a signing key and registers the other as an allowlisted peer. Both live in
// interop-api's own database, so a fresh stack starts with neither and every peer call fails.
// Idempotent. Usage: pnpm --filter @repo/interop-setup setup:peers   (FORCE_ROTATE=1 to replace an active key)
import { siweLogin } from './lib/siwe';

interface Side {
    label: string;
    // Must equal this instance's INTEROP_ISSUER_URL (the `iss` it signs, the `aud` it requires) and be
    // reachable from inside a peer's container.
    issuerUrl: string;
    // How this script reaches the instance, from the host.
    apiUrl: string;
    siweDomain: string;
    chainId: number;
    privateKey: string;
}

const ADMIN_KEY = process.env.ADMIN_PRIVATE_KEY ?? '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';

const A: Side = {
    label: 'instance A (6565)',
    issuerUrl: process.env.A_ISSUER_URL ?? 'http://host.docker.internal:8000',
    apiUrl: process.env.A_API_URL ?? 'http://localhost:8000/api',
    siweDomain: process.env.A_SIWE_DOMAIN ?? 'localhost:3000',
    chainId: 6565,
    privateKey: ADMIN_KEY
};

const B: Side = {
    label: 'instance B (6566)',
    issuerUrl: process.env.B_ISSUER_URL ?? 'http://host.docker.internal:8300',
    apiUrl: process.env.B_API_URL ?? 'http://localhost:8300/api',
    siweDomain: process.env.B_SIWE_DOMAIN ?? 'localhost:3300',
    chainId: 6566,
    privateKey: ADMIN_KEY
};

interface SigningKeyStatus {
    enabled: boolean;
    activeKey: { kid: string; alg: string; createdAt: string } | null;
    retiredKids: string[];
}

interface Peer {
    id: string;
    name: string;
    baseUrl: string;
    jwksUri: string;
    chainId: string;
    allowlisted: boolean;
}

// The JWK Set is served at the origin root, outside `/api`.
function hostOrigin(side: Side): string {
    return side.apiUrl.replace(/\/api\/?$/, '');
}

function jwksUriFor(side: Side): string {
    return `${side.issuerUrl}/.well-known/interop-jwks.json`;
}

async function call<T>(side: Side, bearer: string, method: string, path: string, body?: unknown): Promise<T> {
    const res = await fetch(`${side.apiUrl}${path}`, {
        method,
        headers: {
            authorization: `Bearer ${bearer}`,
            ...(body === undefined ? {} : { 'content-type': 'application/json' })
        },
        body: body === undefined ? undefined : JSON.stringify(body)
    });
    if (!res.ok) {
        throw new Error(`[${side.label}] ${method} ${path} -> ${res.status} ${(await res.text()).slice(0, 300)}`);
    }
    return (await res.json()) as T;
}

async function ensureSigningKey(side: Side, bearer: string): Promise<string> {
    const status = await call<SigningKeyStatus>(side, bearer, 'GET', '/admin/interop/signing-key');

    if (status.enabled && status.activeKey && process.env.FORCE_ROTATE !== '1') {
        console.log(`  signing key already active (kid ${status.activeKey.kid.slice(0, 12)}…) — leaving it`);
        return status.activeKey.kid;
    }

    // Rotating retires the previous key rather than deleting it: it stays in the published JWK Set so
    // tokens already in flight still verify.
    const rotated = await call<SigningKeyStatus>(side, bearer, 'POST', '/admin/interop/signing-key/rotate');
    if (!rotated.activeKey) throw new Error(`[${side.label}] rotate returned no active key`);
    console.log(`  signing key rotated (kid ${rotated.activeKey.kid.slice(0, 12)}…)`);
    return rotated.activeKey.kid;
}

async function ensurePeer(side: Side, bearer: string, peer: Side): Promise<void> {
    const desired = {
        name: peer.label,
        baseUrl: peer.issuerUrl,
        jwksUri: jwksUriFor(peer),
        chainId: String(peer.chainId),
        allowlisted: true
    };

    const existing = await call<Peer[]>(side, bearer, 'GET', '/admin/interop/peers');
    const match = existing.find((p) => p.baseUrl === desired.baseUrl);

    if (match) {
        await call<Peer>(side, bearer, 'PUT', `/admin/interop/peers/${match.id}`, desired);
        console.log(`  peer updated -> ${desired.baseUrl} (chain ${desired.chainId})`);
        return;
    }
    await call<Peer>(side, bearer, 'POST', '/admin/interop/peers', desired);
    console.log(`  peer registered -> ${desired.baseUrl} (chain ${desired.chainId})`);
}

// The JWK Set is the one artefact a peer fetches from the public origin, so a miss here fails peer
// JWT verification even though both sides look configured.
async function verifyJwks(side: Side, expectedKid: string): Promise<void> {
    const url = `${hostOrigin(side)}/.well-known/interop-jwks.json`;
    const res = await fetch(url);
    if (!res.ok) {
        throw new Error(`[${side.label}] JWKS not reachable at ${url} -> ${res.status}`);
    }
    const jwks = (await res.json()) as { keys?: { kid?: string }[] };
    const kids = (jwks.keys ?? []).map((k) => k.kid);
    if (!kids.includes(expectedKid)) {
        throw new Error(`[${side.label}] JWKS at ${url} does not publish the active kid ${expectedKid}`);
    }
    console.log(`  JWKS reachable, publishes ${kids.length} key(s) including the active one`);
}

async function main() {
    const sides: [Side, Side] = [A, B];
    const kids = new Map<Side, string>();

    for (const side of sides) {
        console.log(`\n=== ${side.label} ===`);
        const bearer = await siweLogin(side);
        kids.set(side, await ensureSigningKey(side, bearer));
    }

    // Peers are registered only after BOTH keys exist: a peer row is useless until the instance it
    // points at can actually publish keys to verify.
    for (const [side, peer] of [
        [A, B],
        [B, A]
    ] as [Side, Side][]) {
        console.log(`\n=== ${side.label} -> registering ${peer.label} ===`);
        const bearer = await siweLogin(side);
        await ensurePeer(side, bearer, peer);
    }

    console.log('\n=== verifying published JWK Sets ===');
    for (const side of sides) {
        console.log(`${side.label}:`);
        await verifyJwks(side, kids.get(side)!);
    }

    console.log('\nBoth instances have an active signing key and trust each other. Interop is ready.');
}

main().catch((err) => {
    console.error('Error:', err instanceof Error ? err.message : err);
    process.exit(1);
});
