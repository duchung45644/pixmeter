/**
 * The pairing token. `pixmeter-mcp pair <token>` saves it in one file that every server on this
 * machine reads at each connection, so a new token (Pixmeter reinstalled, another profile) needs
 * no agent config edit and no restart. PIXMETER_MCP_TOKEN in an agent config still works too.
 */
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { TOKEN_RE } from './protocol.gen.ts';

/** Tokens this process accepts right now, the saved one first. */
export type TokenSource = string | (() => readonly string[]);

export const tokenPath = (): string =>
  process.env.PIXMETER_TOKEN_FILE || join(homedir(), '.pixmeter', 'mcp-token');

export function readTokenFile(): string | null {
  try {
    const t = readFileSync(tokenPath(), 'utf8').trim();
    return TOKEN_RE.test(t) ? t : null;
  } catch {
    return null;
  }
}

/** Save the token for every server on this machine (only this user can read it). */
export function writeTokenFile(token: string): string {
  if (!TOKEN_RE.test(token))
    throw new Error('That is not a Pixmeter token: copy it again from Pixmeter.');
  const path = tokenPath();
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, `${token}\n`, { mode: 0o600 });
  try {
    chmodSync(path, 0o600);
  } catch {
    // Windows: the user profile already keeps it private
  }
  return path;
}

/** The saved token, then the one from the environment; read again at every call. */
export const savedOrEnv =
  (envToken: string | undefined): (() => readonly string[]) =>
  () => {
    const saved = readTokenFile();
    const env = envToken && TOKEN_RE.test(envToken) ? envToken : null;
    return [...new Set([saved, env].filter((t): t is string => !!t))];
  };

export const tokensOf = (s: TokenSource): readonly string[] => (typeof s === 'string' ? [s] : s());
