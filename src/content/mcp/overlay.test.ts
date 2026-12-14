import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { layer } from '../core/overlay';
import { sessionSignal, stopSession } from '../core/session';
import { state } from '../core/state.svelte';
import { addImage, initOverlay } from '../tools/overlay';
import { initSidePanelBridge } from '../sidepanel/bridge.svelte';
import { runMcp } from '.';

vi.mock('../../lib/ext/messaging', async (orig) => ({
  ...(await orig<typeof import('../../lib/ext/messaging')>()),
  sendToSidePanel: vi.fn(async () => undefined),
  sendToBackground: vi.fn(async () => undefined),
}));

beforeEach(async () => {
  const host = document.body.appendChild(document.createElement('pixmeter-ui'));
  host.attachShadow({ mode: 'open' }).append(layer);
  state.active = true;
  sessionSignal();
  await initSidePanelBridge();
  initOverlay();
});
afterEach(() => {
  stopSession();
  state.active = false;
  state.overlayOn = false;
  document.body.replaceChildren();
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const ok = async (type: Parameters<typeof runMcp>[0], payload: object): Promise<any> => {
  const r = await runMcp(type, { tabId: 1, ...payload });
  if (!r.ok) throw new Error(r.error);
  return r.data;
};
/** An overlay image with a known natural size (happy-dom decodes nothing). */
function image(width: number, height: number) {
  const img = new Image();
  Object.defineProperties(img, {
    naturalWidth: { value: width },
    naturalHeight: { value: height },
  });
  addImage('data:image/png;base64,AA', { width, height }, img);
}

it('get_overlay lists the images with their page position and CSS size', async () => {
  expect((await ok('get_overlay', {})).images).toEqual([]);
  image(800, 600);
  const d = await ok('get_overlay', {});
  expect(d.images).toHaveLength(1);
  expect(d.images[0]).toMatchObject({ index: 0, selected: true, natural: { width: 800 } });
});

it('set_overlay moves and scales an image, and warns when the widths cannot match', async () => {
  image(2 * innerWidth, 600);
  const d = await ok('set_overlay', { index: 0, x: 0, y: 40, scale: 100 });
  expect(d).toMatchObject({ position: { x: 0, y: 40 }, scale: 100 });
  expect(d.sizes).toMatchObject({ designToViewportWidth: 2, viewportWidth: innerWidth });
  const half = await ok('set_overlay', { index: 0, scale: 50 });
  expect(half.size.width).toBe(innerWidth);
  expect(half.sizes.designToViewportWidth).toBe(1);
  expect(state.overlayOn).toBe(true);
});

it('compare_overlay asks for an image first', async () => {
  const r = await runMcp('compare_overlay', {
    tabId: 1,
    threshold: 0.1,
    minPixels: 16,
    limit: 15,
    diffImage: false,
  });
  expect(r).toMatchObject({ ok: false, error: expect.stringContaining('set_overlay') });
});
