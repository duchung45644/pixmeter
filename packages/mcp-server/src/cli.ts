#!/usr/bin/env node
/**
 * pixmeter-mcp --extension-id <id> [--port 47347]   (token in env PIXMETER_MCP_TOKEN)
 * stdio MCP server for the agent. The first copy also holds the WebSocket to the Pixmeter extension
 * (127.0.0.1) and serves every other copy: any number of agent sessions share one browser.
 */
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { parseConfig, VERSION, type CliConfig } from './config.ts';
import { Link } from './link.ts';
import { createMcpServer } from './mcp.ts';

async function main(): Promise<void> {
  const log = (m: string) => process.stderr.write(`[pixmeter-mcp] ${m}\n`);
  let cfg: CliConfig;
  try {
    cfg = parseConfig(process.argv.slice(2), process.env);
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
