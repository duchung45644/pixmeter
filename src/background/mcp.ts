/**
 * MCP in the background (Đợt 8): the socket's lifecycle, the status every page shows, and the
 * command router. Legacy: background.js:2322 (F), :2810 (V), :2919 (`target: 'mcp'`, removed).
 */
import { browser, type Browser } from '#imports';
import {
  CALL_TIMEOUT_MS,
  connectPrompt,
  ERR,
  SLOW_TIMEOUT_MS,
  SHOT_TYPES,
  SLOW_TYPES,
  timeoutError,
  validateCall,
  type CallOutcome,
  type McpPageType,
  type McpPayloads,
} from '../lib/mcp/protocol';
import { tailwindClasses } from '../lib/css/tailwind';
import { IDLE_STATUS, toStatus, type McpStatus } from '../lib/mcp/status';
import {
  sendToFrame,
  sendToOptions,
  withTimeout,
  type BackgroundApi,
  type Handlers,
} from '../lib/ext/messaging';
import { ensureToken, mcpAutoEnable, mcpIntent, mcpToken } from '../lib/ext/settings';
import { fetchStylesheet, isAllowedStylesheetUrl } from '../lib/ext/stylesheet-fetch';
import { isInjectable } from '../lib/ext/tabs';
import { McpSocket, type McpSocketOptions } from './mcp-socket';
import { activateTab } from './panels';

let socket: McpSocket | null = null;
let intent = false;
let status: McpStatus = IDLE_STATUS;
const onCall: McpSocketOptions['onCall'] = (c, reply) =>
  void handleCall(c.command, c.payload).then(reply, (e: unknown) =>
    reply({ ok: false, error: String((e as Error)?.message ?? e) }),
  );

/** Is Pixmeter on in this tab's top frame? Only those tabs see MCP at all (Q4 a). */
export async function isPixmeterTab(tabId: number): Promise<boolean> {
  const r = await sendToFrame(tabId, 0, 'ping').catch(() => undefined);
  return r?.active === true;
}

/** Web-page tabs (Pixmeter can run there) with whether it is on, in tab order. */
async function injectableTabs(): Promise<{ tab: Browser.tabs.Tab; on: boolean }[]> {
  const tabs = (await browser.tabs.query({})).filter(
    (t) => t.id !== undefined && !t.discarded && isInjectable(t.url),
  );
  const on = await Promise.all(tabs.map((t) => isPixmeterTab(t.id!)));
  return tabs.map((tab, i) => ({ tab, on: on[i]! }));
}

/** Tabs with Pixmeter on, in tab order. */
export async function pixmeterTabs(): Promise<Browser.tabs.Tab[]> {
  return (await injectableTabs()).filter((t) => t.on).map((t) => t.tab);
}

// ---------------------------------------------------------------- agent turns Pixmeter on

/** Turns Pixmeter on in a tab the way the toolbar icon does (set by the background entry). */
let enableTab: ((tabId: number) => Promise<void>) | null = null;
export function setTabEnabler(fn: (tabId: number) => Promise<void>): void {
  enableTab = fn;
}

/** The user's switch is on and `<all_urls>` is still granted (both are needed to inject anywhere). */
export async function agentMayEnable(): Promise<boolean> {
  if (!(await mcpAutoEnable.getValue().catch(() => false))) return false;
  return browser.permissions.contains({ origins: ['<all_urls>'] }).catch(() => false);
}

const ENABLE_WAIT_MS = 5000;
const LOAD_WAIT_MS = 20_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** After switching to a tab for a screenshot, before the page has painted. */
const SHOW_TAB_MS = 300;

/** The tab once it has finished loading, or why not (closed, or still loading after `ms`). */
async function waitForLoad(
  tabId: number,
  ms = LOAD_WAIT_MS,
): Promise<{ tab: Browser.tabs.Tab } | { error: string }> {
  const end = Date.now() + ms;
  for (;;) {
    const tab = await browser.tabs.get(tabId).catch(() => undefined);
    if (!tab) return { error: `No tab with id ${tabId}.` };
    if (tab.status !== 'loading' && !tab.discarded) return { tab };
    if (Date.now() > end)
      return {
        error: `Tab ${tabId} is still loading (status: ${tab.status ?? 'unknown'}). Call enable_tab again once the page has loaded; it is safe to repeat.`,
      };
    await sleep(POLL_MS);
  }
}

/** Enables in flight, per tab: a second call for the same tab shares the first one (no double toggle). */
const enabling = new Map<number, Promise<CallOutcome>>();

/** Turn Pixmeter on in the tab (no-op when on); resolves once the page answers. */
function turnOn(tabId: number): Promise<CallOutcome> {
  const running = enabling.get(tabId);
  if (running) return running;
  const p = doTurnOn(tabId).finally(() => enabling.delete(tabId));
  enabling.set(tabId, p);
  return p;
}

