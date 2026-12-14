import { describe, expect, it } from 'vitest';
import { bestShift, diffMask, diffRegions, meanColor } from './overlay-diff';

const W = 60;
const H = 40;
/** White image with black boxes. */
function img(boxes: [number, number, number, number][]): Uint8ClampedArray {
  const d = new Uint8ClampedArray(W * H * 4).fill(255);
  for (const [bx, by, bw, bh] of boxes)
    for (let y = by; y < by + bh; y++)
      for (let x = bx; x < bx + bw; x++) d.set([0, 0, 0, 255], (y * W + x) * 4);
  return d;
}

describe('overlay diff', () => {
  it('finds no difference between equal images', () => {
    const a = img([[10, 10, 8, 8]]);
    expect(diffMask(a, a, W, H, 0.1).count).toBe(0);
  });

  it('groups different pixels into regions, largest first, and drops specks', () => {
    const page = img([]);
    const design = img([
      [2, 2, 20, 10],
      [40, 30, 6, 6],
      [55, 2, 1, 1],
    ]);
    const { mask, count } = diffMask(page, design, W, H, 0.1);
    expect(count).toBe(200 + 36 + 1);
    const r = diffRegions(mask, W, H, { cell: 4, minPixels: 8 });
    expect(r).toHaveLength(2);
    expect(r[0]).toMatchObject({ x: 0, y: 0, pixels: 200 });
    expect(r[0]!.width).toBeGreaterThanOrEqual(20);
    expect(r[1]).toMatchObject({ pixels: 36 });
  });

  it('bestShift tells how far the page content must move to match the design', () => {
    const page = img([[10, 10, 12, 8]]);
    const design = img([[13, 8, 12, 8]]); // the design has it 3 px right and 2 px up
    const box = { x: 6, y: 4, width: 24, height: 18 };
    const s = bestShift(page, design, W, H, box, 0.1);
    expect(s).toEqual({ dx: 3, dy: -2, remaining: 0 });
  });

  it('meanColor averages a box', () => {
    const d = img([[0, 0, 2, 1]]);
    expect(meanColor(d, W, { x: 0, y: 0, width: 4, height: 1 })).toBe('rgb(128, 128, 128)');
  });
});
