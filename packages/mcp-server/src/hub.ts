/**
 * The hub: the one process that holds the extension connection and serves every agent session on
 * this machine. Sessions in other processes reach it on ws://127.0.0.1:<port>/agent (link.ts).
 *
 * A tab belongs to the first session that uses it. Another session that touches it gets a plain
 * error telling it to open a tab of its own (open_tab); the owner is released when its session ends.
 * A session that rejoins after a handover sends the tabs it owned (`claims`), so ownership survives
 * the hub process changing; the first session to claim a tab keeps it.
 */
import { randomUUID } from 'node:crypto';
import type { WebSocket } from 'ws';
import { Bridge, tokenAccepted, type ExtensionInfo } from './bridge.ts';
import type { Caller } from './caller.ts';
import {
  HANDSHAKE_TIMEOUT_MS,
  MAX_CLIENTS,
  TABLESS_TYPES,
  isMcpType,
  validateCall,
  type AgentInfo,
  type CallOutcome,
  type McpType,
} from './protocol.gen.ts';
import type { TokenSource } from './token.ts';

/** Frames between a session process and the hub (not the extension protocol). */
export type AgentFrame =
  | { type: 'hello'; token: string; client: AgentInfo | null; claims?: number[] }
  /** Ask the hub to give up the port (a newer version, or `pixmeter-mcp stop`); allowed before hello. */
  | { type: 'stop'; token: string }
  | { type: 'call'; id: number; command: string; payload: unknown }
  | { type: 'client'; client: AgentInfo | null };
export type HubFrame =
  | { type: 'welcome'; ext: ExtensionInfo | null; version?: string }
  | { type: 'status'; ext: ExtensionInfo | null }
  | { type: 'reject'; reason: string }
  /** Answer to stop: the hub gives up the port right after. */
  | { type: 'stopping' }
  | ({ type: 'result'; id: number } & CallOutcome);

export const tabInUse = (tabId: number) =>
  `Tab ${tabId} is in use by another agent session. Use open_tab to open a page in a tab of your own, ` +
  'or pick a tab that list_tabs does not mark owner: "other".';

export const isTabless = (c: string) => (TABLESS_TYPES as readonly string[]).includes(c);

export interface HubOptions {
  /** Sent in welcome, so a newer session can ask an older hub to step down. */
  version?: string;
  /** A session with the token asked the hub to give up the port. */
  onStop?: () => void;
}

export class Hub {
  readonly #bridge: Bridge;
  readonly #opts: HubOptions;
  readonly #sessions = new Map<string, AgentInfo | null>();
  readonly #owner = new Map<number, string>();
  readonly #listeners = new Set<() => void>();
  readonly #sessionListeners = new Set<() => void>();

  constructor(bridge: Bridge, opts: HubOptions = {}) {
    this.#bridge = bridge;
    this.#opts = opts;
  }

