/** CLI arguments and environment. */
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { MCP_PORT, TOKEN_RE } from './protocol.gen.ts';
import { savedOrEnv } from './token.ts';

export const EXTENSION_ID_RE = /^[a-p]{32}$/;

export interface CliConfig {
  /** The saved token (pixmeter-mcp pair), then PIXMETER_MCP_TOKEN; read again at each connection. */
  token: () => readonly string[];
  extensionId: string;
  port: number;
  /** Shown next to the agent in Pixmeter: --name, PIXMETER_SESSION_NAME, or the project folder. */
  label: string;
}

const argValue = (argv: string[], name: string): string | undefined => {
  const i = argv.indexOf(name);
  if (i >= 0) return argv[i + 1];
  const eq = argv.find((a) => a.startsWith(`${name}=`));
  return eq?.slice(name.length + 1);
};

/** --port, or the default; throws a message for the user. */
export function parsePort(argv: string[]): number {
  const raw = argValue(argv, '--port');
  const port = raw === undefined ? MCP_PORT : Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('--port must be 1-65535.');
  return port;
}

/** Parse argv + env; throws a message for the user. */
export function parseConfig(
  argv: string[],
  env: NodeJS.ProcessEnv,
  cwd: string = process.cwd(),
): CliConfig {
  const arg = (name: string) => argValue(argv, name);
  const extensionId = arg('--extension-id') ?? '';
  if (!EXTENSION_ID_RE.test(extensionId))
    throw new Error('--extension-id <32 letters a-p> is required (copy it from Pixmeter).');
  // PIXELLENS_MCP_TOKEN: the name before the rename to Pixmeter, still read for old configs
  const envToken = env.PIXMETER_MCP_TOKEN ?? env.PIXELLENS_MCP_TOKEN;
  if (envToken && !TOKEN_RE.test(envToken))
    throw new Error(
      'PIXMETER_MCP_TOKEN does not hold a Pixmeter token. Remove it and run the pair command Pixmeter shows.',
    );
  const token = savedOrEnv(envToken);
  const port = parsePort(argv);
  const label = (arg('--name') ?? env.PIXMETER_SESSION_NAME ?? basename(cwd)).trim().slice(0, 80);
  return { token, extensionId, port, label };
}

export const VERSION: string = (
  JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
    version: string;
  }
).version;
