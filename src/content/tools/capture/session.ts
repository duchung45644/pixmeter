import { i18n } from '#i18n';
import { screenshotName } from '../../../lib/capture/capture';
import { copyImage } from '../../../lib/ext/clipboard';
import { sendToBackground } from '../../../lib/ext/messaging';
import { mountUi } from '../../../ui/mount';
import { ownNodes } from '../../core/events';
import { routeKey, setCaptureKeyHandler } from '../../core/keys';
import { hideUi, onStop, type HideMode, sessionCtx, sessionSignal } from '../../core/session';
import { state } from '../../core/state.svelte';
import CaptureRoot from './CaptureRoot.svelte';
import { cap } from './state.svelte';

/** Capture session, port of unpacked/scripts/bd/capture/capture.js. */
let ui: { host: HTMLElement; shadow: ShadowRoot; remove(): void } | null = null;
let viewKey: ((e: KeyboardEvent) => boolean) | null = null;

/**
 * Two animation frames, or 100 ms when the tab is hidden: a background tab runs no animation
 * frames at all, so waiting on them alone would never end.
 */
export const frames = (): Promise<void> =>
  new Promise((r) => {
    const t = setTimeout(r, 100);
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        clearTimeout(t);
        r();
      }),
    );
  });
export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
/** After hiding our UI: two frames is not enough, captureVisibleTab still returned a frame with the
 * dock in it (80ms failed, 150ms passed in Chromium), so wait a little longer before grabbing. */
export const settle = async (): Promise<void> => {
  await frames();
  await sleep(200);
};
export const loadImg = (src: string): Promise<HTMLImageElement> =>
  new Promise((res, rej) => {
    const i = new Image();
    i.onload = () => res(i);
    i.onerror = rej;
    i.src = src;
  });
const toBlob = (c: HTMLCanvasElement): Promise<Blob> =>
  new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('toBlob'))), 'image/png'));

/** Key handler of the current view (the editor); Esc always closes first. */
export function setViewKey(fn: ((e: KeyboardEvent) => boolean) | null): void {
  viewKey = fn;
}

function onKey(e: KeyboardEvent): boolean {
  if (e.key === 'Escape') {
    closeCapture();
    return true;
  }
  return viewKey?.(e) ?? false;
}

/** Set while an agent shot runs: once it aborts (its call timed out), every later grab fails. */
let grabSignal: AbortSignal | null = null;
export function setGrabSignal(s: AbortSignal | null): void {
  grabSignal = s;
}

export async function grabVisible(): Promise<string> {
  grabSignal?.throwIfAborted();
  const r = await sendToBackground('capture_tab', null).catch(() => null);
  if (!r?.success) throw new Error('capture failed');
  return r.dataUrl;
}

let uiMode: HideMode = 'all';

/** Run fn with every `withHiddenUi` inside hiding only `mode` (the agent's shots keep the inspect state). */
export async function withUiMode<T>(mode: HideMode, fn: () => Promise<T>): Promise<T> {
  const was = uiMode;
  uiMode = mode;
  try {
    return await fn();
  } finally {
    uiMode = was;
  }
}

/**
 * Hide the extension UI (main host and capture host) while fn grabs the tab (capture.js:132): all
 * of it, or just the dock inside {@link withUiMode}('dock').
 */
export async function withHiddenUi<T>(fn: () => Promise<T>): Promise<T> {
  // an attribute, not style.display: WXT's `:host { all: initial !important }` beats inline styles
  const host = ui?.host;
  const was = host?.dataset.capture;
  if (host) host.dataset.capture = 'all'; // the capture editor never belongs in a shot
  hideUi(uiMode);
  await settle();
  try {
    return await fn();
  } finally {
    if (host) {
      if (was === undefined) delete host.dataset.capture;
      else host.dataset.capture = was;
    }
    if (!state.capturing) hideUi(null);
  }
}

