/**
 * The design overlay for the agent: read the images the user placed (get_overlay), place a mockup
 * (set_overlay) and compare the page with it pixel by pixel (compare_overlay). Everything is in
 * CSS px: the design is drawn at its overlay scale and the page capture is brought down to 1 px per
 * CSS px, so every difference maps straight back to an element on the page.
 */
import {
  bestShift,
  diffMask,
  diffRegions,
  meanColor,
  type Region,
} from '../../lib/capture/overlay-diff';
import type { McpPayloads } from '../../lib/mcp/protocol';
import { isOwn } from '../core/events';
import { state } from '../core/state.svelte';
import { frames, loadImg } from '../tools/capture/session';
import {
  addImage,
  overlayEntries,
  setOn,
  updateImage,
  withOverlayHidden,
  type Entry,
} from '../tools/overlay';
import { overlay } from '../tools/overlay/images.svelte';
import { elementOf, fail, type Commands } from './command';
import { rectOf, short } from './inspect';
import { capturing, encode, grabTab } from './shot';

const r2 = (n: number) => Math.round(n * 100) / 100;

/** Where image `e` sits in the viewport now, in CSS px. */
function placeOf({ o, img }: Entry) {
  const s = o.scale / 100;
  return {
    left: o.fixed ? o.x : o.x - scrollX,
    top: o.fixed ? o.y : o.y - scrollY,
    width: (img.naturalWidth || 1) * s,
    height: (img.naturalHeight || 1) * s,
    s,
  };
}

function describe(e: Entry, i: number) {
  const p = placeOf(e);
  return {
    index: i,
    selected: i === overlay.sel,
    // page px (scroll with the page) unless pinned to the screen
    position: { x: r2(e.o.x), y: r2(e.o.y), pinnedToScreen: e.o.fixed },
    size: { width: r2(p.width), height: r2(p.height) },
    natural: { width: e.img.naturalWidth, height: e.img.naturalHeight },
    scale: e.o.scale,
    opacity: e.o.opacity,
    mode: e.o.mode,
    visible: e.o.visible,
    viewportRect: { x: r2(p.left), y: r2(p.top), width: r2(p.width), height: r2(p.height) },
  };
}

/** Sizes that decide whether the design and the page can line up at all; facts, no advice. */
function sizes(e: Entry) {
  const p = placeOf(e);
  return {
    designWidth: r2(p.width),
    designHeight: r2(p.height),
    viewportWidth: innerWidth,
    viewportHeight: innerHeight,
    devicePixelRatio,
    designToViewportWidth: r2(p.width / innerWidth),
  };
}

const pick = (i: number | undefined): [Entry, number] => {
  const list = overlayEntries();
  const n = i ?? (overlay.sel >= 0 ? overlay.sel : 0);
  const e = list[n];
  if (!e)
    return fail(
      list.length
        ? `No overlay image ${n} (there are ${list.length}; see get_overlay).`
        : 'No overlay image. Call set_overlay with referencePath, or ask the user to drop the mockup into the Overlay tool (key O).',
    );
  return [e, n];
};

const canvas = (w: number, h: number) => {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
};

/** The element under the middle of a region (viewport px), ours skipped. */
function elementAt(x: number, y: number): Element | null {
  return document.elementsFromPoint(x, y).find((n) => !isOwn(n)) ?? null;
}

