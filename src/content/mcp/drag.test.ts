import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { layer } from '../core/overlay';
import { sessionSignal, stopSession } from '../core/session';
import { state } from '../core/state.svelte';
import { elementId, initSidePanelBridge } from '../sidepanel/bridge.svelte';
import { runMcp } from '.';

vi.mock('../../lib/ext/messaging', async (orig) => ({
  ...(await orig<typeof import('../../lib/ext/messaging')>()),
  sendToSidePanel: vi.fn(async () => undefined),
  sendToBackground: vi.fn(async () => undefined),
}));

const rect = (left: number, top: number, width: number, height: number) =>
  ({
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON() {},
  }) as DOMRect;
const add = (attrs: Record<string, string>, r: DOMRect) => {
  const e = document.body.appendChild(document.createElement('div'));
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  e.getBoundingClientRect = () => r;
  e.scrollIntoView = () => {};
  return e;
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
const drag = async (payload: object) => {
  const r = await runMcp('drag_element', { tabId: 1, steps: 3, ...payload });
  return r.ok ? (r.data as Json) : r;
};

beforeEach(async () => {
  const host = document.body.appendChild(document.createElement('pixmeter-ui'));
  host.attachShadow({ mode: 'open' }).append(layer);
  state.active = true;
  sessionSignal();
  await initSidePanelBridge();
});
afterEach(() => {
  stopSession();
  state.active = false;
  document.body.replaceChildren();
});

it('a plain element gets pointer events: down, moves, up at the end', async () => {
  const handle = add({}, rect(0, 0, 20, 20));
  const track = add({}, rect(100, 0, 100, 20));
  let hit: Element = handle;
  document.elementsFromPoint = () => [hit, document.body];
  const seen: string[] = [];
  for (const t of ['pointerdown', 'pointermove', 'pointerup'])
    document.addEventListener(t, (e) =>
      seen.push(`${t}@${Math.round((e as PointerEvent).clientX)}`),
    );
  const move = vi.spyOn(document, 'elementsFromPoint').mockImplementation((x) => {
    hit = x > 50 ? track : handle;
    return [hit, document.body];
  });
  const r = await drag({ elementId: elementId(handle), to: { x: 150, y: 10 } });
  expect(r.mode).toBe('pointer');
  expect(seen[0]).toBe('pointerdown@10');
  expect(seen.filter((s) => s.startsWith('pointermove'))).toHaveLength(3);
  expect(seen.at(-1)).toBe('pointerup@150');
  expect(r.endedOn.id).toBe(elementId(track));
  move.mockRestore();
});

it('a draggable element gets the HTML5 drag events and a drop when the target accepts', async () => {
  const card = add({ draggable: 'true' }, rect(0, 0, 40, 40));
  const zone = add({}, rect(200, 200, 100, 100));
  document.elementsFromPoint = (x) => [x > 100 ? zone : card, document.body];
  const seen: string[] = [];
  for (const t of ['dragstart', 'dragover', 'drop', 'dragend']) {
    card.addEventListener(t, () => seen.push(t));
    zone.addEventListener(t, () => seen.push(`zone:${t}`));
  }
  zone.addEventListener('dragover', (e) => e.preventDefault()); // accepts the drop
  const r = await drag({ elementId: elementId(card), toElementId: elementId(zone) });
  expect(r.mode).toBe('html5');
  expect(r.dropAccepted).toBe(true);
  expect(seen).toContain('dragstart');
  expect(seen).toContain('zone:drop');
  expect(seen.at(-1)).toBe('dragend');
});

it('no drop when the target does not accept it', async () => {
  const card = add({ draggable: 'true' }, rect(0, 0, 40, 40));
  const zone = add({}, rect(200, 200, 100, 100));
  document.elementsFromPoint = (x) => [x > 100 ? zone : card, document.body];
  const dropped: string[] = [];
  zone.addEventListener('drop', () => dropped.push('drop'));
  const r = await drag({ elementId: elementId(card), toElementId: elementId(zone) });
  expect(r.dropAccepted).toBe(false);
  expect(dropped).toEqual([]);
});

it('refuses an end point outside the viewport', async () => {
  const a = add({}, rect(0, 0, 20, 20));
  document.elementsFromPoint = () => [a, document.body];
  const r = await drag({ elementId: elementId(a), to: { x: 99999, y: 5 } });
  expect(r).toMatchObject({ ok: false });
  expect((r as { error: string }).error).toMatch(/outside the viewport/);
});