async function doTurnOn(tabId: number): Promise<CallOutcome> {
  let tab = await browser.tabs.get(tabId).catch(() => undefined);
  if (!tab) return fail(`No tab with id ${tabId}.`);
  if (!tab.discarded && isInjectable(tab.url) === false) return fail(ERR.notInjectable);
  if (tab.status !== 'loading' && !tab.discarded && (await isPixmeterTab(tabId)))
    return { ok: true, data: { success: true, alreadyOn: true } };
  if (!(await agentMayEnable())) return fail(ERR.autoEnableOff);
  if (!enableTab)
    return fail('Pixmeter is still starting in the browser; call enable_tab again in a second.');
  if (tab.discarded) {
    // the browser unloaded it to save memory: reload it in place (it stays in the background)
    try {
      await browser.tabs.reload(tabId);
    } catch {
      return fail(
        `Tab ${tabId} was unloaded by the browser to save memory and could not be reloaded; call focus_tab or open_tab with its URL.`,
      );
    }
  }
  const loaded = await waitForLoad(tabId);
  if ('error' in loaded) return fail(loaded.error);
  tab = loaded.tab;
  if (!isInjectable(tab.url))
    return fail(`${ERR.notInjectable} (tabId ${tabId}, url ${tab.url ?? ''})`);
  if (await isPixmeterTab(tabId)) return { ok: true, data: { success: true, alreadyOn: true } };
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await enableTab(tabId);
    } catch (e) {
      const now = await browser.tabs.get(tabId).catch(() => undefined);
      if (attempt === 0 && now?.status === 'loading') {
        // the page navigated while we injected: wait for the new page and try once more
        if ('error' in (await waitForLoad(tabId))) break;
        continue;
      }
      return fail(
        `Could not turn Pixmeter on in tab ${tabId}: ${String((e as Error)?.message ?? e)}`,
      );
    }
    let end = Date.now() + ENABLE_WAIT_MS;
    while (Date.now() < end) {
      if (await isPixmeterTab(tabId))
        return { ok: true, data: { success: true, alreadyOn: false } };
      const now = await browser.tabs.get(tabId).catch(() => undefined);
      if (!now) return fail(`Tab ${tabId} was closed.`);
      if (now.status === 'loading') end = Math.max(end, Date.now() + ENABLE_WAIT_MS);
      await sleep(POLL_MS);
    }
    break; // toggling again could switch it off if the first one is only slow
  }
  const last = await browser.tabs.get(tabId).catch(() => undefined);
  return fail(
    `Pixmeter did not start on tab ${tabId} in time (page status: ${last?.status ?? 'closed'}). Calling enable_tab again is safe; if it keeps failing, ask the user to reload the page.`,
  );
}

/**
 * Open a page in a new tab and turn Pixmeter on there (the agent's way to get a tab of its own when
 * the one it wanted is taken). The tab is made active: the screenshot grabs the visible tab.
 */
async function openTab({ url }: McpPayloads['open_tab']): Promise<CallOutcome> {
  if (!(await agentMayEnable())) return fail(ERR.autoEnableOff);
  const made = await browser.tabs.create({ url, active: true }).catch(() => undefined);
  const tabId = made?.id;
  if (tabId === undefined) return fail('Could not open a new tab.');
  const loaded = await waitForLoad(tabId);
  if ('error' in loaded) return fail(loaded.error);
  const { tab } = loaded;
  if (!isInjectable(tab.url))
    return fail(`${ERR.notInjectable} (tabId ${tabId}, url ${tab.url ?? ''})`);
  const on = await turnOn(tabId);
  if (!on.ok) return on;
  return {
    ok: true,
    data: { success: true, tabId, url: tab.url ?? null, title: tab.title ?? null },
  };
}

/** Status → every Pixmeter tab and the settings page (10.03). The token is never in it. */
async function broadcast(s: McpStatus): Promise<void> {
  void sendToOptions('mcp_status', s).catch(() => {});
  const tabs = await browser.tabs.query({}).catch(() => []);
  for (const t of tabs)
    if (t.id !== undefined && isInjectable(t.url))
      void sendToFrame(t.id, 0, 'mcp_status', s).catch(() => {});
}

function update(): void {
  const next = toStatus(
    intent,
    socket?.snapshot ?? { state: 'idle', serverVersion: null, client: null },
  );
  if (JSON.stringify(next) === JSON.stringify(status)) return;
  status = next;
  void broadcast(next);
}

function ensureSocket(): McpSocket {
  socket ??= new McpSocket({
    token: ensureToken,
    extVersion: browser.runtime.getManifest().version,
    onCall,
    onChange: update,
  });
  return socket;
}

