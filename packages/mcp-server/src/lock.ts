/**
 * Which process is the hub. The hub writes a small lock file (pid, port, version) in the temp
 * folder, so a newcomer that finds the hub hung, or `pixmeter-mcp stop`, knows what to end.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface HubLock {
  pid: number;
  port: number;
  version: string;
}

/** One file per user and port: another user's hub is not ours to end. */
export const lockPath = (port: number): string =>
  join(tmpdir(), `pixmeter-mcp-${process.getuid?.() ?? 'user'}-${port}.json`);

export function writeLock(port: number, version: string): void {
  try {
    writeFileSync(lockPath(port), JSON.stringify({ pid: process.pid, port, version }));
  } catch {
    // only a help for recovery: a hub without a lock file still works
  }
}

export function readLock(port: number): HubLock | null {
  try {
    const l = JSON.parse(readFileSync(lockPath(port), 'utf8')) as Partial<HubLock>;
    return Number.isSafeInteger(l.pid) && l.pid! > 0 && l.port === port
      ? { pid: l.pid!, port, version: typeof l.version === 'string' ? l.version : '' }
      : null;
  } catch {
    return null;
  }
}

/** Remove the lock file if this process wrote it. */
export function removeLock(port: number): void {
  if (readLock(port)?.pid !== process.pid) return;
  try {
    unlinkSync(lockPath(port));
  } catch {
    // already gone
  }
}

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Whether `pid` still looks like a Pixmeter MCP server, so a stale lock file whose pid was reused
 * never ends something else. Only Linux can tell (/proc); elsewhere the lock file is trusted.
 */
export function looksLikeHub(pid: number): boolean {
  let cmd: string;
  try {
    cmd = readFileSync(`/proc/${pid}/cmdline`, 'utf8');
  } catch {
    return process.platform !== 'linux' && alive(pid);
  }
  return /pixmeter|mcp-server/i.test(cmd);
}

const gone = async (pid: number, ms: number): Promise<boolean> => {
  const end = Date.now() + ms;
  while (alive(pid)) {
    if (Date.now() > end) return false;
    await new Promise((r) => setTimeout(r, 50));
  }
  return true;
};

/** End a process: SIGTERM, then SIGKILL if it is still there after `graceMs` (a hung event loop). */
export async function endProcess(pid: number, graceMs = 2000): Promise<boolean> {
  if (pid === process.pid) return false;
  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    return !alive(pid);
  }
  if (await gone(pid, graceMs)) return true;
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    // ended in between
  }
  return gone(pid, 2000);
}

/** The process listening on `port` on this machine, from the OS (hubs older than the lock file). */
export function portOwner(port: number): number | null {
  const run = (cmd: string, args: string[]) => {
    try {
      return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      return '';
    }
  };
  let pid: number | undefined;
  if (process.platform === 'win32') {
    const line = run('netstat', ['-ano', '-p', 'tcp'])
      .split(/\r?\n/)
      .find((l) => new RegExp(`:${port}\\s.*LISTENING`).test(l));
    pid = Number(line?.trim().split(/\s+/).pop());
  } else {
    pid = Number(
      run('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'])
        .trim()
        .split('\n')[0],
    );
    if (!pid) pid = Number(/pid=(\d+)/.exec(run('ss', ['-ltnpH', `sport = :${port}`]))?.[1]);
  }
  return pid && Number.isSafeInteger(pid) && pid > 0 ? pid : null;
}
