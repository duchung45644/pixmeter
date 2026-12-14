/**
 * Page against design, pixel by pixel, for compare_overlay. Both images are RGBA at the same size,
 * one pixel per CSS px, so every result is in CSS px and maps straight back onto the page.
 */

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Channel distance above `threshold` (0–1 of 255) counts as different; transparency over white. */
export function diffMask(
  a: Uint8ClampedArray,
  b: Uint8ClampedArray,
  width: number,
  height: number,
  threshold: number,
): { mask: Uint8Array; count: number } {
  const limit = threshold * 255;
  const mask = new Uint8Array(width * height);
  let count = 0;
  for (let p = 0, i = 0; p < mask.length; p++, i += 4) {
    if (pixelDelta(a, b, i, i) > limit) {
      mask[p] = 1;
      count++;
    }
  }
  return { mask, count };
}

function pixelDelta(a: Uint8ClampedArray, b: Uint8ClampedArray, i: number, j: number): number {
  const aa = a[i + 3]! / 255;
  const ba = b[j + 3]! / 255;
  let d = 0;
  for (let c = 0; c < 3; c++) {
    const va = 255 + (a[i + c]! - 255) * aa;
    const vb = 255 + (b[j + c]! - 255) * ba;
    d = Math.max(d, Math.abs(va - vb));
  }
  return d;
}

export interface Region extends Box {
  /** Different pixels inside the box. */
  pixels: number;
}

/**
 * Different pixels grouped into regions: the mask is cut into `cell`-px squares, squares with enough
 * different pixels are joined with their neighbours (8-way), and each group becomes a box.
 * Specks smaller than `minPixels` (anti-aliasing) are dropped. Largest first, at most `limit`.
 */
export function diffRegions(
  mask: Uint8Array,
  width: number,
  height: number,
  { cell = 8, minPixels = 16, limit = 20 } = {},
): Region[] {
  const cw = Math.ceil(width / cell);
  const ch = Math.ceil(height / cell);
  const counts = new Uint32Array(cw * ch);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      if (mask[y * width + x]) counts[((y / cell) | 0) * cw + ((x / cell) | 0)]!++;
  const hot = Math.max(2, Math.round(cell * cell * 0.04));
  const seen = new Uint8Array(cw * ch);
  const regions: Region[] = [];
  const stack: number[] = [];
  for (let start = 0; start < counts.length; start++) {
    if (seen[start] || counts[start]! < hot) continue;
    seen[start] = 1;
    stack.push(start);
    let minX = cw;
    let minY = ch;
    let maxX = -1;
    let maxY = -1;
    let pixels = 0;
    while (stack.length) {
      const c = stack.pop()!;
      const cx = c % cw;
      const cy = (c - cx) / cw;
      pixels += counts[c]!;
      minX = Math.min(minX, cx);
      maxX = Math.max(maxX, cx);
      minY = Math.min(minY, cy);
      maxY = Math.max(maxY, cy);
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const nx = cx + dx;
          const ny = cy + dy;
          if (nx < 0 || ny < 0 || nx >= cw || ny >= ch) continue;
          const n = ny * cw + nx;
          if (!seen[n] && counts[n]! >= hot) {
            seen[n] = 1;
            stack.push(n);
          }
        }
    }
    if (pixels < minPixels) continue;
    const x = minX * cell;
    const y = minY * cell;
    regions.push({
      x,
      y,
      width: Math.min(width, (maxX + 1) * cell) - x,
      height: Math.min(height, (maxY + 1) * cell) - y,
      pixels,
    });
  }
  return regions.sort((p, q) => q.pixels - p.pixels).slice(0, limit);
}

/**
 * The move (dx, dy), within ±`max` px, that best lines the page up with the design inside `box`:
 * the page content at (x, y) looks like the design at (x + dx, y + dy), so moving the page content
 * by (dx, dy) fixes it. `remaining` is the share of the box's different pixels left after the move.
 */
export function bestShift(
  page: Uint8ClampedArray,
  design: Uint8ClampedArray,
  width: number,
  height: number,
  box: Box,
  threshold: number,
  max = 8,
): { dx: number; dy: number; remaining: number } {
  const limit = threshold * 255;
  // big boxes are sampled sparsely: 289 shifts over every pixel would stall the page
  const step = Math.max(1, Math.ceil(Math.sqrt((box.width * box.height) / 20_000)));
  const count = (dx: number, dy: number) => {
    let n = 0;
    for (let y = box.y; y < box.y + box.height; y += step) {
      const yd = y + dy;
      for (let x = box.x; x < box.x + box.width; x += step) {
        const xd = x + dx;
        // outside the design: compare with white, as the empty page around it would be
        const i = (y * width + x) * 4;
        const d =
          xd < 0 || yd < 0 || xd >= width || yd >= height
            ? pixelDelta(page, WHITE, i, 0)
            : pixelDelta(page, design, i, (yd * width + xd) * 4);
        if (d > limit) n++;
      }
    }
    return n;
  };
  const base = count(0, 0);
  let best = { dx: 0, dy: 0, n: base };
  for (let dy = -max; dy <= max; dy++)
    for (let dx = -max; dx <= max; dx++) {
      if (!dx && !dy) continue;
      const n = count(dx, dy);
      // ties go to the smaller move
      if (
        n < best.n ||
        (n === best.n && Math.abs(dx) + Math.abs(dy) < Math.abs(best.dx) + Math.abs(best.dy))
      )
        best = { dx, dy, n };
    }
  return { dx: best.dx, dy: best.dy, remaining: base ? best.n / base : 0 };
}

const WHITE = new Uint8ClampedArray([255, 255, 255, 255]);

/** Average colour inside `box` as `rgb(r, g, b)` (transparency over white). */
export function meanColor(data: Uint8ClampedArray, width: number, box: Box): string {
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  for (let y = box.y; y < box.y + box.height; y++)
    for (let x = box.x; x < box.x + box.width; x++) {
      const i = (y * width + x) * 4;
      const a = data[i + 3]! / 255;
      r += 255 + (data[i]! - 255) * a;
      g += 255 + (data[i + 1]! - 255) * a;
      b += 255 + (data[i + 2]! - 255) * a;
      n++;
    }
  if (!n) return 'rgb(255, 255, 255)';
  return `rgb(${Math.round(r / n)}, ${Math.round(g / n)}, ${Math.round(b / n)})`;
}
