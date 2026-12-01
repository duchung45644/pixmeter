import type { ExtensionInfo } from './bridge.ts';
import type { AgentInfo, CallOutcome, McpType } from './protocol.gen.ts';

/** What the MCP side needs to run commands: a Bridge, one hub session, or a link to a hub. */
export interface Caller {
  /** The extension, when it is connected. */
  readonly connected: ExtensionInfo | null;
  call(command: McpType, payload: unknown): Promise<CallOutcome>;
  /** The agent behind this session (shown in the Pixmeter popover). */
  setClient(client: AgentInfo | null): void;
}