/** Follow the stored intent: on → dial (unless already), off → close now. */
function applyIntent(on: boolean, retryNow = false): void {
  const was = intent;
  intent = on;
  if (on) {
    if (!was || retryNow || socket?.snapshot.state === 'idle') ensureSocket().start();
  } else socket?.stop();
  update();
}

export async function connect(): Promise<McpStatus> {
  await ensureToken();
  await mcpIntent.setValue(true);
  applyIntent(true, true); // a pressed Connect retries at once (Q5), even after a reject
  return status;
}

export async function disconnect(): Promise<McpStatus> {
  await mcpIntent.setValue(false);
  applyIntent(false);
  return status;
}

/**
 * Prompt with the token (Q3 a), only for our own pages: the settings page (no tab) or the top
 * frame of a tab where Pixmeter is on (the dock popover).
 */
export async function prompt(sender: Browser.runtime.MessageSender): Promise<string | null> {
  if (sender.id !== browser.runtime.id) return null;
  const tabId = sender.tab?.id;
  if (tabId === undefined) {
    if (!sender.url?.startsWith(browser.runtime.getURL('/'))) return null;
  } else if (sender.frameId !== 0 || !(await isPixmeterTab(tabId))) return null;
  const token = (await mcpToken.getValue()) ?? (await ensureToken());
  return connectPrompt(token, browser.runtime.id);
}

/** Worker start: reconnect when the user left MCP on (10.04); follow changes from elsewhere. */
export function initMcp(): void {
  let changed = false; // a change seen first beats the (older) startup read
  mcpIntent.watch((on) => {
    changed = true;
    applyIntent(on === true);
  });
  void mcpIntent.getValue().then(
    (on) => changed || applyIntent(on),
    () => {},
  );
}

export const mcpHandlers: Pick<
  Handlers<BackgroundApi>,
  'mcp_status' | 'mcp_connect' | 'mcp_disconnect' | 'mcp_prompt'
> = {
  mcp_status: () => status,
  mcp_connect: () => connect(),
  mcp_disconnect: () => disconnect(),
  mcp_prompt: (sender) => prompt(sender),
};

// ---------------------------------------------------------------- router

/** Legacy N / j: a tab that left responsive mode reloads; calls wait for it (10.02). */
const RELOAD_WINDOW_MS = 15_000;
const RELOAD_WAIT_MS = 10_000;
const POLL_MS = 250;
const reloading = new Map<number, number>();

const fail = (error: string): CallOutcome => ({ ok: false, error });

/** Wait for Pixmeter to come back in a tab that is reloading after exit_responsive_mode. */
async function waitForReload(tabId: number): Promise<boolean> {
  const at = reloading.get(tabId);
  if (at === undefined || Date.now() - at > RELOAD_WINDOW_MS) {
    reloading.delete(tabId);
    return false;
  }
  const end = Date.now() + RELOAD_WAIT_MS;
  while (Date.now() < end) {
    await new Promise((r) => setTimeout(r, POLL_MS));
    if (await isPixmeterTab(tabId)) return true;
  }
  return false;
}

/** Port of q / V (background.js:2810): one command into the tab's top frame, with a timeout. */
export async function forwardToTab(
  type: McpPageType,
  payload: { tabId: number },
): Promise<CallOutcome> {
  const { tabId } = payload;
  const tab = await browser.tabs.get(tabId).catch(() => undefined);
  if (!tab) return fail(`No tab with id ${tabId}.`);
  if (!(await isPixmeterTab(tabId)) && !(await waitForReload(tabId))) {
    // the user allowed it: turn Pixmeter on instead of failing (e.g. after a click navigated)
    if (!(await agentMayEnable())) return fail(ERR.tabInactiveHint);
    const on = await turnOn(tabId);
    if (!on.ok) return on;
  }
  if (type === 'exit_responsive_mode') reloading.set(tabId, Date.now());
  if (SHOT_TYPES.includes(type) && !tab.active) {
    // the browser captures only the tab on screen, and a hidden tab runs no animation frames
    await browser.tabs.update(tabId, { active: true }).catch(() => {});
    await sleep(SHOW_TAB_MS);
  }
  const ms = SLOW_TYPES.includes(type) ? SLOW_TIMEOUT_MS : CALL_TIMEOUT_MS;
  return withTimeout(
    sendToFrame(tabId, 0, 'mcp_call', type, payload).then(
      (v) => v ?? fail('Empty response from content script.'),
      () => fail(ERR.tabInactiveHint), // tab closed or navigated mid-call
    ),
    ms,
    () => fail(timeoutError(type)),
  );
}

