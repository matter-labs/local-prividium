import type { Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

export type SiweSide = { label: string; apiUrl: string; siweDomain: string; privateKey: string };

export const SHARED_SESSIONS_ENV = 'INTEROP_SETUP_SESSIONS';

const sessionKey = (side: SiweSide) => `${side.apiUrl} ${privateKeyToAccount(side.privateKey as Hex).address}`;

// `setup:all` signs in once and hands the sessions to every step: an instance allows a wallet only 10
// sign-in challenges per 5 minutes.
export function sharedSessions(sessions: { side: SiweSide; token: string }[]): string {
    return JSON.stringify(Object.fromEntries(sessions.map(({ side, token }) => [sessionKey(side), token])));
}

// Callers sign in with the admin key: `db:seed:wallet-auth` grants the admin API operations these
// scripts make to the admin role only, so Alice or Bob get 403. The admin is linked on both instances.
export async function siweLogin(side: SiweSide): Promise<string> {
    const shared: Record<string, string> = JSON.parse(process.env[SHARED_SESSIONS_ENV] ?? '{}');
    const token = shared[sessionKey(side)];
    if (token) return token;

    const account = privateKeyToAccount(side.privateKey as Hex);
    const challengeRes = await fetch(`${side.apiUrl}/siwe-messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ address: account.address, domain: side.siweDomain })
    });
    if (!challengeRes.ok) throw new Error(`[${side.label}] siwe challenge ${challengeRes.status}`);
    const challenge = (await challengeRes.json()) as { msg: string; nonceToken: string };
    const signature = await account.signMessage({ message: challenge.msg });
    const authRes = await fetch(`${side.apiUrl}/auth/login/crypto-native`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ message: challenge.msg, signature, nonceToken: challenge.nonceToken })
    });
    const auth = (await authRes.json()) as { token?: string };
    if (!auth.token) {
        throw new Error(
            `[${side.label}] login failed — is this wallet a seeded admin? ${JSON.stringify(auth).slice(0, 200)}`
        );
    }
    return auth.token;
}