/** `keepCapturing`: the next step (full page) follows at once, so the main UI stays hidden. */
export function closeCapture({ keepCapturing = false } = {}): void {
  setCaptureKeyHandler(null);
  viewKey = null;
  if (ui) {
    ownNodes.delete(ui.host);
    ui.remove();
    ui = null;
  }
  Object.assign(cap, { view: 'bar', snap: '', modeBar: true, element: null, sel: null });
  cap.editor.img = null;
  if (keepCapturing) return;
  hideUi(null);
  state.capturing = false;
}

/** Opens the capture session if needed (editor straight from element / full page capture). */
export async function ensureCapture(): Promise<boolean> {
  if (ui) return true;
  if (!state.capturing) {
    state.capturing = true;
    hideUi('all');
  }
  if (await mountCapture()) return true;
  closeCapture();
  return false;
}

/** Mounts the capture host showing CaptureRoot; capture state is already set. */
async function mountCapture(): Promise<boolean> {
  const signal = sessionSignal();
  const mounted = await mountUi(sessionCtx(), CaptureRoot, {}, { name: 'pixmeter-capture' });
  if (signal.aborted || !state.capturing) {
    mounted.remove();
    return false;
  }
  ui = mounted;
  ui.host.dataset.theme = state.theme;
  ownNodes.add(ui.host);
  // isolateEvents stops keydown at the shadow root, so route it from there too (like session.ts)
  ui.shadow.addEventListener('keydown', routeKey as EventListener, { signal });
  setCaptureKeyHandler(onKey);
  onStop(closeCapture);
  return true;
}

/** 4.07: freeze the screen once, then area mode is on right away. */
export async function openCaptureBar(opts: { element?: () => void } = {}): Promise<void> {
  if (state.capturing) return;
  state.capturing = true;
  hideUi('all');
  await settle();
  const snap = await grabVisible().catch(() => null);
  if (!snap || !state.capturing) return closeCapture();
  Object.assign(cap, {
    view: 'bar',
    snap,
    modeBar: true,
    element: opts.element ?? null,
    sel: null,
  });
  if (!(await mountCapture())) closeCapture();
}

/** White flash over the capture UI (legacy animateScreenshotEffect content.js:47765). */
export function flash(): void {
  if (!ui) return;
  const f = document.createElement('div');
  f.style.cssText = 'position:fixed;inset:0;pointer-events:none;background-color:#fff';
  ui.shadow.append(f);
  setTimeout(() => {
    f.style.transition = 'background-color 0.25s ease';
    f.style.backgroundColor = 'transparent';
    setTimeout(() => f.remove(), 250);
  }, 100);
}

export async function copyCanvas(c: HTMLCanvasElement): Promise<void> {
  if (!isSecureContext) throw new Error(i18n.t('capture.copyNeedsHttps'));
  if (!(await copyImage(toBlob(c)))) throw new Error(i18n.t('capture.failed'));
}

export async function saveCanvas(c: HTMLCanvasElement): Promise<void> {
  const url = URL.createObjectURL(await toBlob(c));
  const a = document.createElement('a');
  a.href = url;
  a.download = screenshotName(location.hostname, new Date());
  document.documentElement.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/** Run a copy/save action and show the result on the button itself (capture.js:167). */
export async function capAction(
  set: (label: string | null, disabled: boolean) => void,
  fn: () => Promise<void>,
  doneKey: 'capture.copied' | 'capture.saved',
  close: boolean,
): Promise<void> {
  set(null, true);
  try {
    await fn();
    set(i18n.t(doneKey), true);
    if (close) setTimeout(closeCapture, 700);
    else setTimeout(() => set(null, false), 1200);
  } catch (e) {
    const msg = (e as Error)?.message;
    set(msg === i18n.t('capture.copyNeedsHttps') ? msg : i18n.t('capture.failed'), true);
    setTimeout(() => set(null, false), 1500);
  }
}
