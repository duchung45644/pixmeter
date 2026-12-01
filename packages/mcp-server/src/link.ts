/**
 * How one agent process reaches the extension. The first process to start becomes the hub: it
 * listens on the port, holds the extension connection and serves the others. Any later process
 * finds the port taken and joins the hub as a remote session. When the hub process exits, one of
 * the remaining sessions takes over, so a session never has to be restarted.
 */
import { randomUUID } from 'node:crypto';
import { WebSocket } from 'ws';
import {
  AGENT_PATH,
  Bridge,
  NOT_CONNECTED,
  type BridgeOptions,
  type ExtensionInfo,
} from './bridge.ts';
import type { Caller } from './caller.ts';
import type { AgentFrame, HubFrame } from './hub.ts';
import { Hub } from './hub.ts';
import {
  CALL_TIMEOUT_MS,
  MAX_FRAME_BYTES,
  MCP_HOST,
  SLOW_TIMEOUT_MS,
  SLOW_TYPES,
  type AgentInfo,
  type CallOutcome,
  type McpType,
} from './protocol.gen.ts';

const LOST = 'The link to the Pixmeter hub was lost; it is reconnecting. Try the command again.';
export const NO_HUB = (port: number) =>
  `Port ${port} on ${MCP_HOST} is held by something that is not a Pixmeter MCP hub this version can join ` +
  '(an older @pixmeter/mcp-server?). Stop it or update it, then try again.';

interface Pending {
  resolve(o: CallOutcome): void;
  timer: ReturnType<typeof setTimeout>;
}

/** A session in another process, talking to the hub over /agent. */
class Remote implements Caller {
  readonly #ws: WebSocket;
  readonly #pending = new Map<number, Pending>();
  #next = 1;
  #ext: ExtensionInfo | null;

  private constructor(ws: WebSocket, ext: ExtensionInfo | null, onClose: () => void) {
    this.#ws = ws;
    this.#ext = ext;
    ws.on('message', (d) => this.#message(d.toString()));
    ws.on('close', () => {
      this.#failAll(LOST);
      onClose();
    });
    ws.on('error', () => ws.terminate());
  }

  /** Join the hub; rejects when there is no compatible hub on the port. */
  static join(
    port: number,
    token: string,
    client: AgentInfo | null,
    onClose: () => void,
    timeoutMs = 3000,
  ): Promise<Remote> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://${MCP_HOST}:${port}${AGENT_PATH}`, {
        maxPayload: MAX_FRAME_BYTES + 4096,
      });
      const timer = setTimeout(() => fail(new Error('no answer from the hub')), timeoutMs);
      const fail = (e: Error) => {
        clearTimeout(timer);
        ws.terminate();
        reject(e);
      };
      ws.once('error', fail);
      ws.once('close', () => fail(new Error('the hub closed the connection')));
      ws.once('open', () =>
        ws.send(JSON.stringify({ type: 'hello', token, client } satisfies AgentFrame)),
      );
      ws.on('message', function first(d) {
        let f: HubFrame;
        try {
          f = JSON.parse(d.toString()) as HubFrame;
        } catch {
          return;
        }
        if (f.type === 'reject')
          return fail(new Error(`the hub refused this session (${f.reason})`));
        if (f.type !== 'welcome') return;
        clearTimeout(timer);
        ws.off('message', first);
        ws.removeAllListeners('error');
        ws.removeAllListeners('close');
        resolve(new Remote(ws, f.ext, onClose));
      });
    });
  }

  get connected(): ExtensionInfo | null {
    return this.#ext;
  }

  call(command: McpType, payload: unknown): Promise<CallOutcome> {
    if (this.#ws.readyState !== this.#ws.OPEN) return Promise.resolve({ ok: false, error: LOST });
    const id = this.#next++;
    // the hub and the extension time out first; this only covers a hub that went silent
    const ms = (SLOW_TYPES.includes(command) ? SLOW_TIMEOUT_MS : CALL_TIMEOUT_MS) + 15_000;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        resolve({ ok: false, error: `${command} got no answer from the hub in time.` });
      }, ms);
      this.#pending.set(id, { resolve, timer });
      this.#send({ type: 'call', id, command, payload });
    });
  }

  setClient(client: AgentInfo | null): void {
    this.#send({ type: 'client', client });
  }

  close(): void {
    this.#ws.removeAllListeners('close');
    this.#failAll(LOST);
    this.#ws.terminate();
  }

  #message(raw: string): void {
    let f: HubFrame;
    try {
      f = JSON.parse(raw) as HubFrame;
    } catch {
      return;
    }
    if (f.type === 'status') this.#ext = f.ext;
    else if (f.type === 'result') {
      const p = this.#pending.get(f.id);
      if (!p) return;
      this.#pending.delete(f.id);
      clearTimeout(p.timer);
      p.resolve(f.ok ? { ok: true, data: f.data } : { ok: false, error: f.error });
    }
  }

  #send(f: AgentFrame): void {
    if (this.#ws.readyState === this.#ws.OPEN) this.#ws.send(JSON.stringify(f));
  }

  #failAll(error: string): void {
    for (const [id, p] of this.#pending) {
      clearTimeout(p.timer);
      p.resolve({ ok: false, error });
      this.#pending.delete(id);
    }
  }
}

