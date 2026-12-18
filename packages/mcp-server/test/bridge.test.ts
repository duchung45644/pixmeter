import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { Bridge, NOT_CONNECTED, RECONNECTING, REJECTED, tokenMatches } from '../src/bridge.ts';
import { parseConfig, VERSION } from '../src/config.ts';
import { createMcpServer } from '../src/mcp.ts';
import { readTokenFile, savedOrEnv, writeTokenFile } from '../src/token.ts';
import {
  connectPrompt,
  ERR,
  isOutdated,
  MCP_PORT,
  MIN_MCP_SERVER_VERSION,
  PROTOCOL,
} from '../src/protocol.gen.ts';

const TOKEN = 'A'.repeat(43);
const EXT_ID = 'abcdefghijklmnopabcdefghijklmnop';
const ORIGIN = `chrome-extension://${EXT_ID}`;

let bridge: Bridge | null = null;
const sockets: WebSocket[] = [];
afterEach(async () => {
  for (const s of sockets.splice(0)) {
    s.on('error', () => {});
    if (s.readyState !== s.CLOSED) s.terminate();
  }
  await bridge?.close();
  bridge = null;
});

async function start(opts: Partial<ConstructorParameters<typeof Bridge>[0]> = {}) {
  bridge = new Bridge({
    token: TOKEN,
    extensionId: EXT_ID,
    serverVersion: VERSION,
    port: 0,
    ...opts,
  });
  await bridge.listen();
  return bridge;
}

/** A fake extension: a ws client that records frames. */
function fakeExt(origin = ORIGIN, path = '/pixmeter') {
  const ws = new WebSocket(`ws://127.0.0.1:${bridge!.port}${path}`, { origin });
  sockets.push(ws);
  const frames: Record<string, unknown>[] = [];
  const waiters: (() => void)[] = [];
  ws.on('message', (d) => {
    frames.push(JSON.parse(d.toString()) as Record<string, unknown>);
    waiters.splice(0).forEach((w) => w());
  });
  const next = async (type: string) => {
    for (;;) {
      const i = frames.findIndex((f) => f.type === type);
      if (i >= 0) return frames.splice(i, 1)[0]!;
      await new Promise<void>((r) => waiters.push(r));
    }
  };
  const opened = new Promise<void>((res, rej) => {
    ws.once('open', () => res());
    ws.once('error', rej);
  });
  const closed = new Promise<void>((r) => ws.once('close', () => r()));
  const send = (f: unknown) => ws.send(JSON.stringify(f));
  const hello = async (token = TOKEN, protocol = PROTOCOL) => {
    await opened;
    send({ type: 'hello', protocol, token, extVersion: '2.0.0' });
  };
  return { ws, next, send, hello, opened, closed, frames };
}

async function connected() {
  const ext = fakeExt();
  await ext.hello();
  const welcome = await ext.next('welcome');
  return { ext, welcome };
}

async function mcpClient(b: Bridge) {
  const [a, z] = InMemoryTransport.createLinkedPair();
  const server = createMcpServer(b, VERSION);
  await server.connect(a);
  const client = new Client({ name: 'test-agent', version: '9.9.9' });
  await client.connect(z);
  return client;
}

describe('upgrade', () => {
  it('refuses a wrong Origin with 403 and no upgrade', async () => {
    await start();
    for (const origin of [
      'https://evil.example',
      'chrome-extension://otherextensionidxxxxxxxxxxxxxxx',
    ]) {
      const ws = new WebSocket(`ws://127.0.0.1:${bridge!.port}/pixmeter`, { origin });
      sockets.push(ws);
      const status = await new Promise<number>((r) => {
        ws.on('unexpected-response', (_req, res) => r(res.statusCode ?? 0));
        ws.on('open', () => r(101));
      });
      expect(status).toBe(403);
    }
    expect(bridge!.connected).toBeNull();
  });

  it('refuses another path', async () => {
    await start();
    const ext = fakeExt(ORIGIN, '/other');
    await expect(ext.opened).rejects.toThrow(/403/);
  });

  it('binds 127.0.0.1 and reports a taken port clearly', async () => {
    const a = await start();
    const b = new Bridge({
      token: TOKEN,
      extensionId: EXT_ID,
      serverVersion: VERSION,
      port: a.port,
    });
    await expect(b.listen()).rejects.toThrow(/already in use/);
  });
});

