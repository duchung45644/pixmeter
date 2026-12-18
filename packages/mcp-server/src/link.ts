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
import { Hub, isTabless } from './hub.ts';
import { tokensOf, type TokenSource } from './token.ts';
import { endProcess, looksLikeHub, readLock, removeLock, writeLock } from './lock.ts';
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
  '(an older @pixmeter/mcp-server?). Run `npx @pixmeter/mcp-server stop` (or stop it yourself), then try again.';
export const HUB_TOKEN = (port: number) =>
  `A Pixmeter MCP hub is already running on port ${port} with a different token. ` +
  'Run the pair command Pixmeter shows (`npx -y @pixmeter/mcp-server pair <token>`), then restart this MCP server.';
export const HUB_BUSY = (port: number) =>
  `The Pixmeter MCP hub on port ${port} is busy or restarting and did not let this session join. ` +
  'Restart this MCP server in a few seconds; if it keeps happening, run `npx @pixmeter/mcp-server stop` first.';

/** Why joining the hub failed. */
export class JoinError extends Error {
  constructor(
    readonly kind: 'token' | 'forbidden' | 'timeout' | 'closed',
    message: string,
  ) {
    super(message);
  }
}

/** The agent-facing text for a join failure on `port`. */
const joinMessage = (e: JoinError | null, port: number) =>
  e?.kind === 'token' ? HUB_TOKEN(port) : e?.kind === 'forbidden' ? NO_HUB(port) : HUB_BUSY(port);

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
  /** The hub's version (hubs before 3.3 do not say). */
  readonly hubVersion: string | undefined;

  private constructor(
    ws: WebSocket,
    ext: ExtensionInfo | null,
    hubVersion: string | undefined,
    onClose: () => void,
  ) {
    this.#ws = ws;
    this.#ext = ext;
    this.hubVersion = hubVersion;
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
    token: TokenSource,
    client: AgentInfo | null,
    claims: readonly number[],
    onClose: () => void,
    timeoutMs = 3000,
  ): Promise<Remote> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://${MCP_HOST}:${port}${AGENT_PATH}`, {
        maxPayload: MAX_FRAME_BYTES + 4096,
      });
      const timer = setTimeout(
        () => fail(new JoinError('timeout', 'no answer from the hub')),
        timeoutMs,
      );
      let failed = false;
      const fail = (e: JoinError) => {
        clearTimeout(timer);
        if (failed) return;
        failed = true;
        ws.removeAllListeners('close');
        ws.on('error', () => {});
        ws.terminate();
        reject(e);
      };
      ws.once('unexpected-response', (_req, res) =>
        fail(new JoinError('forbidden', `the port answered HTTP ${res.statusCode ?? '?'}`)),
      );
      ws.once('error', (e) => fail(new JoinError('closed', e.message)));
      ws.once('close', () => fail(new JoinError('closed', 'the hub closed the connection')));
      ws.once('open', () =>
        ws.send(
          JSON.stringify({
            type: 'hello',
            token: tokensOf(token)[0] ?? '',
            client,
            claims: [...claims],
          } satisfies AgentFrame),
        ),
      );
      ws.on('message', function first(d) {
        let f: HubFrame;
        try {
          f = JSON.parse(d.toString()) as HubFrame;
        } catch {
          return;
        }
        if (f.type === 'reject')
          return fail(
            new JoinError(
              /token/.test(f.reason) ? 'token' : 'forbidden',
              `the hub refused this session (${f.reason})`,
            ),
          );
        if (f.type !== 'welcome') return;
        clearTimeout(timer);
        ws.off('message', first);
        ws.removeAllListeners('error');
        ws.removeAllListeners('close');
        resolve(new Remote(ws, f.ext, f.version, onClose));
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

  /** Ask the hub to give up the port; it closes this connection when it does. */
  askToStop(token: TokenSource): void {
    this.#send({ type: 'stop', token: tokensOf(token)[0] ?? '' });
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
  /** First wait between attempts to take over or rejoin after the hub went away (doubles to 5s). */
  retryMs?: number;
  /** How long a call waits for a handover to finish before it fails. */
  handoverWaitMs?: number;
  /** Attempts at startup before giving up. */
  startAttempts?: number;
}

/** A hub that still serves other sessions waits this long after the last one leaves. */
const IDLE_GRACE_MS = 2000;
const MAX_RETRY_MS = 5000;
/** A hub that misses this many joins in a row (3s each) counts as hung and is ended. */
const HUNG_AFTER = 2;
/** At most this many times does a session ask an older hub to step down. */
const MAX_REPLACE = 3;

/** A Caller that stays valid while the process moves between being a remote session and the hub. */
export class Link implements Caller {
  readonly #o: LinkOptions;
  #inner: (Caller & { end?(): void; close?(): void }) | null = null;
  #bridge: Bridge | null = null;
  #client: AgentInfo | null = null;
  #closed = false;
  #role: 'hub' | 'remote' | null = null;
  #retry: ReturnType<typeof setTimeout> | undefined;
  #hub: Hub | null = null;
  /** Tabs this session owns, sent to a new hub after a handover. */
  readonly #claims = new Set<number>();
  #lastError: JoinError | null = null;
  #failedAttempts = 0;
  /** Joins in a row that got no answer from a hub that holds the port. */
  #timeouts = 0;
  #replaceAsked = 0;
  /** This session asked the hub to step down, so it takes the port at once when it is free. */
  #replacing = false;
  /** Set while a handover runs; resolves when this link has a hub again (or is closed). */
  #ready: { promise: Promise<void>; resolve(): void } | null = null;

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

  /** Tabs this session owns (tests). */
  get claims(): number[] {
    return [...this.#claims];
  }

  async call(command: McpType, payload: unknown): Promise<CallOutcome> {
    if (!this.#inner && this.#ready && !this.#closed) {
      const ready = this.#ready.promise;
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        ready,
        new Promise<void>((r) => (timer = setTimeout(r, this.#o.handoverWaitMs ?? 5000))),
      ]);
      clearTimeout(timer);
    }
    const inner = this.#inner;
    if (!inner) {
      if (this.#closed) return { ok: false, error: NOT_CONNECTED };
      const e = this.#lastError;
      const port = this.#o.port ?? 0;
      return {
        ok: false,
        error: e && (e.kind === 'token' || e.kind === 'forbidden') ? joinMessage(e, port) : LOST,
      };
    }
    const r = await inner.call(command, payload);
    this.#track(command, payload, r);
    return r;
  }

  /** Remember which tabs this session owns, so a new hub can be told after a handover. */
  #track(command: McpType, payload: unknown, r: CallOutcome): void {
    const tabId = (payload as { tabId?: unknown } | null)?.tabId;
    if (r.ok) {
      if (command === 'open_tab') {
        const id = (r.data as { tabId?: unknown } | null)?.tabId;
        if (typeof id === 'number') this.#claims.add(id);
      } else if (typeof tabId === 'number' && !isTabless(command)) this.#claims.add(tabId);
    } else if (typeof tabId === 'number' && /^No tab with id/.test(r.error)) {
      this.#claims.delete(tabId);
    }
  }

  setClient(client: AgentInfo | null): void {
    this.#client = client;
    this.#inner?.setClient(client);
  }

  /** Become the hub, or join the one that is running. Rejects when neither works. */
  async start(): Promise<'hub' | 'remote'> {
    const tries = this.#o.startAttempts ?? 5;
    for (let i = 0; !this.#closed; i++) {
      const role = await this.#attempt();
      if (role) return role;
      // a refused token or a foreign server on the port will not change by waiting
      if (this.#lastError?.kind === 'token' || i + 1 >= tries || this.#closed) break;
      await new Promise((r) => setTimeout(r, 200 * 2 ** i + Math.floor(Math.random() * 200)));
    }
    throw new Error(joinMessage(this.#lastError, this.#o.port ?? 0));
  }

  /**
   * End this session. A hub that other sessions still use keeps serving them for up to `lingerMs`
   * (forever by default when given Infinity) and closes once the last one has been gone for a
   * moment, so they do not lose the browser when the first agent exits.
   */
  async close(opts: { lingerMs?: number } = {}): Promise<void> {
    this.#closed = true;
    clearTimeout(this.#retry);
    this.#ready?.resolve();
    const inner = this.#inner;
    this.#inner = null;
    inner?.end?.();
    inner?.close?.();
    const hub = this.#hub;
    const linger = opts.lingerMs ?? 0;
    if (hub && linger > 0 && hub.sessionCount > 0) {
      this.#o.log?.(`still serving ${hub.sessionCount} other agent session(s)`);
      await idle(hub, linger);
    }
    if (this.#bridge) removeLock(this.#bridge.port);
    await this.#bridge?.close();
    this.#bridge = null;
    this.#hub = null;
  }

  async #attempt(expectExtension = false): Promise<'hub' | 'remote' | null> {
    const hub = await this.#tryHub(expectExtension);
    if (hub) return this.#done('hub');
    try {
      const remote = await Remote.join(
        this.#o.port ?? 0,
        this.#o.token,
        this.#client,
        [...this.#claims],
        () => this.#lost(),
      );
      if (this.#closed) {
        remote.close();
        return null;
      }
      this.#inner = remote;
      this.#role = 'remote';
      this.#o.log?.('joined the running Pixmeter hub');
      this.#timeouts = 0;
      if (isNewer(this.#o.serverVersion, remote.hubVersion) && this.#replaceAsked < MAX_REPLACE) {
        // an older hub may not know the newer commands: take its place, its sessions follow
        this.#replaceAsked++;
        this.#replacing = true;
        this.#o.log?.(
          `the hub runs ${remote.hubVersion}; asking it to hand over to ${this.#o.serverVersion}`,
        );
        remote.askToStop(this.#o.token);
      }
      return this.#done('remote');
    } catch (e) {
      this.#lastError =
        e instanceof JoinError ? e : new JoinError('closed', String((e as Error)?.message ?? e));
      this.#failedAttempts++;
      this.#o.log?.(`could not join the hub: ${this.#lastError.message}`);
      if (this.#lastError.kind === 'timeout' && ++this.#timeouts >= HUNG_AFTER) {
        this.#timeouts = 0;
        await this.#endHungHub();
      }
      return null;
    }
  }

  /** The port is held but nothing answers: end the process the lock file names, so a hub can start. */
  async #endHungHub(): Promise<void> {
    const lock = readLock(this.#o.port ?? 0);
    if (!lock || lock.pid === process.pid || !looksLikeHub(lock.pid)) {
      this.#o.log?.('the hub does not answer and no lock file names it; run `pixmeter-mcp stop`');
      return;
    }
    this.#o.log?.(`the hub (pid ${lock.pid}) does not answer; ending it`);
    await endProcess(lock.pid);
  }

  /** A session asked this hub to give up the port: free it and rejoin whoever takes it. */
  async #stepDown(): Promise<void> {
    const bridge = this.#bridge;
    if (this.#role !== 'hub' || !bridge || this.#closed) return;
    this.#o.log?.('another session asked for the port; handing the hub over');
    const hadExt = !!bridge.connected;
    this.#inner?.end?.();
    this.#inner = null;
    this.#role = null;
    this.#bridge = null;
    this.#hub = null;
    removeLock(bridge.port);
    await bridge.close();
    // the one that asked goes first; this process joins it as a session
    this.#lost(hadExt, 1000);
  }

  #done(role: 'hub' | 'remote'): 'hub' | 'remote' {
    this.#lastError = null;
    this.#failedAttempts = 0;
    const ready = this.#ready;
    this.#ready = null;
    ready?.resolve();
    return role;
  }

  async #tryHub(expectExtension: boolean): Promise<boolean> {
    // eslint-disable-next-line prefer-const
    let hub: Hub;
    const bridge = new Bridge({
      ...this.#o,
      expectExtension,
      onChange: () => hub.notifyExtension(),
    });
    hub = new Hub(bridge, {
      version: this.#o.serverVersion,
      onStop: () => void this.#stepDown(),
    });
    bridge.setAgentHandler((ws) => hub.serve(ws, this.#o.token));
    try {
      await bridge.listen();
    } catch (e) {
      await bridge.close().catch(() => {});
      if (/already in use/.test((e as Error).message)) return false;
      throw e;
    }
    if (this.#closed) {
      await bridge.close();
      return false;
    }
    this.#bridge = bridge;
    this.#hub = hub;
    writeLock(bridge.port, this.#o.serverVersion);
    const session = hub.session(randomUUID(), this.#client, [...this.#claims]);
    this.#inner = session;
    this.#role = 'hub';
    this.#o.log?.(`waiting for Pixmeter on ws://${MCP_HOST}:${bridge.port}/pixmeter`);
    return true;
  }

  /** The hub went away: take over or rejoin, trying until it works or this link is closed. */
  #lost(
    // the old hub held the extension: the new one waits a moment for it to reconnect
    hadExt = !!this.#inner?.connected,
    firstMs = this.#replacing ? 0 : 100 + Math.floor(Math.random() * 300),
  ): void {
    if (this.#closed) return;
    this.#replacing = false;
    this.#inner = null;
    this.#role = null;
    if (!this.#ready) {
      let resolve!: () => void;
      const promise = new Promise<void>((r) => (resolve = r));
      this.#ready = { promise, resolve };
    }
    const base = this.#o.retryMs ?? 500;
    const again = async () => {
      if (this.#closed) return;
      try {
        if (await this.#attempt(hadExt)) return;
      } catch (e) {
        this.#failedAttempts++;
        this.#o.log?.(`hub takeover failed: ${(e as Error).message}`);
      }
      if (this.#closed) return;
      const delay = Math.min(MAX_RETRY_MS, base * 2 ** Math.max(0, this.#failedAttempts - 1));
      this.#retry = setTimeout(() => void again(), delay);
    };
    this.#retry = setTimeout(() => void again(), firstMs);
  }
}

/** Whether version `a` is newer than `b` (x.y.z); false when either is not a version. */
export function isNewer(a: string, b: string | undefined): boolean {
  const parse = (v: string | undefined) =>
    /^(\d+)\.(\d+)\.(\d+)/
      .exec(v ?? '')
      ?.slice(1)
      .map(Number);
  const x = parse(a);
  const y = parse(b);
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! > y[i]!;
  return false;
}

/** Resolve once the hub has had no sessions for {@link IDLE_GRACE_MS}, or after `maxMs`. */
function idle(hub: Hub, maxMs: number): Promise<void> {
  return new Promise((resolve) => {
    let grace: ReturnType<typeof setTimeout> | undefined;
    const limit = Number.isFinite(maxMs) ? setTimeout(finish, maxMs) : undefined;
    const check = () => {
      clearTimeout(grace);
      if (hub.sessionCount === 0) grace = setTimeout(finish, IDLE_GRACE_MS);
    };
    const stop = hub.onSessionsChange(check);
    function finish() {
      clearTimeout(grace);
      clearTimeout(limit);
      stop();
      resolve();
    }
    check();
  });
}
