import { spawn, type ChildProcess } from 'node:child_process';
import { unlinkSync } from 'node:fs';
import { createServer } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { NOT_CONNECTED } from '../src/bridge.ts';
import { tabInUse } from '../src/hub.ts';
import { HUB_TOKEN, isNewer, Link } from '../src/link.ts';
import { lockPath, readLock } from '../src/lock.ts';
import { stopHub } from '../src/stop.ts';
import { PROTOCOL } from '../src/protocol.gen.ts';

const TOKEN = 'A'.repeat(43);
const EXT_ID = 'abcdefghijklmnopabcdefghijklmnop';

const links: Link[] = [];
const sockets: WebSocket[] = [];
afterEach(async () => {
  for (const s of sockets.splice(0)) s.terminate();
  await Promise.all(links.splice(0).map((l) => l.close()));
});

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => resolve(p));
    });
  });

async function link(port: number, token = TOKEN, serverVersion = 'test') {
  const l = new Link({ token, extensionId: EXT_ID, serverVersion, port, retryMs: 20 });
  links.push(l);
  await l.start();
  return l;
}

/** A fake extension that answers every call from `answer`, and records the calls. */
async function fakeExt(
  port: number,
  answer: (command: string, payload: unknown) => unknown = () => ({}),
) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/pixmeter`, {
    origin: `chrome-extension://${EXT_ID}`,
  });
  sockets.push(ws);
  const calls: { command: string; payload: unknown }[] = [];
  ws.on('message', (d) => {
    const f = JSON.parse(d.toString()) as {
      type: string;
      id?: number;
      command?: string;
      payload?: unknown;
    };
    if (f.type !== 'call') return;
    calls.push({ command: f.command!, payload: f.payload });
    ws.send(
      JSON.stringify({ type: 'result', id: f.id, ok: true, data: answer(f.command!, f.payload) }),
    );
  });
  await new Promise<void>((res, rej) => {
    ws.once('open', () => res());
    ws.once('error', rej);
  });
  ws.send(JSON.stringify({ type: 'hello', protocol: PROTOCOL, token: TOKEN, extVersion: '2.0.0' }));
  await new Promise<void>((res) =>
    ws.on('message', function w(d) {
      if ((JSON.parse(d.toString()) as { type: string }).type === 'welcome') {
        ws.off('message', w);
        res();
      }
    }),
  );
  return { ws, calls };
}
const until = async (fn: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 10));
  }
};