export interface LinkOptions extends Omit<BridgeOptions, 'onChange'> {
  token: string;
  /** Wait between attempts to take over or rejoin after the hub went away. */
  retryMs?: number;
}

/** A Caller that stays valid while the process moves between being a remote session and the hub. */
export class Link implements Caller {
  readonly #o: LinkOptions;
  #inner: (Caller & { end?(): void; close?(): void }) | null = null;
  #bridge: Bridge | null = null;
  #client: AgentInfo | null = null;
  #closed = false;
  #role: 'hub' | 'remote' | null = null;
  #retry: ReturnType<typeof setTimeout> | undefined;

  constructor(opts: LinkOptions) {
    this.#o = opts;
  }

  get role(): 'hub' | 'remote' | null {
    return this.#role;
  }

  get port(): number {
    return this.#bridge?.port ?? this.#o.port ?? 0;
  }

  get connected(): ExtensionInfo | null {
    return this.#inner?.connected ?? null;
  }

  call(command: McpType, payload: unknown): Promise<CallOutcome> {
    return this.#inner
      ? this.#inner.call(command, payload)
      : Promise.resolve({ ok: false, error: this.#closed ? NOT_CONNECTED : LOST });
  }

  setClient(client: AgentInfo | null): void {
    this.#client = client;
    this.#inner?.setClient(client);
  }

  /** Become the hub, or join the one that is running. Rejects when neither works. */
  async start(): Promise<'hub' | 'remote'> {
    const role = await this.#attempt();
    if (!role) throw new Error(NO_HUB(this.#o.port ?? 0));
    return role;
  }

  async close(): Promise<void> {
    this.#closed = true;
    clearTimeout(this.#retry);
    const inner = this.#inner;
    this.#inner = null;
    inner?.end?.();
    inner?.close?.();
    await this.#bridge?.close();
    this.#bridge = null;
  }

  async #attempt(): Promise<'hub' | 'remote' | null> {
    const hub = await this.#tryHub();
    if (hub) return 'hub';
    try {
      const remote = await Remote.join(this.#o.port ?? 0, this.#o.token, this.#client, () =>
        this.#lost(),
      );
      if (this.#closed) {
        remote.close();
        return null;
      }
      this.#inner = remote;
      this.#role = 'remote';
      this.#o.log?.('joined the running Pixmeter hub');
      return 'remote';
    } catch (e) {
      this.#o.log?.(`could not join the hub: ${(e as Error).message}`);
      return null;
    }
  }

  async #tryHub(): Promise<boolean> {
    // eslint-disable-next-line prefer-const
    let hub: Hub;
    const bridge = new Bridge({ ...this.#o, onChange: () => hub.notifyExtension() });
    hub = new Hub(bridge);
    bridge.setAgentHandler((ws) => hub.serve(ws, this.#o.token));
    try {
      await bridge.listen();
    } catch (e) {
      if (/already in use/.test((e as Error).message)) return false;
      throw e;
    }
    this.#bridge = bridge;
    const session = hub.session(randomUUID(), this.#client);
    this.#inner = session;
    this.#role = 'hub';
    this.#o.log?.(`waiting for Pixmeter on ws://${MCP_HOST}:${bridge.port}/pixmeter`);
    return true;
  }

  /** The hub went away: take over or rejoin, trying until it works or this link is closed. */
  #lost(): void {
    if (this.#closed) return;
    this.#inner = null;
    this.#role = null;
    const again = async () => {
      if (this.#closed) return;
      if (await this.#attempt()) return;
      this.#retry = setTimeout(() => void again(), this.#o.retryMs ?? 500);
    };
    this.#retry = setTimeout(() => void again(), 100 + Math.floor(Math.random() * 300));
  }
}
