#!/usr/bin/env node
/**
 * pixmeter-mcp --extension-id <id> [--port 47347]   (token in env PIXMETER_MCP_TOKEN)
 * pixmeter-mcp stop [--port 47347] [--force]        (free the port from a stuck or old hub)
 * stdio MCP server for the agent. The first copy also holds the WebSocket to the Pixmeter extension
 * (127.0.0.1) and serves every other copy: any number of agent sessions share one browser.
 */
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { parseConfig, parsePort, VERSION, type CliConfig } from './config.ts';
import { Link } from './link.ts';
import { createMcpServer } from './mcp.ts';
import { stopHub } from './stop.ts';

async function main(): Promise<void> {
  const log = (m: string) => process.stderr.write(`[pixmeter-mcp] ${m}\n`);
  const argv = process.argv.slice(2);
  if (argv[0] === 'stop') {
    try {
      const token = process.env.PIXMETER_MCP_TOKEN ?? process.env.PIXELLENS_MCP_TOKEN;
      process.exit(await stopHub(parsePort(argv), token, argv.includes('--force'), log));
    } catch (e) {
      log((e as Error).message);
      process.exit(2);
    }
  }
  let cfg: CliConfig;
  try {
    cfg = parseConfig(argv, process.env);
  } catch (e) {
    log((e as Error).message);
    process.exit(2);
  }
  const link = new Link({ ...cfg, serverVersion: VERSION, log });
  try {
    await link.start();
  } catch (e) {
    log((e as Error).message);
    process.exit(1);
  }
  const server = createMcpServer(link, VERSION, cfg.label);
  let stopping = false;
  // a hub keeps serving the other agent sessions until they are gone (at most 10s on a signal)
  const stop = (lingerMs: number) => {
    if (stopping) return;
    stopping = true;
    void server.close().catch(() => {});
    void link.close({ lingerMs }).finally(() => process.exit(0));
  };
  server.onclose = () => stop(Infinity);
  process.on('SIGINT', () => stop(10_000));
  process.on('SIGTERM', () => stop(10_000));
  process.stdin.on('end', () => stop(Infinity)); // the agent went away
  await server.connect(new StdioServerTransport());
}

void main();