describe('handshake', () => {
  it('rejects a wrong token and closes', async () => {
    await start();
    const ext = fakeExt();
    await ext.hello('B'.repeat(43));
    expect(await ext.next('reject')).toEqual({ type: 'reject', reason: 'bad token' });
    await ext.closed;
    expect(bridge!.connected).toBeNull();
  });

  it('rejects a wrong protocol', async () => {
    await start();
    const ext = fakeExt();
    await ext.hello(TOKEN, PROTOCOL + 1);
    expect(await ext.next('reject')).toMatchObject({ type: 'reject' });
    await ext.closed;
  });

  it('welcomes the right token with the server version and pings', async () => {
    await start({ pingMs: 30 });
    const { ext, welcome } = await connected();
    expect(welcome).toEqual({ type: 'welcome', serverVersion: VERSION, client: null });
    expect(bridge!.connected).toEqual({ extVersion: '2.0.0' });
    expect(await ext.next('ping')).toEqual({ type: 'ping' });
  });

  it('closes a socket that never says hello', async () => {
    await start({ handshakeMs: 50 });
    const ext = fakeExt();
    await ext.opened;
    await ext.closed;
  });

  it('compares tokens of any length safely', () => {
    expect(tokenMatches(TOKEN, TOKEN)).toBe(true);
    expect(tokenMatches(TOKEN, TOKEN + 'x')).toBe(false);
    expect(tokenMatches(TOKEN, '')).toBe(false);
    expect(tokenMatches(TOKEN, 42)).toBe(false);
  });
});

describe('versions', () => {
  it('ships a version the extension accepts', () => {
    expect(isOutdated(VERSION)).toBe(false);
  });

  it('a server older than the minimum is flagged by the extension rule', async () => {
    await start({ serverVersion: '0.4.9' });
    const { welcome } = await connected();
    expect(welcome.serverVersion).toBe('0.4.9');
    expect(isOutdated(welcome.serverVersion)).toBe(true);
    expect(isOutdated(MIN_MCP_SERVER_VERSION)).toBe(false);
  });
});

