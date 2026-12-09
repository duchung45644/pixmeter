/** One property whose value differs between two elements. */
export interface StyleDiff {
  property: string;
  a: string;
  b: string;
}

type Read = (property: string) => string;

/** Reads a plain map; a property it lacks reads as ''. */
export const fromMap =
  (m: Record<string, string>): Read =>
  (p) =>
    m[p] ?? '';

/**
 * The properties in `names` whose values differ between `a` and `b`, in order, at most `limit`
 * (compare_styles in one tab or across two, and the side panel's compare with another tab).
 */
export function diffStyles(
  a: Read,
  b: Read,
  names: Iterable<string>,
  limit = Infinity,
): { differences: StyleDiff[]; truncated: boolean } {
  const differences: StyleDiff[] = [];
  for (const property of names) {
    const va = a(property);
    const vb = b(property);
    if (va === vb) continue;
    if (differences.length >= limit) return { differences, truncated: true };
    differences.push({ property, a: va, b: vb });
  }
  return { differences, truncated: false };
}
