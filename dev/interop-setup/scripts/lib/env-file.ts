import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// The demo app containers read `.env.a` / `.env.b` from this package's root; ENV_DIR points `vite dev` runs elsewhere.
const ENV_DIR = process.env.ENV_DIR ?? join(dirname(fileURLToPath(import.meta.url)), '../..');

export const TOKENS_FILE = '.env.tokens';

export function readEnvFile(file: string): Record<string, string> {
    const path = join(ENV_DIR, file);
    if (!existsSync(path)) return {};
    const entries = readFileSync(path, 'utf8')
        .split('\n')
        .map((line) => line.match(/^([A-Z0-9_]+)=(.*)$/))
        .filter((match) => match !== null)
        .map((match) => [match[1], match[2]] as const);
    return Object.fromEntries(entries);
}

export function setEnvVar(file: string, key: string, value: string): void {
    const path = join(ENV_DIR, file);
    const line = `${key}=${value}`;
    const before = existsSync(path) ? readFileSync(path, 'utf8') : '';
    const existing = new RegExp(`^${key}=.*$`, 'm');
    const after = existing.test(before)
        ? before.replace(existing, line)
        : `${before}${before === '' || before.endsWith('\n') ? '' : '\n'}${line}\n`;
    writeFileSync(path, after);
    console.log(`  ${path}: ${key} set`);
}

export function tokenAddress(name: 'TOKEN_A' | 'TOKEN_B'): string {
    const value = readEnvFile(TOKENS_FILE)[name] || process.env[name];
    if (!value) throw new Error(`${name} is not set and ${TOKENS_FILE} has none — run setup:chain first`);
    return value;
}