async function compareOverlay(p: McpPayloads['compare_overlay']) {
  if (state.responsiveOn)
    return fail('compare_overlay works on the page itself; exit responsive mode first.');
  const [e, index] = pick(p.index);
  let at = placeOf(e);
  const offScreen = () =>
    at.top >= innerHeight ||
    at.top + at.height <= 0 ||
    at.left >= innerWidth ||
    at.left + at.width <= 0;
  if (offScreen() && !e.o.fixed) {
    scrollTo({ left: scrollX, top: Math.max(0, e.o.y), behavior: 'instant' });
    await frames();
    at = placeOf(e);
  }
  // the part of the design on screen, in whole CSS px
  const x0 = Math.max(0, Math.ceil(at.left));
  const y0 = Math.max(0, Math.ceil(at.top));
  const x1 = Math.min(innerWidth, Math.floor(at.left + at.width));
  const y1 = Math.min(innerHeight, Math.floor(at.top + at.height));
  const W = x1 - x0;
  const H = y1 - y0;
  if (W < 1 || H < 1) return fail('The overlay image is not on screen; scroll to it and retry.');

  const shot = await capturing(false, () =>
    withOverlayHidden(async () => {
      await frames();
      return grabTab();
    }),
  );
  const pageC = canvas(W, H);
  const pg = pageC.getContext('2d', { willReadFrequently: true })!;
  pg.imageSmoothingQuality = 'high';
  pg.drawImage(shot.img, x0 * shot.k, y0 * shot.k, W * shot.k, H * shot.k, 0, 0, W, H);
  const designC = canvas(W, H);
  const dg = designC.getContext('2d', { willReadFrequently: true })!;
  dg.fillStyle = '#fff'; // a transparent mockup sits on a white page
  dg.fillRect(0, 0, W, H);
  dg.imageSmoothingQuality = 'high';
  dg.drawImage(e.img, (x0 - at.left) / at.s, (y0 - at.top) / at.s, W / at.s, H / at.s, 0, 0, W, H);
  const a = pg.getImageData(0, 0, W, H).data;
  const b = dg.getImageData(0, 0, W, H).data;

  const { mask, count } = diffMask(a, b, W, H, p.threshold);
  const regions = diffRegions(mask, W, H, { minPixels: p.minPixels, limit: p.limit });
  const percent = r2((count / (W * H)) * 100);
  const coverage = r2(((W * H) / (at.width * at.height)) * 100);
  const notes: string[] = [];
  if (coverage < 99.5)
    notes.push(
      `Only ${coverage}% of the design is on screen and was compared; scroll_page and call compare_overlay again for the rest.`,
    );
  const out = {
    overlay: describe(e, index),
    compared: { x: x0, y: y0, width: W, height: H, unit: 'viewport CSS px' },
    coverage,
    differentPixels: count,
    diffPercent: percent,
    threshold: p.threshold,
    regions: regions.map((r) => region(r, a, b, W, H, x0, y0, p.threshold)),
    sizes: sizes(e),
    ...(notes.length && { notes }),
    fields:
      'regions: where the page and the design differ, by size, in viewport CSS px. element: what is on the page there. ' +
      'bestShift: the move within ±8 px of the page content that lines it up best with the design, and the percent of the ' +
      "region's difference that move removes (low: the content differs, not its place). colors: average colour of the region " +
      'on the page and in the design. A pixel diff is evidence, not a verdict: fonts, images and anti-aliasing never match exactly.',
  };
  if (!p.diffImage) return out;
  // the design faded, page differences in red
  const img = dg.getImageData(0, 0, W, H);
  for (let i = 0, q = 0; q < mask.length; q++, i += 4)
    if (mask[q]) img.data.set([255, 0, 0, 255], i);
    else for (let c = 0; c < 3; c++) img.data[i + c] = 255 - (255 - img.data[i + c]!) * 0.3;
  const out2 = canvas(W, H);
  out2.getContext('2d')!.putImageData(img, 0, 0);
  const enc = encode(out2);
  return { dataUrl: enc.dataUrl, mimeType: enc.mimeType, ...out };
}

function region(
  r: Region,
  page: Uint8ClampedArray,
  design: Uint8ClampedArray,
  W: number,
  H: number,
  x0: number,
  y0: number,
  threshold: number,
) {
  const el = elementAt(x0 + r.x + r.width / 2, y0 + r.y + r.height / 2);
  const shift = bestShift(page, design, W, H, r, threshold);
  return {
    rect: { x: x0 + r.x, y: y0 + r.y, width: r.width, height: r.height },
    differentPixels: r.pixels,
    share: r2((r.pixels / (r.width * r.height)) * 100),
    element: el ? { ...short(el), rect: rectOf(el) } : null,
    bestShift: { x: shift.dx, y: shift.dy, explains: r2((1 - shift.remaining) * 100) },
    colors: { page: meanColor(page, W, r), design: meanColor(design, W, r) },
  };
}

async function setOverlay(p: McpPayloads['set_overlay']) {
  let i = p.index;
  if (p.referenceDataUrl) {
    if (overlayEntries().length >= 5)
      return fail('The overlay holds 5 images at most; remove one in the Overlay panel first.');
    const img = await loadImg(p.referenceDataUrl).catch(() =>
      fail('The reference image could not be read.'),
    );
    if (!state.overlayOn) setOn(true);
    addImage(p.referenceDataUrl, { width: img.naturalWidth, height: img.naturalHeight }, img);
    i = overlayEntries().length - 1;
    // a full-width @2x export shows at half size, so 1 design px = 1 CSS px
    const scale = p.scale ?? (img.naturalWidth >= innerWidth * 1.8 ? 50 : 100);
    updateImage(i, { x: 0, y: 0, scale, opacity: 50, fixed: false });
  } else {
    pick(i);
    i ??= overlay.sel >= 0 ? overlay.sel : 0;
    if (!state.overlayOn) setOn(true);
  }
  const patch: Partial<Entry['o']> = {};
  if (p.elementId) {
    const r = elementOf(p.elementId).getBoundingClientRect();
    Object.assign(patch, { x: r.left + scrollX, y: r.top + scrollY, fixed: false });
  }
  if (p.x !== undefined) Object.assign(patch, { x: p.x, fixed: false });
  if (p.y !== undefined) Object.assign(patch, { y: p.y, fixed: false });
  if (p.scale !== undefined) patch.scale = p.scale;
  if (p.opacity !== undefined) patch.opacity = p.opacity;
  if (p.mode) patch.mode = p.mode;
  if (p.visible !== undefined) patch.visible = p.visible;
  updateImage(i, patch);
  const e = overlayEntries()[i]!;
  return { ...describe(e, i), sizes: sizes(e) };
}

export const overlayCommands: Commands = {
  get_overlay: () => ({
    on: state.overlayOn,
    viewport: { width: innerWidth, height: innerHeight, scrollX, scrollY },
    images: overlayEntries().map(describe),
    unit: 'CSS px; position is in page px unless pinnedToScreen',
  }),
  set_overlay: setOverlay,
  compare_overlay: compareOverlay,
};