describe('calls', () => {
  it('round-trips an MCP tool call through the extension and tells it the agent', async () => {
    await start();
    const { ext } = await connected();
    const client = await mcpClient(bridge!);
    expect(await ext.next('client')).toEqual({
      type: 'client',
      client: { name: 'test-agent', version: '9.9.9' },
    });
    const pending = client.callTool({ name: 'get_page_info', arguments: { tabId: 5, junk: 1 } });
    const call = await ext.next('call');
    expect(call).toMatchObject({ command: 'get_page_info', payload: { tabId: 5 } });
    expect(call.payload).not.toHaveProperty('junk');
    ext.send({ type: 'result', id: call.id, ok: true, data: { title: 'Hi' } });
    expect(await pending).toEqual({ content: [{ type: 'text', text: '{"title":"Hi"}' }] });

    const failing = client.callTool({ name: 'get_page_info', arguments: { tabId: 5 } });
    const c2 = await ext.next('call');
    ext.send({ type: 'result', id: c2.id, ok: false, error: ERR.tabInactive });
    expect(await failing).toMatchObject({ isError: true, content: [{ text: ERR.tabInactive }] });
  });

  it('turns a screenshot into an image block', async () => {
    await start();
    const { ext } = await connected();
    const client = await mcpClient(bridge!);
    const pending = client.callTool({ name: 'get_screenshot', arguments: { tabId: 1 } });
    const call = await ext.next('call');
    ext.send({
      type: 'result',
      id: call.id,
      ok: true,
      data: { dataUrl: 'data:image/png;base64,iVBORw0KGgo=', width: 10, height: 5 },
    });
    expect(await pending).toEqual({
      content: [
        { type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgo=' },
        { type: 'text', text: '{"width":10,"height":5}' },
      ],
    });
  });

  it('validates before sending', async () => {
    await start();
    const { ext } = await connected();
    const client = await mcpClient(bridge!);
    const r = await client.callTool({ name: 'query_selector', arguments: { tabId: 1 } });
    expect(r).toMatchObject({ isError: true });
    expect(await client.callTool({ name: 'get_page_info', arguments: {} })).toMatchObject({
      isError: true,
      content: [{ text: 'get_page_info requires a numeric tabId.' }],
    });
    expect(ext.frames.filter((f) => f.type === 'call')).toEqual([]);
  });

  it('times out when the extension never answers', async () => {
    await start({ timeoutMs: () => 50 });
    const { ext } = await connected();
    const client = await mcpClient(bridge!);
    const r = await client.callTool({ name: 'get_page_info', arguments: { tabId: 1 } });
    expect(r).toMatchObject({
      isError: true,
      content: [{ text: expect.stringMatching(/no answer from the extension within 50ms/) }],
    });
    const call = await ext.next('call');
    ext.send({ type: 'result', id: call.id, ok: true, data: {} }); // late: ignored
  });

  it('fails pending calls when the extension disconnects', async () => {
    await start();
    const { ext } = await connected();
    const client = await mcpClient(bridge!);
    const pending = client.callTool({ name: 'get_page_info', arguments: { tabId: 1 } });
    await ext.next('call');
    ext.ws.close();
    expect(await pending).toMatchObject({ isError: true, content: [{ text: ERR.disconnected }] });
  });

  it('a call during a brief drop waits for the extension to come back', async () => {
    await start({ reconnectWaitMs: 2000 });
    const first = await connected();
    first.ext.ws.close();
    await first.ext.closed;
    const pending = bridge!.call('list_tabs', {});
    const { ext } = await connected();
    const call = await ext.next('call');
    ext.send({ type: 'result', id: call.id, ok: true, data: { tabs: [] } });
    expect(await pending).toEqual({ ok: true, data: { tabs: [] } });
  });

  it('says the extension is reconnecting once the wait runs out', async () => {
    await start({ reconnectWaitMs: 50 });
    const { ext } = await connected();
    ext.ws.close();
    await ext.closed;
    expect(await bridge!.call('list_tabs', {})).toEqual({ ok: false, error: RECONNECTING });
  });

  it('names the reason the extension was refused', async () => {
    await start();
    const ext = fakeExt();
    await ext.hello('B'.repeat(43));
    await ext.closed;
    expect(await bridge!.call('list_tabs', {})).toEqual({
      ok: false,
      error: REJECTED('bad token'),
    });
  });

  it('answers ping and commands while no extension is connected', async () => {
    await start();
    const client = await mcpClient(bridge!);
    expect(await client.callTool({ name: 'ping', arguments: {} })).toMatchObject({
      isError: true,
      content: [{ text: NOT_CONNECTED }],
    });
    expect(await client.callTool({ name: 'list_tabs', arguments: {} })).toMatchObject({
      isError: true,
      content: [{ text: NOT_CONNECTED }],
    });
    await connected();
    expect(await client.callTool({ name: 'ping', arguments: {} })).toMatchObject({
      content: [{ text: 'pong: Pixmeter 2.0.0 is connected.' }],
    });
  });

  it('drops calls before welcome: results from an unauthenticated socket are ignored', async () => {
    await start();
    const ext = fakeExt();
    await ext.opened;
    ext.send({ type: 'result', id: 1, ok: true, data: {} });
    expect(bridge!.connected).toBeNull();
  });
});

describe('config', () => {
  it('accepts exactly what the extension copy prompt tells the agent', () => {
    for (const port of [MCP_PORT, 5000]) {
      const prompt = connectPrompt(TOKEN, EXT_ID, port);
      const [pair, run] = [...prompt.matchAll(/`npx -y (\S+) ([^`]*)`/g)];
      expect(pair?.[1]).toMatch(/^@pixmeter\/mcp-server@/);
      expect(pair?.[2]).toBe(`pair ${TOKEN}`);
      expect(run?.[1]).toBe(pair?.[1]);
      const cfg = parseConfig(run![2]!.split(' '), {}, '/home/me/shop');
      expect({ ...cfg, token: undefined }).toEqual({
        token: undefined,
        extensionId: EXT_ID,
        port,
        label: 'shop',
      });
    }
  });

  it('reads the id from --extension-id and an optional PIXMETER_MCP_TOKEN', () => {
    const cfg = parseConfig(['--extension-id', EXT_ID], { PIXMETER_MCP_TOKEN: TOKEN }, '/w/ruler');
    expect(cfg).toMatchObject({ extensionId: EXT_ID, port: MCP_PORT, label: 'ruler' });
    expect(cfg.token()).toContain(TOKEN);
    // the session name: --name, then PIXMETER_SESSION_NAME, then the project folder
    const env = { PIXMETER_MCP_TOKEN: TOKEN, PIXMETER_SESSION_NAME: 'review' };
    expect(parseConfig(['--extension-id', EXT_ID], env, '/w/ruler').label).toBe('review');
    expect(parseConfig(['--extension-id', EXT_ID, '--name', 'fix css'], env).label).toBe('fix css');
    expect(
      parseConfig([`--extension-id=${EXT_ID}`, '--port', '5000'], { PIXMETER_MCP_TOKEN: TOKEN })
        .port,
    ).toBe(5000);
    expect(() => parseConfig(['--extension-id', EXT_ID], { PIXMETER_MCP_TOKEN: 'short' })).toThrow(
      /PIXMETER_MCP_TOKEN/,
    );
    expect(() => parseConfig([], { PIXMETER_MCP_TOKEN: TOKEN })).toThrow(/extension-id/);
  });
});

describe('the saved token', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pixmeter-token-'));
  const file = join(dir, 'sub', 'mcp-token');
  beforeEach(() => {
    process.env.PIXMETER_TOKEN_FILE = file;
    rmSync(join(dir, 'sub'), { recursive: true, force: true });
  });
  afterEach(() => {
    delete process.env.PIXMETER_TOKEN_FILE;
  });

  it('pair saves it privately and refuses anything that is not a token', () => {
    expect(writeTokenFile(TOKEN)).toBe(file);
    expect(readTokenFile()).toBe(TOKEN);
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(() => writeTokenFile('nope')).toThrow(/not a Pixmeter token/);
  });

  it('is read again at each call, before the one from the environment', () => {
    const tokens = savedOrEnv(TOKEN);
    expect(tokens()).toEqual([TOKEN]);
    const fresh = 'C'.repeat(43);
    writeTokenFile(fresh);
    expect(tokens()).toEqual([fresh, TOKEN]);
    expect(savedOrEnv(undefined)()).toEqual([fresh]);
  });

  it('a running server takes a newly paired token without a restart', async () => {
    const fresh = 'D'.repeat(43);
    bridge = new Bridge({
      token: savedOrEnv(undefined),
      extensionId: EXT_ID,
      serverVersion: VERSION,
      port: 0,
    });
    await bridge.listen();
    const hello = async () => {
      const ws = new WebSocket(`ws://127.0.0.1:${bridge!.port}/pixmeter`, {
        origin: `chrome-extension://${EXT_ID}`,
      });
      await new Promise((r) => ws.once('open', r));
      ws.send(
        JSON.stringify({ type: 'hello', protocol: PROTOCOL, token: fresh, extVersion: '2.0.0' }),
      );
      const f = await new Promise<{ type: string }>((r) =>
        ws.once('message', (d) => r(JSON.parse(d.toString()) as { type: string })),
      );
      ws.terminate();
      return f.type;
    };
    expect(await hello()).toBe('reject');
    writeTokenFile(fresh);
    expect(await hello()).toBe('welcome');
  });
});
