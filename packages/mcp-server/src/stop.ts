/**
 * pixmeter-mcp stop [--port 47347] [--force]
 * Free the port when the hub is stuck or old. With PIXMETER_MCP_TOKEN set (and no --force), the hub
 * is asked to hand over: agent sessions keep running and one of them becomes the new hub. Otherwise
 * the hub process is ended (the agent that started it loses Pixmeter until it restarts the server).
 */
import { connect } from 'node:net';
import { WebSocket } from 'ws';
import { AGENT_PATH } from './bridge.ts';
import type { AgentFrame, HubFrame } from './hub.ts';
import { alive, endProcess, portOwner, readLock } from './lock.ts';
import { MCP_HOST, TOKEN_RE } from './protocol.gen.ts';

const listening = (port: number) =>
  new Promise<boolean>((resolve) => {
    const s = connect(port, MCP_HOST);
    s.once('connect', () => {
      s.destroy();
      resolve(true);
    });
    s.once('error', () => resolve(false));
  });

/** Ask the hub to step down; true once it said it will. */
function askHub(port: number, token: string, ms = 3000): Promise<boolean> {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://${MCP_HOST}:${port}${AGENT_PATH}`);
    const done = (ok: boolean) => {
      clearTimeout(timer);
      ws.removeAllListeners();
      ws.on('error', () => {});
      ws.terminate();
      resolve(ok);
    };
    const timer = setTimeout(() => done(false), ms);
    ws.once('open', () => ws.send(JSON.stringify({ type: 'stop', token } satisfies AgentFrame)));
    ws.on('message', (d) => {
      try {
        const f = JSON.parse(d.toString()) as HubFrame;
        if (f.type === 'stopping') done(true);
        else if (f.type === 'reject') done(false);
      } catch {
        // not a hub frame
      }
    });
    ws.once('error', () => done(false));
    ws.once('close', () => done(false));
  });
}

export async function stopHub(
  port: number,
  token: string | undefined,
  force: boolean,
  log: (m: string) => void,
): Promise<number> {
  if (!(await listening(port))) {
    log(`No Pixmeter MCP hub is running on port ${port}.`);
    return 0;
  }
  if (!force && token && TOKEN_RE.test(token) && (await askHub(port, token))) {
    log('The hub handed over; open agent sessions pick a new one in a moment.');
    return 0;
  }
  const lock = readLock(port);
  const pid = lock && alive(lock.pid) ? lock.pid : portOwner(port);
  if (!pid) {
    log(`Port ${port} is in use, but the process holding it could not be found. Stop it yourself.`);
    return 1;
  }
  log(`Ending the process on port ${port} (pid ${pid})…`);
  if (!(await endProcess(pid))) {
    log(`Could not end pid ${pid}. Stop it yourself (it may belong to another user).`);
    return 1;
  }
  log('Done. Agents that used it reconnect when their Pixmeter MCP server restarts.');
  return 0;
}