async function listTabs(): Promise<CallOutcome> {
  const all = await agentMayEnable();
  const tabs = (await injectableTabs()).filter((t) => all || t.on);
  return {
    ok: true,
    data: {
      tabs: tabs.map(({ tab: t, on }) => ({
        tabId: t.id!,
        title: t.title ?? null,
        url: t.url ?? null,
        active: !!t.active,
        enabled: on,
      })),
      // tells the agent whether it may turn Pixmeter on by itself
      canEnable: all,
    },
  };
}

async function focusTab({ tabId }: McpPayloads['focus_tab']): Promise<CallOutcome> {
  if (!(await isPixmeterTab(tabId))) {
    if (!(await agentMayEnable())) return fail(ERR.tabInactive);
    const on = await turnOn(tabId);
    if (!on.ok) return on;
  }
  try {
    await activateTab(tabId);
    return { ok: true, data: { success: true } };
  } catch (e) {
    return fail(String((e as Error)?.message ?? e));
  }
}

/** compare_styles with the other element in another tab: read both, then diff here. */
async function compareAcrossTabs(c: McpPayloads['compare_styles']): Promise<CallOutcome> {
  const properties = c.properties!;
  const read = (tabId: number, id: string, pseudo: McpPayloads['compare_styles']['pseudo']) =>
    forwardToTab('get_computed_styles', {
      tabId,
      elementIds: [id],
      properties,
      ...(pseudo && { pseudo }),
    } as McpPayloads['get_computed_styles']);
  const [ra, rb] = await Promise.all([
    read(c.tabId, c.elementId, c.pseudo),
    read(c.otherTabId!, c.otherElementId, c.otherPseudo ?? c.pseudo),
  ]);
  if (!ra.ok) return ra;
  if (!rb.ok) return fail(`Other tab (${c.otherTabId}): ${rb.error}`);
  type Read = { elements: ({ styles?: Record<string, string>; error?: string } & object)[] };
  const ea = (ra.data as Read).elements[0]!;
  const eb = (rb.data as Read).elements[0]!;
  if (ea.error) return fail(ea.error);
  if (eb.error) return fail(`Other tab (${c.otherTabId}): ${eb.error}`);
  const differences = properties
    .filter((k) => ea.styles![k] !== eb.styles![k])
    .map((property) => ({ property, a: ea.styles![property], b: eb.styles![property] }));
  const brief = ({ styles: _, ...rest }: typeof ea & { styles?: unknown }) => rest; // eslint-disable-line @typescript-eslint/no-unused-vars
  const a = brief(ea);
  const b = brief(eb);
  return {
    ok: true,
    data: {
      a: { tabId: c.tabId, ...a },
      b: { tabId: c.otherTabId, ...b },
      compared: properties.length,
      identical: !differences.length,
      differences,
    },
  };
}

async function stylesheet({ url }: McpPayloads['fetch_stylesheet']): Promise<CallOutcome> {
  if (!isAllowedStylesheetUrl(url)) return fail(ERR.stylesheetBlocked);
  const r = await fetchStylesheet(url);
  return r.ok ? { ok: true, data: { text: r.text, finalUrl: r.finalUrl } } : fail(r.error);
}

/**
 * Port of F (background.js:2322) for an authenticated call: validate, then answer here or in the
 * tab. There is no other way in (the legacy `runtime.onMessage` `target: 'mcp'` path is gone).
 */
export async function handleCall(type: string, payload: unknown): Promise<CallOutcome> {
  const v = validateCall(type, payload);
  if (!v.ok) return fail(v.error);
  const p = v.payload;
  switch (type) {
    case 'list_tabs':
      return listTabs();
    case 'focus_tab':
      return focusTab(p as McpPayloads['focus_tab']);
    case 'fetch_stylesheet':
      return stylesheet(p as McpPayloads['fetch_stylesheet']);
    case 'open_tab':
      return openTab(p as McpPayloads['open_tab']);
    case 'enable_tab':
      return turnOn((p as McpPayloads['enable_tab']).tabId);
    case 'compare_styles': {
      const c = p as McpPayloads['compare_styles'];
      if (c.otherTabId === undefined || c.otherTabId === c.tabId)
        return forwardToTab('compare_styles', c);
      return compareAcrossTabs(c);
    }
    case 'get_tailwind': {
      // the content script returns only `css`; the converter lives here, not in content.js
      const r = await forwardToTab('get_tailwind', p as { tabId: number });
      if (!r.ok) return r;
      const { css } = r.data as { css: Record<string, string> };
      return { ok: true, data: { tailwind: tailwindClasses(css), css } };
    }
    default:
      return forwardToTab(type as McpPageType, p as { tabId: number });
  }
}

/** Tests only. */
export function resetMcp(): void {
  reloading.clear();
  socket?.stop();
  socket = null;
  intent = false;
  status = IDLE_STATUS;
}