  /** The extension connected or disconnected. */
  notifyExtension(): void {
    for (const l of this.#listeners) l();
  }
  onExtensionChange(fn: () => void): () => void {
    this.#listeners.add(fn);
    return () => this.#listeners.delete(fn);
  }

  get connected(): ExtensionInfo | null {
    return this.#bridge.connected;
  }

  get sessionCount(): number {
    return this.#sessions.size;
  }

  /** A session started or ended. */
  onSessionsChange(fn: () => void): () => void {
    this.#sessionListeners.add(fn);
    return () => this.#sessionListeners.delete(fn);
  }

  /**
   * Open a session; the returned caller is that session's view of the hub. `claims` are tabs the
   * session owned under a previous hub; each one that no live session owns becomes its own.
   */
  session(
    id: string = randomUUID(),
    client: AgentInfo | null = null,
    claims: readonly number[] = [],
  ): Caller & { end(): void } {
    this.#sessions.set(id, client);
    for (const tab of claims) {
      const o = this.#owner.get(tab);
      if (o === undefined || !this.#sessions.has(o)) this.#owner.set(tab, id);
    }
    this.#refreshClient();
    for (const l of this.#sessionListeners) l();
    const bridge = this.#bridge;
    return {
      get connected() {
        return bridge.connected;
      },
      call: (command, payload) => this.#call(id, command, payload),
      setClient: (c) => {
        if (!this.#sessions.has(id)) return;
        this.#sessions.set(id, c);
        this.#refreshClient();
      },
      end: () => this.#end(id),
    };
  }

  #end(id: string): void {
    if (!this.#sessions.delete(id)) return;
    for (const [tab, owner] of this.#owner) if (owner === id) this.#owner.delete(tab);
    this.#refreshClient();
    for (const l of this.#sessionListeners) l();
  }

  /**
   * Tell the extension who is connected: `clients` lists every session with the tabs it holds;
   * `client` names one with "(+N)" for extensions that predate the list.
   */
  #refreshClient(): void {
    const ids = [...this.#sessions.keys()];
    const tabs = (id: string) => [...this.#owner.values()].filter((o) => o === id).length;
    const clients = ids
      .slice(0, MAX_CLIENTS)
      .map((id) => ({ ...(this.#sessions.get(id) ?? { name: '', version: '' }), tabs: tabs(id) }));
    const first = [...this.#sessions.values()].find((c) => c);
    const more = ids.length - 1;
    const client = !first
      ? null
      : more > 0
        ? { ...first, name: `${first.name} (+${more})`.slice(0, 200) }
        : first;
    const key = JSON.stringify([client, clients]);
    if (key === this.#sentClients) return;
    this.#sentClients = key;
    this.#bridge.setClient(client, clients);
  }
  #sentClients = '';

  /** Set or drop a tab's owner, and update the session list when that changes a count. */
  #own(tabId: number, sid: string | null): void {
    if (sid === null) this.#owner.delete(tabId);
    else if (this.#owner.get(tabId) !== sid) this.#owner.set(tabId, sid);
    else return;
    this.#refreshClient();
  }

  async #call(sid: string, command: McpType, payload: unknown): Promise<CallOutcome> {
    const tabId = (payload as { tabId?: unknown } | null)?.tabId;
    if (isTabless(command) || typeof tabId !== 'number') {
      const r = await this.#bridge.call(command, payload);
      if (!r.ok) return r;
      if (command === 'list_tabs') return { ok: true, data: this.#withOwners(r.data, sid) };
      if (command === 'open_tab') {
        const id = (r.data as { tabId?: unknown } | null)?.tabId;
        if (typeof id === 'number' && this.#sessions.has(sid)) this.#own(id, sid);
      }
      return r;
    }
    const owner = this.#owner.get(tabId);
    if (owner && owner !== sid && this.#sessions.has(owner))
      return { ok: false, error: tabInUse(tabId) };
    if (this.#sessions.has(sid)) this.#own(tabId, sid);
    const r = await this.#bridge.call(command, payload);
    if (!r.ok && /^No tab with id/.test(r.error) && this.#owner.get(tabId) === sid)
      this.#own(tabId, null); // closed: do not keep a claim on it
    return r;
  }

  /** list_tabs: add `owner` ("you", "other" or null) to every tab. */
  #withOwners(data: unknown, sid: string): unknown {
    const d = data as { tabs?: { tabId: number }[] } | null;
    if (!d || !Array.isArray(d.tabs)) return data;
    return {
      ...d,
      tabs: d.tabs.map((t) => {
        const o = this.#owner.get(t.tabId);
        const live = o !== undefined && this.#sessions.has(o);
        return { ...t, owner: live ? (o === sid ? 'you' : 'other') : null };
      }),
    };
  }

  /** Serve one agent process that connected to /agent. */
  serve(ws: WebSocket, token: TokenSource, handshakeMs = HANDSHAKE_TIMEOUT_MS): void {
    let session: (Caller & { end(): void }) | null = null;
    const send = (f: HubFrame) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(f));
    const handshake = setTimeout(() => ws.close(), handshakeMs);
    const stopWatching = this.onExtensionChange(() =>
      send({ type: 'status', ext: this.connected }),
    );
    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      let f: Partial<AgentFrame> & Record<string, unknown>;
      try {
        f = JSON.parse(data.toString()) as typeof f;
      } catch {
        return;
      }
      if (f.type === 'stop') {
        clearTimeout(handshake);
        if (!tokenAccepted(token, f.token)) {
          send({ type: 'reject', reason: 'bad token' });
          ws.close();
          return;
        }
        send({ type: 'stopping' });
        // let the answer go out before the port and its connections close
        const stop = this.#opts.onStop;
        if (stop) setTimeout(stop, 20);
        return;
      }
      if (!session) {
        if (f.type !== 'hello') return;
        clearTimeout(handshake);
        if (!tokenAccepted(token, f.token)) {
          send({ type: 'reject', reason: 'bad token' });
          ws.close();
          return;
        }
        session = this.session(randomUUID(), cleanClient(f.client), cleanClaims(f.claims));
        send({ type: 'welcome', ext: this.connected, version: this.#opts.version });
        return;
      }
      if (f.type === 'client') session.setClient(cleanClient(f.client));
      else if (f.type === 'call' && typeof f.id === 'number') {
        const id = f.id;
        const command = f.command;
        const reply = (o: CallOutcome) => send({ type: 'result', id, ...o });
        if (!isMcpType(command)) return reply({ ok: false, error: 'Unknown command.' });
        const v = validateCall(command, f.payload);
        if (!v.ok) return reply({ ok: false, error: v.error });
        void session
          .call(command, v.payload)
          .then(reply, (e: unknown) =>
            reply({ ok: false, error: String((e as Error)?.message ?? e) }),
          );
      }
    });
    const end = () => {
      clearTimeout(handshake);
      stopWatching();
      session?.end();
      session = null;
    };
    ws.on('close', end);
    ws.on('error', () => {
      end();
      ws.terminate();
    });
  }
}

const cleanClaims = (v: unknown): number[] =>
  Array.isArray(v) ? v.filter((t): t is number => Number.isSafeInteger(t)).slice(0, 1000) : [];

const cleanClient = (v: unknown): AgentInfo | null => {
  const c = v as { name?: unknown; version?: unknown; label?: unknown } | null;
  return c && typeof c.name === 'string'
    ? {
        name: c.name.slice(0, 200),
        version: typeof c.version === 'string' ? c.version.slice(0, 50) : '',
        ...(typeof c.label === 'string' && c.label && { label: c.label.slice(0, 80) }),
      }
    : null;
};