describe('hub and sessions', () => {
  it('the first process is the hub and the second joins it', async () => {
    const port = await freePort();
    const a = await link(port);
    const b = await link(port);
    expect([a.role, b.role]).toEqual(['hub', 'remote']);
  });

  it('a second session reaches the extension through the hub', async () => {
    const port = await freePort();
    const a = await link(port);
    const b = await link(port);
    const ext = await fakeExt(port, (c) => (c === 'get_page_info' ? { title: 'T' } : {}));
    await until(() => !!b.connected);
    expect(await b.call('get_page_info', { tabId: 7 })).toEqual({ ok: true, data: { title: 'T' } });
    expect(ext.calls).toHaveLength(1);
    expect(a.connected).not.toBeNull();
  });

  it('a tab belongs to the first session that uses it', async () => {
    const port = await freePort();
    const a = await link(port);
    const b = await link(port);
    await fakeExt(port);
    await until(() => !!b.connected);
    expect((await a.call('get_page_info', { tabId: 5 })).ok).toBe(true);
    expect(await b.call('get_page_info', { tabId: 5 })).toEqual({ ok: false, error: tabInUse(5) });
    expect((await b.call('get_page_info', { tabId: 6 })).ok).toBe(true); // another tab is free
    expect((await a.call('get_page_info', { tabId: 5 })).ok).toBe(true); // the owner keeps it
  });

  it('open_tab gives the caller the new tab, and list_tabs shows who owns what', async () => {
    const port = await freePort();
    const a = await link(port);
    const b = await link(port);
    await fakeExt(port, (c) =>
      c === 'open_tab'
        ? { success: true, tabId: 9 }
        : c === 'list_tabs'
          ? { tabs: [{ tabId: 5 }, { tabId: 9 }, { tabId: 11 }], canEnable: true }
          : {},
    );
    await until(() => !!b.connected);
    await a.call('get_page_info', { tabId: 5 });
    await b.call('open_tab', { url: 'http://localhost:3000/' });
    const own = (l: Link) =>
      l
        .call('list_tabs', {})
        .then((r) =>
          (r as { data: { tabs: { tabId: number; owner: unknown }[] } }).data.tabs.map(
            (t) => t.owner,
          ),
        );
    expect(await own(a)).toEqual(['you', 'other', null]);
    expect(await own(b)).toEqual(['other', 'you', null]);
    expect((await a.call('get_page_info', { tabId: 9 })).ok).toBe(false);
  });

  it('a session that leaves frees its tabs', async () => {
    const port = await freePort();
    const a = await link(port);
    const b = await link(port);
    await fakeExt(port);
    await until(() => !!b.connected);
    await b.call('get_page_info', { tabId: 5 });
    expect((await a.call('get_page_info', { tabId: 5 })).ok).toBe(false);
    await b.close();
    await new Promise((r) => setTimeout(r, 50));
    expect((await a.call('get_page_info', { tabId: 5 })).ok).toBe(true);
  });

  it('when the hub process ends, a remaining session takes over', async () => {
    const port = await freePort();
    const a = await link(port);
    const b = await link(port);
    expect(b.role).toBe('remote');
    await a.close();
    await until(() => b.role === 'hub');
    const ext = await fakeExt(port);
    await until(() => !!b.connected);
    expect((await b.call('get_page_info', { tabId: 1 })).ok).toBe(true);
    expect(ext.calls).toHaveLength(1);
  });

  it('says so when the extension is not connected', async () => {
    const port = await freePort();
    const a = await link(port);
    const b = await link(port);
    expect(await b.call('get_page_info', { tabId: 1 })).toEqual({
      ok: false,
      error: NOT_CONNECTED,
    });
    expect(a.connected).toBeNull();
  });

  it('refuses a session with the wrong token and says why', async () => {
    const port = await freePort();
    await link(port);
    await expect(link(port, 'B'.repeat(43))).rejects.toThrow(HUB_TOKEN(port));
  });

  it('a hub that other sessions use keeps serving them after its own agent leaves', async () => {
    const port = await freePort();
    const a = await link(port);
    const b = await link(port);
    await fakeExt(port);
    await until(() => !!b.connected);
    let aClosed = false;
    const closing = a.close({ lingerMs: Infinity }).then(() => (aClosed = true));
    await new Promise((r) => setTimeout(r, 100));
    expect(aClosed).toBe(false);
    expect(b.role).toBe('remote');
    expect((await b.call('get_page_info', { tabId: 1 })).ok).toBe(true);
    await b.close();
    await closing; // the last session left: the hub shuts down after a short grace
    expect(aClosed).toBe(true);
  });

  it('a call made during a handover waits for it instead of failing', async () => {
    const port = await freePort();
    const a = await link(port);
    const b = await link(port);
    const old = await fakeExt(port);
    await until(() => !!b.connected);
    await a.close();
    old.ws.terminate();
    await until(() => b.role === null); // b saw the hub go and is taking over
    const r = b.call('list_tabs', {});
    await until(() => b.role === 'hub');
    await fakeExt(port, () => ({ tabs: [] }));
    expect(await r).toEqual({ ok: true, data: { tabs: [] } });
  });

  it('tab ownership survives a handover', async () => {
    const port = await freePort();
    const a = await link(port);
    const b = await link(port);
    const c = await link(port);
    await fakeExt(port);
    await until(() => !!b.connected && !!c.connected);
    await b.call('get_page_info', { tabId: 12 });
    await c.call('get_page_info', { tabId: 15 });
    await a.close();
    await until(() => [b.role, c.role].includes('hub') && !!b.role && !!c.role);
    await fakeExt(port);
    await until(() => !!b.connected && !!c.connected);
    expect(await c.call('get_page_info', { tabId: 12 })).toEqual({
      ok: false,
      error: tabInUse(12),
    });
    expect(await b.call('get_page_info', { tabId: 15 })).toEqual({
      ok: false,
      error: tabInUse(15),
    });
  });

  it('refuses /agent from a web page (an Origin header)', async () => {
    const port = await freePort();
    await link(port);
    const ws = new WebSocket(`ws://127.0.0.1:${port}/agent`, { origin: 'https://evil.example' });
    sockets.push(ws);
    const code = await new Promise<number | undefined>((res) => {
      ws.once('unexpected-response', (_q, r) => res(r.statusCode));
      ws.once('error', () => res(undefined));
    });
    expect(code).toBe(403);
  });
});

