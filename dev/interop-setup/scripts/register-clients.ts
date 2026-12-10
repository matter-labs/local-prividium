// Registers the demo frontend as an OAuth application on each instance and writes its client id
// into `.env.a` / `.env.b`. Matches by `origin`, the value CORS is enforced against, and updates a
// match in place: a rotated client id would invalidate the env files and every stored session.
// Usage: pnpm --filter @repo/interop-setup register:clients        (ENV_DIR overrides the target directory)

import { setEnvVar } from './lib/env-file';
import { siweLogin } from './lib/siwe';

interface Side {
    label: string;
    apiUrl: string;
    siweDomain: string;
    appOrigin: string;
    envFile: string;
    privateKey: string;
}

const ADMIN_KEY = process.env.ADMIN_PRIVATE_KEY ?? '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';

const A: Side = {
    label: 'instance A (6565)',
    apiUrl: process.env.A_API_URL ?? 'http://localhost:8000/api',
    siweDomain: process.env.A_SIWE_DOMAIN ?? 'localhost:3000',
    appOrigin: process.env.A_APP_ORIGIN ?? 'http://localhost:4004',
    envFile: '.env.a',
    privateKey: ADMIN_KEY
};

const B: Side = {
    label: 'instance B (6566)',
    apiUrl: process.env.B_API_URL ?? 'http://localhost:8300/api',
    siweDomain: process.env.B_SIWE_DOMAIN ?? 'localhost:3300',
    appOrigin: process.env.B_APP_ORIGIN ?? 'http://localhost:4005',
    envFile: '.env.b',
    privateKey: ADMIN_KEY
};

const APP_NAME = process.env.APP_NAME ?? 'Interop demo';

interface Application {
    id: string;
    name: string;
    oauthClientId: string;
    oauthRedirectUris: string[];
    origin: string | null;
    isPublic: boolean;
    description: string | null;
    imageUrl: string | null;
}

interface Paginated<T> {
    items: T[];
    pagination: { totalItems: number };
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

async function ensureApplication(side: Side, bearer: string): Promise<string> {
    // The SDK opens `${origin}/auth-callback.html`, and authorize rejects a redirect that does not
    // match the allow-list exactly, trailing slash included.
    const desired = {
        name: APP_NAME,
        origin: side.appOrigin,
        oauthRedirectUris: [`${side.appOrigin}/auth-callback.html`],
        isPublic: true,
        description: 'Atomic interop demo frontend'
    };

    const existing = await call<Paginated<Application>>(side, bearer, 'GET', '/applications?limit=1000');
    const match = existing.items.find((app) => app.origin === side.appOrigin);

    if (match) {
        const current = {
            name: match.name,
            origin: match.origin,
            oauthRedirectUris: match.oauthRedirectUris,
            isPublic: match.isPublic,
            description: match.description
        };
        if (JSON.stringify(current) === JSON.stringify(desired)) {
            console.log(`  application already registered -> ${side.appOrigin} (client ${match.oauthClientId})`);
            return match.oauthClientId;
        }
        // PUT replaces the whole application, so it carries the stored image too.
        await call<Application>(side, bearer, 'PUT', `/applications/${match.id}`, {
            ...desired,
            imageUrl: match.imageUrl
        });
        console.log(`  application updated -> ${side.appOrigin} (client ${match.oauthClientId})`);
        return match.oauthClientId;
    }
    const created = await call<Application>(side, bearer, 'POST', '/applications', desired);
    console.log(`  application registered -> ${side.appOrigin} (client ${created.oauthClientId})`);
    return created.oauthClientId;
}

async function main() {
    const ids = new Map<Side, string>();

    for (const side of [A, B]) {
        console.log(`\n=== ${side.label} ===`);
        const bearer = await siweLogin(side);
        ids.set(side, await ensureApplication(side, bearer));
    }

    console.log('\n=== writing env files ===');
    for (const side of [A, B]) {
        setEnvVar(side.envFile, 'VITE_CLIENT_ID', ids.get(side)!);
    }
}

main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
});
