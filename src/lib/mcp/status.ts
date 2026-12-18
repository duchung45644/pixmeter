/** Connection state shown by the dock button, its popover and the settings row (10.03, 10.06). */
import { isOutdated, type AgentInfo } from './protocol';

export interface McpStatus {
  /** The user pressed Connect (stored `mcpIntent`). */
  intent: boolean;
  /** Welcome received: the agent can call commands. */
  connected: boolean;
  /** Intent on, no server yet (dialling or backing off). */
  waiting: boolean;
  /** The server refused our token: show the prompt again (it may hold an old token). */
  rejected: boolean;
  /** The server's reject reason ('bad token', 'unsupported protocol …'); null unless rejected. */
  rejectReason: string | null;
  /** Connected to a server older than MIN_MCP_SERVER_VERSION, or with no usable version. */
  versionMismatch: boolean;
  serverVersion: string | null;
  client: AgentInfo | null;
  /** Every connected agent session, with the tabs each holds when the server says. */
  clients: AgentInfo[];
}

export const IDLE_STATUS: McpStatus = {
  intent: false,
  connected: false,
  waiting: false,
  rejected: false,
  rejectReason: null,
  versionMismatch: false,
  serverVersion: null,
  client: null,
  clients: [],
};

export function toStatus(
  intent: boolean,
  s: {
    state: string;
    serverVersion: string | null;
    client: AgentInfo | null;
    clients?: AgentInfo[];
    rejectReason?: string | null;
  },
): McpStatus {
  const connected = s.state === 'open';
  return {
    intent,
    connected,
    waiting: intent && (s.state === 'connecting' || s.state === 'handshake'),
    rejected: s.state === 'rejected',
    rejectReason: s.state === 'rejected' ? (s.rejectReason ?? null) : null,
    versionMismatch: connected && isOutdated(s.serverVersion),
    serverVersion: connected ? s.serverVersion : null,
    client: connected ? s.client : null,
    clients: connected ? (s.clients ?? (s.client ? [s.client] : [])) : [],
  };
}

/** Dock dot / tooltip state. */
export type McpDockState = 'idle' | 'waiting' | 'connected' | 'outdated' | 'rejected';
export const dockState = (s: McpStatus): McpDockState =>
  s.connected
    ? s.versionMismatch
      ? 'outdated'
      : 'connected'
    : s.rejected && s.intent
      ? 'rejected'
      : s.intent
        ? 'waiting'
        : 'idle';

/** While a page shows a token reject, it asks the socket to try again this often (after `pair`). */
export const RETRY_REJECTED_MS = 3000;

/** A protocol mismatch needs an upgrade; anything else (a bad token) needs the prompt again. */
export const isProtocolReject = (s: McpStatus): boolean =>
  s.rejected && /protocol/i.test(s.rejectReason ?? '');