describe('session list for the extension', () => {
  it('lists every session with the tabs it holds', async () => {
    const port = await freePort();
    const a = await link(port);
    a.setClient({ name: 'agent-a', version: '1' });
    const ext = await fakeExt(port, () => ({ ok: 1 }));
    const frames: { clients?: { name: string; tabs?: number }[] }[] = [];
    ext.ws.on('message', (d) => {
      const f = JSON.parse(d.toString()) as { type: string } & (typeof frames)[number];
      if (f.type === 'client') frames.push(f);
    });
    const b = await link(port);
    b.setClient({ name: 'agent-b', version: '2' });
    await b.call('get_page_info', { tabId: 5 });
    await until(() =>
      frames.some((f) => f.clients?.some((c) => c.name === 'agent-b' && c.tabs === 1)),
    );
    const last = frames.at(-1)!;
    expect(last.clients).toEqual([
      { name: 'agent-a', version: '1', tabs: 0 },
      { name: 'agent-b', version: '2', tabs: 1 },
    ]);
  });
});

/**
 * A hub that holds the port but never answers (and ignores SIGTERM, like a hung event loop), with
 * the lock file a real hub writes.
 */
async function hungHub(port: number): Promise<ChildProcess> {
  const code =
    `/* pixmeter-mcp test */ process.on('SIGTERM', () => {});` +
    `require('net').createServer(() => {}).listen(${port}, '127.0.0.1', () => {` +
    `require('fs').writeFileSync(${JSON.stringify(lockPath(port))}, JSON.stringify({ pid: process.pid, port: ${port}, version: '1.0.0' }));` +
    `console.log('up'); });`;
  const child = spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'pipe', 'ignore'] });
  children.push(child);
  await new Promise<void>((res) => child.stdout!.once('data', () => res()));
  return child;
}
const children: ChildProcess[] = [];
afterEach(() => {
  for (const c of children.splice(0)) c.kill('SIGKILL');
});
const exited = (c: ChildProcess) =>
  c.exitCode !== null || c.signalCode !== null
    ? Promise.resolve()
    : new Promise<void>((res) => c.once('exit', () => res()));

describe('replacing the hub', () => {
  it('compares versions', () => {
    expect(isNewer('3.3.0', '3.2.1')).toBe(true);
    expect(isNewer('3.2.1', '3.2.1')).toBe(false);
    expect(isNewer('3.10.0', '3.9.9')).toBe(true);
    expect(isNewer('3.3.0', undefined)).toBe(false);
    expect(isNewer('test', '1.0.0')).toBe(false);
  });

  it('a newer session takes over from an older hub; the old one carries on as a session', async () => {
    const port = await freePort();
    const old = await link(port, TOKEN, '3.2.0');
    expect(readLock(port)?.pid).toBe(process.pid);
    await fakeExt(port);
    const fresh = await link(port, TOKEN, '3.3.0');
    await until(() => fresh.role === 'hub' && old.role === 'remote');
    expect(readLock(port)?.version).toBe('3.3.0');
    const ext = await fakeExt(port); // the extension reconnects to whoever holds the port
    await until(() => !!old.connected);
    expect((await old.call('get_page_info', { tabId: 1 })).ok).toBe(true);
    expect(ext.calls).toHaveLength(1);
  });

  it('a session of the same version just joins', async () => {
    const port = await freePort();
    const a = await link(port, TOKEN, '3.3.0');
    const b = await link(port, TOKEN, '3.3.0');
    await new Promise((r) => setTimeout(r, 200));
    expect([a.role, b.role]).toEqual(['hub', 'remote']);
  });

  it('a hung hub is ended and the newcomer becomes the hub', { timeout: 20_000 }, async () => {
    const port = await freePort();
    const child = await hungHub(port);
    const l = await link(port);
    expect(l.role).toBe('hub');
    await exited(child);
    expect(readLock(port)?.pid).toBe(process.pid);
  });
});

describe('pixmeter-mcp stop', () => {
  const log = () => {};

  it('says when nothing runs', async () => {
    expect(await stopHub(await freePort(), TOKEN, false, log)).toBe(0);
  });

  it('with the token, the hub hands over and the sessions elect a new one', async () => {
    const port = await freePort();
    const a = await link(port);
    const b = await link(port);
    expect(await stopHub(port, TOKEN, false, log)).toBe(0);
    await until(() => [a.role, b.role].sort().join() === 'hub,remote');
  });

  it('without the token, it ends the process holding the port', { timeout: 10_000 }, async () => {
    const port = await freePort();
    const child = await hungHub(port);
    expect(await stopHub(port, undefined, false, log)).toBe(0);
    await exited(child);
    try {
      unlinkSync(lockPath(port));
    } catch {
      // gone
    }
  });
});
