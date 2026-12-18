/**
 * WebSocket side: accepts the Pixmeter extension on ws://127.0.0.1:<port>/pixmeter and relays calls.
 * Wire format and security rules: protocol.gen.ts (copied from src/lib/mcp/protocol.ts) and
 * docs/mcp-protocol.md.
 */
import { timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server as HttpServer } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  CALL_TIMEOUT_MS,
  ERR,
  HANDSHAKE_TIMEOUT_MS,
  MAX_FRAME_BYTES,
  MCP_HOST,
  MCP_PATH,
  MCP_PORT,
  PING_INTERVAL_MS,
  PROTOCOL,
  SLOW_TIMEOUT_MS,
  SLOW_TYPES,
  isCallId,
  type AgentInfo,
  type CallId,
  type CallOutcome,
  type McpType,
  type ServerFrame,
} from './protocol.gen.ts';
import { tokensOf, type TokenSource } from './token.ts';

export interface BridgeOptions {
  /** Tokens the extension may present (read again at each connection). */
  token: TokenSource;
  extensionId: string;
  serverVersion: string;
  port?: number;
  host?: string;
  /** Extra time on top of the extension's own timeout before the server gives up. */
  graceMs?: number;
  /** Override the per-command wait (tests). */
  timeoutMs?: (command: McpType) => number;
  pingMs?: number;
  handshakeMs?: number;
  log?: (msg: string) => void;
  /** The extension connected or disconnected (the hub tells its agent sessions). */
  onChange?: () => void;
  /**
   * How long a call waits for the extension to come back after a drop (or, with `expectExtension`,
   * after this bridge started) before it fails.
   */
  reconnectWaitMs?: number;
  /** This bridge took over from a hub that held the extension: wait for it to reconnect. */
  expectExtension?: boolean;
}

/** Other agent sessions attach here (see hub.ts); only processes on this machine, never a web page. */
export const AGENT_PATH = '/agent';

/** Agent frames wrap an extension frame, so their limit is a little above it. */
const AGENT_FRAME_SLACK = 4096;

export interface ExtensionInfo {
  extVersion: string;
}

interface Pending {
  resolve(o: CallOutcome): void;
  timer: ReturnType<typeof setTimeout>;
}

export const NOT_CONNECTED =
  'The Pixmeter extension is not connected. Ask the user to open Pixmeter and press Connect (MCP).';
export const RECONNECTING =
  'The Pixmeter extension dropped its connection and has not come back yet; it usually reconnects ' +
  'on its own within seconds. Retry in a few seconds; if it keeps failing, ask the user to open ' +
  'Pixmeter and press Connect (MCP).';
export const REJECTED = (reason: string) =>
  /token/.test(reason)
    ? `The Pixmeter extension tried to connect but was refused (${reason}): it holds a different token ` +
      'than this MCP server. Ask the user to run the pair command Pixmeter shows (MCP), ' +
      '`npx -y @pixmeter/mcp-server pair <token>`; no restart is needed.'
    : `The Pixmeter extension tried to connect but was refused (${reason}). Update the extension or ` +
      '@pixmeter/mcp-server so both speak the same protocol, then press Connect (MCP).';
export const TIMED_OUT = (command: string, ms: number) =>
  `${command} got no answer from the extension within ${ms < 1000 ? `${ms}ms` : `${Math.round(ms / 1000)}s`}. The page may be ` +
  'busy or the browser asleep: retry once, then run ping to check that Pixmeter is connected.';

/** Whether `got` is one of the tokens this process accepts now. */
export const tokenAccepted = (source: TokenSource, got: unknown): boolean =>
  tokensOf(source).some((t) => tokenMatches(t, got));

/** Constant-time token comparison (equal-length buffers, no early exit). */
export function tokenMatches(expected: string, got: unknown): boolean {
  if (typeof got !== 'string') return false;
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(got, 'utf8');
  // compare against itself on length mismatch so the timing does not depend on the guess
  return timingSafeEqual(a, b.length === a.length ? b : a) && b.length === a.length;
}

/** Parse one extension frame; null for anything to drop. */
function parseExtensionFrame(raw: string): Record<string, unknown> | null {
  if (Buffer.byteLength(raw) > MAX_FRAME_BYTES) return null;
  try {
    const v: unknown = JSON.parse(raw);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export class Bridge {
  readonly #o: Required<Omit<BridgeOptions, 'log' | 'onChange'>> &
    Pick<BridgeOptions, 'log' | 'onChange'>;
  #agent: ((ws: WebSocket) => void) | null = null;
  #http: HttpServer | null = null;
  #wss: WebSocketServer | null = null;
  #ext: WebSocket | null = null;
  #extInfo: ExtensionInfo | null = null;
  #client: AgentInfo | null = null;
  #clients: AgentInfo[] | undefined;
  #pending = new Map<CallId, Pending>();
  #nextId = 1;
  #ping: ReturnType<typeof setInterval> | undefined;
  #everConnected = false;
  #lastReject: string | null = null;
  /** Until when calls wait for the extension to (re)connect. */
  #waitUntil = 0;
  readonly #waiters = new Set<() => void>();

  constructor(opts: BridgeOptions) {
    this.#o = {
      port: MCP_PORT,
      host: MCP_HOST,
      graceMs: 5000,
      timeoutMs: (c: McpType) =>
        (SLOW_TYPES.includes(c) ? SLOW_TIMEOUT_MS : CALL_TIMEOUT_MS) + this.#o.graceMs,
      pingMs: PING_INTERVAL_MS,
      handshakeMs: HANDSHAKE_TIMEOUT_MS,
      reconnectWaitMs: 5000,
      expectExtension: false,
      ...opts,
    };
    if (this.#o.expectExtension) {
      this.#everConnected = true;
      this.#waitUntil = Date.now() + this.#o.reconnectWaitMs;
    }
  }

  /** Why no extension is connected, worded for the agent. */
  notConnectedMessage(): string {
    if (this.#lastReject) return REJECTED(this.#lastReject);
    return this.#everConnected ? RECONNECTING : NOT_CONNECTED;
  }

  get connected(): ExtensionInfo | null {
    return this.#extInfo;
  }

  get port(): number {
    const a = this.#http?.address();
    return a && typeof a === 'object' ? a.port : this.#o.port;
  }

  /** Where connections to {@link AGENT_PATH} go. */
  setAgentHandler(fn: ((ws: WebSocket) => void) | null): void {
    this.#agent = fn;
  }

  /** Listen; rejects with a readable error when the port is taken. */
  listen(): Promise<void> {
    const http = createServer((_req, res) => {
      res.writeHead(426).end();
    });
    const wss = new WebSocketServer({
      noServer: true,
      maxPayload: MAX_FRAME_BYTES + AGENT_FRAME_SLACK,
    });
    http.on('upgrade', (req, socket, head) => this.#upgrade(wss, req, socket, head));
    this.#http = http;
    this.#wss = wss;
    return new Promise((resolve, reject) => {
      http.once('error', (e: NodeJS.ErrnoException) =>
        reject(
          e.code === 'EADDRINUSE'
            ? new Error(
                `Port ${this.#o.port} on ${this.#o.host} is already in use (another Pixmeter MCP server?). Stop it and try again.`,
              )
            : e,
        ),
      );
      http.listen(this.#o.port, this.#o.host, () => resolve());
    });
  }

  async close(): Promise<void> {
    clearInterval(this.#ping);
    this.#failAll(ERR.disconnected);
    this.#waitUntil = 0;
    this.#wake();
    // stop listening first, so a newcomer gets a refused connection and can become the hub
    const closed = new Promise<void>((r) => (this.#http ? this.#http.close(() => r()) : r()));
    for (const ws of this.#wss?.clients ?? []) ws.terminate();
    this.#wss?.close();
    await closed;
    this.#http = null;
  }

  /** Tell the extension which agent is connected (sent now if open, else in welcome). */
  setClient(client: AgentInfo | null, clients?: AgentInfo[]): void {
    this.#client = client;
    this.#clients = clients;
    if (this.#extInfo)
      this.#send(this.#ext, { type: 'client', client, ...(clients && { clients }) });
  }

  /** Run one command in the extension. Payload must already be validated. */
  async call(command: McpType, payload: unknown): Promise<CallOutcome> {
    if ((!this.#ext || !this.#extInfo) && Date.now() < this.#waitUntil) await this.#waitForExt();
    const ws = this.#ext;
    if (!ws || !this.#extInfo) return { ok: false, error: this.notConnectedMessage() };
    const id = this.#nextId++;
    const ms = this.#o.timeoutMs(command);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        resolve({ ok: false, error: TIMED_OUT(command, ms) });
      }, ms);
      this.#pending.set(id, { resolve, timer });
      this.#send(ws, { type: 'call', id, command, payload });
    });
  }

  /** Wait until an extension is adopted or the reconnect window ends. */
  #waitForExt(): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.#waiters.delete(done);
        resolve();
      };
      const timer = setTimeout(done, Math.max(0, this.#waitUntil - Date.now()));
      this.#waiters.add(done);
    });
  }

  #wake(): void {
    for (const w of [...this.#waiters]) w();
  }

  #upgrade(wss: WebSocketServer, req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const path = (req.url ?? '').split('?')[0];
    const origin = req.headers.origin;
    if (path === AGENT_PATH) {
      // a page in a browser always sends an Origin; another agent process does not
      if (origin !== undefined || !this.#agent) {
        socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
        return;
      }
      const handler = this.#agent;
      wss.handleUpgrade(req, socket, head, (ws) => handler(ws));
      return;
    }
    if (path !== MCP_PATH || origin !== `chrome-extension://${this.#o.extensionId}`) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      this.#o.log?.(`refused a WebSocket from origin ${String(origin).slice(0, 100)}`);
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => this.#accept(ws));
  }

  #accept(ws: WebSocket): void {
    let ready = false;
    const handshake = setTimeout(() => ws.close(), this.#o.handshakeMs);
    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      const f = parseExtensionFrame(data.toString());
      if (!f) return;
      if (!ready) {
        if (f.type !== 'hello') return;
        clearTimeout(handshake);
        const reason =
          f.protocol !== PROTOCOL
            ? `unsupported protocol (server speaks ${PROTOCOL})`
            : !tokenAccepted(this.#o.token, f.token)
              ? 'bad token'
              : null;
        if (reason) {
          this.#send(ws, { type: 'reject', reason });
          ws.close();
          this.#lastReject = reason;
          this.#o.log?.(`rejected the extension: ${reason}`);
          return;
        }
        ready = true;
        this.#adopt(ws, {
          extVersion: typeof f.extVersion === 'string' ? f.extVersion.slice(0, 50) : '',
        });
        return;
      }
      if (f.type === 'result' && isCallId(f.id) && ws === this.#ext) {
        const p = this.#pending.get(f.id);
        if (!p) return;
        this.#pending.delete(f.id);
        clearTimeout(p.timer);
        p.resolve(
          f.ok === true
            ? { ok: true, data: f.data }
            : { ok: false, error: typeof f.error === 'string' ? f.error : 'Unknown error.' },
        );
      }
      // pong: nothing to do
    });
    ws.on('close', () => {
      clearTimeout(handshake);
      if (ws !== this.#ext) return;
      this.#ext = null;
      this.#extInfo = null;
      clearInterval(this.#ping);
      this.#failAll(ERR.disconnected);
      this.#waitUntil = Date.now() + this.#o.reconnectWaitMs;
      this.#o.log?.('extension disconnected');
      this.#o.onChange?.();
    });
    ws.on('error', () => ws.terminate());
  }

  /** The newest authenticated extension wins; the previous one is closed. */
  #adopt(ws: WebSocket, info: ExtensionInfo): void {
    const old = this.#ext;
    this.#ext = ws;
    this.#extInfo = info;
    this.#everConnected = true;
    this.#lastReject = null;
    this.#waitUntil = 0;
    if (old) {
      this.#failAll(ERR.disconnected);
      old.close();
    }
    this.#send(ws, {
      type: 'welcome',
      serverVersion: this.#o.serverVersion,
      client: this.#client,
      ...(this.#clients && { clients: this.#clients }),
    });
    clearInterval(this.#ping);
    this.#ping = setInterval(() => this.#send(this.#ext, { type: 'ping' }), this.#o.pingMs);
    this.#o.log?.(`extension connected (Pixmeter ${info.extVersion})`);
    this.#o.onChange?.();
    this.#wake();
  }

  #failAll(error: string): void {
    for (const [id, p] of this.#pending) {
      clearTimeout(p.timer);
      p.resolve({ ok: false, error });
      this.#pending.delete(id);
    }
  }

  #send(ws: WebSocket | null, f: ServerFrame): void {
    if (ws && ws.readyState === ws.OPEN) ws.send(JSON.stringify(f));
  }
}
